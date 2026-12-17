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

Run `bun run qa/runner.ts --preset all` for full preset matrix coverage (`default`, `cold_20`, `aged_wal`, `corrupt_bin`, `wide_schema_65`, `stateful_sqlite`). `runner.ts` enforces mission `min_agents` and spawns HTTP MCP replicas for both `shop` (`http_urls`) and `stateful-sqlite` (`sqlite_http_urls`).

## Ground-Truth Audit (`qa/bin/audit.ts`)
Merges `agents/*/trace.jsonl` by `ts_ns` and fails the run if any holds:
1. Plaintext canary secret leaked in stdio, `world/xdg-cache*`, `world/xdg-state`, or `mcp-trace.jsonl`.
2. Store/key modes deviate from `0700` (dirs) / `0600` (`*.bin`, `secret.key`).
3. `stateful-sqlite` creates any `.bin` cache artifact under `world/xdg-cache-sqlite`, exits `0` on `--until`/`--timeout`/`--progress-fd`/`--op-id`/`--have`/`--repair`, or accepts forbidden `_sync` keys over stdio/HTTP MCP.
4. Any `shop` / `stateful-sqlite` CLI exit outside `{0, 1, 4, 5, 6}`.
5. Wire contract violations: ANSI escapes on non-TTY CLI stdout, invalid `--plan` stdout/JSON tokens, `exit 4`/`5` missing/corrupt framing, token emitted on `exit 6`, or invalid MCP `_meta.outcome` / token leak on `ERROR` / `AMBIGUOUS_COMMIT`.
6. Cross-agent linearizability violation (across CLI, MCP stdio, or MCP HTTP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one mutation `op_id` committing two different arg sets/states.
7. Non-empty `board/findings/`, `e2e` ratio below `min_e2e_ratio`, or incomplete preset missions.

Failures quarantine `board/`, `world/` (minus `npm-pack`), and `merged-trace.jsonl` into `qa/artifacts/failed-<sid>/`.
