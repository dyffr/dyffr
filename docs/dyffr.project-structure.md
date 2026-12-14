# `dyffr` Project Structure (Bun-First)

**Toolchain:** Bun `>=1.4.0-canary` Rust runtime (workspaces, native test runner, `Bun.serve`, `Bun.s3`, `Bun.redis`, `bun:ffi`, `bun build --compile` single-binary CLI emitter).  
**Publish Targets:** `@dyffr/*` on npm + single-file native executables for CLI consumers.

---

## 1. Monorepo Tree

```text
dyffr/
├── package.json                      # Bun workspaces + root scripts
├── .gitignore                        # Ignores node_modules, dist, coverage, qa/artifacts, qa/qa-map/claimed
├── .gitattributes                    # Enforces LF line endings
├── bunfig.toml                       # Test runner, coverage threshold, preload
├── knip.json                         # Dead export/file/dependency gate
├── .jscpd.json                       # Cross-file duplication gate
├── tsconfig.base.json                # Strict TS (`bundler` resolution, isolatedDeclarations)
├── biome.json                        # Sub-100ms lint & format
├── .githooks/pre-commit              # Local lint + typecheck gate
├── .github/
│   ├── CODEOWNERS                    # Governance owners for config/gate/docs
│   ├── actions/setup-bun/action.yml  # Composite Bun canary + cache action
│   └── workflows/ci.yml              # Canary CI gate, 90% coverage, cross-OS compile
├── scripts/
│   ├── build-packages.ts             # Isolated .d.ts + ESM dist emitter per workspace
│   ├── shared.ts                     # Shared TS config loader
│   ├── gate.ts                       # Gate CLI entrypoint
│   ├── gate/*.ts                     # Comment, type, boundary, quality, scaffold, test AST checks
│   ├── test-invariants.ts            # Property & deepFreeze test helpers
│   └── test-preload.ts               # UTC + cwd/env/tmp leak detector
├── docs/
│   ├── dyffr.architecture.md         # Canonical v1 protocol & kernel spec
│   ├── dyffr-qa.architecture.md      # Blackbox QA harness spec (runner cwd = qa/)
│   └── dyffr.project-structure.md    # Monorepo layout & DAG spec
├── spec/                             # Language-neutral protocol IR & conformance suite (polyglot SDK contract)
│   └── v1/
│       ├── policy.schema.json        # EntityPolicyIr JSON Schema
│       └── vectors/                  # Golden CBOR, .bin, ViewSig, Merkle, diff, CEL, Redis/S3 fixtures
├── core/                             # Shared Rust pure-core workspace (dyffr-core + dyffr-ffi C-ABI/WASM for Python/Rust/Go)
├── qa/                               # Autonomous blackbox QA harness workdir (agents run in /tmp/qa-sessions/*/agents/0N/work/)
│   ├── artifacts/                    # Quarantined failed-<sid>/ repro packets
│   ├── bin/                          # shim.ts wrapper, world-seed.ts, audit.ts
│   ├── templates/                    # Agent AGENTS.md contract
│   └── runner.ts                     # Ephemeral world/, board/ coordinator, MCP daemon supervisor & N-agent spawner
│
├── packages/
│   ├── contracts/                    # @dyffr/contracts — Zero-dep canonical contracts, IRs, constants, errors
│   │   ├── package.json
│   │   └── src/
│   │       ├── index.ts              # Public contract exports
│   │       ├── common.types.ts       # ProtocolVersion, JsonValue/JsonObject, EntityRecord, EntitySnapshot, CryptoProvider
│   │       ├── errors.types.ts       # UnimplementedError, DyffrDomainError, ViewSigError
│   │       ├── schema.types.ts       # FieldClass, EntityPolicyConfig/Ir, JsonSchemaObject, StandardSchemaLike
│   │       ├── frame.types.ts        # DiffOp, FrameKind, FramePayload, ViewSig, ParsedToken, ScopeMetadata, BaselineCache
│   │       ├── store.types.ts        # BaselineStore, IntentStore, StoreBundle, StoreError, DYFR/DYFI magic
│   │       └── transport.types.ts    # TransportApp, TransportCapabilities, AxisFlags, ExitCode, OUTCOME_TO_EXIT_CODE
│   │
│   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # createCodec() (hashState/tryFrameUnchanged/frame/framePlan/slice), computeScope(), MemoryBaselineRing
│   │   │   ├── errors.types.ts       # CodecError, CodecErrorCode
│   │   │   ├── cache/
│   │   │   │   └── ring.{types,core,wire}.ts         # MemoryBaselineRing implementation
│   │   │   ├── schema/
│   │   │   │   ├── policy.{core,wire}.ts             # Sparse FieldClass overlay, wildcards, keyedMaps
│   │   │   │   ├── standard.{core,wire}.ts           # JSON Schema Draft 2020-12 + @standard-schema/spec adapter
│   │   │   │   └── projections.{core,wire}.ts        # π_sync, π_pred, π_cas, π_render extractors
│   │   │   ├── codec/
│   │   │   │   ├── cbor.{core,wire}.ts               # Deterministic CBOR (RFC 8949 §4.2)
│   │   │   │   ├── hash.{core,wire}.ts               # BLAKE3-128 + 8-char Base64url prefix + Scope/State (sorted CBOR)
│   │   │   │   └── diff.{core,wire}.ts               # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
│   │   │   └── frame/
│   │   │       ├── framer.{types,core,wire}.ts       # View slicer (priority/key, --budget, sigils >,<,...,!big)
│   │   │       └── json.{core,wire}.ts               # Discriminated FrameResult.json envelope
│   │   └── tests/
│   │       ├── codec.test.ts         # CBOR (-0.0, NaN, NFC), % escape, pure 0-I/O boundary check
│   │       └── sync.test.ts          # Truncation reveal/hide, field widening, 0.7 cap, drift re-anchor
│   │
│   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O token/ViewSig codec & OCC visibility guard
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible(), matchesDigestPrefix()
│   │   │   ├── token.{types,core,wire}.ts            # Full + bare Delta parser; POSIX-safe f/d/a/c/h tags; % escape; prefix resolution
│   │   │   └── occ.{types,core,wire}.ts              # ScopeMetadata check + (AfterKey, CutKey] window visibility
│   │   └── tests/
│   │       └── viewsig.test.ts       # Bare Delta resolution, --after bounds, shell-safe round-trip
│   │
│   ├── merkle/                       # @dyffr/merkle — Optional pure Radix-16 trie + --have/--repair
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public re-exports
│   │   │   └── merkle.{types,core,wire}.ts           # Trie builder, --have slice root attestation, --repair prefix slicer
│   │   └── tests/
│   │       └── merkle.test.ts        # Compaction self-heal & unknown d<Fields4> Snapshot fallback
│   │
│   ├── store/                        # @dyffr/store — Optional BaselineStore polyfill + default CryptoProvider
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public store exports
│   │   │   ├── store.types.ts        # FS / memory / flock store implementation option types
│   │   │   ├── store.wire.ts         # Store facade wiring
│   │   │   ├── bin.core.ts           # .bin ("DYFR" v1) codec + verify-on-read
│   │   │   ├── intent.core.ts        # .bin ("DYFI" v1) intent record codec
│   │   │   ├── fs.core.ts            # Local FS (0700/0600, O_EXCL+rename, verify-on-read)
│   │   │   ├── secrets.core.ts       # Local 0600 $XDG_STATE_HOME CryptoProvider + formatSecretHmac
│   │   │   ├── lock.core.ts          # POSIX flock via bun:ffi (OS-branched libc suffix)
│   │   │   └── memory.{core,wire}.ts # Ephemeral store for deterministic unit tests
│   │   └── tests/
│   │       └── store.test.ts         # O_EXCL atomicity, verify-on-read purge, flock eviction
│   │
│   ├── wal/                          # @dyffr/wal — Optional Intent WAL polyfill (--op-id)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public WAL exports
│   │   │   └── wal.{types,core,wire}.ts              # PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS + LeaseTTL
│   │   └── tests/
│   │       └── occ-wal.test.ts       # Multi-process race tests, exit 4 & exit 6 LeaseTTL recovery
│   │
│   ├── gate/                         # @dyffr/gate — Optional CEL --until poller
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public gate exports
│   │   │   ├── gate.{types,wire}.ts  # GateError, GateConfig, CEL AST, wait contracts
│   │   │   ├── cel.core.ts           # Bounded CEL subset parser & evaluator
│   │   │   └── waiter.core.ts        # Jitter backoff & waiter slot loop
│   │   └── tests/
│   │       └── gate.test.ts          # CEL fuel exhaustion, timeout, flock MaxConcurrentWaiters
│   │
│   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
│   │   │   ├── sdk.types.ts          # DriverReadHooks, AppBuilderConfig, query/mutate handler defs
│   │   │   ├── app.{core,wire}.ts    # Fluent dyffr.app() / dyffr.bind() builder
│   │   │   ├── pipeline.{core,wire}.ts               # Capability-gated (View, Baseline, Intent, Gate) runner
│   │   │   └── store.{core,wire}.ts  # Lazy Store.auto / fs / memory factory
│   │   └── tests/
│   │       └── sdk.test.ts           # Full facade integration + ifNoneMatchCas fast path
│   │
│   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter (zero polyfill deps)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # serveCli(app) entrypoint
│   │   │   ├── cli.{types,core,wire}.ts              # serveCli entrypoint & options
│   │   │   ├── flags.core.ts         # Capability-gated 4-axis flag parser + Standard Schema arg binder
│   │   │   ├── render.core.ts        # isatty(stdout) ANSI table renderer from TransportResult.renderEntities
│   │   │   └── channel.core.ts       # Single stdout/stderr/exit (0,1,4,5,6) writer, --progress-fd, OTel TRACEPARENT
│   │   └── tests/
│   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
│   │
│   ├── mcp/                          # @dyffr/mcp — JSON-RPC 2.0 MCP Transport Adapter (zero polyfill deps)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # serveMcp(app) router (stdio vs Streamable HTTP)
│   │   │   ├── mcp.{types,core,wire}.ts              # serveMcp router & MCP types
│   │   │   ├── schema.core.ts        # Injects _sync into Zod/StandardSchema tool inputSchema
│   │   │   ├── stdio.core.ts         # Line-delimited JSON-RPC over Bun.stdin/stdout
│   │   │   ├── http.core.ts          # Stateless Streamable HTTP via Bun.serve()
│   │   │   ├── mapper.core.ts        # Outcome lattice -> isError/_meta.outcome (GATE_TIMEOUT) + progress
│   │   │   └── client-proxy.core.ts  # Optional MCP proxy maintaining local map for _sync.have
│   │   └── tests/
│   │       └── mcp.e2e.test.ts       # JSON-RPC tools/call, notifications/progress, stateless failover
│   │
│   ├── store-redis/                  # @dyffr/store-redis — Fleet cache via native Bun.redis
│   │   ├── package.json
│   │   └── src/
│   │       ├── index.ts              # Public exports
│   │       └── redis.{types,core,wire}.ts            # Distributed BaselineStore & IntentStore adapter via Bun.redis
│   │
│   └── store-s3/                     # @dyffr/store-s3 — Shared object store via native Bun.s3
│       ├── package.json
│       └── src/
│           ├── index.ts              # Public exports
│           └── s3.{types,core,wire}.ts               # Distributed BaselineStore adapter via Bun.s3
│
└── examples/
    ├── shop/                         # Stateless external API binary (@dyffr/sdk + cli/mcp)
    │   ├── package.json
    │   └── src/
    │       ├── index.ts              # Dual-mode CLI / MCP entrypoint
    │       ├── shop.wire.ts          # Schema overlay, Zod args, app wiring
    │       └── store-api.{types,core}.ts             # Simulated backend with ETag CAS, ifNoneMatchCas, op_id index & QA fault hook
    └── stateful-sqlite/              # Zero-polyfill stateful engine (@dyffr/codec + @dyffr/viewsig)
        ├── package.json
        └── src/
            ├── index.ts              # Dual-mode CLI / MCP entrypoint
            └── sqlite.{types,core,wire}.ts           # Native bun:sqlite epoch snapshots + ViewSig OCC
```

---

## 2. Dependency DAG

Strict acyclic graph. `@dyffr/contracts` is the single zero-dependency root. `@dyffr/viewsig` owns token/ViewSig/OCC with zero dependency on `@dyffr/codec`. Transports (`@dyffr/cli`, `@dyffr/mcp`) and `@dyffr/wal` bind strictly to `@dyffr/contracts` with zero transitive dependency on `@dyffr/codec`, `@dyffr/viewsig`, or polyfills; stateful ACID engines embed only pure core + transports.

```text
                        ┌─────────────────────┐
                        │   @dyffr/contracts  │
                        └─▲───────▲─────────▲─┘
                          │       │         │
        ┌─────────────────┤       │         ├─────────────────┐
        │                 │       │         │                 │
┌───────┴───────┐   ┌─────┴───────┴─┐   ┌───┴──────────┐  ┌───┴──────┐
│ @dyffr/cli,   │   │ @dyffr/viewsig│   │ @dyffr/wal   │  │          │
│ @dyffr/mcp    │   └───▲───────▲───┘   └───▲──────────┘  │          │
└───────▲───────┘       │       │           │             │          │
        │         ┌─────┴───────┴─┐         │             │          │
        │         │ @dyffr/codec  │         │             │          │
        │         └───▲───────▲───┘         │             │          │
        │             │       │             │             │          │
        │     ┌───────┴──┐  ┌─┴─────────────┴─┐   ┌───────┴────────┐ │
        │     │@dyffr/   │  │  @dyffr/store   ├──▶│@dyffr/store-   │ │
        │     │merkle    │  └──▲───────────▲──┘   │redis, s3       │ │
        │     └───────▲──┘     │           │      └────────────────┘ │
        │             │     ┌──┴───────────┴──┐                      │
        │             │     │  @dyffr/gate    │                      │
        │             │     └────────▲────────┘                      │
        │             └──────┬───────┴─────────┬─────────────────────┘
        │                    │  @dyffr/sdk     │
        │                    └───────▲─────────┘
        ├────────────────────────────┼───────────────────────────────┐
┌───────┴─────────────┐      ┌───────┴───────┐
│examples/            │      │examples/shop  │
│stateful-sqlite      │      └───────────────┘
└─────────────────────┘
```

---

## 3. Root Configuration

Root toolchain settings live solely in `package.json`, `tsconfig.base.json`, `bunfig.toml`, `biome.json`, `knip.json`, and `.jscpd.json`.

> **Isolated Declarations Constraint:** With `"isolatedDeclarations": true`, all exported functions, constants, and fluent builder signatures (`dyffr.app()`, `dyffr.bind()`, `createCodec()`, `serveCli()`, `serveMcp()`) must declare explicit TypeScript return types across package boundaries.

### Package Export Convention (`packages/*/package.json`)
Zero-build development inside Bun via conditional exports (`"bun"` resolves straight to TypeScript source; `"default"` resolves compiled JS + `.d.ts` for external Node consumers on pure-core and CLI packages `@dyffr/{contracts,viewsig,codec,merkle,cli}`, while Bun-native packages `@dyffr/{store,store-redis,store-s3,wal,gate,mcp,sdk}` require the Bun runtime):

```json
{
  "name": "@dyffr/codec",
  "version": "1.0.0",
  "type": "module",
  "sideEffects": false,
  "files": ["dist"],
  "exports": {
    ".": {
      "bun": "./src/index.ts",
      "types": "./dist/index.d.ts",
      "default": "./dist/index.js"
    }
  }
}
```

---

## 4. Bun-First Runtime & Native Bindings

| Concern | Implementation Choice | Reason |
| :--- | :--- | :--- |
| **Hashing (`BLAKE3-128`)** | Pure-TS `@noble/hashes/blake3` default + optional injected `Blake3Hasher` hook (`@dyffr/codec`) | Zero native N-API sidecars inside `bun build --compile`; strict 0-I/O portability in `@dyffr/codec`. |
| **HMAC Secrets** | Injected `CryptoProvider` (`@dyffr/codec`); native `Bun.CryptoHasher("sha256", key)` in `@dyffr/store` | Zero FS dependency in pure core; zero external crypto deps in host polyfills. |
| **Atomic Writes** | `@dyffr/store`, `@dyffr/wal`: `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity; stateful engines omit `@dyffr/store` and `@dyffr/wal`. |
| **File Locking (`flock`)** | `@dyffr/store` / `@dyffr/gate` only: `bun:ffi` binding to `libc` `flock(2)` (`libc.so.6` / `libSystem.B.dylib`) | Enables non-blocking `MaxConcurrentWaiters` slots and lock-safe LRU sweeps without infecting pure core. |
| **Distributed Stores** | `@dyffr/store-redis` (`Bun.redis`) and `@dyffr/store-s3` (`Bun.s3`) | Zero AWS-SDK / `ioredis` bloat; fast compiled binary size. |
| **MCP HTTP Transport** | Native `Bun.serve()` inside `@dyffr/mcp` | Built-in streaming SSE / Streamable HTTP responses without Express/Hono overhead. |
| **Binary Distribution** | `bun build --compile` | Emits single self-contained binaries (`shop` with polyfills; `stateful-sqlite` without `store`/`wal`/`gate`). |

---

## 5. Verification Strategy (`bun test`)

1. **Pure Core & Property Tests (`codec.test.ts`, `viewsig.test.ts`, `merkle.test.ts`):** Verify deterministic CBOR across random key orders, `-0.0` normalization, NFC/NFD folding, `%` escaping, POSIX-safe `ViewSig` (`f/d/a/c/h`) round-trips, bare Delta resolution, `--after` visibility bounds, unknown `d<Fields4>` Snapshot fallback, and static import checks proving `@dyffr/codec`, `@dyffr/viewsig`, and `@dyffr/merkle` contain zero `node:*`, `Bun.*`, `fetch`, `bun:ffi`, or timer imports.
2. **Parallel Concurrency Stress (`store.test.ts`, `occ-wal.test.ts`, `gate.test.ts`):** Spawn 16 concurrent `Bun.spawn` processes racing against one local FS store to prove `O_EXCL` integrity, `Exit 4` CAS rejections, `Exit 6` crash injection + `LeaseTTL` expiration, `--op-id` deduplication, CEL fuel caps, and `MaxConcurrentWaiters` limits.
3. **PTY vs Pipe & Stateful Embedding (`cli.e2e.test.ts`, `examples/stateful-sqlite`):** Spawn compiled `./dist/shop` under real PTY (`isatty == true` $\to$ ANSI table) and raw pipe (`isatty == false` $\to$ compact wire frames), plus prove `examples/stateful-sqlite` operates with zero `.bin` files or poller loops.
4. **Stateless MCP Failover (`mcp.e2e.test.ts`):** Spin up two independent `serveMcp` HTTP instances backed by one shared `Store`; execute Read on Instance A, Mutate on Instance B, verify `CONFLICT` / `GATE_TIMEOUT` (`_meta.outcome`) + `notifications/progress` delivery on Instance A.
