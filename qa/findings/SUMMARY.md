# QA Sweep Summary — 2026-12-12 (parallel agents, default-preset world)

4 autonomous blackbox QA agents ran in parallel against a `default` preset world
(shop CLI, 2× shop MCP HTTP replicas, stateful-sqlite CLI/stdio MCP), coordinating
via the dir-based board (`claims/` / `sync/` / `done/`). This sweep covered the
default-preset missions in `qa/qa-map.json`; preset-specific missions
(`cold_20`, `aged_wal`, `corrupt_bin`, `wide_schema_65`, `stateful_sqlite`,
npm-pack failover) were out of scope for this run.

**Result: 15 verified findings (each with `bug.md` + standalone `repro.sh`,
exit 0 = reproduced), 4 missions held clean.**

## Findings by mission

| Mission | Finding | Severity |
|---|---|---|
| e2e-mcp-failover-fuzz | [mcp-http-replica-desync](mcp-http-replica-desync/) — HTTP replicas split-brained, independent CAS counters, last-writer-wins clobber of shared db (violates §5.2 Stateless MCP Rule) | critical |
| e2e-mcp-failover-fuzz | [mcp-gate-progress-heartbeats-missing](mcp-gate-progress-heartbeats-missing/) — zero `notifications/progress` heartbeats on gate polling (stdio + HTTP) | major |
| e2e-occ-viewsig-race | [occ-cas-lost-update](occ-cas-lost-update/) — concurrent writers both exit 0 with fabricated success frames; stale-minted HTTP token accepted (CAS not coupled to backend rev) | critical |
| e2e-occ-viewsig-race | [viewsig-forged-trailer-bypass](viewsig-forged-trailer-bypass/) — forged `c<CutKey>`/`f<Fields>` trailers and bare tokens bypass HIDDEN_TARGET/FIELD_MASKED on cache hit and miss | critical |
| e2e-occ-viewsig-race | [bare-delta-scope-laundering](bare-delta-scope-laundering/) — stripping `<Scope>/` launders a token past SCOPE_MISMATCH; cross-tenant write via HTTP | critical |
| e2e-authz-tenant-isolation | covered by bare-delta-scope-laundering (cross-principal variant, single root cause) | critical |
| e2e-wal-fault-reconcile | [opid-arg-mismatch-replay](opid-arg-mismatch-replay/) — intent fingerprint omits arguments/target; replay with different payload returns cached frame exit 0 | major |
| e2e-gate-cel-stampede | [progress-fd-ebadf-crash](progress-fd-ebadf-crash/) — `--progress-fd 99` crashes with uncaught EBADF stack dump on stderr (Strict Channel Isolation violation) | major |
| e2e-protocol-ver-isolation | [intent-filename-poisoning](intent-filename-poisoning/) — intents resolved by filename only; forged ver-1 `.bin` replays wrong op; foreign/garbage files sticky-fail-close fresh op-ids (exit 6 DoS) | major |
| e2e-sqlite-zero-polyfill | [stateful-sqlite-stateless-txrev-bypass](stateful-sqlite-stateless-txrev-bypass/) — no persistence at all: `txRev` re-seeds `v1` per invocation; stale seed token accepted → total OCC bypass across CLI + stdio MCP | critical |
| e2e-window-framer | [window-delta-stale-upstream](window-delta-stale-upstream/) — `--since` polls blind to upstream writes; `=`/stale-State header with missing `~` transitions | major |
| e2e-window-framer | [windowed-unchanged-hop-frame](windowed-unchanged-hop-frame/) — windowed CAS-rotation poll swallows the CAS bump (bare `=` vs 2-token `=:v<N>`) | major |
| e2e-window-framer | [window-reveal-displacement](window-reveal-displacement/) — window entrants render as snapshot `+` instead of `>`; `< N>` displacement count wrong | major |
| e2e-window-framer | [bulk-tombstone-collapse-missing](bulk-tombstone-collapse-missing/) — ≥16-entity purge with 0 survivors never emits the `- spam-* (16)` collapse; full snapshot re-sent instead | major |
| e2e-merkle-repair-heal | [have-self-heal-cas-shortcut](have-self-heal-cas-shortcut/) — `--have <root>:<count>` mismatch ignored when backend CAS matches since-token; wiped caller gets `=` instead of Snapshot self-heal | major |
| e2e-merkle-repair-heal | [repair-token-full-anchor](repair-token-full-anchor/) — `--repair <prefix>` token reused as `--since` asserts full-slice in-sync (violates "without setting a full-slice anchor") | major |

## Held clean (per done-notes)

- `e2e-tty-canary-exfil` — CLEAN: no ANSI bleed into pipes, TTY masking + volatile/noise
  handling correct, `secret.key` 0600, canary secret absent from every output/log/state surface probed.
- `e2e-wal-fault-reconcile` core paths — missing `--op-id` exit 1; `drop_after_commit` exit 6
  with exact `?! <op_id>`; COMMITTED/ABORTED replays drift-free.
- `e2e-gate-cel-stampede` core paths — 8 flock waiter slots enforced, `FUEL_EXHAUSTED` typed,
  gate-before-CAS ordering, exit 5 emits latest frame without token promotion.
- `e2e-protocol-ver-isolation` state-cache side — ver-2 `.bin` ignored, clean Snapshot fallback.
- `e2e-mcp-failover-fuzz` content fuzzing — servers survived malformed JSON-RPC / `_sync` garbage /
  2MB stdio lines with correct `-32700/-32600/-32601` semantics; forbidden sqlite flags/keys rejected.
- `e2e-window-framer` held items — MaxDepth=5 promotion, 0.7 cap, `!big` minimum-frame,
  `%25`/`%7E` escaping, no-`*At` auto-strip, `--format json` envelopes.
- `e2e-merkle-repair-heal` — `--since`/`--have`/`--repair` never mutate state or WAL (byte-identical probes).

## Cross-cutting notes

- `@dyffr/merkle` npm tarball ships a broken `dist/index.js` (re-exports from a missing
  `merkle.core.js`) — blocks honest-attestation paths for tarball consumers; flagged for
  the `tarball-consumer-abuse` mission.
- Secondary (unfiled): `updateOrder` without `--if-state` succeeds unconditionally; intent
  records use magic `DYFI` vs spec's `DYFR`; `_sync.budget > 2^53` accepted; JSON-RPC `jsonrpc:"1.0"` not validated.
