# `dyffr` Project Structure (Bun-First)

**Toolchain:** Bun `>=1.4.0-canary` Rust runtime (workspaces, native test runner, `Bun.serve`, `Bun.s3`, `Bun.redis`, `bun:ffi`, `bun build --compile` single-binary CLI emitter).  
**Publish Targets:** `@dyffr/*` on npm + single-file native executables for CLI consumers.

---

## 1. Monorepo Tree

```text
dyffr/
├── package.json                      # Bun workspaces + root scripts
├── .gitignore                        # Ignores node_modules, dist, coverage
├── .gitattributes                    # Enforces LF line endings
├── bunfig.toml                       # Test runner, preload, lockfile config
├── tsconfig.base.json                # Strict TS (`bundler` resolution, noUncheckedIndexedAccess)
├── biome.json                        # Sub-100ms lint & format
├── .githooks/pre-commit              # Local lint + typecheck gate
├── .github/workflows/ci.yml          # Canary CI gate, 90% test coverage, cross-OS compile
├── scripts/
│   ├── build-packages.ts             # Isolated .d.ts + ESM dist emitter per workspace
│   └── gate.ts                       # Zero-comment, zero-any/unknown, canary & DAG AST gate
├── docs/
│   ├── dyffr.architecture.md         # Canonical v1 protocol & kernel spec
│   ├── dyffr.project-structure.md    # Monorepo layout & DAG spec
│   └── dyffr.demo.md                 # E2E shop CLI + MCP reference walkthrough
│
├── packages/
│   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # createCodec(), computeScope(), frame(), structural TokenData/ViewSigData DTOs
│   │   │   ├── schema/
│   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
│   │   │   │   ├── standard.ts       # @standard-schema/spec & Zod adapter + JSON Schema gen
│   │   │   │   ├── projections.ts    # π_sync, π_pred, π_cas, π_render extractors
│   │   │   │   └── crypto.ts         # CryptoProvider interface (HMAC/version_id injection)
│   │   │   ├── codec/
│   │   │   │   ├── cbor.ts           # Deterministic CBOR (RFC 8949 §4.2)
│   │   │   │   ├── hash.ts           # BLAKE3-128 + 8-char Base64url prefix + Scope/State (sorted CBOR) + % escape
│   │   │   │   └── diff.ts           # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
│   │   │   └── frame/
│   │   │       ├── framer.ts         # View slicer (priority/key, --budget, sigils >,<,...,!big)
│   │   │       └── json.ts           # Discriminated FrameResult.json envelope
│   │   └── tests/
│   │       ├── codec.test.ts         # CBOR (-0.0, NaN, NFC), % escape, pure 0-I/O boundary check
│   │       └── sync.test.ts          # Truncation reveal/hide, field widening, 0.7 cap, drift re-anchor
│   │
│   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O ViewSig & OCC visibility guard
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible()
│   │   │   ├── token.ts              # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
│   │   │   ├── occ.ts                # ScopeMetadata check + (AfterKey, CutKey] window visibility
│   │   │   └── transport.ts          # Pure TransportApp & TransportOutcome contracts + capability flags
│   │   └── tests/
│   │       └── viewsig.test.ts       # Bare Delta resolution, --after bounds, shell-safe round-trip
│   │
│   ├── merkle/                       # @dyffr/merkle — Optional pure Radix-16 trie + --have/--repair
│   │   ├── package.json
│   │   ├── src/
│   │   │   └── index.ts              # Trie builder, known_fields slice check, --repair slicer
│   │   └── tests/
│   │       └── merkle.test.ts        # Compaction self-heal & unknown d<Fields4> Snapshot fallback
│   │
│   ├── store/                        # @dyffr/store — Optional BaselineStore polyfill + default CryptoProvider
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Store interface, .bin ("DYFR" v1), scope.json (known_fields)
│   │   │   ├── fs.ts                 # Local FS (0700/0600, O_EXCL+rename, verify-on-read)
│   │   │   ├── secrets.ts            # Local 0600 $XDG_STATE_HOME CryptoProvider fallback
│   │   │   ├── lock.ts               # POSIX flock via bun:ffi (OS-branched libc suffix)
│   │   │   └── memory.ts             # Ephemeral store for deterministic unit tests
│   │   └── tests/
│   │       └── store.test.ts         # O_EXCL atomicity, verify-on-read purge, flock eviction
│   │
│   ├── wal/                          # @dyffr/wal — Optional Intent WAL polyfill (--op-id)
│   │   ├── package.json
│   │   ├── src/
│   │   │   └── index.ts              # PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS + LeaseTTL
│   │   └── tests/
│   │       └── occ-wal.test.ts       # Multi-process race tests, exit 4 & exit 6 LeaseTTL recovery
│   │
│   ├── gate/                         # @dyffr/gate — Optional CEL --until poller & --allow-racy-cas
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Bounded CEL evaluator, jitter backoff, waiter slots
│   │   │   └── racy-cas.ts           # Pre-flight π_cas verification fallback
│   │   └── tests/
│   │       └── gate.test.ts          # CEL fuel exhaustion, timeout, flock MaxConcurrentWaiters
│   │
│   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
│   │   │   ├── driver.ts             # DyffrDriver (core + optional fetch_baseline/assert_visibility/mutate)
│   │   │   └── pipeline.ts           # Capability-gated (View, Baseline, Intent, Gate) runner
│   │   └── tests/
│   │       └── sdk.test.ts           # Full facade integration + if_none_match_cas fast path
│   │
│   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter (zero polyfill deps)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # serveCli(app) entrypoint
│   │   │   ├── flags.ts              # Capability-gated 4-axis flag parser + Standard Schema arg binder
│   │   │   ├── render-compact.ts     # Wire text frame emitter (@, =, +, -, ~, >, <, ..., !big)
│   │   │   ├── render-human.ts       # isatty(stdout) ANSI table renderer from TransportResult.renderEntities
│   │   │   ├── render-json.ts        # --format json discriminated envelope
│   │   │   └── channel.ts            # stdout/stderr/exit (0,1,4,5,6) + OTel TRACEPARENT
│   │   └── tests/
│   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
│   │
│   ├── mcp/                          # @dyffr/mcp — JSON-RPC 2.0 MCP Transport Adapter (zero polyfill deps)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # serveMcp(app) router (stdio vs Streamable HTTP)
│   │   │   ├── schema.ts             # Injects _sync into Zod/StandardSchema tool inputSchema
│   │   │   ├── stdio.ts              # Line-delimited JSON-RPC over Bun.stdin/stdout
│   │   │   ├── http.ts               # Stateless Streamable HTTP via Bun.serve()
│   │   │   ├── mapper.ts             # Outcome lattice -> isError/_meta.outcome (GATE_TIMEOUT) + progress
│   │   │   └── client-proxy.ts       # Optional MCP proxy maintaining local map for _sync.have
│   │   └── tests/
│   │       └── mcp.e2e.test.ts       # JSON-RPC tools/call, notifications/progress, stateless failover
│   │
│   ├── store-redis/                  # @dyffr/store-redis — Fleet cache via native Bun.redis
│   │   ├── package.json
│   │   └── src/index.ts
│   │
│   └── store-s3/                     # @dyffr/store-s3 — Shared object store via native Bun.s3
│       ├── package.json
│       └── src/index.ts
│
└── examples/
    ├── shop/                         # Stateless external API binary (@dyffr/sdk + cli/mcp)
    │   ├── package.json
    │   └── src/
    │       ├── index.ts              # Schema overlay, Zod args, serveCli / serveMcp
    │       └── store-api.ts          # Simulated backend with ETag CAS, ifNoneMatchCas & op_id index
    └── stateful-sqlite/              # Zero-polyfill stateful engine (@dyffr/codec + @dyffr/viewsig)
        ├── package.json
        └── src/index.ts              # Native bun:sqlite epoch snapshots + ViewSig OCC
```

---

## 2. Dependency DAG

Strict acyclic graph. Transports (`@dyffr/cli`, `@dyffr/mcp`) consume pure Frame/Outcome contracts from `@dyffr/codec` + `@dyffr/viewsig` and never depend on polyfills; stateful ACID engines embed only the pure core + transports.

```text
                    ┌──────────────────────┐
                    │     @dyffr/codec     │  (0 I/O pure core)
                    └──────────▲───────────┘
                               │
                    ┌──────────┴───────────┐
                    │    @dyffr/viewsig    │  (0 I/O pure core)
                    └──▲───────▲────────▲──┘
                       │       │        │
         ┌─────────────┘       │        └──────────────┐
         │                     │                       │
  ┌──────┴──────┐       ┌──────┴──────┐        ┌───────┴───────┐
  │ @dyffr/cli  │       │@dyffr/merkle│        │  @dyffr/store │◀──┐
  │ @dyffr/mcp  │       └──────▲──────┘        └───▲───────▲───┘   │
  └──────▲──────┘              │                   │       │       │
         │                     │             ┌─────┴───┐ ┌─┴───────┴──┐
         │                     │             │@dyffr/wal│ │@dyffr/gate │
         │                     │             └────▲────┘ └─────▲──────┘
         │                     │                  │            │
         │               ┌─────┴──────────────────┴────────────┴───┐
         │               │                @dyffr/sdk               │
         │               └────────────────────▲────────────────────┘
         │                                    │
  ┌──────┴─────────────────┐         ┌────────┴────────┐
  │examples/stateful-sqlite│         │  examples/shop  │
  └────────────────────────┘         └─────────────────┘

  (@dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store)
```

---

## 3. Root Configuration

### `package.json`
```json
{
  "name": "dyffr-monorepo",
  "private": true,
  "engines": {
    "bun": ">=1.4.0-canary"
  },
  "workspaces": ["packages/*", "examples/*"],
  "scripts": {
    "test": "bun test --concurrent",
    "typecheck": "tsc --noEmit -p tsconfig.base.json",
    "lint:biome": "biome check .",
    "lint:gate": "bun run scripts/gate.ts",
    "lint": "bun run lint:biome && bun run lint:gate",
    "comments:clean": "bun run scripts/gate.ts --fix-comments && biome check --write .",
    "build": "bun run scripts/build-packages.ts",
    "compile:shop": "bun build examples/shop/src/index.ts --compile --outfile dist/shop",
    "ci": "bun run lint && bun run typecheck && bun run test && bun run build && bun run compile:shop",
    "prepare": "git config core.hooksPath .githooks || true"
  },
  "devDependencies": {
    "@biomejs/biome": "^1.9.0",
    "@types/bun": "latest",
    "typescript": "^5.7.0"
  }
}
```

### `tsconfig.base.json`
```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "isolatedDeclarations": true,
    "skipLibCheck": true,
    "types": ["bun"]
  }
}
```

> **Isolated Declarations Constraint:** With `"isolatedDeclarations": true`, all exported functions, constants, and fluent builder signatures (`dyffr.app()`, `dyffr.bind()`, `createCodec()`, `serveCli()`, `serveMcp()`) must declare explicit TypeScript return types across package boundaries.

### `bunfig.toml`
```toml
[test]
coverage = true
coverageThreshold = 0.90
timeout = 10000
```

### Package Export Convention (`packages/*/package.json`)
Zero-build development inside Bun via conditional exports (`"bun"` resolves straight to TypeScript source; `"default"` resolves compiled JS + `.d.ts` for external Node consumers):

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
| **Atomic Cache Writes** | `@dyffr/store` only: `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity; stateful engines omit `@dyffr/store`. |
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
