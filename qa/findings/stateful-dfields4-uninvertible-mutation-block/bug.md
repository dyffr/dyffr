# stateful-sqlite emits uninvertible d<Fields4> ViewSig tags; any --fields-scoped read yields a token that can never be used for mutation (UNKNOWN_FIELDS_DIGEST exit 4)

**Severity:** major
**Area:** stateful-sqlite zero-polyfill embedding — ViewSig field masking

## DOC PREMISE
- `dyffr.architecture.md:94` — "`f<Fields>` is a deterministic Base64url attribute-index bitset over the sorted canonical attribute paths of **closed `≤ 64`-attribute schemas** (statelessly invertible in `dyffr-viewsig` without `scope.json`); `d<Fields4>` is a distinct-prefix 4-char digest + `FieldsRegistry` fallback **for open schemas or `> 64` attributes**".
- `dyffr.demo.md:315` (§4) — stateful engines embed codec+viewsig "with **zero `.bin` store**, zero `IntentWAL`..."; there is no `scope.json`/`FieldsRegistry` for the stateful engine (its cache dir is verified empty of `.bin`/metadata files).
- `dyffr.demo.md:354` (§4) — "Statelessly inverts f<Fields> bitset via OrderPolicy (**zero scope.json needed**)".
- `dyffr.architecture.md:82` — pure core emits typed outcome errors `HIDDEN_TARGET, FIELD_MASKED, SCOPE_MISMATCH, CAS_CONFLICT, STALE_BASELINE` — `UNKNOWN_FIELDS_DIGEST` is not one of them.

## OBSERVED
`tasks` has a closed 4-attribute schema (`id,title,state,updatedAt` — verified via `pragma table_info` on the world db). Yet:

```
$ stateful-sqlite tasks --fields state,title --budget 30
@oS0XYML7/dLrslMUP:v4~d4tO3,ctask-1          <-- d<Fields4> tag for a closed <=64-attr schema

$ stateful-sqlite completeTask --id task-1 --if-state "oS0XYML7/dLrslMUP:v4~d4tO3,ctask-1"
# exit 4, stdout empty
# stderr: {"code":"UNKNOWN_FIELDS_DIGEST","retryable":false,"hint":...}
#         "...Cannot invert fieldsTag d4tO3" (shop variant wording)
```
Every `--fields` read of `stateful-sqlite` emits a `d<Fields4>` tag; the mutation preflight cannot invert it (no `FieldsRegistry`/`scope.json` exists in the zero-polyfill engine), so the token is permanently unusable for mutations — the documented in-window visibility check (`HIDDEN_TARGET`/`FIELD_MASKED`) is never even reached. The same engine mutates fine with a budget-only token (`~ctask-1`, no fields tag) and the shop CLI emits the correct `f<Fields>` bitset (`~fkAA`) for its closed schema. The read path itself CAN resolve the d-tag (polling `--since` with it returns `=`), so only the OCC mutation path dead-ends.

## IMPACT
Any caller that narrows fields on a stateful-engine query (the advertised context-economy flow) then tries to mutate with the returned token gets an unrecoverable typed error (retryable:false) instead of a mutation. This breaks the §4 embedding promise that ViewSig visibility "works identically" statelessly with zero scope.json.

## REPRO
`repro.sh` in this directory (exits 0 = bug reproduced).
