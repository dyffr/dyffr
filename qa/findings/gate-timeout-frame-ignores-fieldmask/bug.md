# gate-timeout-frame-ignores-fieldmask

**Severity:** major

## DOC PREMISE
- `dyffr.architecture.md:163` (§P4 OCC step 1): "When `ViewSig` carries `f<Fields>`/`d<Fields4>` ... required field visibility ... are checked statelessly via `dyffr-viewsig` (`FIELD_MASKED` / `HIDDEN_TARGET`)".
- `dyffr.demo.md:363-367` (§4 reference impl): `assertVisible(OrderPolicy, tok.viewSig, { targetKey, requiredFields, ... }) // Throws typed ViewSigError { code: "HIDDEN_TARGET" | "FIELD_MASKED" }` — field masking is a property of the caller's authorized slice, expected to hold across mutation-path outputs.
- `dyffr.architecture.md:185` (Outcome Lattice): exit `5` `GATE_TIMEOUT` primary channel = "Latest Observed Frame (`@...` or `=`)".

## OBSERVED
Caller holds a token whose ViewSig masks everything except `customer,tier` (`~fAgE` via `orders --fields customer,tier`). A gated mutation that times out emits a "Latest Observed Frame" of the target entity with **every attribute** — `cardToken` HMAC, `items`, `ship`, `status` — none of which the ViewSig authorized:

```
$ shop orders --fields customer,tier        # -> @YXNe5sS6/ZdVKP7kL:v1~fAgE
$ shop updateOrder --id ord-001 --status packed --if-state "$tok" --op-id op-gm \
    --until 'etaMin <= 0' --timeout 2s
# exit 5, stdout:
@YXNe5sS6/fkn68NWZ:v1
+ ord-001 cardToken="hmac:..." customer="alice" items={sku-9={...}} ship={city="NYC",...} status="pending" tier="vip"
```

The frame header carries **no ViewSig trailer**. The same leak occurs with a window-cut-only token (`~cord-001`) and full fields. The FIELD_MASKED guard itself works on the mutation path (a non-gated masked write is rejected exit 4), so this is specifically the gate-timeout frame construction bypassing the caller's declared slice.

## IMPACT
Headless callers gated on slow predicates routinely hit `GATE_TIMEOUT`. Each such timeout hands back the full π_sync projection of the target entity — attributes explicitly masked by the caller's own ViewSig (e.g. status/items/ship content the caller never saw). Leaks the field-visibility boundary via a legitimate error path; no forged token required.

## REPRO
`repro.sh` (exit 0 = bug reproduced): takes a `--fields customer,tier` token, runs a gated mutation with an unsatisfiable predicate and 2s timeout, greps the exit-5 stdout frame for masked attributes.
