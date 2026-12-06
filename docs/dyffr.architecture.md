# `dyffr` Architecture Specification

**Version:** `1.0` (`ProtocolVer = 1`)  
**Scope:** Stateless state-sync SDK (`dyffr-core`, `dyffr-cli`, `dyffr-mcp`) for CLI binaries and MCP servers operated by decoupled, concurrent callers over standard I/O and JSON-RPC.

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
┌────────────────────────────────────────────────────────────────┐
│ Transports:  dyffr-cli (stdio/exit)  │  dyffr-mcp (JSON-RPC)   │
├────────────────────────────────────────────────────────────────┤
│ Middleware:  Command Pipeline (View, Baseline, Intent, Gate)   │
├────────────────────────────────────────────────────────────────┤
│ Kernel (dyffr-core):                                           │
│   1. Entity Schema & R/W-Sets   3. Dual KV Store (states/WAL)  │
│   2. CBOR Codec, Merkle & Diff  4. Sync, OCC & Gate Engine     │
├────────────────────────────────────────────────────────────────┤
│ Host Driver: resolve_authz │ fetch │ mutate │ reconcile        │
└────────────────────────────────────────────────────────────────┘
```

* **`dyffr-core`:** Four irreducible engine primitives plus the `(View, Baseline, Intent, Gate)` execution pipeline.
* **`dyffr-cli`:** CLI flag binder, `isatty` format selector, `stdout`/`stderr` router, and exit code mapper.
* **`dyffr-mcp`:** JSON-RPC 2.0 server adapter (stdio and Streamable HTTP) exposing domain commands as MCP `tools`.

---

## 3. Kernel Primitives (`dyffr-core`)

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
  * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing.
  * $\pi_{\text{pred}}$: Evaluates `--until` predicates (retains `volatile` runtime state).
  * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning.
  * $\pi_{\text{render}}$: Feeds human/JSON output so operators retain `volatile` and `noise` debugging fields.
* **Secret Handling:** `secret` fields are never written in plaintext to disk or `stdout`. They are replaced by `HMAC-SHA256(UserKey, value)` using a persistent 256-bit local key (`$XDG_STATE_HOME/<bin>/secret.key`, `0600`) or KMS-derived key, or hashed by immutable backend `version_id`.
* **Command R/W-Sets:** Every command statically binds `ReadScope`, `WriteScope`, target key selector, and `require_op_id: bool`.
* **Sparse Policy Overlay (Existing Schemas):** Every attribute on an existing domain type, ORM model, or validation schema (TypeScript, Zod, `@standard-schema/spec`, OpenAPI) defaults to `semantic`. Consumers declare only sparse exceptions (`key`, `identity`, `volatile`, `secret`, `noise`, `keyedMaps`, and nested path wildcards like `items.*.reservedAt`). Existing schemas are reused directly for CLI arg parsing and MCP `inputSchema` generation.
* **Zero Heuristic Stripping:** Never auto-classify `volatile` fields by name patterns (e.g., `*At`, `*Time`); time-bearing attributes remain `semantic` unless explicitly overridden.

---

### P2. Canonical Codec, Radix-16 Merkle Trie & Diff Engine

#### Canonical Encoding
* **Serialization:** **Deterministic CBOR (RFC 8949 §4.2)**. Maps sorted lexicographically by byte-encoded UTF-8 NFC keys; `-0.0` normalized to `0`; `NaN`/`Inf` rejected; strict distinction between signed/unsigned integers and IEEE-754 floats.
* **Hash Function:** **BLAKE3-128** (128-bit / 16 bytes stored on disk). On the wire, `Scope` and `State` render as **8-char URL-safe Base64url prefixes** (48-bit per-scope identity, ~7 BPE tokens per full header).

#### Merkle Topology & Wire Token
Entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`).

```text
Snapshot Token:  <Scope>/<State>:<CAS>[~<ViewSig>]
Delta Token:     <State>:<CAS>[~<ViewSig>]
```

* **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity)`.
  * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
* **`State`:** `BLAKE3(ProtocolVer, MerkleRoot)`.
* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, and `~` in opaque `CAS` strings are percent-encoded so header splitting is unambiguous.
* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) and is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
* **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.

#### Transition Diff Engine
* Computes keyed structural transitions via **RFC 6901 JSON-Pointer** sub-paths relative to $K$:
  * Modified scalar/atomic value: `~ <key> /a/b: <old>→<new>`
  * Nested map / keyed-collection insert or delete: `~ <key> +/a/c <val>` and `~ <key> -/a/d`
* Unkeyed semantic lists serialize canonically and diff atomically. Keyed sub-collections address elements by sub-key (`/rules/<rule_id>/port`).
* **Bulk Collapse:** Tombstones matching prefix `<prefix>*` collapse to `- <prefix>* (<N>)` when $N \ge 16$ **and** zero surviving entities in the current target state share `<prefix>*`.

---

### P3. Dual-Table Content-Addressed Store
Abstract `Store` trait shipping with **Local Filesystem** (`$XDG_CACHE_HOME/<bin>/dyffr/`) and **Distributed** (Redis / S3) adapters so containerized agent fleets share state while keeping processes stateless.

```text
dyffr/
  ├── states/<ProtocolVer>/<Scope>/<State>.bin
  └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
```

* **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
* **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
* **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
* **Wire Prefix Resolution:** Reads resolve 8-char Base64url wire tokens to matching 128-bit `<Scope>` / `<State>` `.bin` entries; ambiguous prefix collisions degrade safely to Snapshot.
* **Eviction:** Explicit `mtime` update on read paired with `flock` / open-before-unlink TTL and cap sweep (no reliance on `atime`).
* **Intent Lease Expiry:** `PENDING` intent records expire after `LeaseTTL` (default `30s`) into `EXPIRED_AMBIGUOUS`, requiring explicit backend reconciliation (`reconcile(op_id)`) or cold read before reuse.

---

### P4. Sync, OCC, Idempotency & Gate Engine

#### Host Driver Trait (`DyffrDriver`)
Tool authors implement four methods:
1. `resolve_authz() -> Result<AuthzIdentity>`
2. `fetch(scope_filters, keys) -> Result<RawSnapshot>` (returns raw entities + native `CAS`)
3. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
4. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)

#### Conditional Sync & Compaction Self-Heal
On read with optional `--since <Token>`:
* **Snapshot (`d=0`)** emitted when:
  * `--since` omitted, `Scope` mismatch, `ProtocolVer` mismatch, or store cache miss.
  * `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) mismatches the server-reconstructed prior rendered slice (triggers Snapshot or `--repair <prefix>` subtree diff).
  * Anchor heuristic exceeded for unattested callers: `hop >= MaxDepth` (default `5`) or cumulative touched-entity fraction `>= 0.30`.
  * Token threshold exceeded: `DeltaTokens >= 0.7 * SnapshotTokens` (estimated deterministically as `ceil(utf8_bytes / 4)`).
* **Unchanged:** Only emitted if `State`, `CAS` (if unchanged), **and rendered View slice** (identical `--fields` and window cut) match; never increments `Hop`:
  * Identical `CAS` $\rightarrow$ `=`
  * Rotated `CAS` (backend bumped version in `volatile`/`noise` fields only) $\rightarrow$ `=:<NewCAS>`
* **Field Widening & Subtree Repair:**
  * When `--fields` widens relative to prior `f<Fields4>`, newly requested attributes on surviving entities emit as `~ <key> +/field <val>` (promoted to Snapshot if delta tokens $\ge 0.7 \times$ Snapshot). Narrowed fields are omitted without emitting `-`.
  * `--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header.
* **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order:
  * Entities newly entering the window render as `> <key> <attrs>` (never `~`).
  * Entities displaced out of the window render as `< <N>` (never `-`).
  * Truncated output ends with `... <shown>/<total> ><cut_key>`.
  * **Minimum-Frame Rule:** If Header + 1 entity exceeds `--budget`, emit Header + that 1 entity prefixed `!big <key> <attrs>` rather than emitting an empty frame.

#### Optimistic Concurrency Control (OCC) & Idempotency
1. **Scope/Visibility Check:** `--if-state` aborts with `CONFLICT` if the token's `Scope` excludes the command's `WriteScope`, if `ViewSig` truncated target key(s) out of the caller's transcript, or if `ViewSig` has a cut key and cached `State` is unavailable to prove target visibility.
2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
3. **Intent WAL:**
   * Non-idempotent verbs require `--op-id <uuid>`.
   * Pre-write: persist `PENDING` to `intents/`.
   * `Committed` + post-fetch OK $\rightarrow$ write `COMMITTED`, return `0` + post-state frame.
   * `CasConflict` / pre-commit rejection $\rightarrow$ write `ABORTED`, return `4` / `1`.
   * Network timeout / post-fetch failure $\rightarrow$ keep `PENDING`, return `6` (`AMBIGUOUS_COMMIT`) with **no token**.
   * Duplicate `--op-id` retry: `COMMITTED` returns cached post-state frame; `ABORTED` returns cached failure; `PENDING` / `EXPIRED_AMBIGUOUS` invokes `driver.reconcile(op_id)` and fails closed (`6`) if unresolved.

#### Predicate Gate (`--until`)
* Evaluates a **total, fuel-bounded CEL subset** over $\pi_{\text{pred}}(S_t)$ (unbounded loops and backtracking regex forbidden).
* Polls via bounded exponential backoff with jitter (`250ms`–`5s`) up to `--timeout`.
* Concurrency capped at `MaxConcurrentWaiters` (default `8`) per UID/scope via non-blocking `flock`; excess waiters fail fast (`1`, `retryable: true`).
* Composes prior to `Intent` commit: `--until` waits for predicate convergence, then checks `--if-state` CAS immediately before executing the mutation.

#### Outcome Lattice
| Code | Outcome | Primary Channel | Control Channel |
| :--- | :--- | :--- | :--- |
| `0` | `OK` | State Frame (`@` / `=`) or Plan Frame (`?`) | Optional trace / heartbeats |
| `1` | `ERROR` | Empty | Structured JSON error (`code`, `retryable`, `retry_after_ms`, `trace_id`, `hint`) |
| `4` | `CONFLICT` | Divergence Frame (`@...` + diff from expected) | Structured `CONFLICT` JSON |
| `5` | `GATE_TIMEOUT` | Latest Observed Frame (`@...` or `=`) | Structured `GATE_TIMEOUT` JSON |
| `6` | `AMBIGUOUS_COMMIT` | `?! <op_id>` (No token) | Structured reconcile JSON |

---

## 4. Command Middleware & Wire Grammar

Every invocation reduces to four orthogonal parameter axes:
* **Baseline:** `--since <token>`, `--have <root>:<count>`, `--repair <prefix>` (omit `--since` for cold Snapshot)
* **View:** `--fields <list>`, `--budget <tokens>`, `--after <key>`, `--format <compact|json|human>`
* **Intent:** `--op-id <uuid>`, `--if-state <token>`, `--plan`, `--allow-racy-cas`
* **Gate:** `--until <cel-expr>`, `--timeout <dur>`

### Wire Framing (`compact` default for headless callers)
* **Snapshot Header:** `@<Scope>/<State>:<CAS>[~<ViewSig>]`
* **Delta Header (`Scope` unchanged):** `@<State>:<CAS>[~<ViewSig>]`
* **Unchanged:** `=` or `=:<NewCAS>`
* **Plan (`--plan`):** `? plan precond=<ok|stale|unverified> cas=<CAS|none>` followed by intended transition lines. Emits **no token**, performs **no cache write**, executes **no mutation**.
* **JSON Mode (`--format json`):** Wraps the equivalent payload in `{ "token": "...", "kind": "snapshot|delta|unchanged|plan", "entities": [...], "boundary": { "shown": N, "total": M, "after": "..." } }`.
* **Entity & Boundary Lines:**
  * `+ <key> <canonical_attrs>`
  * `- <key>` | `- <prefix>* (<N>)`
  * `~ <key> /path/field: <old>→<new>` | `+/path <val>` | `-/path`
  * `> <key> <attrs>` | `< <N>` | `... <shown>/<total> ><cut_key>` | `!big <key> <attrs>`
  * `=<N>`

---

## 5. Transport Adapters

### 5.1 CLI Adapter (`dyffr-cli`)
* **Strict Channel Isolation:**
  * `stdout`: State and Plan frames only. Zero logs, warnings, spinners, or errors.
  * `stderr`: Structured JSON errors, OTel `TRACEPARENT` logs, and `--until` progress heartbeats (or `--progress-fd`).
  * `exit`: Direct mapping of Outcome Lattice (`0`, `1`, `4`, `5`, `6`).
* **TTY Auto-Switch:** `isatty(stdout) == true` defaults to `--format human` rendered from $\pi_{\text{render}}$ (ANSI tables retaining `volatile` and `noise`). Headless pipes force `--format compact` rendered from $\pi_{\text{sync}}$ with zero ANSI.

### 5.2 MCP Adapter (`dyffr-mcp`)
Dual-mode compilation allows the exact same binary to serve MCP over **stdio** or **Streamable HTTP** with zero domain code changes:

| SDK Concept | MCP JSON-RPC 2.0 Mapping |
| :--- | :--- |
| **Command Axes** | Reserved `_sync` input object (`since`, `have`, `repair`, `fields`, `budget`, `after`, `if_state`, `op_id`, `plan`, `allow_racy_cas`, `until`, `timeout`) injected into every MCP `tool.inputSchema`. |
| **State / Plan Frame** | Returned as `compact` wire text inside `CallToolResult.content = [{ type: "text", text: "<frame>" }]` to preserve full LLM context savings. |
| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |
| **Gate Heartbeats** | Emitted via `notifications/progress` bound to request `_meta.progressToken`. |
| **Diagnostics** | Emitted via `notifications/message` and process `stderr`. |
| **Push Hints (Optional)** | Persistent HTTP/stdio servers may emit `notifications/resources/updated` to trigger client `_sync.since` reads instead of polling. |

* **Stateless MCP Rule:** Even when running as a long-lived MCP daemon, `dyffr-mcp` **never** holds baselines or intent state in process RAM; all state persists in the P3 Dual KV Store so Streamable HTTP replicas and restarted stdio servers remain consistent.
* **Client Proxy Pattern:** An optional `dyffr-mcp` client wrapper may maintain a local entity map to inject `_sync.have` automatically on every call, turning LLM transcript compaction recovery into deterministic cryptographic detection without requiring the model to compute hashes.

---

## 6. Hard Limits & Governance Litmus

1. **Token Economy vs Compute:** Read paths still fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except where `--until` replaces multi-turn agent polling).
2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
4. **Litmus Rule:** Every new capability must decompose cleanly into `(View, Baseline, Intent, Gate)` over the six field classes and emit transitions in the single keyed frame grammar. Reject any feature requiring a new token slot, a third store table, or cross-axis flag coupling.
