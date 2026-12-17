# mcp-guard-conflict-content-not-frame

**Severity:** minor

## DOC PREMISE
- `docs/dyffr.architecture.md:231` (§5.2 MCP Adapter, Outcome Lattice row):
  > "| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "GATE_TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |"
- `docs/dyffr.architecture.md:183` (§3 Outcome Lattice, code `4` primary channel):
  > "| `4` | `CONFLICT` | Divergence Frame (`@...` + diff from expected) on `CAS_CONFLICT`; empty on pre-flight `ViewSig`/`SCOPE_MISMATCH` guard | Structured `CONFLICT` JSON |"

The docs deliberately distinguish content shape: outcome `4`/`5` results carry a frame (or, per §3, are empty for pre-flight guards); outcome `1` results carry a "JSON error payload". Demo Turn 7 (`dyffr.demo.md:287-297`) likewise shows an OCC conflict result whose `content` is a wire frame.

## OBSERVED
A pre-flight ViewSig guard conflict (`HIDDEN_TARGET` — target outside the token's window; also reproduced with `SCOPE_MISMATCH`) returns `_meta.outcome: "CONFLICT"` (outcome code 4) but `content[0].text` is a **JSON error payload**, i.e. the code-`1` shape, not a divergence/latest frame and not empty:

```
$ ...tools/call updateOrder id=ord-003 with if_state token "...~cord-001" (window covers only ord-001)...
{"isError":true,"_meta":{"outcome":"CONFLICT","retryable":true,...},
 "content":[{"type":"text","text":"{\"code\":\"HIDDEN_TARGET\",\"retryable\":true,...,\"hint\":\"target ord-003 outside ViewSig window\"}"}]}
```

(CAS_CONFLICT, by contrast, correctly returns a divergence frame `@djf_udMi:v4~h1\n~ ord-002 /status: "pending"→"canceled"`.)

## IMPACT
Clients following the documented Outcome Lattice cannot distinguish guard conflicts from outcome-1 errors by content shape, and any consumer expecting a frame (or empty content) for code 4 gets a JSON blob; the doc's channel contract for outcome 4 is violated on both readings of §3/§5.2.

## REPRO
`repro.sh` — mints a budget-truncated token over its own stdio server (window cut covers only the first order), then issues `updateOrder` on an out-of-window target and asserts the result is `isError:true` + `_meta.outcome:"CONFLICT"` while `content[0].text` is a JSON object (not a `@`-frame / not empty). Exit 0 = bug reproduced.
