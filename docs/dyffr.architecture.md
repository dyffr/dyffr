# `dyffr` Architecture Specification

**Version:** `1.0` (`ProtocolVer = 1`)  
**Scope:** Modular state-sync protocol & SDK (`dyffr-contracts`, `dyffr-viewsig`, `dyffr-codec`, `dyffr-merkle`, optional `dyffr-store`/`dyffr-wal`/`dyffr-gate` polyfills, `dyffr-sdk` facade, `dyffr-cli`, `dyffr-mcp`) for both stateful ACID engines and stateless API wrappers.

---

## 1. System Axioms

### 1.1 Physical Constraints
1. **Zero Session State:** Every invocation is stateless; processes hold zero in-memory caller tables, turn counters, or active subscriptions across calls.
2. **Append-Only Caller Context:** Every byte emitted on the primary data channel enters caller context and compounds attention quadratically over multi-turn loops.
3. **Uncoordinated Concurrency:** Independent callers mutate the shared backend concurrently without mutual awareness or distributed locks.
4. **Lossy Caller Memory:** Callers may truncate, compact, or drop prior turns without notifying the tool.

### 1.2 Orthogonality Invariants
1. **Presentation $\notin$ Identity:** `--fields`, `--budget`, `--after`, and `--format` never alter `Scope`, `State`, `CAS`, or cache storage.
2. **Baseline $\notin$ Side-Effects:** `--since`, `--have`, and `--repair` never mutate backend state or write intent records.
3. **Intent $\notin$ Read-Path:** `--op-id`, `--if-state`, `--plan`, and `--allow-racy-cas` never alter read-only queries.
4. **Single Version Knob:** `ProtocolVer = 1` governs schema rules, canonical serialization, cache paths, `.bin` headers, and token validation. Cross-version rolling deployments isolate cleanly by path and degrade cross-version tokens to Snapshot.

---

## 2. Layered Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Transports:   dyffr-cli (stdio/exit)      │  dyffr-mcp (JSON-RPC)       │
├─────────────────────────────────────────────────────────────────────────┤
│ Facade:       dyffr-sdk (composes pure core + optional polyfills)       │
├──────────────────────────────────────────┬──────────────────────────────┤
│ Pure Core (0 I/O, embeddable directly):  │ Optional Polyfills:          │
│   • dyffr-contracts (shared IR & errors) │                              │
│   • dyffr-codec   (schema, CBOR, diff)   │   • dyffr-store (states KV)  │
│   • dyffr-viewsig (trailer + visibility) │   • dyffr-wal   (intents)    │
│   • dyffr-merkle  (trie, --have, repair) │   • dyffr-gate  (--until)    │
├──────────────────────────────────────────┴──────────────────────────────┤
│ Host Handlers / Engine Hooks: authz │ fetch │ fetchBaseline?            │
│                               run? │ reconcile? │ assertVisibility?     │
└─────────────────────────────────────────────────────────────────────────┘
```

* **Pure Core (`dyffr-contracts`, `dyffr-viewsig`, `dyffr-codec`, optional `dyffr-merkle`):** Zero filesystem, network, timer, or store dependencies. `@dyffr/contracts` holds canonical protocol types, wire IRs, constants, and `DyffrDomainError`. `@dyffr/viewsig` owns token/`ViewSig`/prefix codecs and OCC visibility checks; `@dyffr/codec` exposes a minimal 2-method `BaselineCache` interface (`get`/`put` keyed by `(ProtocolVer, Scope, StateDigest)`) with a built-in `MemoryBaselineRing` so stateful engines embed pure framing over current ACID state without mounting `dyffr-store` or `dyffr-wal`.
* **Polyfills (`dyffr-store`, `dyffr-wal`, `dyffr-gate`):** Optional modules for stateless external backends lacking native revision history, idempotency tables, or async timers.
* **Facade & Transports (`dyffr-sdk`, `dyffr-cli`, `dyffr-mcp`):** `dyffr-sdk` binds core + polyfills into the `(View, Baseline, Intent, Gate)` pipeline; transports consume pure `TransportApp` and outcome types from `@dyffr/contracts` only.

---

## 3. Granular Primitives

### P1. Declarative Entity Schema & Command R/W-Sets
Every collection declares a deterministic primary key $K$ (array indices such as `/items/0` are forbidden) and assigns each attribute to one of six field classes:

| Class | Semantics | $\pi_{\text{sync}}$ | $\pi_{\text{pred}}$ | $\pi_{\text{cas}}$ (fallback) | $\pi_{\text{render}}$ |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `key` | Primary identifier $K$ | Yes | Yes | Yes | Yes |
| `identity` | Immutable structural identity | Yes | Yes | Yes | Yes |
| `semantic` | Durable logical state | Yes | Yes | Yes | Yes |
| `volatile` | Dynamic runtime counters / timestamps | No | Yes | Writable only | Yes |
| `secret` | Credentials / secret material | HMAC | HMAC | HMAC / VerID | Masked |
| `noise` | Ephemeral metadata (`request_id`, latency) | No | No | No | Yes |

* **Derived Pipelines:**
  * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing. `volatile` fields appear in `compact` output only when explicitly named in `--fields` (never hashed into `State`, and when requested, require loaded-baseline view-slice equality rather than the O(1) `tryFrameUnchanged` shortcut).
  * $\pi_{\text{pred}}$: Evaluates `--until` predicates (retains `volatile` runtime state).
  * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning; includes `volatile` only when listed in `writableVolatile`.
  * $\pi_{\text{render}}$: Feeds human/JSON output so operators retain `volatile` and `noise` debugging fields.
* **Secret Handling (`CryptoProvider`):** `secret` fields are never written in plaintext to disk or `stdout`. `dyffr-codec` accepts an injected `CryptoProvider` (`{ hmac(value, fieldPath?): string }` or `{ versionId(value): string }`) via `createCodec(policy, { crypto })`; the standard format is `"hmac:" + Base64url_16(HMAC-SHA256(key256, "dyffr:v1:" || (fieldPath ?? "") || "\0" || value_utf8)[0..16])`, backed by a persistent 256-bit local key (`$XDG_STATE_HOME/<bin>/secret.key`, `0600`) or KMS-derived key.
* **Command R/W-Sets:** Every command statically binds `ReadScope`, `WriteScope`, target key selector, and `require_op_id: bool`.
* **Universal Schema & Policy IR:** Every attribute on a domain schema defaults to `semantic`; policies serialize as a language-neutral `EntityPolicyIr` JSON document (`key`, `identity`, `volatile`, `writableVolatile`, `secret`, `noise`, `keyedMaps`, `knownPaths`, `priorityRanks`, plus wildcards like `items.*.reservedAt`). Command inputs normalize to **JSON Schema Draft 2020-12** (compiled from Zod/`@standard-schema/spec` in TS, Pydantic in Python, `schemars` in Rust) for cross-SDK CLI flag parsing and MCP `inputSchema` generation.
* **Zero Heuristic Stripping:** Never auto-classify `volatile` fields by name patterns (e.g., `*At`, `*Time`); time-bearing attributes remain `semantic` unless explicitly overridden.

---

### P2. Pure Codec, ViewSig, Diff & Optional Merkle Trie (`dyffr-codec`, `dyffr-viewsig`, `dyffr-merkle`)

#### Canonical Encoding
* **Serialization:** **Deterministic CBOR (RFC 8949 §4.2)**. Maps and entity keys sorted strictly by **UTF-8 NFC byte order** (never UTF-16 code units or locale collation); `-0.0` normalized to `0`; `NaN`/`Inf` rejected; strict distinction between signed/unsigned integers and IEEE-754 floats.
* **Hash Function:** **BLAKE3-128** (128-bit / 16 bytes, returned in-memory as **22-char unpadded Base64url**). On the wire, `Scope` and `State` render as **8-char URL-safe Base64url prefixes** (48-bit per-scope identity, ~7 BPE tokens per full header); `matchesDigestPrefix` accepts either full 22-char or 8-char prefix strings.

#### Pure Frame API, Topology & Wire Token
Pure framing executes synchronously with zero I/O or host re-entry callbacks via `computeScope(protocolVer, cmd, filters, authz, schemaHash) -> Scope` and `createCodec(policy, { crypto })` returning `{ schemaHash, hashState(protocolVer, entities) -> StateDigest, tryFrameUnchanged({ scope, since, currState, currCas, view, have? }) -> FrameResult | null, frame({ scope, prev, curr, view, forceSnapshot? }) -> FrameResult { kind, token, text, json, envelope, sliceEntities, renderEntities, fieldsEntry? }, framePlan(input) -> FrameResult, slice(input) -> JsonObject[] }` (`tryFrameUnchanged` is the O(1) fast path emitting `=` or `=:<NewCAS>` without loading baseline entities, returning `null` whenever `have != null`, `view.fields` includes any `volatile` attribute, `fields`/`after` differ from `since.viewSig`, or `since.viewSig?.cutKey != null || view.budget != null`; `ViewSig`/`ParsedToken` wire codecs live in `dyffr-viewsig` over `dyffr-contracts` IR; rank/priority maps pass via unified `view.priority` or declarative `policy.priorityRanks` for zero-callback C-ABI/WASM invocation), paired with `BaselineCache { get(ver, scopeOrPrefix, stateOrPrefix) -> Entities | null; put(ver, scope, state, entities) }` (`MemoryBaselineRing` built in). Pure core emits typed outcome errors (`HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `CAS_CONFLICT`, `STALE_BASELINE`) independent of transport exit codes. When `dyffr-merkle` is attached, rendered $\pi_{\text{sync}}$ slices (and full entity sets for `--repair <prefix>`) are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines may omit `dyffr-merkle`.


```text
Snapshot Token:  <Scope>/<State>:<CAS>[~<ViewSig>]
Delta Token:     <State>:<CAS>[~<ViewSig>]
```

* **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity, SchemaHash)`. (`SchemaHash` folds canonical attribute paths and field classes so rolling schema changes degrade prior tokens cleanly to Snapshot/`SCOPE_MISMATCH` instead of shifting field-bitset ordinals.)
  * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
* **`State`:** `BLAKE3(ProtocolVer, CanonicalCBOR(sorted_pi_sync_entities))` (computed directly in `dyffr-codec` with zero dependency on `dyffr-merkle`).
* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or compact `BLAKE3-64` Base64url digest folded over sorted `(k, cas)` pairs for multi-entity collections). Literal `%`, `:`, `/`, `~`, `,`, and space (` `) in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded (`%25` first) so header splitting and POSIX shells remain unambiguous and invertible.
* **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields>|d<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `f<Fields>` is a deterministic Base64url attribute-index bitset over the sorted canonical attribute paths of closed `≤ 64`-attribute schemas (statelessly invertible in `dyffr-viewsig` without `scope.json`); `d<Fields4>` is a distinct-prefix 4-char digest + `FieldsRegistry` fallback for open schemas or `> 64` attributes so `parseToken()` distinguishes both modes statelessly without a schema argument. `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
* **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`, and when `<Scope>/` is omitted must verify `<State>` exists under that resolved `Scope` (aborting with `SCOPE_MISMATCH` on cache miss).
* **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.

#### Transition Diff Engine
* Computes keyed structural transitions via **RFC 6901 JSON-Pointer** sub-paths relative to $K$:
  * Modified scalar/atomic value: `~ <key> /a/b: <old>→<new>`
  * Nested map / keyed-collection insert or delete: `~ <key> +/a/c <val>` and `~ <key> -/a/d`
* Unkeyed semantic lists serialize canonically and diff atomically. Keyed sub-collections address elements by sub-key (`/rules/<rule_id>/port`).
* **Bulk Collapse:** Tombstones matching prefix `<prefix>*` collapse to `- <prefix>* (<N>)` when $N \ge 16$ **and** zero surviving entities in the current target state share `<prefix>*`.

---

### P3. Optional Polyfill Store & WAL (`dyffr-store`, `dyffr-wal`)
Mounted **only** when the host backend lacks native historical baselines or idempotency tables. `BaselineCache` (`states/`, keyed strictly by `(ProtocolVer, Scope, StateDigest)`) is decoupled from `IntentWAL` (`dyffr-wal`, `intents/`), allowing ACID engines without multi-version snapshot history to provide an in-memory ring or DB-backed `BaselineCache` adapter without mounting `dyffr-wal` or `$XDG_CACHE_HOME` `.bin` files. Ships **Local Filesystem** (`$XDG_CACHE_HOME/<bin>/dyffr/`) and **Distributed** (Redis / S3) adapters so stateless agent fleets share cache without in-process state.

```text
dyffr/
  ├── states/<ProtocolVer>/<Scope>/scope.json
  ├── states/<ProtocolVer>/<Scope>/<State>.bin
  └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
```

* **`scope.json` (`ScopeMetadata`):** `{ scope, command, canonical_filters, authz_identity, schema_hash, known_fields?: Record<string, string[]> }` per `<Scope>` so cross-command `--if-state` mutations verify filter containment and open/`> 64`-attribute schemas resolve masked `d<Fields4>` slices (`≤ 64`-attribute closed schemas invert `f<Fields>` statelessly via the canonical bitset).
* **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
* **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
* **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
* **Wire Prefix Resolution:** Reads resolve 8-char Base64url wire tokens to matching 128-bit `<Scope>` / `<State>` `.bin` entries; ambiguous prefix collisions degrade safely to Snapshot.
* **Eviction:** Explicit `mtime` update on read paired with `flock` / open-before-unlink TTL and cap sweep (no reliance on `atime`).
* **Intent Lease Expiry:** `PENDING` intent records expire after `LeaseTTL` (default `30s`) into `EXPIRED_AMBIGUOUS`, requiring explicit backend reconciliation (`reconcile(op_id)`) or cold read before reuse.

---

### P4. Sync, OCC, Idempotency & Gate Engine

#### Host Query / Mutation Handlers
Adapters bind only the capabilities their backend requires:
**Core / Read Adapters:**
1. `authz(ctx) -> Promise<AuthzIdentity>`
2. `fetch({ filters, keys, ifNoneMatchCas? }) -> Promise<EntitySnapshot | DriverNotModified>` (returns `{ entities, cas, upstreamTruncated? }` or `NotModified` when backend `CAS` matches `ifNoneMatchCas`. `dyffr-sdk` passes `ifNoneMatchCas` **only** when `tryFrameUnchanged` is eligible or `BaselineCache` holds the baseline entities; `fetch` holds zero `State`/`ViewSig` awareness, and `dyffr-sdk` handles view/field re-slicing from `BaselineCache` on `NotModified`)
3. `fetchBaseline?(ver, scope, stateDigest) -> Result<Entity[] | null>` (optional `BaselineCache` hook keyed strictly by `(ver, scope, stateDigest)`, never `cas`)
4. `assertVisibility?(scope, viewSig, targetKeys) -> Result<bool>` (optional engine-native visibility check bypassing `dyffr-store` cache lookup)
5. `resolveScopeMeta?(scope) -> Result<ScopeMetadata | null>` (optional engine-native scope lookup bypassing `dyffr-store/scope.json` during cross-command `--if-state`)

**Mutation / Polyfill Adapters (when using `dyffr-wal` / external mutation):**
6. `run({ args, cas, opId }) -> Promise<MutateOutcome>` (`committed`, `cas_conflict`, `rejected`, `ambiguous`)
7. `reconcile(opId) -> Result<RawSnapshot | null>` (queries backend by `opId` label after ambiguous failure)

#### Conditional Sync & Compaction Self-Heal
On read with optional `--since <Token>`:
* **Snapshot (`d=0`)** emitted when:
  * `--since` omitted, `Scope` mismatch, `ProtocolVer` mismatch, or store cache miss.
  * `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) mismatches the server-reconstructed prior rendered slice, or a `d<Fields4>` tag cannot be inverted from `FieldsRegistry` / `known_fields` (triggers Snapshot or `--repair <prefix>` subtree diff).
  * Anchor heuristic exceeded for unattested callers: `hop >= MaxDepth` (default `5`) or cumulative touched-entity fraction `>= 0.30`.
  * Token threshold exceeded: `DeltaTokens >= 0.7 * SnapshotTokens` (estimated deterministically as `ceil(utf8_bytes / 4)`).
* **Unchanged:** Only emitted if `State`, `CAS` (if unchanged), **and rendered View slice** (identical `--fields` and window cut) match; never increments `Hop`:
  * Identical `CAS` $\rightarrow$ `=`
  * Rotated `CAS` (backend bumped version in `volatile`/`noise` fields only) $\rightarrow$ `=:<NewCAS>`
* **Field Widening & Subtree Repair:**
  * When `--fields` widens relative to prior `f<Fields>`, newly requested attributes on surviving entities emit as `~ <key> +/field <val>` (promoted to Snapshot if delta tokens $\ge 0.7 \times$ Snapshot). Narrowed fields are omitted without emitting `-`.
  * `--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header without writing a `(Scope, State)` anchor into `BaselineCache`.
* **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order (`priority(entity)` may read only `key | identity | semantic` attributes—never `volatile` or `noise`):
  * Entities newly entering the window render as `> <key> <attrs>` (never `~`).
  * Entities displaced out of the window render as `< <N>` (never `-`).
  * Off-window mutations (entities remaining strictly outside both previous and current `(AfterKey, CutKey]` windows—including deletions of entities never transmitted to the caller) are suppressed from delta ops; if `State` rotated with zero in-window transitions, emit a header-only delta (`@<NewState>:<NewCAS>[~<ViewSig>]` + boundary line if truncated).
  * Truncated output ends with `... <shown>/<total>[+] ><cut_key>` (appending `+` when `upstreamTruncated = true` indicates the upstream backend query already capped rows before framing).
  * **Minimum-Frame Rule:** If Header + 1 entity exceeds `--budget`, emit Header + that 1 entity prefixed `!big <key> <attrs>` rather than emitting an empty frame.

#### Optimistic Concurrency Control (OCC) & Idempotency
1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `readScope` default hash, `resolveScopeMeta?`, or stored `ScopeMetadata` (aborting with `SCOPE_MISMATCH` if filters exclude `writeScope`, non-default `Scope` cannot be verified, or `<Scope>/` was omitted and `(Scope, State)` is absent from `BaselineCache`/`fetchBaseline?`). When `ViewSig` carries `f<Fields>`/`d<Fields4>`, `a<AfterKey>`, or `c<CutKey>`, required field visibility and window containment of `targetKey` (`(priority(afterKey), afterKey) < (priority(targetKey), targetKey) <= (priority(cutKey), cutKey)`) are checked statelessly via `dyffr-viewsig` (`FIELD_MASKED` / `HIDDEN_TARGET`), `assertVisibility?`, or cached `State`; on cache miss, `driver.fetch({ filters, keys: [targetKey, afterKey?, cutKey?] })` verifies `actualCas == expectedCas` and confirms every declared `afterKey`/`cutKey`/`targetKey` is present and in bounds, failing closed (`CAS_CONFLICT` / `HIDDEN_TARGET`) if any bound key is missing or out of range.
2. **Native CAS Enforcement:** Mutations bind `expectedCas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
3. **Intent WAL (`dyffr-wal` — Optional Polyfill):**
   * Non-idempotent verbs require `--op-id <uuid>`.
   * Pre-write: persist `PENDING` to `intents/` with intent fingerprint `(command, scope, targetKey, canonicalArgs, expectedCas)`.
   * `Committed` + post-fetch OK $\rightarrow$ write `COMMITTED`, return `0` + post-state frame.
   * `CasConflict` / pre-commit rejection $\rightarrow$ write `ABORTED`, return `4` / `1`.
   * Network timeout / post-fetch failure $\rightarrow$ keep `PENDING`, return `6` (`AMBIGUOUS_COMMIT`) with **no token**.
   * Duplicate `--op-id` retry: mismatched intent fingerprint fails with `OP_ID_CONFLICT` (`1`); mismatched embedded `opId`/version or corrupt record fails closed (`6` `AMBIGUOUS_COMMIT`, never purged); otherwise `COMMITTED` returns cached post-state frame, `ABORTED` returns cached failure, and `PENDING` / `EXPIRED_AMBIGUOUS` invokes `driver.reconcile(op_id)` and fails closed (`6`) if unresolved.

#### Predicate Gate (`--until`, `dyffr-gate` — Optional Polyfill)
* Evaluates a **total, fuel-bounded CEL subset** over $\pi_{\text{pred}}(S_t)$ (unbounded loops and backtracking regex forbidden).
* Polls via bounded exponential backoff with jitter (`250ms`–`5s`) up to `--timeout`.
* Concurrency capped at `MaxConcurrentWaiters` (default `8`) per UID/scope via non-blocking `flock`; excess waiters fail fast (`1`, `retryable: true`).
* Composes prior to `Intent` commit: `--until` waits for predicate convergence, then checks `--if-state` CAS immediately before executing the mutation.

#### Outcome Lattice
| Code | Outcome | Primary Channel | Control Channel |
| :--- | :--- | :--- | :--- |
| `0` | `OK` | State Frame (`@` / `=`) or Plan Frame (`?`) | Optional trace / heartbeats |
| `1` | `ERROR` | Empty | Structured JSON error (`code`, `retryable`, `retry_after_ms`, `trace_id`, `hint`) |
| `4` | `CONFLICT` | Divergence Frame (`@...` + diff from expected) on `CAS_CONFLICT`; empty on pre-flight `ViewSig`/`SCOPE_MISMATCH` guard | Structured `CONFLICT` JSON |
| `5` | `GATE_TIMEOUT` | Latest Observed Frame (`@...` or `=`) | Structured `GATE_TIMEOUT` JSON |
| `6` | `AMBIGUOUS_COMMIT` | `?! <op_id>` (No token) | Structured reconcile JSON |

---

## 4. Command Middleware & Wire Grammar

Invocations compose up to four orthogonal parameter axes based on mounted modules:
* **Baseline (`dyffr-codec` + optional `dyffr-merkle`):** `--since <token>` (plus `--have <root>:<count>`, `--repair <prefix>` when `dyffr-merkle` is attached; omit `--since` for cold Snapshot)
* **View (`dyffr-codec` + `dyffr-viewsig`):** `--fields <list>`, `--budget <tokens>`, `--after <key>`, `--format <compact|json|human>`
* **Intent (`dyffr-viewsig` + optional `dyffr-wal`):** `--if-state <token>`, `--plan`, `--allow-racy-cas` (plus `--op-id <uuid>` when `dyffr-wal` is mounted)
* **Gate (optional `dyffr-gate`):** `--until <cel-expr>`, `--timeout <dur>`, `--progress-fd <fd>` (omitted/rejected by event-driven or ACID engines)

### Wire Framing (`compact` default for headless callers)
* **Snapshot Header:** `@<Scope>/<State>:<CAS>[~<ViewSig>]`
* **Repair (`--repair <prefix>`):** Emits a scoped subtree snapshot under `<Scope>/<State>:<CAS>` without writing a full-slice `BaselineCache` anchor (callers must retain `--have` verification across subsequent `--since` reads).
* **Delta Header (`Scope` unchanged):** `@<State>:<CAS>[~<ViewSig>]`
* **Unchanged:** `=` or `=:<NewCAS>`
* **Plan (`--plan`):** `? plan precond=<ok|stale|unverified> cas=<CAS|none>` followed by intended transition lines. Emits **no token**, performs **no cache write**, executes **no mutation**.
* **JSON Mode (`--format json`):** Emits discriminated `{ "token": string | null, "kind": "snapshot|delta|unchanged|plan", "entities"?: [...], "ops"?: [...], "precond"?: "ok|stale|unverified", "boundary"?: { "shown": N, "total": M, "has_more"?: boolean, "after": "..." } }` (`token: null` for `plan`; `entities` for `snapshot`; `ops` for `delta`/`plan`; `boundary.after` equals `cut_key` for next-page `--after` and `has_more` is `true` when `shown < total || upstreamTruncated`).
* **Entity & Boundary Lines:**
  * `+ <key> <canonical_attrs>`
  * `- <key>` | `- <prefix>* (<N>)`
  * `~ <key> /path/field: <old>→<new>` | `+/path <val>` | `-/path`
  * `> <key> <attrs>` | `< <N>` | `... <shown>/<total>[+] ><cut_key>` | `!big <key> <attrs>`

---

## 5. Transport Adapters

* **Zero-Polyfill Transport Boundary (`TransportApp`):** Both `dyffr-cli` (`serveCli`) and `dyffr-mcp` (`serveMcp`) bind strictly to the pure `TransportApp` contract in `dyffr-contracts` (`capabilities: { baseline, merkle, wal, gate }`, returning `{ outcome, exitCode, frame?, renderEntities?, error? }`) with zero imports from `dyffr-codec`, `dyffr-viewsig`, `dyffr-sdk`, `dyffr-store`, `dyffr-wal`, or `dyffr-gate`. Axes unsupported by the mounted engine (`--until`/`--timeout`/`--progress-fd` when `gate: false`; `--op-id` when `wal: false`; `--have`/`--repair` when `merkle: false`) are rejected statically at flag/schema validation. Frame wire formatting (`text` and `json`) originates in `dyffr-codec`; `dyffr-cli` emits `frame.text` / `frame.json` via a single `channel.ts` stdout/stderr writer and renders ANSI TTY tables from `renderEntities`.

### 5.1 CLI Adapter (`dyffr-cli`)
* **Strict Channel Isolation:**
  * `stdout`: State and Plan frames only (owned solely by `channel.ts`). Zero logs, warnings, spinners, or errors.
  * `stderr`: Structured JSON errors, OTel `TRACEPARENT` logs, and `--until` progress heartbeats (or `--progress-fd`).
  * `exit`: Direct mapping of Outcome Lattice (`0`, `1`, `4`, `5`, `6`).
* **TTY Auto-Switch:** `isatty(stdout) == true` defaults to `--format human` rendered from $\pi_{\text{render}}$ (ANSI tables retaining `volatile` and `noise`). Headless pipes force `--format compact` rendered from $\pi_{\text{sync}}$ with zero ANSI.

### 5.2 MCP Adapter (`dyffr-mcp`)
Dual-mode compilation allows the exact same binary to serve MCP over **stdio** or **Streamable HTTP** with zero domain code changes:

| SDK Concept | MCP JSON-RPC 2.0 Mapping |
| :--- | :--- |
| **Command Axes** | Reserved `_sync` input object (`since`, `have`, `repair`, `fields`, `budget`, `after`, `if_state`, `op_id`, `plan`, `allow_racy_cas`, `until`, `timeout`) injected into every MCP `tool.inputSchema`. |
| **State / Plan Frame** | Returned as `compact` wire text inside `CallToolResult.content = [{ type: "text", text: "<frame>" }]` to preserve full LLM context savings. |
| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "GATE_TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |
| **Gate Heartbeats** | Emitted via `notifications/progress` bound to request `_meta.progressToken`. |
| **Diagnostics** | Emitted via `notifications/message` and process `stderr`. |
| **Push Hints (Optional)** | Persistent HTTP/stdio servers may emit `notifications/resources/updated` to trigger client `_sync.since` reads instead of polling. |

* **Stateless MCP Rule:** Even when running as a long-lived MCP daemon, `dyffr-mcp` **never** holds baselines or intent state in process RAM; all state persists in the P3 Dual KV Store so Streamable HTTP replicas and restarted stdio servers remain consistent.
* **Client Proxy Pattern:** An optional `dyffr-mcp` client wrapper may maintain a local entity map to inject `_sync.have` automatically on every call, turning LLM transcript compaction recovery into deterministic cryptographic detection without requiring the model to compute hashes.

---

## 6. Hard Limits & Governance Litmus

1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `ifNoneMatchCas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `ifNoneMatchCas` and `--until`).
2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
4. **Pure Core Isolation:** `dyffr-contracts`, `dyffr-viewsig`, `dyffr-codec`, and `dyffr-merkle` hold zero filesystem, network, timer, or database dependencies. Stateful ACID runtimes embed only pure core modules and never instantiate `dyffr-store`, `dyffr-wal`, or `dyffr-gate`.
5. **Litmus Rule:** Every new capability must decompose cleanly into `(View, Baseline, Intent, Gate)` over the six field classes and emit transitions in the single keyed frame grammar. Reject any feature requiring a new token slot, a third store table, or cross-axis flag coupling.
