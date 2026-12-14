# empty-add-sku-keyedmap-corruption

**Severity:** major

## DOC PREMISE
- `dyffr.demo.md:27` (OrderPolicy): `keyedMaps: { items: "sku" }` — `items` is a keyed map whose elements are addressed by the `sku` sub-key.
- `dyffr.architecture.md:102` (§P2 wire grammar): "Keyed sub-collections address elements by sub-key (`/rules/<rule_id>/port`)" — the sub-key is the addressing primitive; an empty sub-key yields pointers like `/items/` which address nothing.
- `dyffr.demo.md:36` (UpdateOrderArgs): `addSku: z.string().optional()` (and §P1: "Command inputs normalize to JSON Schema Draft 2020-12 ... for cross-SDK CLI flag parsing") — an empty string passes the declared schema, so the CLI/MCP layer must still reject it as a keyed-map key before it reaches the store.

## OBSERVED
```
$ shop updateOrder --id ord-001 --add-sku "" --qty 1 --if-state "$tok" --op-id op-es
# exit 0
@C9RT_xw6:v2~h1
~ ord-001 +/items/ {price=30,qty=1}        <-- invalid pointer: empty sub-key
# backend orders.json now permanently contains:
#   "items": { "sku-9": {...}, "": {"sku": "", "qty": 1, "price": 30} }
# later reads render:
$ shop orders --repair ord-001
+ ord-001 ... items={""={price=30,qty=1},sku-9={price=50,qty=1}} ...
```

The empty-string sub-key is accepted, persisted into the keyed map, and rendered as `items={""=...}`. There is no CLI way to address or remove it (subsequent `--add-sku ""` calls just re-upsert the same ghost entry).

## IMPACT
A single invocation with a schema-valid but semantically invalid argument corrupts the entity's keyed collection with an unaddressable `""` element and emits a malformed frame pointer (`+/items/`). Persistent backend pollution that callers cannot clean up; breaks the keyed-map addressing invariant that diffs/repair/merkle indexing rely on.

## REPRO
`repro.sh` (exit 0 = bug reproduced): commits `--add-sku ""`, verifies exit 0 + `""` key present in backend `items` map.
