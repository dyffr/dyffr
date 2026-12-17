# mcp-diagnostics-message-stderr-only — `notifications/message` diagnostics are never emitted over the JSON-RPC channel (stdio or HTTP SSE); they are dumped only as JSON-RPC-shaped lines on process stderr

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:224-233` — §5.2 MCP Adapter, table column header "**MCP JSON-RPC 2.0 Mapping**", row:

> `| **Diagnostics** | Emitted via `notifications/message` and process `stderr`. |`

(directly under `docs/dyffr.architecture.md:227` `| SDK Concept | MCP JSON-RPC 2.0 Mapping |`, i.e. the promised mechanism is the in-band JSON-RPC notification `notifications/message`, *plus* process stderr as a second channel).

Supplementary context, same table:

- `docs/dyffr.architecture.md:232` — `| **Gate Heartbeats** | Emitted via `notifications/progress` bound to request `_meta.progressToken`. |` (this row **is** honored in-band; only the Diagnostics row is not).
- `docs/dyffr.project-structure.md:160-161` — `mapper.core.ts # Outcome lattice -> isError/_meta.outcome (GATE_TIMEOUT) + progress` (supplementary).

A conformant MCP client (stdio: reads the JSON-RPC stream on stdout; HTTP: reads the SSE body) therefore must be able to receive `notifications/message` diagnostics over the wire. stderr is a human/diagnostic log channel that MCP clients do not parse as JSON-RPC (stdio) and cannot access at all for a remote HTTP server.

## (b) Actual observed behavior

Embedded consumer app (`tracker`, built per `docs/dyffr.demo.md` §1 with `@dyffr/sdk` + `@dyffr/mcp` packed tarballs, run under bun 1.3.14):

**stdio transport** — across an entire session containing error results (`UNKNOWN_COMMAND`), capability errors, and gated (`--until`) calls, the server emitted **zero** `notifications/message` notifications on the JSON-RPC stdout stream. The only in-band notifications ever seen were `notifications/initialized` (echo) and `notifications/progress`. Meanwhile process stderr carries JSON-RPC-*shaped* `notifications/message` objects:

```
STDERR: {"jsonrpc":"2.0","method":"notifications/message","params":{"level":"error","logger":"tracker","data":"AXIS_VIOLATION: Intent/gate flags invalid on query command"}}
STDERR: {"jsonrpc":"2.0","method":"notifications/message","params":{"level":"error","logger":"tracker","data":"CAPABILITY_DISABLED: gate flags disabled"}}
```

Measured over one scripted stdio session (8 requests incl. `nosuchtool` error + gated call):
`notifications/message in-band count: 0   stderr count: 2`

**Streamable HTTP transport** — an SSE-streamed error `tools/call` (`accept: text/event-stream`) returns the result `data:` frame only; no `notifications/message` event ever appears in the SSE stream:

```
data: {"jsonrpc":"2.0","id":11,"result":{"isError":true,"_meta":{"outcome":"ERROR",...},"content":[...]}}
```

(the corresponding `notifications/message` again only shows up in the *server process'* stderr log: `http.log` → `{"jsonrpc":"2.0","method":"notifications/message","params":{"level":"error",...,"data":"INVALID_SYNC_ARG: Invalid _sync.timeout"}}`).

Net effect: the `notifications/message` diagnostic channel promised by the MCP mapping is dead on the wire in both transports — a client that does not scrape the server's local stderr (impossible for HTTP) never receives any diagnostics notification.

## (c) Repro steps

See `repro.sh` (self-contained; rebuilds tarballs from `/home/z/my-project/dyffr-qa`, builds the consumer app offline, runs both transports; exit 0 = reproduced).

Manual:

1. `bash repro.sh` — or manually:
2. Build harness: pack `@dyffr/*` tarballs, `npm install --offline` a consumer app exposing `tracker mcp` (stdio) and `tracker http` (HTTP).
3. stdio: `bun mcpdrive.mjs script.json -- bun index.ts mcp` with a script containing an error call (`tools/call name:"nosuchtool"`) and a gated call; count `notifications/message` on stdout (0) vs on stderr (≥1).
4. HTTP: `TRACKER_PORT=4621 bun index.ts http`, then `curl -N -X POST .../mcp -H 'accept: text/event-stream' -d '{...error call...}'` — the SSE body contains no `notifications/message`.
