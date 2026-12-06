```diff
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -34,7 +34,7 @@
 ├── packages/
 │   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # createCodec(), computeScope(), frame(), structural TokenData/ViewSigData DTOs
+│   │   │   ├── index.ts              # createCodec() (hashState/tryFrameUnchanged/frame), computeScope(), BaselineCache, MemoryBaselineRing, TokenData/ViewSigData DTOs
 │   │   │   ├── schema/
 │   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
 │   │   │   │   ├── standard.ts       # @standard-schema/spec & Zod adapter + JSON Schema gen
@@ -54,7 +54,7 @@
 │   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O ViewSig & OCC visibility guard
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible()
+│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible(), ViewSigError, FieldsRegistry
 │   │   │   ├── token.ts              # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
 │   │   │   ├── occ.ts                # ScopeMetadata check + (AfterKey, CutKey] window visibility
 │   │   │   └── transport.ts          # Pure TransportApp & TransportOutcome contracts + capability flags
@@ -64,7 +64,7 @@
 │   ├── merkle/                       # @dyffr/merkle — Optional pure Radix-16 trie + --have/--repair
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   └── index.ts              # Trie builder, known_fields slice check, --repair slicer
+│   │   │   └── index.ts              # Trie builder, --have slice root attestation, --repair prefix slicer
 │   │   └── tests/
 │   │       └── merkle.test.ts        # Compaction self-heal & unknown d<Fields4> Snapshot fallback
 │   │
@@ -94,18 +94,18 @@
 │   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
-│   │   │   ├── driver.ts             # DyffrDriver (core + optional fetch_baseline/assert_visibility/mutate)
+│   │   │   ├── driver.ts             # DyffrDriver (resolveAuthz, fetch, fetchBaseline?, assertVisibility?, resolveScopeMeta?, mutate?, reconcile?)
 │   │   │   └── pipeline.ts           # Capability-gated (View, Baseline, Intent, Gate) runner
 │   │   └── tests/
-│   │       └── sdk.test.ts           # Full facade integration + if_none_match_cas fast path
+│   │       └── sdk.test.ts           # Full facade integration + ifNoneMatchCas fast path
 │   │
 │   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter (zero polyfill deps)
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # serveCli(app) entrypoint
 │   │   │   ├── flags.ts              # Capability-gated 4-axis flag parser + Standard Schema arg binder
 │   │   │   ├── render-human.ts       # isatty(stdout) ANSI table renderer from TransportResult.renderEntities
-│   │   │   └── channel.ts            # Single stdout/stderr/exit (0,1,4,5,6) writer + OTel TRACEPARENT
+│   │   │   └── channel.ts            # Single stdout/stderr/exit (0,1,4,5,6) writer, --progress-fd, OTel TRACEPARENT
 │   │   └── tests/
 │   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
 │   │
@@ -140,30 +140,29 @@
 
 ## 2. Dependency DAG
 
-Strict acyclic graph. Transports (`@dyffr/cli`, `@dyffr/mcp`) consume pure Frame/Outcome contracts from `@dyffr/codec` + `@dyffr/viewsig` and never depend on polyfills; stateful ACID engines embed only the pure core + transports.
+Strict acyclic graph. Transports (`@dyffr/cli`, `@dyffr/mcp`) bind strictly to `TransportApp` in `@dyffr/viewsig` with zero imports from `@dyffr/codec` or polyfills; stateful ACID engines embed only the pure core + transports.
 
 ```text
                     ┌──────────────────────┐
                     │     @dyffr/codec     │  (0 I/O pure core)
                     └──▲───────▲───────▲───┘
                        │       │       │
-            ┌──────────┘       │       └──────────┐
-            │                  │                  │
-     ┌──────┴──────────┐ ┌─────┴───────┐ ┌────────┴──────┐
-     │  @dyffr/viewsig │ │@dyffr/merkle│ │  @dyffr/store │
-     └─▲────▲──────▲───┘ └─────▲───────┘ └───▲───▲───────┘
-       │    │      │           │             │   │
-  ┌────┴──┐ │  ┌───┴───────────┴──┐    ┌─────┴─┐ │
-  │@dyffr/│ │  │   @dyffr/wal     │◀───┼───────┤ │
-  │cli,mcp│ │  │   @dyffr/gate    │    │       │ │
-  └──▲────┘ │  └────────▲─────────┘    │       │ │
-     │      │           │              │       │ │
-     │      └────┬──────┴──────────────┴───┐   │ │
-     │           │       @dyffr/sdk        │   │ │
-     │           └────────────▲────────────┘   │ │
-     │                        │                │ │
-  ┌──┴───────────────────┐ ┌──┴───────────┐    │ │
-  │examples/stateful-    │ │examples/shop │    │ │
-  │sqlite                │ └──────────────┘    │ │
-  └──────────────────────┘                     │ │
-  (@dyffr/merkle, @dyffr/store, @dyffr/wal, @dyffr/gate ──▶ @dyffr/viewsig, @dyffr/codec;
-   @dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store, @dyffr/codec, @dyffr/viewsig)
+            ┌──────────┘       │       └──────────────┐
+            │                  │                      │
+     ┌──────┴──────────┐ ┌─────┴───────┐      ┌───────┴───────┐
+     │  @dyffr/viewsig │ │@dyffr/merkle│      │  @dyffr/store │
+     └─▲────▲──────▲───┘ └─────▲───────┘      └───▲───────▲───┘
+       │    │      │           │                  │       │
+  ┌────┴──┐ │  ┌───┴───────────┴──────────┐       │   ┌───┴──────────┐
+  │@dyffr/│ │  │ @dyffr/wal, @dyffr/gate  ├───────┘   │@dyffr/store- │
+  │cli,mcp│ │  └────────▲─────────────────┘           │redis, s3     │
+  └──▲────┘ │           │                             └──────────────┘
+     │      └────┬──────┴───────────┐
+     │           │    @dyffr/sdk    │
+     │           └────────▲─────────┘
+     │                    │
+  ┌──┴────────────────┐ ┌─┴─────────────┐
+  │examples/stateful- │ │ examples/shop │
+  │sqlite             │ └───────────────┘
+  └───────────────────┘
+  (@dyffr/cli, @dyffr/mcp ──▶ @dyffr/viewsig; @dyffr/merkle ──▶ @dyffr/codec;
+   @dyffr/store ──▶ @dyffr/viewsig, @dyffr/codec;
+   @dyffr/wal, @dyffr/gate ──▶ @dyffr/store, @dyffr/viewsig, @dyffr/codec;
+   @dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store, @dyffr/codec, @dyffr/viewsig;
+   examples/stateful-sqlite ──▶ @dyffr/codec, @dyffr/viewsig, @dyffr/cli, @dyffr/mcp)
 ```
```

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -264,7 +264,7 @@
 
 ## 6. Hard Limits & Governance Litmus
 
-1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `if_none_match_cas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `if_none_match_cas` and `--until`).
+1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `ifNoneMatchCas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `ifNoneMatchCas` and `--until`).
 2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
 3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
 4. **Pure Core Isolation:** `dyffr-codec`, `dyffr-viewsig`, and `dyffr-merkle` hold zero filesystem, network, timer, or database dependencies. Stateful ACID runtimes embed only pure core modules and never instantiate `dyffr-store`, `dyffr-wal`, or `dyffr-gate`.
```

No. Three additional discrepancies existed across `docs/dyffr.project-structure.md` and `docs/dyffr.architecture.md`:

1. **Spurious DAG Coupling:** The ASCII graph showed `@dyffr/viewsig` depending on `@dyffr/codec`, violating the invariant that both are mutually decoupled pure roots (`architecture.md §P2`).
2. **Missing Source Module:** `MemoryBaselineRing` was listed in `index.ts` exports without an implementation file in `packages/codec/src/`.
3. **Double `snake_case` Leak in Architecture Spec:** `architecture.md §6.1` retained two instances of `if_none_match_cas`.

Here are the complete, targeted patches:

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -264,7 +264,7 @@
 
 ## 6. Hard Limits & Governance Litmus
 
-1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `if_none_match_cas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `if_none_match_cas` and `--until`).
+1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `ifNoneMatchCas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `ifNoneMatchCas` and `--until`).
 2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
 3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
 4. **Pure Core Isolation:** `dyffr-codec`, `dyffr-viewsig`, and `dyffr-merkle` hold zero filesystem, network, timer, or database dependencies. Stateful ACID runtimes embed only pure core modules and never instantiate `dyffr-store`, `dyffr-wal`, or `dyffr-gate`.
```

```diff
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -34,11 +34,13 @@
 ├── packages/
 │   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # createCodec(), computeScope(), frame(), structural TokenData/ViewSigData DTOs
+│   │   │   ├── index.ts              # createCodec() (hashState/tryFrameUnchanged/frame), computeScope(), BaselineCache, MemoryBaselineRing, TokenData/ViewSigData DTOs
+│   │   │   ├── cache/
+│   │   │   │   └── ring.ts           # BaselineCache interface + MemoryBaselineRing
 │   │   │   ├── schema/
 │   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
 │   │   │   │   ├── standard.ts       # @standard-schema/spec & Zod adapter + JSON Schema gen
 │   │   │   │   ├── projections.ts    # π_sync, π_pred, π_cas, π_render extractors
-│   │   │   │   └── crypto.ts         # CryptoProvider interface (HMAC/version_id injection)
+│   │   │   │   └── crypto.ts         # CryptoProvider interface (HMAC/versionId injection)
 │   │   │   ├── codec/
 │   │   │   │   ├── cbor.ts           # Deterministic CBOR (RFC 8949 §4.2)
@@ -54,7 +56,7 @@
 │   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O ViewSig & OCC visibility guard
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible()
+│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible(), ViewSigError, FieldsRegistry
 │   │   │   ├── token.ts              # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
 │   │   │   ├── occ.ts                # ScopeMetadata check + (AfterKey, CutKey] window visibility
 │   │   │   └── transport.ts          # Pure TransportApp & TransportOutcome contracts + capability flags
@@ -64,7 +66,7 @@
 │   ├── merkle/                       # @dyffr/merkle — Optional pure Radix-16 trie + --have/--repair
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   └── index.ts              # Trie builder, known_fields slice check, --repair slicer
+│   │   │   └── index.ts              # Trie builder, --have slice root attestation, --repair prefix slicer
 │   │   └── tests/
 │   │       └── merkle.test.ts        # Compaction self-heal & unknown d<Fields4> Snapshot fallback
 │   │
@@ -94,18 +96,18 @@
 │   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
-│   │   │   ├── driver.ts             # DyffrDriver (core + optional fetch_baseline/assert_visibility/mutate)
+│   │   │   ├── driver.ts             # DyffrDriver (resolveAuthz, fetch, fetchBaseline?, assertVisibility?, resolveScopeMeta?, mutate?, reconcile?)
 │   │   │   └── pipeline.ts           # Capability-gated (View, Baseline, Intent, Gate) runner
 │   │   └── tests/
-│   │       └── sdk.test.ts           # Full facade integration + if_none_match_cas fast path
+│   │       └── sdk.test.ts           # Full facade integration + ifNoneMatchCas fast path
 │   │
 │   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter (zero polyfill deps)
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # serveCli(app) entrypoint
 │   │   │   ├── flags.ts              # Capability-gated 4-axis flag parser + Standard Schema arg binder
 │   │   │   ├── render-human.ts       # isatty(stdout) ANSI table renderer from TransportResult.renderEntities
-│   │   │   └── channel.ts            # Single stdout/stderr/exit (0,1,4,5,6) writer + OTel TRACEPARENT
+│   │   │   └── channel.ts            # Single stdout/stderr/exit (0,1,4,5,6) writer, --progress-fd, OTel TRACEPARENT
 │   │   └── tests/
 │   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
 │   │
@@ -124,11 +126,11 @@
 │   │   └── tests/
 │   │       └── mcp.e2e.test.ts       # JSON-RPC tools/call, notifications/progress, stateless failover
 │   │
 │   ├── store-redis/                  # @dyffr/store-redis — Fleet cache via native Bun.redis
 │   │   ├── package.json
-│   │   └── src/index.ts
+│   │   └── src/index.ts              # Distributed BaselineStore & IntentStore adapter via Bun.redis
 │   │
 │   └── store-s3/                     # @dyffr/store-s3 — Shared object store via native Bun.s3
 │       ├── package.json
-│       └── src/index.ts
+│       └── src/index.ts              # Distributed BaselineStore adapter via Bun.s3
 │
 └── examples/
@@ -140,30 +142,31 @@
 
 ## 2. Dependency DAG
 
-Strict acyclic graph. Transports (`@dyffr/cli`, `@dyffr/mcp`) consume pure Frame/Outcome contracts from `@dyffr/codec` + `@dyffr/viewsig` and never depend on polyfills; stateful ACID engines embed only the pure core + transports.
+Strict acyclic graph. `@dyffr/codec` and `@dyffr/viewsig` are decoupled pure core roots. Transports (`@dyffr/cli`, `@dyffr/mcp`) bind strictly to `TransportApp` in `@dyffr/viewsig` with zero imports from `@dyffr/codec` or polyfills; stateful ACID engines embed only the pure core + transports.
 
 ```text
-                    ┌──────────────────────┐
-                    │     @dyffr/codec     │  (0 I/O pure core)
-                    └──▲───────▲───────▲───┘
-                       │       │       │
-            ┌──────────┘       │       └──────────┐
-            │                  │                  │
-     ┌──────┴──────────┐ ┌─────┴───────┐ ┌────────┴──────┐
-     │  @dyffr/viewsig │ │@dyffr/merkle│ │  @dyffr/store │
-     └─▲────▲──────▲───┘ └─────▲───────┘ └───▲───▲───────┘
-       │    │      │           │             │   │
-  ┌────┴──┐ │  ┌───┴───────────┴──┐    ┌─────┴─┐ │
-  │@dyffr/│ │  │   @dyffr/wal     │◀───┼───────┤ │
-  │cli,mcp│ │  │   @dyffr/gate    │    │       │ │
-  └──▲────┘ │  └────────▲─────────┘    │       │ │
-     │      │           │              │       │ │
-     │      └────┬──────┴──────────────┴───┐   │ │
-     │           │       @dyffr/sdk        │   │ │
-     │           └────────────▲────────────┘   │ │
-     │                        │                │ │
-  ┌──┴───────────────────┐ ┌──┴───────────┐    │ │
-  │examples/stateful-    │ │examples/shop │    │ │
-  │sqlite                │ └──────────────┘    │ │
-  └──────────────────────┘                     │ │
-  (@dyffr/merkle, @dyffr/store, @dyffr/wal, @dyffr/gate ──▶ @dyffr/viewsig, @dyffr/codec;
-   @dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store, @dyffr/codec, @dyffr/viewsig)
+┌───────────────────┐               ┌───────────────────┐
+│   @dyffr/viewsig  │               │    @dyffr/codec   │
+└─▲───────▲───────▲─┘               └──▲──────▲───────▲─┘
+  │       │       │                    │      │       │
+┌─┴─────┐ │       └─────────┬──────────┘      │       │
+│@dyffr/│ │                 │                 │       │
+│cli,mcp│ │           ┌─────┴───────┐   ┌─────┴───────┴─┐
+└─▲─────┘ │           │@dyffr/merkle│   │  @dyffr/store │
+  │       │           └─────▲───────┘   └──▲────▲─────▲─┘
+  │       │                 │              │    │     │
+  │       │     ┌───────────┴──────────────┴──┐ │   ┌─┴────────────┐
+  │       │     │    @dyffr/wal, @dyffr/gate  │ │   │@dyffr/store- │
+  │       │     └───────────▲─────────────────┘ │   │redis, s3     │
+  │       │                 │                   │   └──────────────┘
+  │       └───────────┬─────┴───────────────────┘
+  │                   │
+  │             ┌─────┴───────┐
+  │             │  @dyffr/sdk │
+  │             └─────▲───────┘
+  │                   │
+┌─┴───────────────┐ ┌─┴─────────────┐
+│examples/        │ │examples/shop  │
+│stateful-sqlite  │ └───────────────┘
+└─────────────────┘
+(@dyffr/cli, @dyffr/mcp ──▶ @dyffr/viewsig; @dyffr/merkle ──▶ @dyffr/codec;
+ @dyffr/store ──▶ @dyffr/viewsig, @dyffr/codec;
+ @dyffr/wal, @dyffr/gate ──▶ @dyffr/store, @dyffr/viewsig, @dyffr/codec;
+ @dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store, @dyffr/codec, @dyffr/viewsig;
+ examples/stateful-sqlite ──▶ @dyffr/codec, @dyffr/viewsig, @dyffr/cli, @dyffr/mcp)
```

```diff
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -190,3 +193,3 @@
 | HMAC Secrets | Injected `CryptoProvider` (`@dyffr/codec`); native `Bun.CryptoHasher("sha256", key)` in `@dyffr/store` | Zero FS dependency in pure core; zero external crypto deps in host polyfills. |
-| Atomic Cache Writes | `@dyffr/store` only: `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity; stateful engines omit `@dyffr/store`. |
+| Atomic Writes | `@dyffr/store`, `@dyffr/wal`: `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity; stateful engines omit `@dyffr/store` and `@dyffr/wal`. |
 | File Locking (`flock`) | `@dyffr/store` / `@dyffr/gate` only: `bun:ffi` binding to `libc` `flock(2)` (`libc.so.6` / `libSystem.B.dylib`) | Enables non-blocking `MaxConcurrentWaiters` slots and lock-safe LRU sweeps without infecting pure core. |
```



Agreed. `scripts/gate/type-checks.ts` currently only checks whether an `as` / `<T>` assertion resolves to `any` or `unknown`—it does not ban casting itself, and two `as` casts exist in `scripts/` right now (`scripts/gate/boundaries.ts` and `scripts/test-invariants.ts`).

Patches to ban all type casts (`as`, `<T>`) and non-null assertions (`!`) in the gate, Biome, and existing scripts:

```diff
--- a/biome.json
+++ b/biome.json
@@ -34,6 +34,7 @@
         "noVar": "error",
         "noParameterAssign": "error",
         "useCollapsedElseIf": "error",
-        "useNodejsImportProtocol": "error"
+        "useNodejsImportProtocol": "error",
+        "noNonNullAssertion": "error"
       },
       "suspicious": {
```

```diff
--- a/scripts/gate/type-checks.ts
+++ b/scripts/gate/type-checks.ts
@@ -42,19 +42,27 @@
   checkBindingPatternElements(ctx, name, context);
 }
 
+function checkTypeAssertions(ctx: TypeCheckCtx, node: ts.Node): boolean {
+  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) {
+    addNodeIssue(
+      ctx.sf,
+      ctx.relPath,
+      node,
+      "no-type-assertions",
+      "type casting and non-null assertions forbidden; narrow with type guards or satisfies",
+      ctx.issues,
+    );
+    return true;
+  }
+  if (ts.isSatisfiesExpression(node)) {
+    reportTypeAt(ctx, node, "satisfies target");
+    reportTypeAt(ctx, node.expression, "satisfies source");
+    return true;
+  }
+  return false;
+}
+
 function checkOtherDeclAndExprTypes(ctx: TypeCheckCtx, node: ts.Node): void {
+  if (checkTypeAssertions(ctx, node)) return;
   if (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isIndexSignatureDeclaration(node)) {
     reportTypeAt(ctx, node, "property/index signature");
     return;
   }
   if (ts.isTypeAliasDeclaration(node)) {
     reportTypeAt(ctx, node, "type alias");
     return;
-  }
-  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) {
-    reportTypeAt(ctx, node, "type assertion target");
-    reportTypeAt(ctx, node.expression, "type assertion source");
-    return;
   }
   if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
     reportTypeAt(ctx, node.expression, "property/element receiver");
```

```diff
--- a/scripts/gate/boundaries.ts
+++ b/scripts/gate/boundaries.ts
@@ -37,20 +37,40 @@
   return false;
 }
 
+const NAMED_DECL_GUARDS: readonly ((node: ts.Node) => node is ts.NamedDeclaration)[] = [
+  ts.isPropertyAssignment,
+  ts.isShorthandPropertyAssignment,
+  ts.isPropertySignature,
+  ts.isPropertyDeclaration,
+  ts.isMethodSignature,
+  ts.isMethodDeclaration,
+  ts.isGetAccessorDeclaration,
+  ts.isSetAccessorDeclaration,
+  ts.isVariableDeclaration,
+  ts.isParameter,
+  ts.isFunctionDeclaration,
+  ts.isFunctionExpression,
+  ts.isClassDeclaration,
+  ts.isClassExpression,
+  ts.isInterfaceDeclaration,
+  ts.isTypeAliasDeclaration,
+  ts.isEnumDeclaration,
+  ts.isEnumMember,
+  ts.isModuleDeclaration,
+  ts.isTypeParameterDeclaration,
+  ts.isImportClause,
+  ts.isImportSpecifier,
+  ts.isNamespaceImport,
+  ts.isExportSpecifier,
+  ts.isNamespaceExport,
+];
+
 function isPropertyOrDeclName(ident: ts.Identifier): boolean {
   const parent = ident.parent;
   if (parent === undefined) return false;
-  if (ts.isBindingElement(parent)) return parent.propertyName === ident;
+  if (ts.isBindingElement(parent)) return parent.propertyName === ident || parent.name === ident;
   if (ts.isPropertyAccessExpression(parent)) return parent.name === ident;
-  if (
-    ts.isPropertyAssignment(parent) ||
-    ts.isPropertySignature(parent) ||
-    ts.isPropertyDeclaration(parent) ||
-    ts.isMethodSignature(parent) ||
-    ts.isMethodDeclaration(parent)
-  ) {
-    return parent.name === ident;
+  for (const guard of NAMED_DECL_GUARDS) {
+    if (guard(parent)) return parent.name === ident;
   }
-  return ts.getNameOfDeclaration(parent as ts.Declaration) === ident;
+  return false;
 }
```

```diff
--- a/scripts/test-invariants.ts
+++ b/scripts/test-invariants.ts
@@ -4,7 +4,8 @@
 import { join } from "node:path";
 
 export function deepFreeze<T extends object>(value: T): T {
-  for (const key of Object.keys(value) as Array<keyof T>) {
+  for (const key in value) {
+    if (!Object.hasOwn(value, key)) continue;
     const child = value[key];
     if (typeof child === "object" && child !== null) deepFreeze(child);
   }
```

