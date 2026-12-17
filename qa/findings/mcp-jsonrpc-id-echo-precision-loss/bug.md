# mcp-jsonrpc-id-echo-precision-loss

**Severity:** major

## DOC PREMISE
- `docs/dyffr.demo.md:245` — "Zero extra code. Same `app` serves JSON-RPC 2.0 over stdio or Streamable HTTP:"
- `docs/dyffr.architecture.md:225` — "Dual-mode compilation allows the exact same binary to serve MCP over **stdio** or **Streamable HTTP** with zero domain code changes"
- JSON-RPC 2.0 §4.2: the Response `id` "MUST be the same as the value of the id member in the Request Object" (number ids "SHOULD NOT contain fractional parts").

## OBSERVED
A request whose numeric `id` exceeds IEEE-754 double precision (`123456789012345678901234567890`) is echoed back as a **lossy float in scientific notation**, breaking client correlation:

```
$ echo '{"jsonrpc":"2.0","id":123456789012345678901234567890,"method":"tools/list"}' | $W/bin/shop mcp
{"jsonrpc":"2.0","id":1.2345678901234568e+29,"result":{...tools...}}
```

Sent `id` = `123456789012345678901234567890`; echoed `id` = `1.2345678901234568e+29`. The echoed value is a different JSON value (float with fractional part), which a strict client cannot correlate with the pending request (and which violates the "SHOULD NOT contain fractional parts" guidance even under lossy parsing).

## IMPACT
Any client using large integer ids (common with snowflake/UUID64 id generators) cannot match responses to requests — silent correlation failure; some strict JSON-RPC clients will discard the response as invalid.

## REPRO
`repro.sh` — sends a `tools/list` with a 30-digit integer id over stdio and compares the echoed id against the sent literal. Exit 0 = bug reproduced.
