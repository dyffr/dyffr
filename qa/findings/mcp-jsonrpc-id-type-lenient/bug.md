# a3-mcp-jsonrpc-id-type-lenient

**Severity:** LOW (JSON-RPC 2.0 spec conformance; no data-confidentiality or linearizability impact)

## Doc expectation
`docs/dyffr.architecture.md`, section **5. Transport Adapters → 5.2 MCP Adapter**:
> "SDK Concept | MCP JSON-RPC 2.0 Mapping"

The MCP transport is specified as a JSON-RPC 2.0 adapter. Per JSON-RPC 2.0 (§2.2.1 id, §4.2 Invalid Request):
* "The id MUST contain a String, Number, or NULL value if included."
* A request whose `id` is not a String/Number/Null (and whose `jsonrpc` is not exactly "2.0") MUST be answered with error code **-32600 Invalid Request**.
* `params` MUST be an "structured value" (object or array); a string is invalid.

## Actual (world build, packed tarballs = current HEAD)
Both shop MCP HTTP replicas (`http_urls` from `endpoints.json`) and stdio `shop mcp`:
* `{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}` → HTTP 200 **success result** with `"id":{"x":1}` echoed, no -32600.
* `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":"x"}` → HTTP 200 success; string `params` silently tolerated.

Correctly handled: -32700 (parse), -32600 (jsonrpc version garbage / non-string method), -32601 (unknown method), notifications → 202. Servers stay alive after all malformed input.

## Impact
A non-conforming client library can slip object-valued ids / string params past validation; strict JSON-RPC clients (and the spec's own conformance suites) will flag the server. Low: no state or security impact observed.

## Note
`dyffr.architecture.md` §5.2 does not restate JSON-RPC id/params type rules verbatim, so this is filed as LOW conformance drift under the §5.2 "MCP JSON-RPC 2.0 Mapping" contract rather than a protocol-spec violation inside dyffr docs.
