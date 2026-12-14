# BUG: shop MCP HTTP accepts `jsonrpc:"1.0"` requests and executes them (protocol version not validated)

**Mission:** `sdk-consumer-pipeline-abuse` (agent slot 03, Task ID 2-c)
**Surface:** shop MCP HTTP replicas (Streamable HTTP, `http://127.0.0.1:40193/mcp`)
**Severity:** Low — JSON-RPC 2.0 servers must reject requests whose `jsonrpc` member is not `"2.0"`; accepting any version weakens wire-contract enforcement and can mask client/agent protocol bugs.
**Related prior findings:** none (wire-contract suspicion from a previous sweep, now verified).

## Doc expectation

`docs/dyffr.architecture.md` §5.2 (`dyffr-mcp`): "Dual-mode compilation allows the exact same binary to serve MCP over stdio or Streamable HTTP" — MCP is **JSON-RPC 2.0** (§5.2 table "MCP JSON-RPC 2.0 Mapping"). The MCP Streamable-HTTP transport requires rejecting malformed/foreign-version envelopes (JSON-RPC 2.0 §4.3: "If there was an error in detecting the id ... the Server MUST reply with ... Invalid Request"; a wrong `jsonrpc` version member is an Invalid Request, code `-32600`).

## Actual behavior

A `tools/call` request with `"jsonrpc":"1.0"` is executed normally and answered with a 2.0 success result:

```
POST {"jsonrpc":"1.0","id":"w1","method":"tools/call","params":{"name":"orders","arguments":{}}}
200 -> {"jsonrpc":"2.0","id":"w1","result":{"isError":false,"content":[{"type":"text","text":"@YXNe5sS6/..."}]}}
```

Contrast: `"jsonrpc":"2.0"` without `method` correctly yields `-32600 Invalid Request`, and unknown methods yield `-32601`.

## Minimal explanation

The MCP adapter never validates the `jsonrpc` version member (accepts `"1.0"`, presumably any string) and wraps the outcome in a 2.0 response envelope.

## Verified (slot 03, 2026-12-12): `./repro.sh` exit 0 from live world.
