# `dyffr` Autonomous Blackbox QA Architecture

**Scope:** Blackbox verification of `dyffr` (`ProtocolVer = 1`) by spawning N autonomous AI agent harnesses (`QA_AGENT_CMD`) reading `docs/` as the expectation contract and coordinating via filesystem primitives.
**Boundary:** Agents test strictly against compiled binaries (`shop`, `stateful-sqlite`) and packed `@dyffr/*` dist tarballs. Zero `packages/*/src/` or `examples/*/src/` visibility.

## Session Layout (`/tmp/qa-sessions/<sid>/`)
* `docs/` — Read-only (`0444`) copy of `docs/*.md` (ground-truth protocol expectation).
* `world/` — Shared seeded target state (`bin/`, `npm-pack/`, `db/`, `xdg-cache/`, `xdg-cache-sqlite/`, `xdg-state/`, `endpoints.json`, `mcp-trace.jsonl`).
* `board/` — Primitive dir-based agent coordination:
  * `claims/` — Atomic `mkdir board/claims/<topic>` claims (`EEXIST` -> pick another area).
  * `sync/` — Barrier/ready files for staging deliberate concurrent races (OCC, WAL expiry, `>8` `--until` waiters, HTTP MCP failover).
  * `done/` — `mv claims/<topic> done/<topic>` + summary notes.
  * `findings/` — Verified failures written by agents: `<bug-slug>/{bug.md,repro.sh}`.
* `agents/0N/` — Per-agent `bin/` (transparent `PATH` shims logging every target/SDK/curl call to `trace.jsonl`) and `work/` (`cwd`, `AGENTS.md`, pre-wired `package.json` overrides).

## Ground-Truth Audit (`qa/bin/audit.ts`)
Merges `agents/*/trace.jsonl` by `ts_ns` and fails the run if any holds:
1. Plaintext canary secret leaked in stdio, `world/xdg-cache*`, `world/xdg-state`, or `mcp-trace.jsonl`.
2. Store/key modes deviate from `0700` (dirs) / `0600` (`*.bin`, `secret.key`).
3. `stateful-sqlite` creates any `.bin` cache artifact under `world/xdg-cache-sqlite` or exits `0` on `--until`/`--timeout`/`--progress-fd`/`--op-id`/`--have`/`--repair`.
4. Any `shop` / `stateful-sqlite` CLI exit outside `{0, 1, 4, 5, 6}`.
5. Cross-agent linearizability violation (across CLI or MCP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one `op_id` committing two different states.
6. Non-empty `board/findings/`.

Failures quarantine `board/`, `world/` (minus `npm-pack`), and `merged-trace.jsonl` into `qa/artifacts/failed-<sid>/`.
