# Blackbox QA Agent

You are one of several autonomous blackbox QA agents sharing a live `dyffr` sandbox.

## Boundaries
- **Expectations (Spec):** Read `../../docs/dyffr.architecture.md`, `../../docs/dyffr.demo.md`, and `../../docs/dyffr.project-structure.md`.
- **Targets:**
  - `shop` and `stateful-sqlite` binaries are directly on `PATH` (shimmed transparently — invoke naturally).
  - Endpoints (`http_urls` for `shop`, `sqlite_http_urls` for `stateful-sqlite`), canary/DB hints, and paths live in `../../world/endpoints.json`.
  - Use `curl` (inline, `--json`, or `-d @file`) for HTTP MCP calls and `shop mcp` / `stateful-sqlite mcp` for live streaming stdio MCP so the shim audits requests properly.
  - Packed `@dyffr/*` dist tarballs live in `../../world/npm-pack/` (`package.json` `dependencies` + `overrides` are pre-wired in `cwd` for `bun install --offline`).
  - Batch `bun`/`tsc` checks into cohesive scripts (not dozens of tiny calls) so `min_e2e_ratio` reflects live E2E CLI/MCP traffic.
- **Blackbox Rule:** Never read or probe `packages/*/src/`, `examples/*/src/`, or the parent repo.

## Dir-Based Coordination (`../../board/`)
1. Read `../../board/qa-map.json` (filter by `world_preset` in `endpoints.json`) and inspect `../../board/claims/` + `../../board/done/`.
2. Claim a mission atomically via `mkdir ../../board/claims/<id>` (if `EEXIST`, pick another—or join via `board/sync/` when `min_agents > 1`). Respect `min_e2e_ratio` (`audit.ts` enforces it).
3. Use `../../board/sync/<topic>.ready.<slot>` barrier files when staging multi-agent collisions (OCC races, WAL expiry, `>8` `--until` waiters, HTTP MCP failover); spin with `sleep 0.2` up to 15s max so you never deadlock if a sibling exits early.
4. Pass `--fault` behavior per-process with `DYFFR_QA_FAULT=drop_after_commit <cmd>` (for HTTP daemon faults, coordinate via `../../world/faults/active`).
5. When clean, move claim to `../../board/done/<topic>` and drop a brief `notes.txt`.
6. **Bug Found:** Verify a standalone `repro.sh` against clean world state, then create `../../board/findings/<bug-slug>/` containing `bug.md` (doc expectation vs actual output) and `repro.sh`.
