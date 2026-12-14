# demo-window-guard-priority-blind — ViewSig window containment ignores documented `(priority, key)` ordering: in-window priority-0 target falsely rejected `HIDDEN_TARGET`, out-of-window never-transmitted target silently committed

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:162-163` (§P4 "Keyed Window & Pagination" + OCC step 1) defines the window and its mutation guard over **deterministic `(priority, key)` order**:

> * **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order ...
> 1. **Scope/Visibility Check (`dyffr-viewsig`):** ... When `ViewSig` carries `f<Fields>`/`d<Fields4>`, `a<AfterKey>`, or `c<CutKey>`, required field visibility and window containment of `targetKey` (`(priority(afterKey), afterKey) < (priority(targetKey), targetKey) <= (priority(cutKey), cutKey)`) are checked statelessly via `dyffr-viewsig` (`FIELD_MASKED` / `HIDDEN_TARGET`) ...

`docs/dyffr.landing-copy.md:43` makes this the headline blind-spot guarantee:

> * **Blind-Spot Writes:** `--if-state` checks `ViewSig` bounds before touching the DB. Mutating an entity outside a truncated slice aborts with `HIDDEN_TARGET` (`Exit 4`).

`docs/dyffr.demo.md:152-157` (Turn 4a) shows the promised transcript — a target outside the cut is blocked pre-flight, stdout empty, zero mutation:

> ```bash
> $ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2,cord-004,h1 --op-id op-10
> # exit 4 (stdout empty; pre-flight ViewSig visibility guard)
> # stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig cord-004"}
> ```

And `docs/dyffr.demo.md:176-181` (Turn 4c) / `:190-202` (Turn 5) require that a caller whose cut is a **lower-priority** entity (`,cord-004`, priority 0) can still mutate the **higher-priority** `ord-001` that sorts *before* the cut — the mutation must proceed (to exit 0 / exit 4-conflict), never `HIDDEN_TARGET`.

The demo §1 app (`docs/dyffr.demo.md:48-55`) attaches exactly such a priority function to the query (`priority: (o) => (o.tier === "vip" ? 0 : 1)`), so priority ranks are part of the documented integration.

## (b) Actual observed behavior

Standalone consumer app built from the 12 packed `@dyffr/*` 1.0.0 tarballs (`npm install --offline`, Bun 1.3.14), demo-§1 shape: entity `Task`, `identity: ["worker","shift"]`, `priority: (t) => (t.shift === "night" ? 0 : 1)`, 20 entities (`tsk-001` night = priority 0; `tsk-002..004`, `bulk-01..16` day = priority 1). Honest (non-forged) windowed tokens taken from real query turns.

**Scenario A — in-window target falsely blocked.** Caller holds `@<Scope>/<State>:v1~dH4hq,cbulk-01` (window = `{(0,tsk-001), (1,bulk-01)}`; cut is priority-1 `bulk-01`). Per the documented ordering, target `tsk-001` (`(0,"tsk-001") <= (1,"bulk-01")`) is **inside** the window. Observed — rejected pre-flight, mutation never runs:

```
$ bun tracker.ts updateTask --id tsk-001 --status packed --if-state $T1 --op-id op-a
stdout: (empty)
stderr: {"code":"HIDDEN_TARGET","retryable":true,"trace_id":"...","hint":"target tsk-001 outside ViewSig window"}
exit 4; backend unchanged (tsk-001 still "pending", rev unchanged)
```

The guard compares the raw keys lexicographically (`"tsk-001" > "bulk-01"` → "outside") instead of `(priority, key)` pairs.

**Scenario B — out-of-window blind write commits.** Caller holds `@<Scope>/<State>:v2~ctsk-001` (window = `{tsk-001}` only; `bulk-01` was **never transmitted** — it sorts after the cut in `(priority, key)` order: `(1,"bulk-01") > (0,"tsk-001")`). Per architecture:163 and landing-copy:43 the mutation of `bulk-01` must abort `HIDDEN_TARGET` exit 4 before touching the DB. Observed — the guard passes (lexicographically `"bulk-01" < "tsk-001"`), the driver's `run()` executes, and the entity the caller cannot see is committed with a success frame:

```
$ bun tracker.ts updateTask --id bulk-01 --status staged --if-state $TB --op-id op-b
stdout:
@ZcmouYDv/SyGQT7N8:v2
+ bulk-01 loads={plt-1={qty=1,weight=1}} pin="hmac:BRU_NT6HwOkzlODNkgQHTw" shift="day" site={bay="S1",note=""} status="staged" worker="w1"
exit 0; backend: bulk-01 status "pending" -> "staged", rev bumped
```

(In the repro script the guard pass is observed on the write itself — backend `bulk-01` flips to `"staged"` — while the *first-call* response may instead surface the separately-filed `sdk-mutate-first-call-internal-error-silent-commit` `walRes.status` crash (exit 1) after the commit already landed; retrying the identical op-id returns the exit-0 success frame above. Either way the decisive fact is: **no `HIDDEN_TARGET` was emitted and the out-of-window entity was committed**.)

So the guard is priority-blind in **both directions**: visible entities are blocked (demo Turn 4c/5 mutate flow unreachable for any schema where the cut key sorts lexicographically before the target), and blind writes outside the truncated slice execute successfully (the exact "Blind-Spot Write" hazard landing-copy:43 claims is deleted). Reproduced twice from clean state (exit 0 both runs).

Relation to filed findings: `viewsig-forged-trailer-bypass` requires *forged* trailers; here both tokens are honest server-minted ViewSigs. `purecore-assertvisible-unknown-fields-digest` covers `d<Fields4>` inversion failing with `UNKNOWN_FIELDS_DIGEST`; here no fields error is raised — the *window containment* comparison itself ignores `priority`. `conflict-divergence-frame-viewsig-window-leak` is about the conflict divergence frame leaking window state, not the guard verdict.

## (c) Repro steps

`bash repro.sh` (self-contained: packs the 12 `@dyffr/*` tarballs from this repo checkout into a temp dir, `npm install --offline`, builds a demo-§1-shaped tracker app, runs scenarios A and B from clean state). Exit 0 = reproduced; exit 1 = clean. Verified twice from clean state, exit 0 both runs.
