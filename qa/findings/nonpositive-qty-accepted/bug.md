# nonpositive-qty-accepted

**Severity:** minor

## DOC PREMISE
- `dyffr.demo.md:31-37` (§1, UpdateOrderArgs): `qty: z.number().int().positive().optional()` — the documented input schema admits only positive integers.
- `dyffr.demo.md:70` + `dyffr.architecture.md:70`: "Command inputs normalize to JSON Schema Draft 2020-12 (compiled from Zod ... in TS) for cross-SDK CLI flag parsing and MCP `inputSchema` generation" — the CLI/MCP input validation is supposed to be the compiled schema.

## OBSERVED
```
$ shop updateOrder --id ord-001 --add-sku sku-7 --qty -5 --if-state "$tok" --op-id op-q1
# exit 0
@e19_fifD:v2~h1
~ ord-001 +/items/sku-7 {price=30,qty=1}     # db: sku-7 qty silently stored as 1
$ shop updateOrder --id ord-001 --add-sku sku-7 --qty 0 ...
# exit 0, same silent clamp to 1
```
`--qty -5` and `--qty 0` are accepted with exit 0 and silently coerce the stored value to `1`; `--qty 2.5` IS rejected (`INVALID_FLAG ... expects integer`). So integer checking exists but the `positive()` bound from the documented Zod schema is not enforced — non-positive input silently commits a different value than requested.

## IMPACT
Silent input coercion violates the documented input contract: callers believe they wrote their value (exit 0, success frame), while the store persists a different quantity. In inventory/fulfillment semantics a silently-clamped quantity is a correctness hazard, and the frame's `{qty=1}` does not echo the caller's `-5`/`0` request anywhere (no warning on stdout or stderr).

## REPRO
`repro.sh` (exit 0 = bug reproduced): runs `--qty -5` and `--qty 0`, verifies exit 0 + stored value clamped to 1.
