# `dyffr` Project Structure (Bun-First)

**Toolchain:** Bun `>=1.2` (workspaces, native test runner, `Bun.serve`, `Bun.s3`, `Bun.redis`, `bun:ffi`, `bun build --compile` single-binary CLI emitter).  
**Publish Targets:** `@dyffr/*` on npm + single-file native executables for CLI consumers.

---

## 1. Monorepo Tree

```text
dyffr/
├── package.json                      # Bun workspaces + root scripts
├── bunfig.toml                       # Test runner, preload, lockfile config
├── tsconfig.base.json                # Strict TS (`bundler` resolution, noUncheckedIndexedAccess)
├── biome.json                        # Sub-100ms lint & format
├── docs/
│   ├── dyffr.architecture.md         # Canonical v1 protocol & kernel spec
│   └── dyffr.demo.md                 # E2E shop CLI + MCP reference walkthrough
│
├── packages/
│   ├── core/                         # @dyffr/core — Zero-transport kernel + pipeline
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store
│   │   │   ├── schema/
│   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
│   │   │   │   ├── standard.ts       # @standard-schema/spec & Zod adapter + JSON Schema gen
│   │   │   │   ├── projections.ts    # π_sync, π_pred, π_cas, π_render extractors
│   │   │   │   └── secrets.ts        # HMAC-SHA256 (0600 key in $XDG_STATE_HOME)
│   │   │   ├── codec/
│   │   │   │   ├── cbor.ts           # Deterministic CBOR (RFC 8949 §4.2)
│   │   │   │   ├── hash.ts           # BLAKE3-128 + 8-char Base64url wire prefix + Scope/State
│   │   │   │   ├── merkle.ts         # Radix-16 Merkle Trie, --have check, --repair slice
│   │   │   │   └── diff.ts           # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
│   │   │   ├── store/
│   │   │   │   ├── store.ts          # Store interface + .bin binary framing ("DYFR" v1)
│   │   │   │   ├── fs.ts             # Local FS (0700/0600, O_EXCL+rename, verify-on-read, flock)
│   │   │   │   ├── lock.ts           # POSIX flock via bun:ffi (eviction & waiter slots)
│   │   │   │   └── memory.ts         # Ephemeral store for deterministic unit tests
│   │   │   └── engine/
│   │   │       ├── app.ts            # Fluent builder (authz, entity, query, mutate)
│   │   │       ├── driver.ts         # DyffrDriver contracts + MutateOutcome union
│   │   │       ├── sync.ts           # Conditional Snapshot/Delta/=/=:CAS + 0.7 threshold + drift cap
│   │   │       ├── occ.ts            # Scope/ViewSig visibility guard + CAS + --allow-racy-cas
│   │   │       ├── intent.ts         # WAL (PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS) + LeaseTTL
│   │   │       ├── gate.ts           # Fuel-bounded CEL evaluator + jitter backoff + waiter cap
│   │   │       └── frame.ts          # View slicer (priority/key, --budget, sigils >,<,...,!big,=N)
│   │   └── tests/
│   │       ├── codec.test.ts         # CBOR edge cases (-0.0, NaN, NFC), Merkle & prefix collisions
│   │       ├── sync.test.ts          # Truncation reveal/hide, field widening, drift re-anchor
│   │       ├── occ-wal.test.ts       # Multi-process race tests, exit 4 & exit 6 LeaseTTL recovery
│   │       └── gate.test.ts          # CEL fuel exhaustion, timeout, flock MaxConcurrentWaiters
│   │
│   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # serveCli(app) entrypoint
│   │   │   ├── flags.ts              # 4-axis flag parser + Standard Schema command arg binder
│   │   │   ├── render-compact.ts     # Wire text frame emitter (@, =, +, -, ~, >, <, ..., !big)
│   │   │   ├── render-human.ts       # isatty(stdout) ANSI table renderer from π_render
│   │   │   ├── render-json.ts        # --format json structured envelope
│   │   │   └── channel.ts            # stdout/stderr/exit (0,1,4,5,6) + OTel TRACEPARENT
│   │   └── tests/
│   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
│   │
│   ├── mcp/                          # @dyffr/mcp — JSON-RPC 2.0 MCP Transport Adapter
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # serveMcp(app) router (stdio vs Streamable HTTP)
│   │   │   ├── schema.ts             # Injects _sync into Zod/StandardSchema tool inputSchema
│   │   │   ├── stdio.ts              # Line-delimited JSON-RPC over Bun.stdin/stdout
│   │   │   ├── http.ts               # Stateless Streamable HTTP via Bun.serve()
│   │   │   ├── mapper.ts             # Outcome lattice -> isError/_meta.outcome + progress notify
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
    └── shop/                         # Reference consumer binary (CLI + MCP)
        ├── package.json
        └── src/
            ├── index.ts              # Schema overlay, Zod args, serveCli / serveMcp
            └── store-api.ts          # Simulated backend with ETag CAS & op_id index
```

---

## 2. Dependency DAG

Strict acyclic graph. Transport packages never depend on each other; adapters depend strictly on `@dyffr/core`.

```text
          ┌──────────────┐     ┌──────────────┐
          │  @dyffr/cli  │     │  @dyffr/mcp  │
          └──────┬───────┘     └──────┬───────┘
                 │                    │
                 ▼                    ▼
┌─────────────────┐      ┌─────────────────────┐      ┌──────────────────┐
│@dyffr/store-s3  │─────▶│     @dyffr/core     │◀─────│@dyffr/store-redis │
└─────────────────┘      └─────────────────────┘      └──────────────────┘
                                   ▲
                                   │
                         ┌─────────┴─────────┐
                         │   examples/shop   │
                         └───────────────────┘
```

---

## 3. Root Configuration

### `package.json`
```json
{
  "name": "dyffr-monorepo",
  "private": true,
  "workspaces": ["packages/*", "examples/*"],
  "scripts": {
    "test": "bun test --concurrent",
    "typecheck": "tsc --noEmit -p tsconfig.base.json",
    "lint": "biome check .",
    "build": "bun run scripts/build-packages.ts",
    "compile:shop": "bun build examples/shop/src/index.ts --compile --outfile dist/shop"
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
  "name": "@dyffr/core",
  "version": "1.0.0",
  "type": "module",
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
| **Hashing (`BLAKE3-128`)** | `blake3` (N-API native) + pure-TS `@noble/hashes/blake3` fallback | Sub-microsecond entity & Merkle hashing; zero break inside `bun build --compile`. |
| **HMAC Secrets** | Native `Bun.CryptoHasher("sha256", key)` | Zero external crypto dependencies; synchronous speed. |
| **Atomic Cache Writes** | `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity (avoiding buffered higher-level wrappers). |
| **File Locking (`flock`)** | `bun:ffi` binding to `libc` `flock(2)` | Enables non-blocking `MaxConcurrentWaiters` slots and lock-safe LRU eviction sweeps. |
| **Distributed Stores** | Native `Bun.redis` and `Bun.s3` | Zero AWS-SDK / `ioredis` bloat; fast compiled binary size. |
| **MCP HTTP Transport** | Native `Bun.serve()` | Built-in streaming SSE / Streamable HTTP responses without Express/Hono overhead. |
| **Binary Distribution** | `bun build --compile` | Emits single self-contained native binaries (`shop`) for CLI & stdio MCP use. |

---

## 5. Verification Strategy (`bun test`)

1. **Property & Codec Tests (`codec.test.ts`):** Verify deterministic CBOR across random key orders, `-0.0` normalization, NFC/NFD Unicode folding, BLAKE3 prefix ambiguity fallback, and Radix-16 Merkle `--repair` equivalence.
2. **Parallel Concurrency Stress (`occ-wal.test.ts`):** Spawn 16 concurrent `Bun.spawn` worker processes racing mutations against one local FS store to prove `O_EXCL` atomic write integrity, `Exit 4` CAS rejections, `Exit 6` crash injection + `LeaseTTL` expiration, and `--op-id` deduplication.
3. **PTY vs Pipe Matrix (`cli.e2e.test.ts`):** Spawn compiled `./dist/shop` binary under both real PTY (`isatty == true` $\to$ ANSI table with `noise` & `volatile`) and raw pipe (`isatty == false` $\to$ compact wire frames) verifying strict `stdout`/`stderr` channel isolation.
4. **Stateless MCP Failover (`mcp.e2e.test.ts`):** Spin up two independent `serveMcp` HTTP instances backed by one shared `Store`; execute Read on Instance A, Mutate on Instance B, verify OCC conflict + `notifications/progress` delivery on Instance A.
