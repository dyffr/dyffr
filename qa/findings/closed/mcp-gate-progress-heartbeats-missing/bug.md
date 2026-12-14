# BUG: MCP gate polling emits zero `notifications/progress` heartbeats (stdio + HTTP)

**Mission:** e2e-mcp-failover-fuzz (slot d)
**Surfaces:** `shop mcp` stdio (own spawned instance), shop MCP HTTP `47100`
**Severity:** medium — required wire contract feature missing on both transports.

## Doc expectation

- `docs/dyffr.architecture.md` §5.2 MCP mapping table: **"Gate Heartbeats: Emitted via `notifications/progress` bound to request `_meta.progressToken`."**
- `docs/dyffr.demo.md` Turn 7 shows the exact expected notification during gate polling:
  `{"method":"notifications/progress","params":{"progressToken":"prog-88","progress":1,"message":"gate poll: etaMin=16"}}`
- `docs/dyffr.project-structure.md` §5.4: "…verify `CONFLICT` / `GATE_TIMEOUT` (`_meta.outcome`) **+ `notifications/progress` delivery** on Instance A."

## Actual behavior

A `tools/call` for `updateOrder` with `_sync.until = "etaMin <= 0"` (never-true predicate) and
`_meta.progressToken` set polls the gate for the full `timeout`, then returns only the final
`GATE_TIMEOUT` result. **Zero** `notifications/progress` messages are emitted on either
transport (verified over SSE stream on HTTP and raw stdout on stdio with `timeout=2s` and
`timeout=6s`; the gate demonstrably polls multiple times given the 250ms–5s backoff window).

### Evidence (HTTP, 47100, timeout 6s)

```
$ curl -s -N -X POST .../mcp -d '{"jsonrpc":"2.0","id":10,"method":"tools/call",
  "params":{"name":"updateOrder","arguments":{"id":"ord-002","status":"shipped",
  "_sync":{"until":"etaMin <= 0","timeout":"6s","op_id":"qa-d-op6"}}},
  "_meta":{"progressToken":"qa-prog-2"}}'

data: {"jsonrpc":"2.0","id":10,"result":{"isError":true,
  "_meta":{"outcome":"GATE_TIMEOUT","retryable":true,"trace_id":"0d4cb16b-..."},
  "content":[{"type":"text","text":"@YXNe5sS6/2uUasXJV:v1\n+ ord-002 ..."}]}}

grep -c 'notifications/progress'  ->  0
```

### Evidence (stdio, self-spawned `shop mcp`, timeout 6s, progressToken `qa-prog-3`)

stdout contained exactly two lines: the `initialize` result and the final `GATE_TIMEOUT`
result. No `notifications/progress` line. Daemon-side stderr: empty. `$W/mcp-trace.jsonl`:
0 occurrences of "progress".

## Repro

`repro.sh` spawns its own stdio `shop mcp` (per-agent XDG dirs), issues the never-true gated
call with a progressToken, counts `notifications/progress` on stdout. Exits **0** when the bug
is reproduced (0 heartbeats while a `GATE_TIMEOUT` result proves the gate polled), **1** when
heartbeats are delivered.

## Impact

LLM clients relying on `_meta.progressToken` get no gate-poll feedback; long `--until` waits
appear hung. Required MCP wire contract feature absent on both transports.
