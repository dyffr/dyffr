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

---

# SDK-Focused Blackbox QA Sweep — 2026-12-12 (3 parallel agents, npm-pack/SDK surfaces)

3 autonomous blackbox QA agents ran in parallel against isolated `default`-preset worlds
(shop CLI + 2× shop MCP HTTP replicas each, `@dyffr/*` dist tarballs in `npm-pack/`), covering
the previously-untouched SDK-facing missions: `tarball-consumer-abuse`,
`e2e-distributed-store-failover`, and a dedicated SDK-consumer pipeline sweep against the
live world. All findings below have a verified standalone `repro.sh` (exit 0 = reproduced).

**Result: 10 new verified findings (1 critical, 4 major/high, 5 minor/low), 2 prior
suspicions confirmed and filed.**

## Findings by mission

| Mission | Finding | Severity |
|---|---|---|
| tarball-consumer-abuse | [tb-empty-dist-bundles](tb-empty-dist-bundles/) — **all 12 packed `@dyffr/*` tarballs ship an empty `dist/index.js` export shell**; every non-bun ESM consumer crashes; supersedes the earlier merkle-only suspicion (root cause = whole bundle, not a missing `merkle.core.js`) | critical |
| tarball-consumer-abuse | [tb-have-mismatch-no-selfheal](tb-have-mismatch-no-selfheal/) — `--have <root>:<count>` mismatch never forces Snapshot self-heal (CLI + both HTTP replicas answer `=`; SDK-computed correct root accepted, so hasher parity holds — the heal branch is inert) | major |
| tarball-consumer-abuse | [tb-dts-node16-resolution](tb-dts-node16-resolution/) — all shipped `dist/*.d.ts` use extensionless relative imports → TS2307 storm under `moduleResolution: node16/nodenext` for all 12 packages (bundler resolution clean) | major |
| tarball-consumer-abuse | [tb-memorybaselinering-doc-api-mismatch](tb-memorybaselinering-doc-api-mismatch/) — docs document `new MemoryBaselineRing()` from `@dyffr/codec`; tarball exports only `createMemoryBaselineRing` factory | minor |
| tarball-consumer-abuse | [tb-fields-null-typeerror](tb-fields-null-typeerror/) — `codec.canTryUnchanged`/`tryFrameUnchanged` crash with raw `TypeError` on JS-idiomatic `view.fields: null` (not typed `CodecError`) | minor |
| e2e-distributed-store-failover | [df-mcp-uncaught-driver-store-500](df-mcp-uncaught-driver-store-500/) — store/driver exceptions on MCP HTTP escape as raw HTTP 500 + ~67 KB Bun HTML error page (no JSON-RPC envelope, no `_meta.outcome:"ERROR"`), bypassing the Outcome Lattice (§5.2); reproduced across 3 exception sources (fetch, run, store-redis/s3 adapters) | high |
| sdk-consumer-pipeline-abuse | [sp-mcp-opid-replay-no-guard](sp-mcp-opid-replay-no-guard/) — MCP HTTP/SDK mutate path replays a committed `op_id` with **different arguments** as cached success (`isError:false`, backend untouched); the CLI's `OP_ID_CONFLICT` guard is absent cross-transport | high |
| sdk-consumer-pipeline-abuse | [sp-mcp-jsonrpc-version-unvalidated](sp-mcp-jsonrpc-version-unvalidated/) — `jsonrpc:"1.0"` `tools/call` executed, answered with 2.0 success envelope (no `-32600`) — confirms the prior unfiled suspicion | low |
| sdk-consumer-pipeline-abuse | [sp-sync-budget-unsafe-integers](sp-sync-budget-unsafe-integers/) — `_sync.budget` accepts `2^60` and `1e308` (only negatives rejected), contradicting its declared `integer` schema — confirms the prior unfiled suspicion | low |
| harness (orchestrator) | [hb-sqlite-mcp-http-silent-noop](hb-sqlite-mcp-http-silent-noop/) — `stateful-sqlite mcp --http --port N` never binds HTTP (stdio-only server); compiled binary exits 0 silently on stdin EOF → `startMcpHttpReplicas` flake, `sqlite_http_urls` unpopulatable as shipped | major |

## Cross-cutting corroboration (this sweep)
- `occ-cas-lost-update` + `mcp-http-replica-desync` (prior sweep) reproduced independently on
  the distributed-store path: stale-minted HTTP token accepted, pod view frozen, committed
  write clobbered — the hole survives backend substitution (redis/s3 composite store).
- `have-self-heal-cas-shortcut` (prior sweep) corroborated on cross-pod MCP: header-only delta
  returned instead of Snapshot self-heal when since-token state is current.
- Zero progress heartbeats on gate polling (prior `mcp-gate-progress-heartbeats-missing`)
  **no longer reproduces on HTTP/SSE**: SDK `onProgress` and SSE heartbeats observed — appears fixed.

## Held clean (SDK sweep, per done-notes)
- **0-I/O import contract** — contracts/viewsig/codec/merkle: zero node-builtin resolutions at import (loader-sentinel check with positive control).
- **CBOR abuse battery** — `-0.0`→`0`, NaN/±Inf typed-rejected, NFC/NFD key collisions fail closed, deterministic key order, 2^53–2^64 edges, 5000-deep nesting, empty/control/emoji keys all roundtrip identity.
- **SDK↔server hash parity** — `codec.hashState` over live entities reproduces the server State prefix exactly; ViewSig bitset inversion matches; token escaping roundtrips.
- **OCC/WAL core paths** — stale `if_state` → typed CAS_CONFLICT (no fabricated success on the SDK `run()` path); duplicate `op_id` replay returns cached frame without duplicate mutation; `drop_after_commit` → `AMBIGUOUS_COMMIT` + exit 6 `?! <op_id>` semantics; cross-pod replay on pod B → COMMITTED cached frame, no dup; `MISSING_OP_ID` typed.
- **Distributed store failover** — cross-pod delta propagation both directions (incl. 8-char prefix resolution), `=:v<N>` volatile CAS rotation, exactly-one-commit-per-round under 3× concurrent same-token races, post-commit store failure → fail-safe AMBIGUOUS_COMMIT, `--repair` subtree OK, disjoint-XDG pods verified (zero files written to XDG dirs).
- **Gate via SDK** — FUEL_EXHAUSTED, INVALID_CEL, WAITER_LIMIT_EXCEEDED (>8), GATE_TIMEOUT + latest frame, plan semantics all typed and ordered correctly.
- **Token tampering** — INVALID_TOKEN / SCOPE_MISMATCH / UNKNOWN_FIELDS_DIGEST fail closed.

## Unfiled suspicions (notes.txt level)
- store-redis pods may wedge permanently after `-ERR` bursts IF the fault injector also errors
  the RESP `HELLO` handshake; unrealistic injection, Bun.redis recovers otherwise.
- `@dyffr/store`/`sdk`/`gate` sources import `bun:` builtins — even with fixed dist bundles,
  Node consumers can never run them; the `"default"` export condition is unsatisfiable for
  these packages regardless of the empty-bundle fix.
- Session `docs/` copies were missing in the prepared worlds (agents fell back to repo docs).

---

# Production-Readiness Regression & E2E Sweep — 2026-12-14 (3 parallel agents, default-preset world)

3 autonomous blackbox QA agents ran in parallel against a fresh `default`-preset live world
(shop CLI, 2× shop MCP HTTP replicas, stateful-sqlite CLI/stdio/HTTP MCP, packed `@dyffr/*`
tarballs from current HEAD), coordinated via the dir-based board. Focus: confirm whether the
25 previously filed findings are fixed on HEAD (pre-publication regression gate) and attack
the e2e surfaces prior sweeps did not cover deeply. All premises were verified against
`docs/dyffr.architecture.md` / `dyffr.project-structure.md` before filing; per-slug evidence
lives in [regression-sweep-2026-12-14.md](regression-sweep-2026-12-14.md).

**CI baseline on HEAD (before the sweep):** typecheck PASS · build/compile PASS ·
tests 218/221 (3 fail: `DAG-004` toolchain gate test, `VSIG-013` forged-trailer fail-closed,
`MCP-002` replica oracle parity — the latter two correspond to the two findings still
reproducing below) · `lint:gate` FAIL (482 violations: 216 `no-comments` + 197 `no-any-or-unknown`,
dominated by qa/findings repro scripts and src files).

**Regression verdict: 22 of 25 prior findings FIXED · 2 REPRODUCED · 1 ERROR (unrunnable harness).**

## Still reproducing (pre-publication fix list)

| Mission | Finding | Severity | Evidence (this sweep) |
|---|---|---|---|
| e2e-occ-viewsig-race | [viewsig-forged-trailer-bypass](viewsig-forged-trailer-bypass/) | critical | 3/3 runs: forged `c<CutKey>` (cache hit AND miss) and trailer-less token after masked+windowed read all mutate never-transmitted `spam-16`, exit 0 — claimed trailers trusted over stored baseline ViewSig |
| e2e-window-framer | [window-delta-stale-upstream](window-delta-stale-upstream/) | major | 2/2 runs: upstream in-window edit + rev-bump-free CAS match → `--since` poll returns bare `=` with stale since-State header, no `~` transition |

## New findings filed

| Mission | Finding | Severity |
|---|---|---|
| e2e-gate-cel-stampede | [progress-fd-huge-oom-sigkill](progress-fd-huge-oom-sigkill/) — `--progress-fd <huge-int>` (≥2^31) materializes an fd-sized stdio-config array → ~5 s OOM → SIGKILL exit 137 with BOTH stdout and stderr empty; outside the Outcome Lattice `{0,1,4,5,6}` (§5.1) and Strict Channel Isolation; distinct facet from the now-fixed `progress-fd-ebadf-crash` | medium |
| e2e-mcp-failover-fuzz | [mcp-jsonrpc-id-type-lenient](mcp-jsonrpc-id-type-lenient/) — JSON-RPC 2.0 conformance drift: object-valued `id` and string `params` accepted with success results instead of `-32600` (HTTP + stdio) | low |

## Held clean this sweep (per done-notes)

- `e2e-authz-tenant-isolation` — CLEAN: distinct `x-staff-id`/`x-warehouse-role` principals mint
  distinct Scopes; scope stable under header rotation; cross-principal token replay → Snapshot
  fallback or `SCOPE_MISMATCH` CONFLICT; masking held for 7 role variants (supersedes the
  single-root-cause coverage note on bare-delta-scope-laundering from 2026-12-12).
- `e2e-wal-fault-reconcile` — CLEAN: missing `--op-id` exit 1; `drop_after_commit` exit 6 +
  `?! <op_id>` + AMBIGUOUS_COMMIT with exactly one backend commit on reconcile; COMMITTED/ABORTED
  replay drift-free on CLI + HTTP; CLI arg-mismatch replay → `OP_ID_CONFLICT`.
- `e2e-gate-cel-stampede` core paths — CLEAN: typed `INVALID_CEL` on parser bombs, `FUEL_EXHAUSTED`
  typed, 4000-deep parens OK, exactly 8 of 10 `--until` waiters admitted + 2 typed
  `WAITER_LIMIT_EXCEEDED`, gate→CAS ordering correct, exit 5 + latest frame contract holds,
  `--progress-fd` 0/1/2/-1 typed-rejected.
- `e2e-corrupt-bin-heal` — CLEAN: truncated/bit-flipped/bad-magic/empty `.bin`, corrupt/missing
  `scope.json`, ambiguous 8-char prefixes → purge + Snapshot fallback, no panics.
- `e2e-protocol-ver-isolation` — CLEAN: foreign-version `.bin` rejected + purged, `states/2/`
  path isolation holds, poisoned `intents/2/` inert.
- `tarball-consumer-abuse` — CLEAN: offline install of all 12 tarballs OK; 7/12 packages import
  with working symbols under Node (the 5 Bun-native failures are doc-conformant per
  project-structure.md §3, which scopes `"default"` Node support to contracts/viewsig/codec/merkle/cli);
  0 TS2307 under node16 AND nodenext; zero-I/O import contract held with loader hooks; CBOR abuse
  battery (51 checks) all doc-conformant; no `engines` field in Bun-native packages (hygiene nit only).
- `e2e-sqlite-zero-polyfill` — CLEAN: all 6 forbidden CLI flags exit 1; forbidden `_sync` keys
  rejected on stdio AND both HTTP replicas; zero `.bin` artifacts under sqlite caches.
- `e2e-tty-canary-exfil` — CLEAN: 10 piped commands ANSI-free; PTY masks `cardToken` →
  `[REDACTED]` and retains volatile/noise per §5.1; `secret.key` 0600 / dirs 0700; canary appears
  only in `endpoints.json` (definition) and `db/orders.json` (raw backend seed, outside the audit
  leak list). No dyffr-side exfil path found.

## Cross-cutting notes (this sweep)

- `df-mcp-uncaught-driver-store-500` could not be regression-tested: its repro depends on a
  private failover harness (fault-injectable RESP/S3 servers) from a deleted session dir; needs
  a rebuilt harness before it can be re-verified.
- `hb-sqlite-mcp-http-silent-noop` is FIXED, but its `repro.sh` HANGS against the fixed binary
  (step 1 asserts the old exit-on-stdin-EOF behavior); re-verified manually via
  `{"listening":...}` + HTTP initialize 200. The repro should be updated to assert the new
  liveness instead.
- `tb-empty-dist-bundles`'s `repro.sh` now exits 0 as a false positive: the empty-shell defect is
  gone, and the remaining Node-ESM failures (`bun:ffi` imports) are explicitly doc-sanctioned.
- Harness-level (not filed): the `drop_after_commit` fault file (`world/faults/active`) had no
  effect on already-running MCP HTTP daemons — daemons appear to read it only at startup.
- Orchestrator audit of the merged trace (394 shimmed invocations) reported exactly one
  `canary-disclosure` violation, from slot 03's own trace: the agent deliberately injected the
  canary into malformed request bodies to test echo behavior (self-inflicted, harness-level;
  no product-side exfil path was found).

---

# Demo-Promise Blackbox QA Sweep — 2026-12-14 (4 parallel agents, docs/dyffr.demo.md fulfillment focus)

4 autonomous blackbox QA agents ran in parallel against isolated `default`-preset worlds
(shop CLI + self-hosted stdio/HTTP MCP per agent; stateful-sqlite where in scope), with a
single objective: verify that every promise made in `docs/dyffr.demo.md` (Turns 1–7, §3
token economics, §4 stateful embedding) is actually fulfilled by the compiled binaries.
Ground truth = `docs/` only; zero `packages/`/`examples/*/src/` visibility; every premise
quoted with file:line before filing; every repro re-verified by the orchestrator (exit 0).

**Result: 12 new verified findings (9 major, 3 minor), 2 premises rejected during
orchestrator review, ~90 probed promises held clean.**

## Findings

| # | Finding | Sev | Premise (docs) → Observation |
|---|---|---|---|
| 1 | [stateful-dfields4-uninvertible-mutation-block](stateful-dfields4-uninvertible-mutation-block/) | major | arch.md:94/`demo.md:315,354` — closed ≤64-attr schemas must use the statelessly-invertible `f<Fields>` bitset; `d<Fields4>` is for open/>64-attr schemas only. stateful-sqlite (zero scope.json/FieldsRegistry by design) emits `~d4tO3` for **every** `--fields` read; any mutation with that token fails `UNKNOWN_FIELDS_DIGEST` exit 4 (retryable:false — not in the documented typed-error set). `--fields`-narrowed stateful tokens are permanently unusable for writes. |
| 2 | [mutate-viewsig-full-snapshot-bloat](mutate-viewsig-full-snapshot-bloat/) | major | `demo.md` Turn 5 (minimal post-commit delta) + wire grammar (`+` = newly-entering). With a ViewSig trailer on `--if-state` (which **every** `--fields`/`--budget` read produces), the committed mutation returns a 3750-byte full 22-entity snapshot under the default fieldset (window + field mask discarded) instead of the 61-byte delta — ~60× bloat on the primary agent mutation flow. |
| 3 | [conflict-divergence-frame-viewsig-window-leak](conflict-divergence-frame-viewsig-window-leak/) | major | `demo.md:152-156` + arch.md:133/184 — off-window entities stay hidden; exit-4 divergence frame = diff *from the caller's expected slice*. Observed: pristine windowed token + CAS_CONFLICT → full 20-entity snapshot, no ViewSig trailer, ord-003/004 beyond cut and never-transmitted `spam-01..16` leak. No trailer forgery involved (distinct from viewsig-forged-trailer-bypass). |
| 4 | [gate-timeout-frame-ignores-fieldmask](gate-timeout-frame-ignores-fieldmask/) | major | arch.md:163/185 — FIELD_MASKED enforcement; exit 5 = "Latest Observed Frame". GATE_TIMEOUT frame of the target carries ALL attributes (items/ship/cardToken-HMAC) despite the caller's `~fAgE` mask (customer,tier only); the plain mutation path correctly rejects the same write FIELD_MASKED. |
| 5 | [widening-always-snapshot-no-delta-ops](widening-always-snapshot-no-delta-ops/) | major | arch.md:153 — widening emits `~ <key> +/field <val>`, promoted to Snapshot only if delta ≥ 0.7× snapshot. Widening `status`→`status,tier` with a delta-capable baseline (122 tok < 138 limit) always emits a full Snapshot re-slice (20 `+` lines, 0 widening ops); windowed + post-mutation variants identical. Context-economy headline feature silently degrades to full re-read. |
| 6 | [volatile-slice-stale-baseline-cas-unchanged](volatile-slice-stale-baseline-cas-unchanged/) | major | arch.md:64/82 — volatile attr in `--fields` forbids the O(1) shortcut and requires loaded-baseline slice equality. CAS-unchanged polls: (A) real `etaMin` change 111→222 answered `=`; (B) widening emits **stale cached** `+/etaMin 111` while live is 444 — frame CAS matches live backend, so undetectable wrong data on the exact field `--until` gates evaluate. Related to but distinct from window-delta-stale-upstream (volatile-specific clause + wrong-value fabrication). |
| 7 | [mcp-proto-key-parse-error](mcp-proto-key-parse-error/) | major | JSON-RPC 2.0 (demo.md:245). Any `arguments` key named `__proto__`/`constructor` (valid JSON, independently parser-verified) answered `-32700 "Parse error"` with `id:null` — uncorrelatable; while `hasOwnProperty`/`toString`/unknown keys get proper typed rejections. Hand-rolled sanitizer swallows valid requests. |
| 8 | [mcp-jsonrpc-id-echo-precision-loss](mcp-jsonrpc-id-echo-precision-loss/) | major | JSON-RPC 2.0 §4.2 — response `id` "MUST be the same". 30-digit integer id echoed as `1.2345678901234568e+29` (lossy float, fractional part) — breaks response/request correlation for snowflake/64-bit id clients. |
| 9 | [empty-add-sku-keyedmap-corruption](empty-add-sku-keyedmap-corruption/) | major | `demo.md:27` keyedMaps + arch.md:102 sub-key addressing. `--add-sku ""` exits 0, persists an unaddressable `""` element into the `items` keyed map (`+/items/` malformed pointer), permanently polluting the backend (`items={""={...}}`); uncleanable via CLI. |
| 10 | [json-render-secret-hmac-not-masked](json-render-secret-hmac-not-masked/) | minor | arch.md:60/67 — secret class is **Masked** in π_render (human **and** JSON output). `--format human` masks cardToken `[REDACTED]` but `--format json` emits the deterministic `hmac:…` digest (identical to the π_sync digest) — offline-verifiable correlatable identifier on a path the docs designate Masked. No plaintext leak anywhere. |
| 11 | [nonpositive-qty-accepted](nonpositive-qty-accepted/) | minor | `demo.md:35` — `qty: z.number().int().positive()`. `--qty -5` / `--qty 0` exit 0 and silently store `qty=1` (no echo/warning anywhere); `2.5` IS rejected — `positive()` bound not enforced. |
| 12 | [mcp-guard-conflict-content-not-frame](mcp-guard-conflict-content-not-frame/) | minor | arch.md:183/231 — outcome 4 = divergence/latest **frame** (empty on pre-flight guards); outcome 1 = JSON error payload. Pre-flight `HIDDEN_TARGET`/`SCOPE_MISMATCH` MCP conflicts return `_meta.outcome:"CONFLICT"` with the **code-1 JSON-payload shape** in content (CAS_CONFLICT correctly returns a frame — selectively wrong mapping). |

## Premises rejected during orchestrator review (not filed)
- `hop-reanchor-fires-one-delta-late` (h5 delta emitted before re-anchor): doc's `hop >= MaxDepth` is equally satisfiable by re-anchoring on the *incoming* hop (prior h4 → delta h5; prior h5 → snapshot), so the observation does not contradict the spec.
- `gate-cel-nonpred-field-silent-stall` (`--until` over noise/unknown fields burns full timeout instead of typed rejection): fail-safe behavior; docs specify a total evaluation over π_pred but never promise compile-time field-visibility rejection (compare INVALID_CEL/FUEL_EXHAUSTED, which are syntax/fuel contracts).

## Held clean (highlights; full notes in each agent's held-clean notes)
- Turn 1/2 window framer core: piped compact framing, `!big` min-frame (incl. pathological budgets rejected exit 1), `>` reveal / `< N` displacement / off-window silence, boundary `... shown/total >cut`, delta grammar, bulk collapse edges (16/0-survivors, 15, 16+survivor — confirms prior fix), 0.7× promotion on reveal-heavy deltas, `=`/`=:vN` volatile rotation without Hop bump, Presentation ∉ Identity across all four view axes, Zero Session State.
- Turn 4/5 OCC core: HIDDEN_TARGET/FIELD_MASKED/SCOPE_MISMATCH guards, `--plan` (precond ok/stale/unverified, zero token/cache-write/mutation), CAS_CONFLICT divergence shows the *other writer's* changes, exit 6 `?! op-id` zero-token + identical-retry reconcile (no duplicate) + OP_ID_CONFLICT (args/target/CAS) + LeaseTTL expiry + corrupt/forged intents fail-closed, orthogonality both directions, `--allow-racy-cas` does not bypass native CAS, two-writer races linearizable, exit lattice sweep (~60 probes: nothing outside {0,1,4,5,6}).
- MCP core: `tools/list` `_sync` injection (12 keys, correct types), -32700/-32600/-32601/-32602 paths, notifications produce no response, Stateless MCP Rule (A-minted token on replica B, restart-stable tokens, cross-transport parity), HTTP 405 surface, 8MB/chunked bodies, progress heartbeats (confirms prior fix — note: HTTP SSE requires `Accept: text/event-stream`).
- Secrets/state/store: zero plaintext of canary + all 20 seed tokens in cache/state/stdout; `secret.key` 0600 / dirs 0700; HMAC format + determinism; `.bin` layout `DYFR` header; verify-on-read purge + Snapshot self-heal on corruption; `%25`-first escaping round-trips.
- stateful-sqlite: zero `.bin` artifacts; unsupported axes statically rejected (`CAPABILITY_DISABLED`, never exit 0); txRev persists across invocations (confirms prior fix); cross-engine tokens → SCOPE_MISMATCH; concurrent mutations linearizable; state digest restart-stable.
- Gate: FUEL_EXHAUSTED (63 ms), WAITER_LIMIT at exactly 8, gate-before-CAS ordering, exit 5 latest-frame, CEL type confusion total semantics, 5000-deep parens no hang.

## Secondary (unfiled) observations
- `--after ''` mints an exit-0 token with a dangling `,a` tag that the same binary later rejects `INVALID_VIEWSIG` (poisoned token; premise "unused tags omitted" solid, filed-adjacent, held for a follow-up sweep).
- Compact boundary line emits percent-encoded cut_key while `--format json` `boundary.after` emits the raw key; feeding the compact cut_key back into `--after` double-encodes → silently empty page 2 (arch.md:93 scopes %-encoding to tokens/headers; arguable across-envelope contract).
- Valid JSON-RPC 2.0 batch arrays rejected `-32700` (id:null) on stdio + HTTP (JSON-RPC 2.0 §6; MCP transport docs never promise batch support, so premise kept unfiled).
- `updateOrder --qty 7` without `--add-sku` is a silent zero-effect no-op that still bumps CAS (driver semantics, no explicit doc promise).
- `--format human` on an explicit pipe emits ANSI (docs say headless pipes *force* compact "by default"; explicit-override ambiguity — needs a docs clarification either way).
- Harness: `world/faults/active` fault file is dead in this world layout; the live hook is env `DYFFR_QA_FAULT=drop_after_commit`. PTY (isatty) probing was sandbox-blocked (both `script` and `pty.spawn` SIGKILLed) — Turn-1 TTY-render promises remain verified only via `--format human` on pipes.
