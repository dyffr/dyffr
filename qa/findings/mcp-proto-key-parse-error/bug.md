# mcp-proto-key-parse-error

**Severity:** major

## DOC PREMISE
- `docs/dyffr.demo.md:245` — "Zero extra code. Same `app` serves JSON-RPC 2.0 over stdio or Streamable HTTP:"
- `docs/dyffr.architecture.md:229` — "Reserved `_sync` input object ... injected into every MCP `tool.inputSchema`" (i.e. `_sync` members arrive inside ordinary JSON request objects; a client sending an unknown/extra `_sync` key must get schema validation, which the server does implement for other keys: unknown key `foo` → `INVALID_SYNC_ARG` `isError:true` result).

## OBSERVED
Any JSON request whose `arguments` object contains a key named `__proto__` or `constructor` — at top level of `arguments` or inside `_sync` — is answered with `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}`, even though the line is **valid JSON** (verified with an independent JSON parser). The request id is discarded (id: null), so the client cannot even correlate the error. Other dangerous-looking keys (`hasOwnProperty`, `toString`) pass through fine and are rejected properly as `INVALID_SYNC_ARG`.

```
$ echo '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}' | $W/bin/shop mcp
{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}
```

Contrast: `{"_sync":{"foo":"bar"}}` → proper `isError:true` result `INVALID_SYNC_ARG "Unknown _sync key \"foo\""`.

## IMPACT
1. JSON-RPC 2.0 violation: -32700 for syntactically valid JSON (a parse error must never be returned for valid JSON; correct response would be -32602 Invalid params or an `isError` tool result).
2. Client correlation broken: `id:null` response cannot be matched to the pending request; a client may hang waiting for id 9's response or mis-attribute the error.
3. Likely symptom of a hand-rolled JSON sanitizing/prototype-pollution guard upstream of the real parser, silently swallowing otherwise-fine requests (LLM-generated tool arguments containing the literal key `__proto__` become unrecoverable "parse errors").

## REPRO
`repro.sh` — pipes a JSON payload containing `_sync.__proto__` (validated as parseable by python's JSON parser) into stdio; asserts server returns -32700 with id null. Exit 0 = bug reproduced.
