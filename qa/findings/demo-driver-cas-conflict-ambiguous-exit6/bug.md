# demo-driver-cas-conflict-ambiguous-exit6 — backend-raised CAS conflict is misclassified as `AMBIGUOUS_COMMIT` (exit 6, intent kept `PENDING`, `retryable:false`) instead of the documented `ABORTED` / exit-4 `CAS_CONFLICT` with divergence frame

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:169` (§P4 OCC step 3, Intent WAL):

> * `CasConflict` / pre-commit rejection $\rightarrow$ write `ABORTED`, return `4` / `1`.

`docs/dyffr.demo.md:174-182` (Turn 4c) promises the full transcript for a stale-CAS mutation through the demo §1 app (the driver enforces CAS via `ifMatch`, demo line 63-64: `run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId })` — a conflict surfaces as the driver call failing):

> ```bash
> $ shop updateOrder --id ord-001 ... --if-state k7m2p9x1/n8c4q2z0:v3 --op-id op-11
> @p4r7t9w2:v4
> ~ ord-001 /items/sku-9/qty: 1→2
> ~ ord-001 -/ship/note
> # exit 4 (CONFLICT)
> # stderr: {"code":"CAS_CONFLICT","expected":"v3","actual":"v4","retryable":true}
> ```

`docs/dyffr.architecture.md:183` (Outcome Lattice) maps `4` to `CONFLICT` with a structured, **retryable** error; exit `6`/`AMBIGUOUS_COMMIT` is reserved for *post-commit network ambiguity* (`architecture:170`: "Network timeout / post-fetch failure → keep `PENDING`, return `6` (AMBIGUOUS_COMMIT) with no token") — a *deterministic pre-commit* CAS mismatch must never be reported as ambiguous.

## (b) Actual observed behavior

Standalone consumer app from the 12 packed `@dyffr/*` 1.0.0 tarballs (`npm install --offline`, Bun 1.3.14), demo-§1 shape: driver `patchTask` enforces `ifMatch` and throws a CAS-mismatch error (the natural backend behavior implied by the documented `{ ifMatch: cas }` passthrough — a REST backend raising 409). Sequence: warm in-window commit → fresh current token → warehouse-tablet bump behind the caller's back → mutate with the now-stale token:

```
$ bun tracker.ts updateTask --id tsk-001 --status staged --if-state $TOK --op-id op-1
stdout:
?! op-1
stderr:
{"code":"AMBIGUOUS_COMMIT","retryable":false,"trace_id":"f505ce82-...","op_id":"op-1","hint":"reconcile or cold read"}
exit 6
backend: tsk-001 status unchanged ("packed"), rev unchanged — nothing committed
intent store: intents/1/<Scope>/op-1.bin left behind as PENDING (189 bytes, expectedCas embedded)
```

Everything the docs promise for this case is wrong in the shipped SDK facade:

1. **Exit 6 instead of exit 4**, code `AMBIGUOUS_COMMIT` instead of `CAS_CONFLICT` — no `expected`/`actual` fields, no divergence frame (`@p4r7t9w2:v4 ~ ord-001 /items/sku-9/qty: 1→2`).
2. **`retryable:false`** for a conflict the Outcome Lattice marks retryable — a headless agent following the documented "retryable" contract gives up or goes to cold-read reconcile for a plain stale-token race.
3. **Intent record kept `PENDING`** (architecture:169 requires `ABORTED` for `CasConflict`), so the op-id slot is occupied until LeaseTTL expiry.
4. The demo Turn 4c transcript is **unreachable through the documented §1 app shape**: it only becomes reachable if the consumer's `run()` catches the backend conflict and constructs the typed `{ kind: "cas_conflict", actualCas }` result (documented only in `docs/dyffr.architecture.md:139`'s driver-hook list; demo §1's concrete app never does this). With that undocumented-in-demo return shape the pipeline does emit exit 4 + divergence frame + `CAS_CONFLICT expected/actual` — proving the misclassification is specific to the driver-raises-conflict path that the demo's `api.patchOrder(..., { ifMatch: cas })` passthrough produces.

Reproduced twice from clean state (exit 0 both runs).

Relation to filed findings: `sdk-mutate-first-call-internal-error-silent-commit` covers the *successful-commit* first call crashing (`walRes.status`, exit 1, silent commit); this finding is the *conflict* path (`run()` raises before commit → exit 6 + `PENDING` instead of `ABORTED` + exit 4). `gauntlet-turn5-ambiguous-unreachable-gate-timeout` covers unsatisfied `--until` gates blocking pre-commit; no gate is involved here. `occ-cas-lost-update` covers concurrent-writer frame fabrication on the world binary; this is the single-caller stale-token classification on the packaged SDK facade.

## (c) Repro steps

`bash repro.sh` (self-contained: packs the 12 `@dyffr/*` tarballs from this repo checkout, `npm install --offline`, builds the demo-§1-shaped tracker app, runs the warm-commit → tablet-bump → stale-token-mutate sequence from clean state, asserts exit 6/AMBIGUOUS/PENDING/uncommitted). Exit 0 = reproduced; exit 1 = clean. Verified twice from clean state, exit 0 both runs.
