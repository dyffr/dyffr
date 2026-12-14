# BUG: `serveMcp` HTTP transport returns raw HTTP 500 + Bun HTML error page when driver `fetch` or store adapters throw — Outcome Lattice never applied

**Mission:** e2e-distributed-store-failover (slot 02-b) — two disjoint-XDG MCP HTTP replicas wired to packed `@dyffr/store-redis` / `@dyffr/store-s3` over ephemeral loopback RESP/S3 servers, driven via curl.
**Surfaces:** `@dyffr/mcp` `serveMcp` Streamable HTTP + `@dyffr/sdk` pipeline + `@dyffr/store-redis`/`@dyffr/store-s3` packed tarballs.
**Severity:** high — every backend failure of the *host driver* or the *store backend* escapes the transport as an uncaught exception. The LLM/MCP caller receives an HTTP 500 with a ~67 KB Bun HTML error page instead of a structured JSON-RPC result with `_meta.outcome: "ERROR"` and a typed error payload. The JSON-RPC wire contract is violated outright (no JSON-RPC response at all).

## Doc expectation

- `docs/dyffr.architecture.md` §5.2 *MCP Adapter* outcome table: outcome `1` (ERROR) must map to `isError: true`, `_meta.outcome: "ERROR"`, "JSON error payload, **no token**". §3 P4 *Outcome Lattice*: exit `1`/ERROR carries "Structured JSON error (`code`, `retryable`, `retry_after_ms`, `trace_id`, `hint`)". §1.2.1 "Zero Session State" etc. assume the transport always answers on the wire contract.
- `@dyffr/contracts/dist/store.types.d.ts` defines `StoreError` with typed codes (`IO_ERROR`, `CORRUPT_RECORD`, …) precisely so store failures can surface as typed outcomes.
- `docs/dyffr.demo.md` §1 shows the supported consumer shape: `fetch: async (...) => { ... return { entities, cas } }` — throwing from that handler (backend down) is a normal, expected runtime event.

## Actual behavior (repro.sh, deterministic)

Trigger 1 — driver `fetch` throws (entity backend returns 503):

```
POST /mcp {"name":"orders","arguments":{"_sync":{"fields":["status"]}}}
→ HTTP/1.1 500 Internal Server Error
   content-type: text/html;charset=utf-8
   <!doctype html> ... <script id="__bunfallback" ...>   (~67 KB Bun error page)

pod stderr (uncaught):
  error: backend list failed: 503
      at apiList (pod/pod-app.ts:73:26)
      at async runQueryPipeline (.../node_modules/@dyffr/sdk/src/pipeline.wire.ts:73:29)
      at async executeToolCallRpcCore (.../node_modules/@dyffr/mcp/src/rpc.core.ts:41:27)
      at async <anonymous> (.../node_modules/@dyffr/mcp/src/http.core.ts:72:30)
  POST - http://127.0.0.1:7901/mcp failed
```

Trigger 2 — store adapter throws (`@dyffr/store-redis` → RedisError when the RESP backend is erroring), same 500 HTML page. Trigger 3 — `@dyffr/store-s3` adapter throws (ConnectionRefused, S3 server down), same. Mutations fail the same way (both pre-commit via `getScopeMeta` and post-commit during baseline put / post-fetch).

**Expected:** `{"jsonrpc":"2.0","id":N,"result":{"isError":true,"_meta":{"outcome":"ERROR",...},"content":[{"type":"text","text":"{\"code\":\"IO_ERROR\"|...,\"retryable\":...,\"trace_id\":...}"}]}}` — i.e. the transport catches exceptions from `TransportApp.invoke` (or the SDK pipeline maps them) and emits the ERROR outcome.

## Impact

- Any transient backend failure (entity API down, redis/S3 blip) is delivered to the agent caller as an unparseable 67 KB HTML page — on the *primary* channel of a protocol whose entire purpose is bounded caller context.
- The same uncaught-exception path is what leaves pods unusable after redis error bursts (see companion finding `df-store-redis-err-reply-no-recovery`).
- `executeToolCallRpcCore`/`http.core.ts` do not wrap `invoke()`, so *any* exception (driver `fetch`/`run`/`reconcile`, `BaselineStore` adapters) bypasses the lattice; only typed `MutateOutcome`/`TransportInvocationResult` values are mapped.

## Notes

- Verified with three independent exception sources (driver fetch 503, store-redis RedisError, store-s3 ConnectionRefused) on two independent pods.
- Standard JSON-RPC `tools/list` etc. still work; the failure is specific to exception propagation through `tools/call`.
