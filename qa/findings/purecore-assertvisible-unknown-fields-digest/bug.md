# Pure-core mutation gate (demo §4 checkWritePrecondition) throws UNKNOWN_FIELDS_DIGEST instead of documented FIELD_MASKED / HIDDEN_TARGET — bindEntityPolicy cannot produce a closed schema and the codec's d<Fields4> tag is un-invertible by @dyffr/viewsig

**Severity:** HIGH for the "Pick Your Layer" Pure-Core story (landing :175-176): the documented stateful-engine embedding is dead on arrival for the write gate; MEDIUM overall (an undocumented `importPolicyIr({ isClosedSchema: true })` workaround restores f<Fields> bitsets and makes the gate work)
**Component:** @dyffr/codec `bindEntityPolicy` + frame fields-tag emission; @dyffr/viewsig `assertVisible`
**Filed by:** QA agent-04 (slot L-d). Note: distinct from tb-memorybaselinering-doc-api-mismatch (MemoryBaselineRing API shape only) — this is the §4 *gate* path.

## DOC PREMISE (exact quotes)

- `docs/dyffr.demo.md:359-367` (§4 reference impl — documented gate):
  > `export function checkWritePrecondition(expectedScope: string, tokenStr: string, targetKey: string, requiredFields: string[]) { const tok = parseToken(tokenStr); ... assertVisible(OrderPolicy, tok.viewSig, { targetKey, requiredFields, inWindow: (afterKey, cutKey) => ... }); // Throws typed ViewSigError { code: "HIDDEN_TARGET" | "FIELD_MASKED" } }`
- `docs/dyffr.demo.md:318-320`:
  > `import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec"; import { ViewSigError } from "@dyffr/contracts"; import { parseToken, assertVisible } from "@dyffr/viewsig";`
- `docs/dyffr.architecture.md:82`:
  > `Pure core emits typed outcome errors (`HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `CAS_CONFLICT`, `STALE_BASELINE`) independent of transport exit codes.`
- `docs/dyffr.architecture.md:94`:
  > `` `f<Fields>` is a deterministic Base64url attribute-index bitset over the sorted canonical attribute paths of closed `≤ 64`-attribute schemas (statelessly invertible in `dyffr-viewsig` without `scope.json`) ``
- `docs/dyffr.landing-copy.md:175-176`:
  > `Mount **Pure Core** (`@dyffr/codec` + `@dyffr/viewsig`). Zero I/O, zero `.bin` cache, zero WAL, zero poller.`

## OBSERVED (real runtime, bun 1.3.14, packed dist tarballs, bun install --offline, pure-core workspace only: codec+viewsig+contracts)

1. `bindEntityPolicy("Order", { ...demo §1 field classes..., knownPaths: [9 paths] })` returns a policy whose `exportPolicyIr` shows `isClosedSchema: false, knownPaths: []` — `knownPaths` is silently dropped, so a consumer cannot create a closed schema through the documented-ish bind path.
2. Consequently `codec.frame(...)` emits a `d<Fields4>` **digest** tag (`~dq54A`), not an `f<Fields>` bitset.
3. `assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true })` throws `ViewSigError { code: "UNKNOWN_FIELDS_DIGEST", message: "Cannot invert fieldsTag dq54A" }` — for BOTH the masked field case (promised `FIELD_MASKED`) and even the unmasked `["status"]` case (should pass).
4. `createFieldsRegistry(...)` (the undocumented `FieldsRegistry` fallback) rejects every reasonable input shape (`[paths]`, `[[tag,paths]]`, `Map`, `{digest: paths}`, named entity map) by silently returning an empty registry `{entries: {}}`, and the demo §4 flow never mentions it anyway.
5. Workaround observed (not documented anywhere in demo/architecture/landing): building the policy via `importPolicyIr({..., isClosedSchema: true, knownPaths: [...]})` makes the codec emit `f`-type tags (`fQAA`) and then `assertVisible` correctly throws `FIELD_MASKED` / `HIDDEN_TARGET` (hint `"target o1 outside ViewSig window"`) — confirming the viewsig gate logic works for closed schemas only.

## IMPACT

- A stateful engine following demo §4 verbatim cannot run the mutation gate: every `checkWritePrecondition` call fails with `UNKNOWN_FIELDS_DIGEST` (retryable:false), so no OCC-protected write can be admitted through the documented Pure-Core path.
- `dyffr.bind` (sdk) internally works (sdk pre-flight correctly throws `HIDDEN_TARGET` with hint `"target ord-015 outside ViewSig window"`), so the defect is specific to the pure-core packages that the landing copy sells as sufficient on their own.

## REPRO

`repro.sh` — standalone; installs @dyffr/{codec,viewsig,contracts} from packed tarballs with bun --offline; runs the demo §4 gate flow (bindEntityPolicy → frame → parseToken → assertVisible).
Exit 0 = reproduced (verified: exit 0). Output in repro-output.txt.
