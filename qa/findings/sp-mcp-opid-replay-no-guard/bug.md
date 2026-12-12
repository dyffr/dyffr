# BUG: MCP HTTP / SDK mutate path replays a committed `op_id` with *different arguments* as success (exit 0) — the `OP_ID_CONFLICT` guard the CLI has is absent on the MCP/SDK pipeline

**Mission:** `sdk-consumer-pipeline-abuse` (agent slot 03, Task ID 2-c)
**Surfaces:** shop MCP HTTP (`http://127.0.0.1:40193/mcp`, world preset `default`) and `@dyffr/sdk` packed tarball (`executeMutatePipeline` via `TransportApp.invoke`) — i.e. the `dyffr-mcp` + `dyffr-sdk` mutate pipeline.
**Severity:** **High** — a caller (LLM agent) is told its *new, different* mutation succeeded (exit 0, `isError:false`) while nothing was executed. Silent wrong-result on the primary AI-agent transport. The CLI surface *does* fail closed for the same replay shape, so the two transports violate the shared-pipeline contract.
**Related prior findings:** `opid-arg-mismatch-replay` (CLI surface, slot 3-c) — that finding documents the CLI replaying the cached frame when the recorded expected CAS matches; this finding shows the **MCP/SDK path performs no fingerprint check at all** (returns the cached frame even when the replay carries *no* `--if-state` / a different CAS), while the current CLI build returns `OP_ID_CONFLICT` (exit 1) for that same shape.

## Doc expectation

`docs/dyffr.architecture.md` §P4 §"Intent WAL (`dyffr-wal`)" bullet 4:

> * Duplicate `--op-id` retry: `COMMITTED` returns cached post-state frame; `ABORTED` returns cached failure; `PENDING` / `EXPIRED_AMBIGUOUS` invokes `driver.reconcile(op_id)` and fails closed (`6`) if unresolved.

§1.1 axiom 1 (Zero Session State) and the Outcome Lattice (§P4) require exit `0` only for the outcome of the *caller's* intent. An idempotency key that is reused for a different intent must not report `OK` for the new intent — the shipped CLI implements exactly this guard:

```
$ shop updateOrder --id spam-14 --status canceled --op-id fault-op-1   # op_id last used for spam-15
# exit 1; stderr: {"code":"OP_ID_CONFLICT","retryable":false,"hint":"op-id \"fault-op-1\" reused with mismatched expected CAS"}
```

`board/qa-map.json` mission `e2e-wal-fault-reconcile` lists "arg-mismatch `--op-id` replays" as an attack objective.

## Actual behavior

`tools/call updateOrder` with `op_id "LIVE-OP-1"` commits `spam-07 → packed` (exit 0). Replaying the **same** `op_id` with **different arguments** (`spam-08 → canceled`, no `if_state`) returns `isError:false` with the **cached `spam-07` post-state frame**, and `spam-08` remains `pending` in the backend:

```
w2: isError= False None
@YXNe5sS6/ODGDl7Ri:v5        <- cached frame for the spam-07 mutation
spam-08 status now: [('spam-08', 'pending')]
```

Same result through the packed SDK (`TransportApp.invoke` on a consumer-built app, `dyffr.sdk@1.0.0` tarball): first commit `OK @YXNe5sS6/Mz5_KBj8:...`, replay with `{id:"spam-09", status:"canceled"}` and the same `opId` → `OK` + identical cached frame; backend unchanged.

The identical replay shape through the CLI exits **1** with `OP_ID_CONFLICT` — so the fingerprint check exists in the CLI path but is missing from the MCP/SDK mutate pipeline.

## Minimal explanation

The intent fingerprint stored in the `IntentWAL` record (and/or checked by `mutate-pipeline`) covers only the expected CAS on the CLI path and is not enforced at all on the MCP/SDK path; duplicate-`op_id` replays with arbitrary new arguments are answered from the COMMITTED cache with exit `0`.
