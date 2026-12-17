# Post-commit mutation frame degenerates into a full ~3.7KB entity snapshot when --if-state carries a ViewSig trailer (ignores caller field set + window)

**Severity:** major
**Area:** shop CLI — OCC mutation outcome frame (token economy)

## DOC PREMISE
- `dyffr.demo.md` Turn 5 (lines 198-202) — a committed mutation returns the minimal delta frame (`@q9x1z4m8:v5` + `~ ord-001 +/items/sku-7 ...`); §3 Token Economics (line 309) prices "OCC Conflict + Divergence" at ~22 tokens and read+mutate loops at −97%+ vs raw JSON.
- `dyffr.architecture.md:206-209` (wire grammar) — `+ <key> <canonical_attrs>` marks entities **newly entering** the caller's slice; the caller that supplied `--if-state <Scope>/<State>:<CAS>` already holds every entity of `<State>`.
- `dyffr.architecture.md:155` — "--fields ... slice at render" — the caller's requested field set/window bounds what is rendered.
- `dyffr.architecture.md:12` (Axiom 1.1.2) — "Every byte emitted on the primary data channel enters caller context and compounds attention quadratically."

## OBSERVED
Same mutation, same fresh cache, only difference is whether the `--if-state` token carries its ViewSig trailer:

```
token with ViewSig:    YXNe5sS6/K3Z1e_dl:v1000~fkAA,cord-003
$ shop updateOrder --id ord-003 --status pending --if-state "$T" --op-id mut-vs-1
# exit 0, stdout = 3750 bytes:
@YXNe5sS6/K3Z1e_dl:v1001
+ ord-001 cardToken="hmac:..." customer="alice" ... (all 22 entities as '+')
# '+' lines: 22  -- caller already held these via --if-state; fields beyond the
#                caller's fkAA (status,items) fieldset (cardToken, customer, ship...) included;
#                entities outside the cord-003 window (spam-*, zz*) included.

token ViewSig stripped: YXNe5sS6/pQRjB6Q5:v901
$ shop updateOrder --id ord-003 --status pending --if-state "$T" --op-id op-fc5
# exit 0, stdout = 61 bytes:
@K3Z1e_dl:v902~h1
~ ord-003 /status: "canceled"→"pending"
```
With a ViewSig trailer present (which **every** `--fields`/`--budget` read produces), the post-commit frame re-emits the entire collection under the default full fieldset as a snapshot instead of the ~60-byte delta, discarding the caller's field mask and window. Note the token in the bloated frame also loses the ViewSig trailer.

## IMPACT
~60x context bloat on every mutation issued after a budgeted/fields-scoped read — the primary agent flow — directly negating the protocol's headline token-economy promise, and re-entering entity data the caller already holds into context (Axiom 1.1.2 violation).

## REPRO
`repro.sh` in this directory (exits 0 = bug reproduced).
