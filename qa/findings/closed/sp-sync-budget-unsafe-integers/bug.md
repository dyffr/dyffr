# BUG: `_sync.budget` accepts non-representable / non-integer magnitudes (>2^53, `1e308`) — integer validation only rejects negatives

**Mission:** `sdk-consumer-pipeline-abuse` (agent slot 03, Task ID 2-c)
**Surface:** shop MCP HTTP replicas (`tools/call` `_sync.budget`), i.e. the MCP axis validation shared with the SDK pipeline
**Severity:** Low — validation gap only; no corruption observed in this world (huge budgets simply mean "no truncation"), but the axis validator contradicts its own declared schema and JS safe-integer range.
**Related prior findings:** none (wire-contract suspicion from a previous sweep, now verified precisely).

## Doc expectation

`docs/dyffr.architecture.md` §5.2: reserved `_sync` input object is injected into every MCP `tool.inputSchema`; the shipped `tools/list` schema declares `"_sync": {"properties": {"budget": {"type": "integer"}, ...}}`. JSON Schema `integer` semantics (and the Command Middleware §4 `--budget <tokens>`) imply a representable integer token budget; values beyond ±(2^53−1) are not JSON-safe integers.

## Actual behavior

```
budget = 1152921504606847000 (> 2^53)  -> isError:false, full snapshot frame
budget = 1e308                          -> isError:false, full snapshot frame
budget = -5                             -> isError:true {"code":"INVALID_SYNC_ARG","message":"_sync.budget must be positive integer"}
```

So the validator enforces positivity but not integrality/representability: floats (`1e308`) and unsafe integers pass.

## Minimal explanation

`_sync.budget` validation is `Number.isInteger(x) && x > 0`-style over JS doubles — `1e308` satisfies both (integral double, positive). No runtime misbehavior observed downstream in this world, but the contract (declared `integer`, safe-integer JSON) is violated at the wire boundary and the error message ("must be positive integer") is misleading for the accepted values.

## Verified (slot 03, 2026-12-12): `./repro.sh` exit 0 from live world.
