# First mutation through the documented @dyffr/sdk app pipeline always exits 1 INTERNAL_ERROR — while the driver's write has already committed (silent commit + error)

**Severity:** HIGH (breaks the OCC/idempotency story: caller is told the write failed but it succeeded; retry/`--op-id` recovery logic then operates on a state the caller believes is unwritten)
**Component:** @dyffr/sdk mutate pipeline (executeMutatePipeline) over @dyffr/store/@dyffr/wal — `Store.memory` AND `Store.auto` (the documented demo store)
**Filed by:** QA agent-04 (slot L-d)

## DOC PREMISE (exact quotes)

- `docs/dyffr.demo.md:57-68` (§1 — the documented app shape, `requireOpId: true`, `run` + `reconcile`):
  > `.mutate("updateOrder", { args: UpdateOrderArgs, readScope: "orders", writeScope: (a) => ({ status: a.status }), targetKey: (a) => a.id, requireOpId: true, run: async ({ args, cas, opId }) => ..., reconcile: async ({ opId }) => ... })`
- `docs/dyffr.demo.md:168-172` (`--plan` / Turn 4b) and `:176-181` (Turn 4c): a normal (non-conflicting) mutation emits a frame and exit 0; e.g. `:199-202`:
  > `@q9x1z4m8:v5` … `# exit 0 (Intent promoted PENDING -> COMMITTED; zero duplicate SKU added)`
- `docs/dyffr.landing-copy.md:178-180`:
  > `Mount **`@dyffr/sdk`**. Adds disk/Redis/S3 baselines, idempotency WAL, Merkle repair, and `--until` gates.`
- `docs/dyffr.landing-copy.md:9-10`:
  > `Dropped sockets double-fire mutations.` … `**`dyffr`** fixes all four at the wire level.`

## OBSERVED (real runtime, bun 1.3.14, packed dist tarballs, bun install --offline)

Consumer app built exactly per demo §1 (sparse `dyffr.bind` overlay, Zod args, `requireOpId`, `reconcile`). First call of a mutation:

```
[store=memory] FIRST mutate: ERROR exit: 1 {"code":"INTERNAL_ERROR","retryable":true,"hint":"undefined is not an object (evaluating 'walRes.status')"} | backend committed sku-7: true
[store=auto]   FIRST mutate: ERROR exit: 1 {"code":"INTERNAL_ERROR","retryable":true,"hint":"undefined is not an object (evaluating 'walRes.status')"} | backend committed sku-7: true
```

- Queries through the same app work (`outcome OK`, correct `@scope/state:1~duHdo` snapshot), so the failure is specific to the mutate/WAL path.
- The crash happens AFTER `run()` executed: the backend map already contains `sku-7` — the pipeline reports INTERNAL_ERROR (retryable) for a write that was applied.
- Reproduces across `Store.memory` and `Store.auto`; across `run()` returning `{entities, cas}` vs void; with/without `requireOpId` (void-run variant crashes on `outcome.kind` instead); with/without `reconcile`.
- A second identical call takes the WAL-recovery path and reports `AMBIGUOUS_COMMIT` (or OK when `reconcile` finds the op) — but per docs the FIRST call must have returned the frame with exit 0.

## IMPACT

- Every documented integration (demo §1) fails on its first mutation; consumers see exit 1 / INTERNAL_ERROR for successful writes.
- The reported error claims `retryable: true` for an operation that already committed — precisely the "dropped sockets double-fire mutations" hazard the hero copy claims dyffr eliminates; an agent following the standard retry-on-error pattern double-fires or mis-reconciles.
- `--plan` / exit-4 CONFLICT / exit-6 AMBIGUOUS_COMMIT semantics cannot be reached on first attempt, so the demo Turn 4c/5 transcript is not reproducible through the SDK surface.

## REPRO

`repro.sh` — standalone; installs @dyffr/sdk (+deps) from packed tarballs with bun --offline, builds the demo §1-shaped app, runs sanity query + first mutate for Store.memory and Store.auto.
Exit 0 = reproduced (verified: exit 0). Output in repro-output.txt.

## ORCHESTRATOR VERIFICATION + TRIAGE SCOPE (2026-12-14)
Re-verified exit 0 against the packed dist tarballs (Store.memory and Store.auto legs). Isolating detail for triage: the compiled `shop` binary (bundled from workspace sources) performs the same demo §1 flow correctly (exit 0 frames, OCC conflict, exit-6 reconcile all verified in prior sweeps), so this defect is specific to the **published dist artifacts** of `@dyffr/sdk`/`@dyffr/wal` — the surface the landing copy's `[ npm i @dyffr/sdk ]` hero targets.
