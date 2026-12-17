# BUG: shop MCP HTTP replicas serve divergent state with independent CAS counters (split-brain)

**Mission:** e2e-mcp-failover-fuzz (slot d)
**Surfaces:** shop MCP HTTP replicas `http://127.0.0.1:47100/mcp` and `http://127.0.0.1:47101/mcp`
**Severity:** critical — cross-pod failover/failover story is broken; committed writes are silently lost.

## Doc expectation

- `docs/dyffr.architecture.md` §5.2 *Stateless MCP Rule*: "Even when running as a long-lived MCP daemon, `dyffr-mcp` **never** holds baselines or intent state in process RAM; all state persists in the P3 Dual KV Store so Streamable HTTP replicas and restarted stdio servers remain consistent."
- `docs/dyffr-qa.architecture.md` audit rule 6: cross-agent linearizability across MCP HTTP `tools/call` must hold.
- Both replicas are documented to "share world state" (`WORLD.md` surfaces section).

## Actual behavior

Each replica serves a **separate in-memory snapshot with its own CAS counter** and writes back the
full entity set to the shared `$W/db/orders.json` (last writer wins). A write committed on one
replica is never visible to the other, and the two replicas' `CAS` counters diverge
(`v2`/`v3` on 47100 vs `v4` on 47101 while both started at `v1`).

### Evidence (reproduced 2026-12-12)

Write `ord-004 status=packed` via **47101** (op `qa-d-sync-c`):

```
47101 write -> @YXNe5sS6/TKCab9sX:v4
```

Immediate cold read (no `--since`) via **47100**, repeated twice:

```
47100 read  -> @YXNe5sS6/124XV3iE:v2
ord-004 line: status="pending"        <-- write NOT visible
47100 read2 -> @YXNe5sS6/124XV3iE:v2  <-- still stale
```

Read via **47101**:

```
47101 read  -> @YXNe5sS6/TKCab9sX:v4
ord-004 line: status="packed"
```

CAS counters diverge: 47100 pinned at `v2`/`v3` (its own writes only), 47101 at `v4`.
The CONFLICT divergence frame returned by 47100 when fed 47101's token proves the split-brain
rewind (47100 would literally undo 47101's committed statuses):

```
$ tools/call updateOrder id=ord-002 _sync.if_state="YXNe5sS6/TKCab9sX:v4"  (via 47100)
{"jsonrpc":"2.0","id":1,"result":{"isError":true,"_meta":{"outcome":"CONFLICT", ...},
 "content":[{"type":"text","text":"@o1vJ63RI:v3~h1\n~ ord-001 /status: \"shipped\"→\"canceled\"\n~ ord-003 /status: \"shipped\"→\"packed\"\n~ ord-004 /status: \"packed\"→\"pending\""}]}
```

Shared disk state also flip-flops by last writer (verified by reading `$W/db/orders.json`
between calls: after 47100's write the file contained `ord-003 packed / ord-004 pending`, i.e.
47101's earlier commits `ord-003 shipped / ord-004 packed` were clobbered).

## Repro

`repro.sh` — writes a status via 47101, verifies it landed on 47101, then cold-reads 47100
(twice). Exits **0** when the bug is reproduced (47100 never sees the committed write), **1**
when replicas are consistent.

## Impact

- Any MCP client failing over from one replica to the other observes committed data vanish
  (lost updates) and permanent `CAS_CONFLICT` on valid tokens.
- OCC guarantees across the fleet are void: each replica linearizes against a different history.
