# `dyffr` Autonomous Blackbox QA Architecture

**Scope:** Findings-only blackbox verification harness for `dyffr` (`ProtocolVer = 1`) via blind parallel orchestration of 4 ephemeral AI agents per session.  
**Boundary:** QA proves failures and delivers deterministic repro packets. Development fixes code. QA never reads, edits, or builds inside `packages/*/src/`.

---

## 1. Design Axioms

1. **Findings Only:** QA agents run strictly against compiled E2E binaries and packed `@dyffr/*` `dist/` tarballs. Zero source-tree visibility; zero code patches.
2. **Ephemeral State, Zero QA Phasing:** Sessions do not step through lifecycle phases (`bootstrap -> race -> chaos -> quiesce`). Every session boots an ephemeral `world/` in a target initial state (`world_preset`), exposes it simultaneously to 4 agents at `t = 0`, and resolves post-exit.
3. **Blind Uncoordinated Parallelism:** Agents 01–04 share only the target `world/`. No agent sees sibling cards, sibling traces, sibling workspaces, or the central coverage map.
4. **Central Coverage Map (`qa-map/`):** Lives outside sessions to prevent blind runs from repeating trivial happy paths. Systematically sweeps both **E2E transport usage** and **SDK/pure-core public API usage**.
5. **100% Directory-Based Coordination:** Zero `flock`, zero FIFOs, zero signal barriers. Exclusivity and state transitions use atomic `mkdir`, atomic same-FS `mv`, isolated per-slot output dirs, and shell `&` + `wait`.
6. **Zero Agent Self-Grading:** Agents cannot invoke binaries directly or declare pass/fail. Every target call routes through a lossless `exec_target` wrapper; a deterministic post-exit auditor renders the verdict.

---

## 2. Topology

```text
qa-map/                                # Persistent Central Plan (invisible to agents)
  ├── pending/                         # Unclaimed <plan_id>.json scenarios
  ├── claimed/                         # Active <plan_id>.<sid>.json claims
  ├── passed/                          # Verified green receipts
  └── failed/                          # Failed plan links -> artifacts/failed-<sid>/

artifacts/failed-<sid>/                # Dev Handoff Quarantine (created only on failure)
  ├── finding.json                     # Violated invariant, expected vs actual, repro classification
  ├── repro.sh                         # Minimized standalone bash/bun reproducer
  ├── merged-trace.jsonl               # ts_ns-sorted ground truth across all 4 slots
  └── world-snapshot/                  # Frozen DB, xdg-cache, xdg-state, endpoints

/tmp/qa-sessions/<sid>/                # Ephemeral Session Root (wiped on green pass)
  ├── world/                           # Shared contested state for this session only
  │   ├── bin/                         # chmod 0555 compiled targets (shop, stateful-sqlite)
  │   ├── npm-pack/                    # Packed @dyffr/* dist tarballs (for SDK plans)
  │   ├── xdg-cache/                   # Isolated XDG_CACHE_HOME
  │   ├── xdg-state/                   # Isolated XDG_STATE_HOME (0600 secret.key)
  │   ├── db/                          # Seeded SQLite / simulated API backend state
  │   └── endpoints.json               # Ephemeral MCP stdio/HTTP URLs & seed manifest
  └── slots/                           # Strict 1-dir-per-agent jail (chmod 0700)
      ├── 01/
      │   ├── card.json                # 0444 blind mission slice from <plan_id>.json
      │   ├── work/
      │   │   └── AGENTS.md            # 0444 locked blackbox prompt (zero repo hints)
      │   ├── out/
      │   │   ├── trace.jsonl          # Wrapper-owned lossless call log (ts_ns stamped)
      │   │   └── report.json          # Agent 01 structured findings & exercised_tags
      │   └── state/                   # Atomic dir state: INIT -> RUNNING -> DONE | FAILED
      ├── 02/ ...
      ├── 03/ ...
      └── 04/ ...
```

---

## 3. Directory-Based Coordination Mechanics

| Mechanism | Primitive | Guarantee |
| :--- | :--- | :--- |
| **Multi-Runner Plan Claim** | `mv qa-map/pending/$PLAN.json qa-map/claimed/$PLAN.$SID.json` | Atomic single-FS `rename(2)`. Only one runner claims a plan without locks. |
| **Agent State Transition** | `mv slots/0N/state/INIT slots/0N/state/RUNNING` -> `DONE` | Zero polling complexity or IPC pipes. Runner executes 4 subshells (`&`) and calls `wait`. |
| **Lockless Ground-Truth Trace** | Per-slot `slots/0N/out/trace.jsonl` | Each agent writes exclusively to its own dir via `exec_target`. Zero `flock` contention; auditor merges by monotonic `ts_ns` post-exit. |
| **Crash / Incomplete Recovery** | Missing `state/DONE` or unexercised `required_tags` | Plan moves back from `claimed/` to `pending/` as `INCOMPLETE` rather than false `passed/`. |

---

## 4. Lossless Wrapper (`exec_target`) & Blind Prompt (`AGENTS.md`)

### 4.1 `exec_target` Contract
Agents have zero direct `PATH` access to `world/bin/` or `bun` without passing through `exec_target`:
```sh
exec_target [--pty] <cmd_or_binary> [args...]
```
1. Captures monotonic `ts_ns`, `argv`, and `isatty` mode.
2. Executes target against `world/` with strict `XDG_CACHE_HOME` / `XDG_STATE_HOME` pinned.
3. Captures raw `stdout` bytes, raw `stderr` bytes, and numeric `exit_code`.
4. Writes atomic JSONL record to `../out/trace.jsonl` **before** echoing `stdout`/`stderr` + `[exit=N]` to the agent.

### 4.2 Prompt Split (`work/AGENTS.md` + `../card.json`)
* **`work/AGENTS.md` (Invariant, ~350 tokens):**
  * **Jail:** Never read outside `work/` or `../card.json`. Never probe source trees.
  * **Protocol Spec Only:** Compact wire grammar (`@`, `=`, `?`, `?!`, `+`, `-`, `~`, `>`, `<`, `...`, `!big`), exit lattice (`0/1/4/5/6`), `_sync` MCP input schema.
  * **Zero-Bluff Rule:** Hit every tag in `../card.json` within the turn budget (e.g., `<= 20` turns), emit structured `../out/report.json`, and exit immediately on invariant breach.
* **`../card.json` (Dynamic per slot from `qa-map/`):**
  * Target type (`e2e` vs `sdk`), endpoints/binaries, starting tokens/IDs, allowed axes, and specific stress focus.

---

## 5. Coverage Matrix (`qa-map/` Plans)

Each `<plan_id>.json` couples **1 ephemeral `world_preset`** with **4 blind `cards`** so concurrent runs hit high-value intersections without runtime coordination.

### 5.1 E2E Plans (`type: "e2e"`)
Targets compiled `./bin/shop` (FS / Redis / S3 stores, MCP stdio + dual Streamable HTTP) and `./bin/stateful-sqlite` (zero polyfill):

* **World Presets:**
  * `cold_20`: 20 seeded orders (`ord-001`..`004`, `spam-01`..`16`), secret canary `cardToken="tok_CANARY_99182"`, clean cache.
  * `aged_wal`: Pre-seeded `PENDING` intent (`DYFI`) aged `28s` near `30s` `LeaseTTL` expiry.
  * `corrupt_bin`: Bit-flipped `DYFR` cache `.bin` files in `xdg-cache` to stress `verify-on-read` degradation under live load.
  * `wide_schema_65`: Entity policy >64 attributes forcing `d<Fields4>` + `FieldsRegistry` fallback.
  * `stateful_sqlite`: Zero-polyfill target proving native epochs + static rejection of `--until`, `--op-id`, `--have`, `--repair`.
* **Typical 4-Slot Blind Collision:**
  * **Slot 01 (Sync/View Oracle):** `--since` full & bare Delta, `--fields` widening/narrowing, `--budget` / `--after` / `!big`, `--have` / `--repair`, bulk collapse (`>=16`), `=` / `=:<CAS>`, `--format json`.
  * **Slot 02 (OCC & MCP Racer):** Concurrent writes with stale/fresh `--if-state`, `--plan`, duplicate & colliding `--op-id`, `--allow-racy-cas`, MCP 2-instance HTTP failover + `notifications/progress`.
  * **Slot 03 (Gate & Fault Breaker):** `--until` CEL fuel bombs / syntax errors / `>8` waiter saturation, PTY vs pipe auto-switch, mid-flight kill during write to force `Exit 6` + `reconcile`, file mode checks (`0600`/`0700`).
  * **Slot 04 (Boundary & Guard Attacker):** `HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `--budget 5` minimum-frame `!big`, malformed tokens, percent-escaped `CAS` / `AfterKey` / `CutKey` round-trips.

### 5.2 SDK & Pure-Core Blackbox Plans (`type: "sdk"`)
Targets packed `@dyffr/*` `dist/` tarballs inside an isolated empty Bun project (`world/npm-pack/`) to cover the ~40% surface invisible to E2E binaries:

* **Slot 01 (Pure-Core Embedder):** Direct `@dyffr/codec` + `@dyffr/viewsig` + `MemoryBaselineRing` (zero `sdk`/`store`); CBOR edge payloads (`-0.0`, `NaN`/`Inf` rejection, NFC vs NFD keys), `tryFrameUnchanged` bypasses, `>64`-attr `d<Fields4>` inversion.
* **Slot 02 (Faulty Host Driver):** `dyffr.app()` with hostile `fetch` (`ifNoneMatchCas` returning `NotModified` across field/budget shifts, `upstreamTruncated: true`), throwing `run`, partial `reconcile`, `assertVisibility`, and `resolveScopeMeta` hooks.
* **Slot 03 (Schema & Secret Abuser):** Forbidden array-index paths (`/items/0`), `writableVolatile` CAS rules, wildcards (`items.*.reservedAt`), `CryptoProvider` (`versionId` vs `hmac`), `SchemaHash` drift across rolling v1 upgrades.
* **Slot 04 (Packaging, Types & Distributed Store):** `tsc --noEmit` strict check over published `.d.ts` (`isolatedDeclarations`), `@dyffr/store-redis` / `@dyffr/store-s3` edge checks, `@dyffr/mcp` `client-proxy` auto-`--have`, pure-core zero-I/O import audit over shipped `dist/`.

---

## 6. Post-Exit Deterministic Audit

Once all 4 child PIDs return (`wait`), the deterministic Bun/shell auditor merges `slots/*/out/trace.jsonl` by `ts_ns` and fails the session on any violation:

1. **Channel Isolation:** Every non-TTY `stdout` across all 4 traces parses strictly as valid `dyffr` wire grammar or `--format json`. Zero logs, warnings, or raw JSON errors on `stdout`.
2. **Outcome Lattice Integrity (`0/1/4/5/6`):**
   * `0`: valid State or `? plan` frame.
   * `1`: empty `stdout` + structured JSON error on `stderr` (`code`, `retryable`, `hint`).
   * `4`: `CAS_CONFLICT` emits divergence frame on `stdout`; `HIDDEN_TARGET` / `FIELD_MASKED` / `SCOPE_MISMATCH` emits empty `stdout`.
   * `5`: latest observed frame on `stdout` + `GATE_TIMEOUT` JSON on `stderr`.
   * `6`: exact `?! <op_id>` (zero token) on `stdout` + `AMBIGUOUS_COMMIT` JSON on `stderr`.
3. **Canary Secret Non-Disclosure:** Plaintext scan (`tok_CANARY_99182`) across all `trace.jsonl`, `world/xdg-cache/`, `world/xdg-state/`, and MCP payloads equals `0` hits (`hmac:...` or masked only).
4. **Cross-Agent Linearizability:** Within `merged-trace.jsonl`, identical `--op-id` mutations commit at most once; two blind mutations targeting the same key against the same `--if-state` `CAS` never both return `Exit 0`.
5. **Zero-Polyfill Isolation (`stateful-sqlite` / pure-core SDK):** Zero `DYFR`/`DYFI` `.bin` files in `world/xdg-cache/`; unsupported axes fail statically (`Exit 1`) before touching state.
6. **Plan Completeness:** All `required_tags` from `slots/01..04/card.json` appear in `trace.jsonl`; otherwise return plan to `qa-map/pending/`.

---

## 7. Failure Minimization & Dev Handoff Loop

```text
[Audit Fails]
   │
   ▼
1. Delta-Debug Trace  ──▶ Slice merged-trace.jsonl back to world_preset; strip unrelated reads
   │
   ▼
2. Emit repro.sh      ──▶ Replays exact failing sequence (or background `&` pair for races)
   │
   ▼
3. 2x Clean Verify    ──▶ Run repro.sh twice in fresh /tmp/qa-repro-* sandboxes:
                            • 2/2 fail -> CONFIRMED_BUG
                            • 1/2 fail -> CONFIRMED_RACE
                            • 0/2 fail -> HEISENBUG_INVESTIGATE
   │
   ▼
4. Freeze Packet      ──▶ Move plan to qa-map/failed/; write artifacts/failed-<sid>/
   │
   ▼
[Dev Team Fixes]      ──▶ Patch packages/*/src/ -> promote repro.sh to bun test / spec/v1/vectors/
                      ──▶ Rebuild binaries/tarballs -> mv failed plan back to qa-map/pending/
```
