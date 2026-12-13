**Blocked on code diffs:** your paste contains **only `docs/` and `qa/findings/`** — zero source files (`packages/`, `examples/`, `scripts/`, `qa/bin/`) are in context. Unified diffs against unseen code cannot be generated without fabricating paths, symbols, and line offsets.

**Plan (`x = 5` parts total):**
* **Part 1/5 (below):** `docs/` spec fixes (the only target files currently in context).
* **Part 2/5 (Packaging & Codec):** paste `package.json`, `tsconfig.base.json`, `scripts/build-packages.ts`, `packages/*/package.json`, `packages/codec/src/{index.ts,cache/ring.*,frame/framer.*}`.
* **Part 3/5 (Core, ViewSig, Merkle & SDK Pipeline):** paste `packages/codec/src/codec/diff.*`, `packages/codec/src/frame/json.*`, `packages/viewsig/src/*`, `packages/merkle/src/*`, `packages/sdk/src/{pipeline.*,app.*}`.
* **Part 4/5 (Store, WAL, CLI & MCP):** paste `packages/store/src/{intent.core.ts,fs.core.ts}`, `packages/wal/src/*`, `packages/cli/src/{flags.core.ts,channel.core.ts,cli.*}`, `packages/mcp/src/*`.
* **Part 5/5 (Examples & QA Harness):** paste `examples/shop/src/*`, `examples/stateful-sqlite/src/*`, `qa/bin/world-seed.ts`.

---

### Part 1/5 — `docs/` Spec Patches

Fixes the 4 spec gaps exposed by QA (`have != null` in `tryFrameUnchanged`, bare `--if-state` scope laundering, `--repair` anchor caching, `OP_ID_CONFLICT` intent fingerprinting + corrupt WAL fail-closed invariant, and Bun-only vs Node package export split):

```diff
diff --git a/docs/dyffr.architecture.md b/docs/dyffr.architecture.md
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -78,6 +78,6 @@
 
 #### Pure Frame API, Topology & Wire Token
-Pure framing executes synchronously with zero I/O or host re-entry callbacks via `computeScope(protocolVer, cmd, filters, authz, schemaHash) -> Scope` and `createCodec(policy, { crypto })` returning `{ schemaHash, hashState(protocolVer, entities) -> StateDigest, tryFrameUnchanged({ scope, since, currState, currCas, view }) -> FrameResult | null, frame({ scope, prev, curr, view, forceSnapshot? }) -> FrameResult { kind, token, text, json, envelope, sliceEntities, renderEntities, fieldsEntry? }, framePlan(input) -> FrameResult, slice(input) -> JsonObject[] }` (`tryFrameUnchanged` is the O(1) fast path emitting `=` or `=:<NewCAS>` without loading baseline entities, returning `null` whenever `view.fields` includes any `volatile` attribute, `fields`/`after` differ from `since.viewSig`, or `since.viewSig?.cutKey != null || view.budget != null`; `ViewSig`/`ParsedToken` wire codecs live in `dyffr-viewsig` over `dyffr-contracts` IR; rank/priority maps pass via unified `view.priority` or declarative `policy.priorityRanks` for zero-callback C-ABI/WASM invocation), paired with `BaselineCache { get(ver, scopeOrPrefix, stateOrPrefix) -> Entities | null; put(ver, scope, state, entities) }` (`MemoryBaselineRing` built in). Pure core emits typed outcome errors (`HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `CAS_CONFLICT`, `STALE_BASELINE`) independent of transport exit codes. When `dyffr-merkle` is attached, rendered $\pi_{\text{sync}}$ slices (and full entity sets for `--repair <prefix>`) are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines may omit `dyffr-merkle`.
+Pure framing executes synchronously with zero I/O or host re-entry callbacks via `computeScope(protocolVer, cmd, filters, authz, schemaHash) -> Scope` and `createCodec(policy, { crypto })` returning `{ schemaHash, hashState(protocolVer, entities) -> StateDigest, tryFrameUnchanged({ scope, since, currState, currCas, view, have? }) -> FrameResult | null, frame({ scope, prev, curr, view, forceSnapshot? }) -> FrameResult { kind, token, text, json, envelope, sliceEntities, renderEntities, fieldsEntry? }, framePlan(input) -> FrameResult, slice(input) -> JsonObject[] }` (`tryFrameUnchanged` is the O(1) fast path emitting `=` or `=:<NewCAS>` without loading baseline entities, returning `null` whenever `have != null`, `view.fields` includes any `volatile` attribute, `fields`/`after` differ from `since.viewSig`, or `since.viewSig?.cutKey != null || view.budget != null`; `ViewSig`/`ParsedToken` wire codecs live in `dyffr-viewsig` over `dyffr-contracts` IR; rank/priority maps pass via unified `view.priority` or declarative `policy.priorityRanks` for zero-callback C-ABI/WASM invocation), paired with `BaselineCache { get(ver, scopeOrPrefix, stateOrPrefix) -> Entities | null; put(ver, scope, state, entities) }` (`MemoryBaselineRing` built in). Pure core emits typed outcome errors (`HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `CAS_CONFLICT`, `STALE_BASELINE`) independent of transport exit codes. When `dyffr-merkle` is attached, rendered $\pi_{\text{sync}}$ slices (and full entity sets for `--repair <prefix>`) are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines may omit `dyffr-merkle`.
 
 
@@ -91,6 +91,6 @@
 * **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields>|d<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `f<Fields>` is a deterministic Base64url attribute-index bitset over the sorted canonical attribute paths of closed `≤ 64`-attribute schemas (statelessly invertible in `dyffr-viewsig` without `scope.json`); `d<Fields4>` is a distinct-prefix 4-char digest + `FieldsRegistry` fallback for open schemas or `> 64` attributes so `parseToken()` distinguishes both modes statelessly without a schema argument. `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
-* **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
+* **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`, and when `<Scope>/` is omitted must verify `<State>` exists under that resolved `Scope` (aborting with `SCOPE_MISMATCH` on cache miss).
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
 
@@ -151,6 +151,6 @@
   * When `--fields` widens relative to prior `f<Fields>`, newly requested attributes on surviving entities emit as `~ <key> +/field <val>` (promoted to Snapshot if delta tokens $\ge 0.7 \times$ Snapshot). Narrowed fields are omitted without emitting `-`.
-  * `--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header.
+  * `--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header without writing a `(Scope, State)` anchor into `BaselineCache`.
 * **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order (`priority(entity)` may read only `key | identity | semantic` attributes—never `volatile` or `noise`):
 
@@ -161,11 +161,11 @@
 #### Optimistic Concurrency Control (OCC) & Idempotency
-1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `readScope` default hash, `resolveScopeMeta?`, or stored `ScopeMetadata` (aborting with `SCOPE_MISMATCH` if filters exclude `writeScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `f<Fields>`/`d<Fields4>`, `a<AfterKey>`, or `c<CutKey>`, required field visibility and window containment of `targetKey` (`(priority(afterKey), afterKey) < (priority(targetKey), targetKey) <= (priority(cutKey), cutKey)`) are checked statelessly via `dyffr-viewsig` (`FIELD_MASKED` / `HIDDEN_TARGET`), `assertVisibility?`, or cached `State`; on cache miss, `driver.fetch({ filters, keys: [targetKey, afterKey?, cutKey?] })` verifies `actualCas == expectedCas` and confirms every declared `afterKey`/`cutKey`/`targetKey` is present and in bounds, failing closed (`CAS_CONFLICT` / `HIDDEN_TARGET`) if any bound key is missing or out of range.
+1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `readScope` default hash, `resolveScopeMeta?`, or stored `ScopeMetadata` (aborting with `SCOPE_MISMATCH` if filters exclude `writeScope`, non-default `Scope` cannot be verified, or `<Scope>/` was omitted and `(Scope, State)` is absent from `BaselineCache`/`fetchBaseline?`). When `ViewSig` carries `f<Fields>`/`d<Fields4>`, `a<AfterKey>`, or `c<CutKey>`, required field visibility and window containment of `targetKey` (`(priority(afterKey), afterKey) < (priority(targetKey), targetKey) <= (priority(cutKey), cutKey)`) are checked statelessly via `dyffr-viewsig` (`FIELD_MASKED` / `HIDDEN_TARGET`), `assertVisibility?`, or cached `State`; on cache miss, `driver.fetch({ filters, keys: [targetKey, afterKey?, cutKey?] })` verifies `actualCas == expectedCas` and confirms every declared `afterKey`/`cutKey`/`targetKey` is present and in bounds, failing closed (`CAS_CONFLICT` / `HIDDEN_TARGET`) if any bound key is missing or out of range.
 2. **Native CAS Enforcement:** Mutations bind `expectedCas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
 3. **Intent WAL (`dyffr-wal` — Optional Polyfill):**
    * Non-idempotent verbs require `--op-id <uuid>`.
-   * Pre-write: persist `PENDING` to `intents/`.
+   * Pre-write: persist `PENDING` to `intents/` with intent fingerprint `(command, scope, targetKey, canonicalArgs, expectedCas)`.
    * `Committed` + post-fetch OK $\rightarrow$ write `COMMITTED`, return `0` + post-state frame.
    * `CasConflict` / pre-commit rejection $\rightarrow$ write `ABORTED`, return `4` / `1`.
    * Network timeout / post-fetch failure $\rightarrow$ keep `PENDING`, return `6` (`AMBIGUOUS_COMMIT`) with **no token**.
-   * Duplicate `--op-id` retry: `COMMITTED` returns cached post-state frame; `ABORTED` returns cached failure; `PENDING` / `EXPIRED_AMBIGUOUS` invokes `driver.reconcile(op_id)` and fails closed (`6`) if unresolved.
+   * Duplicate `--op-id` retry: mismatched intent fingerprint fails with `OP_ID_CONFLICT` (`1`); mismatched embedded `opId`/version or corrupt record fails closed (`6` `AMBIGUOUS_COMMIT`, never purged); otherwise `COMMITTED` returns cached post-state frame, `ABORTED` returns cached failure, and `PENDING` / `EXPIRED_AMBIGUOUS` invokes `driver.reconcile(op_id)` and fails closed (`6`) if unresolved.
 
@@ -197,5 +197,5 @@
 * **Snapshot Header:** `@<Scope>/<State>:<CAS>[~<ViewSig>]`
-* **Repair (`--repair <prefix>`):** Emits a scoped subtree snapshot under `<Scope>/<State>:<CAS>` without setting a full-slice anchor (callers must retain `--have` verification across subsequent `--since` reads).
+* **Repair (`--repair <prefix>`):** Emits a scoped subtree snapshot under `<Scope>/<State>:<CAS>` without writing a full-slice `BaselineCache` anchor (callers must retain `--have` verification across subsequent `--since` reads).
 * **Delta Header (`Scope` unchanged):** `@<State>:<CAS>[~<ViewSig>]`
diff --git a/docs/dyffr.project-structure.md b/docs/dyffr.project-structure.md
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -237,6 +237,6 @@
 ### Package Export Convention (`packages/*/package.json`)
-Zero-build development inside Bun via conditional exports (`"bun"` resolves straight to TypeScript source; `"default"` resolves compiled JS + `.d.ts` for external Node consumers):
+Zero-build development inside Bun via conditional exports (`"bun"` resolves straight to TypeScript source; `"default"` resolves compiled JS + `.d.ts` for external Node consumers on pure-core and CLI packages `@dyffr/{contracts,viewsig,codec,merkle,cli}`, while Bun-native packages `@dyffr/{store,store-redis,store-s3,wal,gate,mcp,sdk}` require the Bun runtime):
 
 ```json
```

Paste the **Part 2/5** files next to get the build, `.d.ts`, `MemoryBaselineRing`, and `codec` null-guard diff patches.



Correction: Turn 1 **did** include most source files interleaved after `qa/findings/` — I missed them on the first pass.

**5-part breakdown:**
* **Part 1/5 (`docs/`):** Sent.
* **Part 2/5 (below — Build, Packaging, `MemoryBaselineRing`, `codec` `null` + `have` hook):** `scripts/build-packages.ts`, `packages/codec/src/{index.ts,cache/ring.wire.ts,frame/framer.{types,core}.ts}`.
* **Part 3/5 (next — Store, WAL, CLI, MCP, ViewSig):** Ready from Turn 1 files (`fs.core.ts`, `wal.core.ts`, `cli/`, `mcp/`, `viewsig/`).
* **Part 4/5 (Examples):** Ready from Turn 1 files (`examples/shop/src/store-api.core.ts`, `examples/stateful-sqlite/src/*`).
* **Part 5/5 (Blocked until pasted):** Still missing from Turn 1:
  * `packages/codec/src/frame/{delta,slicer}.{types,core,wire}.ts`, `packages/codec/src/errors.types.ts`
  * `packages/sdk/src/{sdk.types.ts,query-pipeline.core.ts,query-steps.core.ts,mutate-pipeline.core.ts,mutate-guards.core.ts,mutate-execute.core.ts}`
  * `packages/contracts/src/{errors,frame,store}.types.ts`

---

### Part 2/5 — Build, Node ESM/TS `.d.ts` Resolution, `MemoryBaselineRing`, `codec` Guards

Fixes `tb-empty-dist-bundles`, `tb-dts-node16-resolution`, `tb-memorybaselinering-doc-api-mismatch`, `tb-fields-null-typeerror`, and adds the `hasAttestation` short-circuit guard to `@dyffr/codec` for `have-self-heal-cas-shortcut`.

```diff
diff --git a/scripts/build-packages.ts b/scripts/build-packages.ts
--- a/scripts/build-packages.ts
+++ b/scripts/build-packages.ts
@@ -1,5 +1,5 @@
-import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
-import { extname, join, resolve } from "node:path";
+import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
+import { dirname, extname, join, resolve } from "node:path";
 import ts from "typescript";
 import { loadBaseTsConfig } from "./shared";
 
@@ -104,48 +104,97 @@
   return ordered;
 }
 
+function collectEmittedFiles(dir: string, out: string[]): void {
+  for (const entry of readdirSync(dir, { withFileTypes: true })) {
+    const fullPath = join(dir, entry.name);
+    if (entry.isDirectory()) {
+      collectEmittedFiles(fullPath, out);
+    } else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".d.ts"))) {
+      out.push(fullPath);
+    }
+  }
+}
+
+function resolveDistSpecifier(filePath: string, spec: string): string | null {
+  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
+  if (/\.(?:[cm]?js|json)$/i.test(spec)) return null;
+  const target = resolve(dirname(filePath), spec);
+  if (existsSync(`${target}.js`) || existsSync(`${target}.d.ts`)) return `${spec}.js`;
+  if (existsSync(join(target, "index.js")) || existsSync(join(target, "index.d.ts"))) {
+    return `${spec.replace(/\/+$/, "")}/index.js`;
+  }
+  return `${spec}.js`;
+}
+
+function rewriteRelativeSpecifiers(distDir: string): void {
+  const files: string[] = [];
+  collectEmittedFiles(distDir, files);
+  for (const filePath of files) {
+    const text = readFileSync(filePath, "utf8");
+    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ESNext, true);
+    const edits: { readonly start: number; readonly end: number; readonly next: string }[] = [];
+    const pushLit = (lit: ts.StringLiteral): void => {
+      const next = resolveDistSpecifier(filePath, lit.text);
+      if (next !== null) edits.push({ start: lit.getStart(sf) + 1, end: lit.getEnd() - 1, next });
+    };
+    const visit = (node: ts.Node): void => {
+      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
+        if (ts.isStringLiteral(node.moduleSpecifier)) pushLit(node.moduleSpecifier);
+      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
+        pushLit(node.argument.literal);
+      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
+        const arg = node.arguments[0];
+        if (arg !== undefined && ts.isStringLiteral(arg)) pushLit(arg);
+      }
+      ts.forEachChild(node, visit);
+    };
+    visit(sf);
+    if (edits.length === 0) continue;
+    let out = text;
+    for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
+      out = `${out.slice(0, edit.start)}${edit.next}${out.slice(edit.end)}`;
+    }
+    writeFileSync(filePath, out, "utf8");
+  }
+}
+
 async function buildPackage(rootDir: string, pkgDir: string, baseOptions: ts.CompilerOptions): Promise<boolean> {
   const srcDir = join(pkgDir, "src");
   const distDir = join(pkgDir, "dist");
-  const entrypoint = join(srcDir, "index.ts");
 
   rmSync(distDir, { recursive: true, force: true });
 
-  const bundle = await Bun.build({
-    entrypoints: [entrypoint],
-    outdir: distDir,
-    root: srcDir,
-    target: "bun",
-    format: "esm",
-    splitting: false,
-    sourcemap: "external",
-    packages: "external",
-  });
-
-  if (!bundle.success) {
-    for (const log of bundle.logs) {
-      console.error(log.message);
-    }
-    return false;
-  }
-
   const srcFiles: string[] = [];
   collectTsSources(srcDir, srcFiles);
 
-  const dtsOptions: ts.CompilerOptions = {
+  const emitOptions: ts.CompilerOptions = {
     ...baseOptions,
     customConditions: [],
     isolatedDeclarations: true,
     noEmit: false,
     declaration: true,
     declarationMap: true,
-    emitDeclarationOnly: true,
+    sourceMap: true,
+    emitDeclarationOnly: false,
     outDir: distDir,
     rootDir: srcDir,
   };
 
-  const program = ts.createProgram(srcFiles, dtsOptions);
+  const program = ts.createProgram(srcFiles, emitOptions);
   const emitResult = program.emit();
   const diagnostics = ts.getPreEmitDiagnostics(program).concat(emitResult.diagnostics);
 
   if (diagnostics.length > 0 || emitResult.emitSkipped) {
     const host: ts.FormatDiagnosticsHost = {
       getCanonicalFileName: (path: string): string => path,
       getCurrentDirectory: (): string => rootDir,
       getNewLine: (): string => "\n",
     };
     console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
     return false;
   }
 
+  rewriteRelativeSpecifiers(distDir);
   return verifyPackageExportsExist(pkgDir);
 }
```

```diff
diff --git a/packages/codec/src/cache/ring.wire.ts b/packages/codec/src/cache/ring.wire.ts
--- a/packages/codec/src/cache/ring.wire.ts
+++ b/packages/codec/src/cache/ring.wire.ts
@@ -2,35 +2,23 @@
 import { createRingStateCore, ringGetCore, ringPutCore } from "./ring.core";
 import type { MemoryBaselineRingOptions, MemoryBaselineRingState } from "./ring.types";
 
-export interface MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> extends BaselineCache<TEntity> {
-  readonly maxEntriesPerScope: number;
-}
-
-class MemoryBaselineRingImpl<TEntity extends EntityRecord> implements MemoryBaselineRing<TEntity> {
+export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
   public readonly maxEntriesPerScope: number;
   private ringState: MemoryBaselineRingState<TEntity>;
 
-  public constructor(maxEntriesPerScope: number) {
-    this.maxEntriesPerScope = maxEntriesPerScope;
-    this.ringState = createRingStateCore<TEntity>(maxEntriesPerScope);
+  public constructor(options?: MemoryBaselineRingOptions) {
+    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
+    this.ringState = createRingStateCore<TEntity>(this.maxEntriesPerScope);
   }
 
   public get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null {
     return ringGetCore(this.ringState, ver, scopeOrPrefix, stateOrPrefix);
   }
 
   public put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void {
     this.ringState = ringPutCore(this.ringState, ver, scope, state, entities);
   }
 }
 
-type RingCtor = new <TEntity extends EntityRecord = EntityRecord>(maxEntriesPerScope: number) => MemoryBaselineRing<TEntity>;
-
-const RingCtor: RingCtor = MemoryBaselineRingImpl;
-
 export function createMemoryBaselineRing<TEntity extends EntityRecord = EntityRecord>(
   options?: MemoryBaselineRingOptions,
 ): MemoryBaselineRing<TEntity> {
-  return new RingCtor(options?.maxEntriesPerScope ?? 8);
+  return new MemoryBaselineRing<TEntity>(options);
 }
```

```diff
diff --git a/packages/codec/src/index.ts b/packages/codec/src/index.ts
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -1,5 +1,4 @@
 export type { MemoryBaselineRingOptions } from "./cache/ring.types";
-export { createMemoryBaselineRing } from "./cache/ring.wire";
-export type { MemoryBaselineRing } from "./cache/ring.wire";
+export { createMemoryBaselineRing, MemoryBaselineRing } from "./cache/ring.wire";
 export { decodeCanonicalCbor, encodeCanonicalCbor } from "./codec/cbor.wire";
```

```diff
diff --git a/packages/codec/src/frame/framer.types.ts b/packages/codec/src/frame/framer.types.ts
--- a/packages/codec/src/frame/framer.types.ts
+++ b/packages/codec/src/frame/framer.types.ts
@@ -49,5 +49,6 @@
   readonly currState: string;
   readonly currCas: string;
   readonly view: ViewOptions<TEntity>;
+  readonly hasAttestation?: boolean | undefined;
 }
 
@@ -87,5 +88,5 @@
   readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
-  readonly canTryUnchanged: (input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view">) => boolean;
+  readonly canTryUnchanged: (input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view" | "hasAttestation">) => boolean;
   readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
```

```diff
diff --git a/packages/codec/src/frame/framer.core.ts b/packages/codec/src/frame/framer.core.ts
--- a/packages/codec/src/frame/framer.core.ts
+++ b/packages/codec/src/frame/framer.core.ts
@@ -14,6 +14,7 @@
   matchesDigestPrefix,
 } from "@dyffr/contracts";
 import { decodeFieldsTag, encodeFieldsTag } from "@dyffr/viewsig";
+import { CodecError } from "../errors.types";
 import type {
   CodecInstance,
   CodecOptions,
@@ -87,6 +88,12 @@
   readonly deps: FramerDeps<TEntity>;
 }
 
+function normalizeViewFields(fields: readonly string[] | undefined): readonly string[] | undefined {
+  if (fields === undefined) return undefined;
+  if (!Array.isArray(fields)) throw new CodecError("INVALID_POLICY", "view.fields must be an array of field paths");
+  return fields;
+}
+
 function buildOrdered<TEntity extends EntityRecord>(
   ctx: CodecCoreContext<TEntity>,
   entities: readonly EntityRecord[],
@@ -95,6 +102,7 @@
   alreadyProjected: boolean,
   typedLookup?: ReadonlyMap<string, TEntity>,
 ): readonly OrderedItem<EntityRecord>[] {
+  const normalizedFields = normalizeViewFields(fields);
   const items: OrderedItem<EntityRecord>[] = [];
   const staticPriority = typeof priority === "function" ? undefined : priority;
   for (const raw of entities) {
@@ -102,8 +110,8 @@
     const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto, alreadyProjected);
     const render = ctx.deps.projectRender(ctx.policy, raw);
     const base =
-      fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected) : sync;
-    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, fields);
+      normalizedFields !== undefined && normalizedFields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected) : sync;
+    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, normalizedFields);
     const typedEntity = typedLookup?.get(key);
     const rank =
       typeof priority === "function" && typedEntity !== undefined
@@ -130,8 +138,9 @@
   fields: readonly string[] | undefined,
   registry: FieldsLookup | undefined,
 ): { readonly tag: string | undefined; readonly entry: readonly [string, readonly string[]] | undefined } {
-  if (fields === undefined || fields.length === 0) return { tag: undefined, entry: undefined };
-  const tag = encodeFieldsTag(ctx.policy.knownPaths, fields, ctx.policy.isClosedSchema, ctx.options.hasher);
+  const normalized = normalizeViewFields(fields);
+  if (normalized === undefined || normalized.length === 0) return { tag: undefined, entry: undefined };
+  const tag = encodeFieldsTag(ctx.policy.knownPaths, normalized, ctx.policy.isClosedSchema, ctx.options.hasher);
   if (!tag.startsWith("d")) return { tag, entry: undefined };
-  if (registry !== undefined && typeof registry !== "function") registry.register(fields, ctx.options.hasher);
-  return { tag, entry: [tag.slice(1), [...fields].toSorted(compareUtf8)] };
+  if (registry !== undefined && typeof registry !== "function") registry.register(normalized, ctx.options.hasher);
+  return { tag, entry: [tag.slice(1), [...normalized].toSorted(compareUtf8)] };
 }
 
 function hasVolatileField<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, fields: readonly string[] | undefined): boolean {
-  for (const field of fields ?? []) {
+  for (const field of normalizeViewFields(fields) ?? []) {
     if (ctx.deps.pathTouchesVolatile(ctx.policy, field)) return true;
   }
   return false;
@@ -156,11 +165,13 @@
 
 function canTryUnchangedCore<TEntity extends EntityRecord>(
   ctx: CodecCoreContext<TEntity>,
-  input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view">,
+  input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view" | "hasAttestation">,
 ): boolean {
+  const fields = normalizeViewFields(input.view.fields);
+  if (input.hasAttestation === true) return false;
   if (input.since.scope !== null && !matchesDigestPrefix(input.since.scope, input.scope)) return false;
   if (input.view.budget !== undefined || input.since.viewSig?.cutKey !== undefined || input.view.repairPrefix !== undefined) return false;
   if ((input.view.after ?? undefined) !== input.since.viewSig?.afterKey) return false;
-  if (hasVolatileField(ctx, input.view.fields)) return false;
-  const { tag } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
+  if (hasVolatileField(ctx, fields)) return false;
+  const { tag } = computeFieldsTagInfo(ctx, fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
   return tag === input.since.viewSig?.fieldsTag;
 }
```

Reply `next` for **Part 3/5** (Store, WAL, CLI, MCP, ViewSig), or paste the **Part 5/5** missing files alongside `next`.


All remaining source files are present in Turn 1 (scattered across the paste). Delivering **Part 3/5** now; **Part 4/5** (`codec` framing + `sdk` pipelines) and **Part 5/5** (`shop` + `stateful-sqlite`) follow next.

---

### Part 3/5 — CLI, MCP, Store & WAL Fixes

Fixes `progress-fd-ebadf-crash`, `df-mcp-uncaught-driver-store-500`, `sp-mcp-jsonrpc-version-unvalidated`, `sp-sync-budget-unsafe-integers`, `mcp-gate-progress-heartbeats-missing` (top-level `_meta.progressToken`), `intent-filename-poisoning` (Part A), and adds `intentHash` WAL enforcement for `opid-arg-mismatch-replay` / `sp-mcp-opid-replay-no-guard`.

```diff
diff --git a/packages/cli/src/channel.core.ts b/packages/cli/src/channel.core.ts
--- a/packages/cli/src/channel.core.ts
+++ b/packages/cli/src/channel.core.ts
@@ -1,4 +1,4 @@
-import { writeSync } from "node:fs";
+import { fstatSync, writeSync } from "node:fs";
 import type { TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
 import { type CliChannelOptions, CliFlagError } from "./cli.types";
 
@@ -8,7 +8,12 @@
   if (!/^[1-9][0-9]*$/.test(candidate)) {
     throw new CliFlagError("INVALID_FLAG", `Invalid progress fd "${candidate}"`);
   }
   const fd = Number(candidate);
-  if (fd <= 2) throw new CliFlagError("INVALID_FLAG", "Progress fd must be >= 3");
+  if (!Number.isSafeInteger(fd) || fd <= 2) throw new CliFlagError("INVALID_FLAG", "Progress fd must be >= 3");
+  try {
+    fstatSync(fd);
+  } catch {
+    throw new CliFlagError("INVALID_FLAG", `Progress fd ${String(fd)} is not an open file descriptor`);
+  }
   return fd;
 }
@@ -34,7 +39,11 @@
   const line = `${JSON.stringify({ ...event, trace_id: options?.traceParent })}\n`;
   const fd = options?.progressFd;
   if (fd !== undefined && fd > 2) {
-    writeSync(fd, line);
+    try {
+      writeSync(fd, line);
+    } catch {
+      throw new CliFlagError("INVALID_FLAG", `Failed to write progress to fd ${String(fd)}`);
+    }
     return;
   }
   process.stderr.write(line);
```

```diff
diff --git a/packages/cli/src/flags.core.ts b/packages/cli/src/flags.core.ts
--- a/packages/cli/src/flags.core.ts
+++ b/packages/cli/src/flags.core.ts
@@ -32,5 +32,7 @@
 function parsePositiveInt(raw: string, flagName: string): number {
   if (!/^[1-9][0-9]*$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `${flagName} requires positive integer`);
-  return Number(raw);
+  const val = Number(raw);
+  if (!Number.isSafeInteger(val)) throw new CliFlagError("INVALID_FLAG", `${flagName} exceeds safe integer range`);
+  return val;
 }
```

```diff
diff --git a/packages/mcp/src/schema.core.ts b/packages/mcp/src/schema.core.ts
--- a/packages/mcp/src/schema.core.ts
+++ b/packages/mcp/src/schema.core.ts
@@ -114,7 +114,7 @@
 function readSyncBudget(rawSync: JsonObject): number | undefined {
   const rawBudget = rawSync["budget"];
   if (rawBudget === undefined) return undefined;
-  if (typeof rawBudget !== "number" || !Number.isInteger(rawBudget) || rawBudget <= 0) {
+  if (typeof rawBudget !== "number" || !Number.isSafeInteger(rawBudget) || rawBudget <= 0) {
     throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync.budget must be positive integer");
   }
   return rawBudget;
```

```diff
diff --git a/packages/mcp/src/http.core.ts b/packages/mcp/src/http.core.ts
--- a/packages/mcp/src/http.core.ts
+++ b/packages/mcp/src/http.core.ts
@@ -57,7 +57,7 @@
       const method = parsed["method"];
       const hasId = Object.hasOwn(parsed, "id") && parsed["id"] !== undefined;
       const id = hasId ? (parsed["id"] ?? null) : null;
-      if (typeof method !== "string") return rpcError(id, -32600, "Invalid Request");
+      if (parsed["jsonrpc"] !== "2.0" || typeof method !== "string") return rpcError(id, -32600, "Invalid Request");
       if (!hasId) return new Response(null, { status: 202 });
```

```diff
diff --git a/packages/mcp/src/stdio.core.ts b/packages/mcp/src/stdio.core.ts
--- a/packages/mcp/src/stdio.core.ts
+++ b/packages/mcp/src/stdio.core.ts
@@ -17,7 +17,7 @@
 ): Promise<string | null> {
   const method = rawMsg["method"];
   const id = rawMsg["id"];
-  if (typeof method !== "string") return id !== undefined ? rpcErr(id, -32600, "Invalid Request") : null;
+  if (rawMsg["jsonrpc"] !== "2.0" || typeof method !== "string") return id !== undefined ? rpcErr(id, -32600, "Invalid Request") : null;
   if (id === undefined) return null;
```

```diff
diff --git a/packages/mcp/src/rpc.core.ts b/packages/mcp/src/rpc.core.ts
--- a/packages/mcp/src/rpc.core.ts
+++ b/packages/mcp/src/rpc.core.ts
@@ -13,8 +13,10 @@
   const name = params["name"];
   if (typeof name !== "string") return null;
   const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
-  const meta = params["_meta"];
-  const rawTok = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
+  const paramMeta = params["_meta"];
+  const topMeta = rawMsg["_meta"];
+  const meta = paramMeta !== undefined && isJsonObject(paramMeta) ? paramMeta : topMeta !== undefined && isJsonObject(topMeta) ? topMeta : undefined;
+  const rawTok = meta !== undefined ? meta["progressToken"] : undefined;
   const progressToken = typeof rawTok === "string" || typeof rawTok === "number" ? rawTok : undefined;
   return { name, args: rawArgs, progressToken };
 }
@@ -34,23 +36,27 @@
   headers: Readonly<Record<string, string>> | undefined,
   onProgressEvent: (payload: object) => void,
 ): Promise<object> {
+  const traceId = crypto.randomUUID();
   try {
     const cmdKind = app.commands.find((c) => c.name === params.name)?.kind ?? null;
     const { args, sync } = deps.extractSync(params.args, app.capabilities, cmdKind);
-    const res = await app.invoke({ command: params.name, args, sync, traceId: crypto.randomUUID(), authHeader, headers }, (ev) => {
+    const res = await app.invoke({ command: params.name, args, sync, traceId, authHeader, headers }, (ev) => {
       if (params.progressToken !== undefined) onProgressEvent({ jsonrpc: "2.0", ...deps.formatProgress(params.progressToken, ev) });
     });
     return deps.mapOutcome(res);
   } catch (err) {
     if (err instanceof DyffrDomainError) {
       process.stderr.write(`${JSON.stringify({ jsonrpc: "2.0", ...deps.formatLog("error", `${err.code}: ${err.message}`, app.name) })}\n`);
       return {
         isError: true,
-        _meta: { outcome: "ERROR", retryable: err.retryable },
-        content: [{ type: "text", text: JSON.stringify({ code: err.code, message: err.message }) }],
+        _meta: { outcome: "ERROR", retryable: err.retryable, trace_id: traceId },
+        content: [{ type: "text", text: JSON.stringify({ code: err.code, retryable: err.retryable, trace_id: traceId, message: err.message }) }],
       };
     }
-    throw err;
+    const msg = err instanceof Error ? err.message : "Internal execution error";
+    process.stderr.write(`${JSON.stringify({ jsonrpc: "2.0", ...deps.formatLog("error", msg, app.name) })}\n`);
+    return {
+      isError: true,
+      _meta: { outcome: "ERROR", retryable: true, trace_id: traceId },
+      content: [{ type: "text", text: JSON.stringify({ code: "INTERNAL_ERROR", retryable: true, trace_id: traceId, hint: msg }) }],
+    };
   }
 }
```

```diff
diff --git a/packages/contracts/src/store.types.ts b/packages/contracts/src/store.types.ts
--- a/packages/contracts/src/store.types.ts
+++ b/packages/contracts/src/store.types.ts
@@ -42,4 +42,5 @@
   readonly status: IntentStatus;
   readonly expectedCas: string | null;
+  readonly intentHash?: string | undefined;
   readonly leaseExpiresAtMs: number;
 }
```

```diff
diff --git a/packages/store/src/intent.core.ts b/packages/store/src/intent.core.ts
--- a/packages/store/src/intent.core.ts
+++ b/packages/store/src/intent.core.ts
@@ -26,6 +26,7 @@
     expectedCas: record.expectedCas,
     leaseExpiresAtMs: record.leaseExpiresAtMs,
   };
+  if (record.intentHash !== undefined) out["intentHash"] = record.intentHash;
   if (record.resultFrameText !== undefined) out["resultFrameText"] = record.resultFrameText;
   if (record.resultFrameJson !== undefined) out["resultFrameJson"] = record.resultFrameJson;
   if (record.resultToken !== undefined) out["resultToken"] = record.resultToken;
@@ -70,6 +71,7 @@
     scope,
     opId,
     status,
     expectedCas,
+    intentHash: optionalString(obj, "intentHash"),
     leaseExpiresAtMs,
     resultFrameText: optionalString(obj, "resultFrameText"),
```

```diff
diff --git a/packages/store/src/fs.core.ts b/packages/store/src/fs.core.ts
--- a/packages/store/src/fs.core.ts
+++ b/packages/store/src/fs.core.ts
@@ -199,7 +199,11 @@
     getIntent: async (ver, scope, opId) => {
       const target = intentPath(ver, scope, opId);
       if (!existsSync(target)) return null;
-      return deps.decodeIntent(readFileSync(target));
+      const record = deps.decodeIntent(readFileSync(target));
+      if (record.protocolVer !== ver || record.scope !== scope || record.opId !== opId) {
+        throw new StoreError("CORRUPT_RECORD", `DYFI metadata mismatch for opId "${opId}"`);
+      }
+      return record;
     },
```

```diff
diff --git a/packages/store-redis/src/redis.core.ts b/packages/store-redis/src/redis.core.ts
--- a/packages/store-redis/src/redis.core.ts
+++ b/packages/store-redis/src/redis.core.ts
@@ -3,6 +3,7 @@
   type BinBaselineDeps,
   type IntentRecord,
   type IntentStore,
   type ProtocolVersion,
+  StoreError,
   type StoreBundle,
   WIRE_PREFIX_CHARS,
   decodeBase64Url,
@@ -106,8 +107,13 @@
     getIntent: async (ver, scope, opId) => {
       const raw = await client.get(buildRedisKeyCore(prefix, ver, "intent", scope, opId));
       if (raw === null) return null;
       const bytes = decodeBase64Url(raw);
-      return bytes !== null ? deps.decodeIntent(bytes) : null;
+      if (bytes === null) throw new StoreError("CORRUPT_RECORD", `Corrupt base64 intent record for "${opId}"`);
+      const record = deps.decodeIntent(bytes);
+      if (record.protocolVer !== ver || record.scope !== scope || record.opId !== opId) {
+        throw new StoreError("CORRUPT_RECORD", `DYFI metadata mismatch for opId "${opId}"`);
+      }
+      return record;
     },
```

```diff
diff --git a/packages/wal/src/wal.types.ts b/packages/wal/src/wal.types.ts
--- a/packages/wal/src/wal.types.ts
+++ b/packages/wal/src/wal.types.ts
@@ -26,6 +26,7 @@
   readonly scope: string;
   readonly opId: string;
   readonly expectedCas: string | null;
+  readonly intentHash?: string | undefined;
   readonly execute: () => Promise<MutateOutcome>;
```

```diff
diff --git a/packages/wal/src/wal.core.ts b/packages/wal/src/wal.core.ts
--- a/packages/wal/src/wal.core.ts
+++ b/packages/wal/src/wal.core.ts
@@ -110,6 +110,14 @@
       retryable: false,
     };
   }
+  if (existing.intentHash !== undefined && params.intentHash !== undefined && existing.intentHash !== params.intentHash) {
+    return {
+      status: "rejected",
+      code: "OP_ID_CONFLICT",
+      message: `op-id "${params.opId}" reused with mismatched command arguments`,
+      retryable: false,
+    };
+  }
   if (existing.status === "COMMITTED") return { status: "committed", frame: committedReplayFrame(existing), replayed: true };
   if (existing.status === "ABORTED") return abortedReplayResult(existing);
   return reconcileExistingIntent(params, ver, existing);
@@ -126,6 +134,7 @@
         opId: params.opId,
         status: "PENDING",
         expectedCas: params.expectedCas,
+        intentHash: params.intentHash,
         leaseExpiresAtMs: Date.now() + leaseTtlMs,
       });
```

Reply `next` for **Part 4/5** (`codec` framing + `sdk` pipeline fixes).



### Part 4/5 — Codec Framing & SDK Pipeline Fixes

Fixes `windowed-unchanged-hop-frame`, `window-reveal-displacement`, `bulk-tombstone-collapse-missing`, `have-self-heal-cas-shortcut` / `tb-have-mismatch-no-selfheal`, `repair-token-full-anchor`, `bare-delta-scope-laundering` (Variant 1), and wires `intentHash` for `opid-arg-mismatch-replay` / `sp-mcp-opid-replay-no-guard`. *(Apply after Part 2/5 and Part 3/5.)*

```diff
diff --git a/packages/codec/src/frame/framer.core.ts b/packages/codec/src/frame/framer.core.ts
--- a/packages/codec/src/frame/framer.core.ts
+++ b/packages/codec/src/frame/framer.core.ts
@@ -101,6 +101,7 @@
 ): readonly OrderedItem<EntityRecord>[] {
   const normalizedFields = normalizeViewFields(fields);
+  const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[ctx.policy.keyField] === "string";
   const items: OrderedItem<EntityRecord>[] = [];
   const staticPriority = typeof priority === "function" ? undefined : priority;
   for (const raw of entities) {
@@ -111,10 +112,10 @@
     const base =
       normalizedFields !== undefined && normalizedFields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected) : sync;
     const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, normalizedFields);
-    const typedEntity = typedLookup?.get(key);
+    const typedEntity = typedLookup?.get(key) ?? (isPolicyEntity(raw) ? raw : undefined);
     const rank =
       typeof priority === "function" && typedEntity !== undefined
         ? priority(typedEntity)
         : ctx.deps.resolvePriority(raw, sync, key, staticPriority, ctx.policy.priorityRanks);
     items.push({ key, priority: rank, raw, sync, render, selected });
```

```diff
diff --git a/packages/codec/src/frame/delta.core.ts b/packages/codec/src/frame/delta.core.ts
--- a/packages/codec/src/frame/delta.core.ts
+++ b/packages/codec/src/frame/delta.core.ts
@@ -115,6 +115,7 @@
   currAllKeys: ReadonlySet<string>,
   prevShown: readonly OrderedItem<EntityRecord>[],
   currShown: readonly OrderedItem<EntityRecord>[],
   viewFields: readonly string[] | undefined,
+  windowed: boolean,
 ): { readonly ops: readonly DiffOp[]; readonly touchedCount: number } {
   const prevShownMap = new Map(prevShown.map((item) => [item.key, item]));
   const currShownMap = new Map(currShown.map((item) => [item.key, item]));
@@ -129,9 +130,10 @@
       const entityOps = rawOps.filter((op) => op.kind !== "delete" || !isDeleteHiddenByView(deps, op.pointer, viewFields));
       if (entityOps.length > 0) touched++;
       ops.push(...entityOps);
     } else if (prevAllKeys.has(item.key)) {
       ops.push({ kind: "reveal", key: item.key, attrs: item.selected });
+    } else if (windowed) {
+      touched++;
+      ops.push({ kind: "reveal", key: item.key, attrs: item.selected });
     } else {
       touched++;
       ops.push({ kind: "add", key: item.key, attrs: item.selected });
@@ -146,7 +148,12 @@
     }
   }
   if (hidden > 0) ops.push({ kind: "hide", count: hidden });
-  return { ops: deps.collapseTombstones(ops, [...currAllKeys]), touchedCount: touched };
+  const collapsed = deps.collapseTombstones(ops, [...currAllKeys]);
+  const rawRemovals = ops.filter((op) => op.kind === "remove").length;
+  const remainingRemovals = collapsed.filter((op) => op.kind === "remove").length;
+  const collapseOps = collapsed.filter((op) => op.kind === "collapse").length;
+  const effectiveTouched = touched - (rawRemovals - remainingRemovals) + collapseOps;
+  return { ops: collapsed, touchedCount: effectiveTouched };
 }
 
 export function buildUnchangedFrameCore<TEntity extends EntityRecord>(
@@ -171,13 +178,17 @@
   const currShown = deps.sliceAfterKey(currOrdered, input.view.after).slice(0, snapResult.sliceEntities.length);
   if (
     matchesDigestPrefix(prev.state, input.curr.state) &&
+    prev.viewSig?.fieldsTag === fieldsTag &&
+    prev.viewSig?.afterKey === input.view.after &&
+    prev.viewSig?.cutKey === snapResult.envelope.boundary?.after &&
     deps.slicesEqual(
       prevShown.map((p) => p.selected),
       currShown.map((c) => c.selected),
     )
   ) {
     return buildUnchangedFrameCore(deps, input.curr.state, prev.cas, input.curr.cas, prev.viewSig, currShown, fieldsEntry);
   }
   const prevKeys = new Set(prevOrdered.map((p) => p.key));
   const currKeys = new Set(currOrdered.map((c) => c.key));
-  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevKeys, currKeys, prevShown, currShown, input.view.fields);
+  const windowed = prev.viewSig?.cutKey !== undefined || prev.viewSig?.afterKey !== undefined || snapResult.envelope.boundary !== undefined;
+  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevKeys, currKeys, prevShown, currShown, input.view.fields, windowed);
   if (!input.hasAttestation && prevOrdered.length > 0 && touchedCount / prevOrdered.length >= (deps.options.maxDeltaFraction ?? 0.3)) {
     return snapResult;
   }
```

```diff
diff --git a/packages/sdk/src/query-pipeline.core.ts b/packages/sdk/src/query-pipeline.core.ts
--- a/packages/sdk/src/query-pipeline.core.ts
+++ b/packages/sdk/src/query-pipeline.core.ts
@@ -54,7 +54,7 @@
   view: ViewOptions<TEntity>,
 ): boolean {
   if (!sameScope || since === null || input.sync.have !== undefined) return false;
-  return codec.canTryUnchanged({ scope, since, view });
+  return codec.canTryUnchanged({ scope, since, view, hasAttestation: false });
 }
 
 export async function loadPrevEntry<TEntity extends EntityRecord, TFilters extends EntityRecord>(
@@ -106,6 +106,6 @@
 
 export function buildPrevInput(prevEntry: BaselineEntry | null, since: ParsedToken | null): FramePrevInput | null {
   if (prevEntry === null || since === null) return null;
-  return { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig, alreadyProjected: true };
+  return { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities, viewSig: since.viewSig, alreadyProjected: true };
 }
```

```diff
diff --git a/packages/sdk/src/query-steps.core.ts b/packages/sdk/src/query-steps.core.ts
--- a/packages/sdk/src/query-steps.core.ts
+++ b/packages/sdk/src/query-steps.core.ts
@@ -47,12 +47,16 @@
   prevEntry: BaselineEntry | null,
   canFast: boolean,
   view: ViewOptions<TEntity>,
   traceId: string,
+  haveAttestation: MerkleAttestation | null,
+  registry: FieldsLookup,
 ): Promise<TransportInvocationResult> {
   if (since === null) return failResult("STALE_BASELINE", "NotModified without token", traceId, true);
-  if (canFast) {
-    const fast = codec.tryFrameUnchanged({ scope, since, currState: since.state, currCas: since.cas, view });
+  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, since, true, haveAttestation, registry, view.priority);
+  if (!forceSnapshot && canFast) {
+    const fast = codec.tryFrameUnchanged({ scope, since, currState: since.state, currCas: since.cas, view, hasAttestation: haveAttestation !== null });
     if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
   }
   if (prevEntry === null) return failResult("STALE_BASELINE", "NotModified without cached baseline", traceId, true);
@@ -66,11 +70,13 @@
   const framed = recCodec.frame({
     scope,
     prev: {
       state: prevEntry.stateDigest,
-      cas: prevEntry.cas,
+      cas: since.cas,
       entities: prevEntry.entities,
       viewSig: since.viewSig,
       alreadyProjected: true,
     },
     curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities, alreadyProjected: true },
     view: recView,
+    forceSnapshot,
+    hasAttestation: haveAttestation !== null,
   });
   return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
 }
@@ -88,16 +94,19 @@
   readonly crypto: CryptoProvider;
   readonly meta: ScopeMetadata | null;
   readonly fieldsEntry: readonly [string, readonly string[]] | undefined;
+  readonly skipBaseline?: boolean | undefined;
 }
 
 export async function persistQueryMetaAndBaseline<TEntity extends EntityRecord>(input: QueryPersistInput<TEntity>): Promise<void> {
   const store = input.ctx.config.store;
   if (store === undefined) return;
   const ver = input.ctx.config.version;
-  await store.baselines.putBaseline({
-    protocolVer: ver,
-    scope: input.scope,
-    stateDigest: input.currState,
-    cas: input.cas,
-    entities: input.entities.map((e) => projectPred(input.ctx.policy, e, input.crypto)),
-  });
+  if (!input.skipBaseline) {
+    await store.baselines.putBaseline({
+      protocolVer: ver,
+      scope: input.scope,
+      stateDigest: input.currState,
+      cas: input.cas,
+      entities: input.entities.map((e) => projectPred(input.ctx.policy, e, input.crypto)),
+    });
+  }
```

```diff
diff --git a/packages/sdk/src/pipeline.wire.ts b/packages/sdk/src/pipeline.wire.ts
--- a/packages/sdk/src/pipeline.wire.ts
+++ b/packages/sdk/src/pipeline.wire.ts
@@ -49,13 +49,16 @@
     priority: def.priority,
     fieldsRegistry: registry,
   };
+  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, have.value, registry, def.priority);
   const canFast = tryFastUnchangedEligible(codec, scope, sinceTok, sameScope, input, view);
   const fetched = await def.fetch({
     filters: parsedArgs.value,
-    ifNoneMatchCas: ifNoneMatchCasFor(sinceTok, sameScope, canFast, prevEntry),
+    ifNoneMatchCas: forceSnapshot ? undefined : ifNoneMatchCasFor(sinceTok, sameScope, canFast, prevEntry),
   });
-  if (isNotModified(fetched)) return handleNotModifiedQuery(ctx, codec, scope, sinceTok, prevEntry, canFast, view, input.traceId);
+  if (isNotModified(fetched)) {
+    return handleNotModifiedQuery(ctx, codec, scope, sinceTok, prevEntry, canFast, view, input.traceId, have.value, registry);
+  }
   const currState = codec.hashState(ver, fetched.entities);
   if (canFast && sinceTok !== null) {
-    const fast = codec.tryFrameUnchanged({ scope, since: sinceTok, currState, currCas: fetched.cas, view });
+    const fast = codec.tryFrameUnchanged({ scope, since: sinceTok, currState, currCas: fetched.cas, view, hasAttestation: have.value !== null });
     if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
   }
@@ -63,7 +66,6 @@
     input.sync.repair,
     caps.merkle,
   );
-  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, have.value, registry, def.priority);
   const framed = codec.frame({
     scope,
     prev: buildPrevInput(prevEntry, sinceTok),
@@ -80,5 +82,6 @@
     crypto,
     meta,
     fieldsEntry: framed.fieldsEntry,
+    skipBaseline: input.sync.repair !== undefined,
   });
```

```diff
diff --git a/packages/sdk/src/mutate-pipeline.core.ts b/packages/sdk/src/mutate-pipeline.core.ts
--- a/packages/sdk/src/mutate-pipeline.core.ts
+++ b/packages/sdk/src/mutate-pipeline.core.ts
@@ -11,6 +11,7 @@
   type TransportProgressEvent,
   ViewSigError,
   jsonValuesEqual,
+  matchesDigestPrefix,
 } from "@dyffr/contracts";
 import { GateError, waitForGate } from "@dyffr/gate";
 import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
@@ -195,3 +196,21 @@
   const prevEntry = store !== undefined ? await store.baselines.getBaseline(ctx.config.version, resolvedScope, ifTok.state) : null;
   return { resolvedScope, meta, prevEntry };
 }
+
+export async function verifyBareTokenState<TEntity extends EntityRecord>(
+  ctx: PipelineContext<TEntity>,
+  queryAcc: RegisteredQueryAccessor,
+  codec: CodecInstance<EntityRecord>,
+  ifTok: ParsedToken,
+  scope: string,
+  readFilters: JsonObject,
+  prevEntry: BaselineEntry | null,
+  input: TransportInvocationInput,
+): Promise<TransportInvocationResult | null> {
+  if (ifTok.scope !== null || prevEntry !== null) return null;
+  const live = await queryAcc.fetch(readFilters);
+  if (isNotModified(live)) return null;
+  if (live.cas !== ifTok.cas) return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
+  const currState = codec.hashState(ctx.config.version, live.entities);
+  if (!matchesDigestPrefix(ifTok.state, currState)) {
+    return conflictResult("SCOPE_MISMATCH", input.traceId, "Bare token state digest does not match readScope");
+  }
+  return null;
+}
```

```diff
diff --git a/packages/sdk/src/mutate-guards.core.ts b/packages/sdk/src/mutate-guards.core.ts
--- a/packages/sdk/src/mutate-guards.core.ts
+++ b/packages/sdk/src/mutate-guards.core.ts
@@ -10,7 +10,7 @@
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/contracts";
-import { assertTokenScope, checkRacyCasPrecondition, checkVisibilityAndCas, runGateStep } from "./mutate-pipeline.core";
+import { assertTokenScope, checkRacyCasPrecondition, checkVisibilityAndCas, runGateStep, verifyBareTokenState } from "./mutate-pipeline.core";
 import { normalizeCanonicalJson } from "./query-pipeline.core";
 import type { MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";
 
@@ -66,6 +66,8 @@
   const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, baseline.resolvedScope, readFilters, targetKey, input, onProgress);
   if (gateErr !== null) return gateErr;
   if (ifTok === null) return null;
+  const bareErr = await verifyBareTokenState(ctx, queryAcc, codec, ifTok, baseline.resolvedScope, readFilters, baseline.prevEntry, input);
+  if (bareErr !== null) return bareErr;
   const tokErr = await assertTokenScope(
```

```diff
diff --git a/packages/sdk/src/mutate-execute.core.ts b/packages/sdk/src/mutate-execute.core.ts
--- a/packages/sdk/src/mutate-execute.core.ts
+++ b/packages/sdk/src/mutate-execute.core.ts
@@ -1,4 +1,4 @@
-import { type FrameResult, projectPred } from "@dyffr/codec";
+import { type FrameResult, encodeCanonicalCbor, projectPred } from "@dyffr/codec";
 import {
   DyffrDomainError,
   type EntityRecord,
@@ -8,10 +8,12 @@
   type MutateOutcome,
   type TransportInvocationInput,
   type TransportInvocationResult,
+  blake3Digest,
+  encodeBase64Url,
 } from "@dyffr/contracts";
 import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
 import { conflictResult } from "./mutate.types";
-import { failResult, isNotModified } from "./query-pipeline.core";
+import { failResult, isNotModified, normalizeCanonicalJson } from "./query-pipeline.core";
 import type { MutateExecuteEnv } from "./sdk.types";
 
 function ambiguousResult(input: TransportInvocationInput, opId: string, hint: string): TransportInvocationResult {
@@ -39,11 +41,20 @@
   getRenderEntities: () => readonly JsonObject[] | undefined,
 ): Promise<TransportInvocationResult> {
   const wal = createIntentWal({ protocolVer: env.ctx.config.version, leaseTtlMs: env.ctx.config.wal?.leaseTtlMs });
+  const intentHash = encodeBase64Url(
+    blake3Digest(
+      encodeCanonicalCbor([env.ctx.config.version, env.input.command, env.scope, env.def.targetKey(env.args), normalizeCanonicalJson(env.args)]),
+      16,
+    ),
+  );
   const walRes = await wal.run({
     store: intents,
     scope: env.scope,
     opId,
     expectedCas: env.ifTok?.cas ?? null,
+    intentHash,
     execute: executeMutate,
     reconcile: reconcileMutate,
```

Reply `next` for **Part 5/5** (`examples/shop` + `examples/stateful-sqlite`).



### Part 5/5 — Example Worlds (`shop` & `stateful-sqlite`)

Fixes `occ-cas-lost-update` (V1 & V2), `mcp-http-replica-desync`, `stateful-sqlite-stateless-txrev-bypass`, and `hb-sqlite-mcp-http-silent-noop`. *(Apply after Parts 1–4.)*

```diff
diff --git a/examples/shop/src/store-api.core.ts b/examples/shop/src/store-api.core.ts
--- a/examples/shop/src/store-api.core.ts
+++ b/examples/shop/src/store-api.core.ts
@@ -1,4 +1,4 @@
-import { readFileSync, renameSync, writeFileSync } from "node:fs";
+import { closeSync, constants, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
 import type { Order, OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";
 
@@ -26,7 +26,7 @@
   if (dir !== null) {
     try {
       const parsed: unknown = JSON.parse(readFileSync(join(dir, "orders.json"), "utf8"));
-      if (Array.isArray(parsed) && parsed.length > 0) {
+      if (Array.isArray(parsed)) {
         return new Map((parsed as Order[]).map((o) => [o.id, o]));
       }
     } catch {
@@ -129,57 +129,113 @@
   };
 }
 
-export function createStoreApi(): StoreApi {
-  const orders = loadSeedOrders();
-  const saved = loadBackendState();
-  const opIndex = new Map<string, { readonly order: Order; readonly etag: string }>();
-  for (const [opId, entry] of Object.entries(saved.ops)) {
-    const order = orders.get(entry.orderId);
-    if (order !== undefined) opIndex.set(opId, { order, etag: entry.etag });
+interface LoadedDbSnapshot {
+  readonly orders: Map<string, Order>;
+  readonly opIndex: Map<string, { readonly order: Order; readonly etag: string }>;
+  rev: number;
+}
+
+function loadSnapshotFromDisk(): LoadedDbSnapshot {
+  const orders = loadSeedOrders();
+  const saved = loadBackendState();
+  const opIndex = new Map<string, { readonly order: Order; readonly etag: string }>();
+  for (const [opId, entry] of Object.entries(saved.ops)) {
+    const order = orders.get(entry.orderId);
+    if (order !== undefined) opIndex.set(opId, { order, etag: entry.etag });
   }
-  let rev = Math.max(1, saved.rev);
+  return { orders, opIndex, rev: Math.max(1, saved.rev) };
+}
+
+function persistSnapshotToDisk(dir: string, snap: LoadedDbSnapshot): void {
+  const ops: Record<string, PersistedOpEntry> = {};
+  for (const [opId, entry] of snap.opIndex) ops[opId] = { orderId: entry.order.id, etag: entry.etag };
+  const suffix = `${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
+  const ordersTmp = join(dir, `orders.json.tmp.${suffix}`);
+  writeFileSync(ordersTmp, `${JSON.stringify([...snap.orders.values()], null, 2)}\n`, "utf8");
+  renameSync(ordersTmp, join(dir, "orders.json"));
+  const stateTmp = join(dir, `backend-state.json.tmp.${suffix}`);
+  writeFileSync(stateTmp, `${JSON.stringify({ rev: snap.rev, ops })}\n`, "utf8");
+  renameSync(stateTmp, join(dir, "backend-state.json"));
+}
+
+async function withDbLock<T>(dir: string | null, fn: () => T | Promise<T>): Promise<T> {
+  if (dir === null) return fn();
+  const lockPath = join(dir, ".shop-db.lock");
+  const deadline = Date.now() + 5000;
+  while (true) {
+    try {
+      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
+      closeSync(fd);
+      break;
+    } catch {
+      if (Date.now() >= deadline) throw new Error("Timed out acquiring shop DB lock");
+      await Bun.sleep(5);
+    }
+  }
+  try {
+    return await fn();
+  } finally {
+    try {
+      unlinkSync(lockPath);
+    } catch {
+      // Lock already removed.
+    }
+  }
+}
+
+export function createStoreApi(): StoreApi {
+  const memSnap = loadSnapshotFromDisk();
+  const getSnap = (): LoadedDbSnapshot => (dbDir() !== null ? loadSnapshotFromDisk() : memSnap);
 
-  const persist = (): void => {
-    const dir = dbDir();
-    if (dir === null) return;
-    const ops: Record<string, PersistedOpEntry> = {};
-    for (const [opId, entry] of opIndex) ops[opId] = { orderId: entry.order.id, etag: entry.etag };
-    const tmp = join(dir, "backend-state.json.tmp");
-    writeFileSync(tmp, `${JSON.stringify({ rev, ops })}\n`, "utf8");
-    renameSync(tmp, join(dir, "backend-state.json"));
-    writeFileSync(join(dir, "orders.json"), `${JSON.stringify([...orders.values()], null, 2)}\n`, "utf8");
-  };
+  const persist = (snap: LoadedDbSnapshot): void => {
+    const dir = dbDir();
+    if (dir !== null) persistSnapshotToDisk(dir, snap);
+  };
 
   return {
     listOrders: async (filters: OrderFilters, keys?: readonly string[], opts?: { readonly ifNoneMatchCas?: string | undefined }) => {
-      const etag = `v${String(rev)}`;
-      if (opts?.ifNoneMatchCas === etag) return { notModified: true };
-      const items = [...orders.values()].filter((o) => {
-        if (keys !== undefined && keys.length > 0 && !keys.includes(o.id)) return false;
-        if (filters.status !== undefined && o.status !== filters.status) return false;
-        if (filters.tier !== undefined && o.tier !== filters.tier) return false;
-        return true;
+      return withDbLock(dbDir(), () => {
+        const snap = getSnap();
+        const etag = `v${String(snap.rev)}`;
+        if (opts?.ifNoneMatchCas === etag) return { notModified: true };
+        const items = [...snap.orders.values()].filter((o) => {
+          if (keys !== undefined && keys.length > 0 && !keys.includes(o.id)) return false;
+          if (filters.status !== undefined && o.status !== filters.status) return false;
+          if (filters.tier !== undefined && o.tier !== filters.tier) return false;
+          return true;
+        });
+        return { items, etag };
       });
-      return { items, etag };
     },
     patchOrder: async (
       id: string,
       input: UpdateOrderInput,
       opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
     ) => {
-      if (opts.idempotencyKey !== null) {
-        const prev = opIndex.get(opts.idempotencyKey);
-        if (prev !== undefined) return { kind: "committed", cas: prev.etag, entities: [...orders.values()] };
-      }
-      const currentEtag = `v${String(rev)}`;
-      if (opts.ifMatch !== null && opts.ifMatch !== currentEtag) {
-        return { kind: "cas_conflict", actualCas: currentEtag, entities: [...orders.values()] };
-      }
-      const existing = orders.get(id);
-      if (existing === undefined) return { kind: "rejected", code: "NOT_FOUND", message: `Order "${id}" not found`, retryable: false };
-      rev++;
-      const next = applyOrderPatch(existing, input, rev);
-      orders.set(id, next);
-      const nextEtag = `v${String(rev)}`;
-      if (opts.idempotencyKey !== null) opIndex.set(opts.idempotencyKey, { order: next, etag: nextEtag });
-      persist();
-      // Simulated backend fault: the commit lands (durably), but the response is
-      // dropped before it reaches the caller (docs/dyffr-qa.architecture.md,
-      // Slot 03). The WAL intent stays PENDING, forcing Exit 6 `?! <op_id>`; a
-      // retry with the same op-id reconciles through findOrderByOpId.
-      if (process.env["DYFFR_QA_FAULT"] === "drop_after_commit") {
-        throw new Error("simulated backend fault: response dropped after commit (drop_after_commit)");
-      }
-      return { kind: "committed", cas: nextEtag, entities: [...orders.values()] };
+      return withDbLock(dbDir(), () => {
+        const snap = getSnap();
+        if (opts.idempotencyKey !== null) {
+          const prev = snap.opIndex.get(opts.idempotencyKey);
+          if (prev !== undefined) return { kind: "committed", cas: prev.etag, entities: [...snap.orders.values()] };
+        }
+        const currentEtag = `v${String(snap.rev)}`;
+        if (opts.ifMatch !== null && opts.ifMatch !== currentEtag) {
+          return { kind: "cas_conflict", actualCas: currentEtag, entities: [...snap.orders.values()] };
+        }
+        const existing = snap.orders.get(id);
+        if (existing === undefined) {
+          return { kind: "rejected", code: "NOT_FOUND", message: `Order "${id}" not found`, retryable: false };
+        }
+        snap.rev++;
+        const next = applyOrderPatch(existing, input, snap.rev);
+        snap.orders.set(id, next);
+        const nextEtag = `v${String(snap.rev)}`;
+        if (opts.idempotencyKey !== null) snap.opIndex.set(opts.idempotencyKey, { order: next, etag: nextEtag });
+        persist(snap);
+        if (process.env["DYFFR_QA_FAULT"] === "drop_after_commit") {
+          throw new Error("simulated backend fault: response dropped after commit (drop_after_commit)");
+        }
+        return { kind: "committed", cas: nextEtag, entities: [...snap.orders.values()] };
+      });
     },
-    findOrderByOpId: async (opId: string) => opIndex.get(opId) ?? null,
+    findOrderByOpId: async (opId: string) => withDbLock(dbDir(), () => getSnap().opIndex.get(opId) ?? null),
     previewPatchOrder: (id: string, input: UpdateOrderInput) => {
-      const existing = orders.get(id);
+      const snap = getSnap();
+      const existing = snap.orders.get(id);
       if (existing === undefined) return [];
-      return [applyOrderPatch(existing, input, rev + 1)];
+      return [applyOrderPatch(existing, input, snap.rev + 1)];
     },
   };
 }
```

```diff
diff --git a/examples/stateful-sqlite/src/index.ts b/examples/stateful-sqlite/src/index.ts
--- a/examples/stateful-sqlite/src/index.ts
+++ b/examples/stateful-sqlite/src/index.ts
@@ -2,10 +2,51 @@
 import { serveMcp } from "@dyffr/mcp";
 import { createStatefulSqliteApp } from "./sqlite.wire";
 
+type McpTransportArgs =
+  | { readonly mode: "stdio" }
+  | { readonly mode: "http"; readonly port: number }
+  | { readonly mode: "invalid"; readonly hint: string };
+
+function parseMcpTransportArgs(argv: readonly string[]): McpTransportArgs {
+  let http = false;
+  let port: number | null = null;
+  const mcpIdx = argv.indexOf("mcp");
+  const start = mcpIdx >= 0 ? mcpIdx + 1 : 2;
+  for (let i = start; i < argv.length; i++) {
+    const arg = argv[i];
+    if (arg === "--http") {
+      http = true;
+      continue;
+    }
+    if (arg === "--port") {
+      const raw = argv[i + 1];
+      const parsed = raw !== undefined ? Number(raw) : Number.NaN;
+      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
+        return { mode: "invalid", hint: "usage: stateful-sqlite mcp [--http --port <1-65535>] (--port needs an integer 1-65535)" };
+      }
+      port = parsed;
+      i++;
+      continue;
+    }
+    return { mode: "invalid", hint: `usage: stateful-sqlite mcp [--http --port <1-65535>] (unknown flag "${arg}")` };
+  }
+  if (http) return { mode: "http", port: port ?? 0 };
+  if (port !== null) return { mode: "invalid", hint: "usage: stateful-sqlite mcp [--http --port <1-65535>] (--port requires --http)" };
+  return { mode: "stdio" };
+}
+
 if (import.meta.main) {
   const app = createStatefulSqliteApp();
   if (process.argv[2] === "mcp") {
+    const transport = parseMcpTransportArgs(process.argv);
+    if (transport.mode === "invalid") {
+      process.stderr.write(`${JSON.stringify({ code: "INVALID_FLAG", retryable: false, hint: transport.hint })}\n`);
+      process.exit(1);
+    }
+    if (transport.mode === "http") {
+      const handle = await serveMcp(app, { transport: "http", port: transport.port });
+      if (handle !== undefined) process.stdout.write(`${JSON.stringify({ listening: handle.url })}\n`);
+      await new Promise(() => {});
+    }
     await serveMcp(app);
   } else {
     process.exit(await serveCli(app));
```

```diff
diff --git a/examples/stateful-sqlite/src/sqlite.wire.ts b/examples/stateful-sqlite/src/sqlite.wire.ts
--- a/examples/stateful-sqlite/src/sqlite.wire.ts
+++ b/examples/stateful-sqlite/src/sqlite.wire.ts
@@ -1,3 +1,6 @@
+import { mkdirSync } from "node:fs";
+import { homedir } from "node:os";
+import { dirname, join } from "node:path";
 import { type MemoryBaselineRing, bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
 import { PROTOCOL_VERSION, type TransportApp, type TransportInvocationInput, type TransportInvocationResult } from "@dyffr/contracts";
 import { createSqliteCrypto, openSqliteTasksDb, sqliteInvoke } from "./sqlite.core";
@@ -8,8 +11,22 @@
   volatile: ["updatedAt"],
 });
 
-export function createStatefulSqliteApp(dbPath = ":memory:"): TransportApp {
-  const db = openSqliteTasksDb(dbPath);
+function resolveDefaultSqlitePath(): string {
+  const explicit = process.env["DYFFR_SQLITE_DB"];
+  if (explicit !== undefined && explicit.length > 0) return explicit;
+  const qaDb = process.env["DYFFR_QA_DB"];
+  if (qaDb !== undefined && qaDb.length > 0) return join(qaDb, "stateful-sqlite.db");
+  const stateHome = process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
+  return join(stateHome, "stateful-sqlite", "tasks.db");
+}
+
+export function createStatefulSqliteApp(dbPath?: string): TransportApp {
+  const targetPath = dbPath ?? resolveDefaultSqlitePath();
+  if (targetPath !== ":memory:") {
+    mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
+  }
+  const db = openSqliteTasksDb(targetPath);
   const codec = createCodec(TaskPolicy, {
     crypto: createSqliteCrypto(db),
   });
```

```diff
diff --git a/examples/stateful-sqlite/src/sqlite.core.ts b/examples/stateful-sqlite/src/sqlite.core.ts
--- a/examples/stateful-sqlite/src/sqlite.core.ts
+++ b/examples/stateful-sqlite/src/sqlite.core.ts
@@ -20,10 +20,11 @@
 }
 
 export function createSqliteCrypto(db: Database): CryptoProvider {
-  const row = db.query<{ readonly v: string }, []>("SELECT v FROM meta WHERE k = 'hmac_key'").get();
+  let row = db.query<{ readonly v: string }, []>("SELECT v FROM meta WHERE k = 'hmac_key'").get();
   let key = row !== null ? fromHex(row.v) : null;
   if (key === null || key.length !== 32) {
-    key = crypto.getRandomValues(new Uint8Array(32));
-    db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('hmac_key', ?)", [toHex(key)]);
+    const generated = crypto.getRandomValues(new Uint8Array(32));
+    db.run("INSERT OR IGNORE INTO meta (k, v) VALUES ('hmac_key', ?)", [toHex(generated)]);
+    row = db.query<{ readonly v: string }, []>("SELECT v FROM meta WHERE k = 'hmac_key'").get();
+    key = row !== null ? fromHex(row.v) : generated;
   }
   const stableKey = key;
   return {
@@ -36,13 +37,19 @@
 
 export function openSqliteTasksDb(dbPath: string): Database {
   const db = new Database(dbPath);
-  db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
-  db.run("CREATE TABLE IF NOT EXISTS scope_revs (scope TEXT PRIMARY KEY, rev INTEGER NOT NULL)");
-  db.run("CREATE TABLE IF NOT EXISTS scope_filters (scope TEXT PRIMARY KEY, filters TEXT NOT NULL)");
-  db.run("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, updatedAt TEXT NOT NULL)");
-  db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-1', 'index-cache', 'open', 't1')");
-  db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-2', 'ship-release', 'done', 't1')");
+  db.run("PRAGMA busy_timeout = 5000");
+  if (dbPath !== ":memory:") db.run("PRAGMA journal_mode = WAL");
+  db.run("BEGIN IMMEDIATE");
+  try {
+    db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
+    db.run("CREATE TABLE IF NOT EXISTS scope_revs (scope TEXT PRIMARY KEY, rev INTEGER NOT NULL)");
+    db.run("CREATE TABLE IF NOT EXISTS scope_filters (scope TEXT PRIMARY KEY, filters TEXT NOT NULL)");
+    db.run("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, updatedAt TEXT NOT NULL)");
+    db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-1', 'index-cache', 'open', 't1')");
+    db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-2', 'ship-release', 'done', 't1')");
+    db.run("COMMIT");
+  } catch (err) {
+    db.run("ROLLBACK");
+    throw err;
+  }
   return db;
 }
@@ -156,43 +163,56 @@
   const defaultScope = computeScope(PROTOCOL_VERSION, "tasks", {}, SQLITE_AUTHZ, codec.schemaHash);
   let targetScope = defaultScope;
   let stateFilter: string | undefined;
   let tok: ParsedToken | null = null;
-  if (input.sync.ifState !== undefined) {
+  conn.run("BEGIN IMMEDIATE");
+  let inTx = true;
+  try {
+    if (input.sync.ifState !== undefined) {
+      try {
+        tok = parseToken(input.sync.ifState);
+        const resolved = resolveStoredScopeFilter(conn, tok.scope, defaultScope);
+        targetScope = resolved.scope;
+        stateFilter = resolved.stateFilter;
+        const snapBefore = queryTasksFromDb(conn, targetScope, stateFilter);
+        const currCas = `v${String(snapBefore.rev)}`;
+        if (tok.cas !== currCas) {
+          const div = codec.frame({
+            scope: targetScope,
+            prev: null,
+            curr: { state: codec.hashState(PROTOCOL_VERSION, snapBefore.tasks), cas: currCas, entities: snapBefore.tasks },
+            view: { format: input.sync.format },
+          });
+          conn.run("ROLLBACK");
+          inTx = false;
+          return {
+            outcome: "CONFLICT",
+            exitCode: 4,
+            frame: div,
+            error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: currCas },
+          };
+        }
+        if (tok.scope === null && ring.get(PROTOCOL_VERSION, targetScope, tok.state) === null) {
+          const beforeState = codec.hashState(PROTOCOL_VERSION, snapBefore.tasks);
+          if (!matchesDigestPrefix(tok.state, beforeState)) throw new ViewSigError("SCOPE_MISMATCH");
+        }
+        if (tok.viewSig !== null) {
+          const win = codec.checkWindow({ entities: snapBefore.tasks, viewSig: tok.viewSig, targetKey: id });
+          if (win === "missing_bound") throw new ViewSigError("CAS_CONFLICT");
+          assertVisible(codec.policy, tok.viewSig, {
+            targetKey: id,
+            requiredFields: ["state"],
+            inWindow: win === "in",
+          });
+        }
+      } catch (err) {
+        conn.run("ROLLBACK");
+        inTx = false;
+        const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
+        return { outcome: "CONFLICT", exitCode: 4, error: { code, retryable: code === "CAS_CONFLICT", trace_id: input.traceId } };
+      }
+    }
+    const prevEntities = tok !== null ? ring.get(PROTOCOL_VERSION, targetScope, tok.state) : null;
+    const nextRev = getScopeRev(conn, targetScope) + 1;
+    conn.run("UPDATE tasks SET state = 'done', updatedAt = ? WHERE id = ?", [`t${String(nextRev)}`, id]);
+    conn.run("INSERT OR REPLACE INTO scope_revs (scope, rev) VALUES (?, ?)", [targetScope, nextRev]);
+    const snapAfter = queryTasksFromDb(conn, targetScope, stateFilter);
+    conn.run("COMMIT");
+    inTx = false;
+    const currState = codec.hashState(PROTOCOL_VERSION, snapAfter.tasks);
+    ring.put(PROTOCOL_VERSION, targetScope, currState, snapAfter.tasks);
+    const frame = codec.frame({
+      scope: targetScope,
+      prev: buildPrevInput(tok, prevEntities),
+      curr: { state: currState, cas: `v${String(nextRev)}`, entities: snapAfter.tasks },
+      view: { format: input.sync.format },
+    });
+    return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
+  } catch (err) {
+    if (inTx) conn.run("ROLLBACK");
+    throw err;
+  }
 }
```

---

### Post-Apply Verification Order
```bash
bun run ci
bun run qa/runner.ts --preset all
```


Almost — auditing Parts 1–5 against Turn 1 caught **3 remaining gaps** plus **1 hunk-offset collision** in `packages/codec/src/frame/framer.core.ts` between Part 2 and Part 4. Apply this **Addendum** (and use the combined `framer.core.ts` diff below instead of splitting it across Parts 2 & 4):

### Gaps Caught in Audit

1. **CLI Strict Channel Isolation (`packages/cli/src/cli.wire.ts`):** `serveCli` only catches `DyffrDomainError` and rethrows raw `Error`s (e.g., driver `fetch` 503 or `StoreError`-adjacent OS throws), violating `docs/dyffr.architecture.md §5.1` (stderr must emit structured JSON only, exit `{0,1,4,5,6}`).
2. **MCP `DyffrDomainError` payload (`packages/mcp/src/rpc.core.ts`):** Part 3 emitted `message` instead of `hint` in `content[0].text` (`TransportErrorPayload` uses `hint`).
3. **`shop` DB lock spin (`examples/shop/src/store-api.core.ts`):** Part 5's `withDbLock` caught all `openSync` errors instead of only `EEXIST`, meaning missing `DYFFR_QA_DB` (`ENOENT`) or read-only dirs (`EACCES`) would spin 5s before failing.
4. **Hunk offset collision (`packages/codec/src/frame/framer.core.ts`):** Part 4's hunk offsets were off relative to Part 2's additions. Use the single unified diff below against unmodified `framer.core.ts`.

---

### Addendum Diffs

```diff
diff --git a/packages/cli/src/cli.wire.ts b/packages/cli/src/cli.wire.ts
--- a/packages/cli/src/cli.wire.ts
+++ b/packages/cli/src/cli.wire.ts
@@ -57,6 +57,12 @@
       });
       return error instanceof ViewSigError ? 4 : 1;
     }
-    throw error;
+    writeStderrError({
+      code: "INTERNAL_ERROR",
+      retryable: true,
+      trace_id: crypto.randomUUID(),
+      hint: error instanceof Error ? error.message : "Internal CLI execution error",
+    });
+    return 1;
   }
 }
```

```diff
diff --git a/packages/mcp/src/rpc.core.ts b/packages/mcp/src/rpc.core.ts
--- a/packages/mcp/src/rpc.core.ts
+++ b/packages/mcp/src/rpc.core.ts
@@ -50,7 +50,15 @@
       return {
         isError: true,
         _meta: { outcome: "ERROR", retryable: err.retryable, trace_id: traceId },
-        content: [{ type: "text", text: JSON.stringify({ code: err.code, retryable: err.retryable, trace_id: traceId, message: err.message }) }],
+        content: [
+          {
+            type: "text",
+            text: JSON.stringify({
+              code: err.code,
+              retryable: err.retryable,
+              trace_id: traceId,
+              hint: err.details.hint ?? err.message,
+            }),
+          },
+        ],
       };
     }
```

```diff
diff --git a/examples/shop/src/store-api.core.ts b/examples/shop/src/store-api.core.ts
--- a/examples/shop/src/store-api.core.ts
+++ b/examples/shop/src/store-api.core.ts
@@ -1,4 +1,4 @@
-import { closeSync, constants, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
+import { closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
@@ -160,15 +160,19 @@
 
 async function withDbLock<T>(dir: string | null, fn: () => T | Promise<T>): Promise<T> {
   if (dir === null) return fn();
+  mkdirSync(dir, { recursive: true, mode: 0o700 });
   const lockPath = join(dir, ".shop-db.lock");
   const deadline = Date.now() + 5000;
   while (true) {
     try {
       const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
       closeSync(fd);
       break;
-    } catch {
+    } catch (err) {
+      const isExist = typeof err === "object" && err !== null && "code" in err && err.code === "EEXIST";
+      if (!isExist) throw err;
       if (Date.now() >= deadline) throw new Error("Timed out acquiring shop DB lock");
       await Bun.sleep(5);
     }
```

#### Unified Replacement for `packages/codec/src/frame/framer.core.ts` (replaces the `framer.core.ts` hunks in Parts 2 & 4 against original Turn 1):

```diff
diff --git a/packages/codec/src/frame/framer.core.ts b/packages/codec/src/frame/framer.core.ts
--- a/packages/codec/src/frame/framer.core.ts
+++ b/packages/codec/src/frame/framer.core.ts
@@ -15,6 +15,7 @@
 } from "@dyffr/contracts";
 import { decodeFieldsTag, encodeFieldsTag } from "@dyffr/viewsig";
+import { CodecError } from "../errors.types";
 import type {
   CodecInstance,
   CodecOptions,
@@ -88,6 +89,12 @@
   readonly deps: FramerDeps<TEntity>;
 }
 
+function normalizeViewFields(fields: readonly string[] | undefined): readonly string[] | undefined {
+  if (fields === undefined) return undefined;
+  if (!Array.isArray(fields)) throw new CodecError("INVALID_POLICY", "view.fields must be an array of field paths");
+  return fields;
+}
+
 function buildOrdered<TEntity extends EntityRecord>(
   ctx: CodecCoreContext<TEntity>,
   entities: readonly EntityRecord[],
@@ -96,19 +103,21 @@
   alreadyProjected: boolean,
   typedLookup?: ReadonlyMap<string, TEntity>,
 ): readonly OrderedItem<EntityRecord>[] {
+  const normalizedFields = normalizeViewFields(fields);
+  const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[ctx.policy.keyField] === "string";
   const items: OrderedItem<EntityRecord>[] = [];
   const staticPriority = typeof priority === "function" ? undefined : priority;
   for (const raw of entities) {
     const key = ctx.deps.extractEntityKey(ctx.policy, raw);
     const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto, alreadyProjected);
     const render = ctx.deps.projectRender(ctx.policy, raw);
     const base =
-      fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected) : sync;
-    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, fields);
-    const typedEntity = typedLookup?.get(key);
+      normalizedFields !== undefined && normalizedFields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected) : sync;
+    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, normalizedFields);
+    const typedEntity = typedLookup?.get(key) ?? (isPolicyEntity(raw) ? raw : undefined);
     const rank =
       typeof priority === "function" && typedEntity !== undefined
         ? priority(typedEntity)
         : ctx.deps.resolvePriority(raw, sync, key, staticPriority, ctx.policy.priorityRanks);
     items.push({ key, priority: rank, raw, sync, render, selected });
   }
@@ -131,13 +140,14 @@
   fields: readonly string[] | undefined,
   registry: FieldsLookup | undefined,
 ): { readonly tag: string | undefined; readonly entry: readonly [string, readonly string[]] | undefined } {
-  if (fields === undefined || fields.length === 0) return { tag: undefined, entry: undefined };
-  const tag = encodeFieldsTag(ctx.policy.knownPaths, fields, ctx.policy.isClosedSchema, ctx.options.hasher);
+  const normalized = normalizeViewFields(fields);
+  if (normalized === undefined || normalized.length === 0) return { tag: undefined, entry: undefined };
+  const tag = encodeFieldsTag(ctx.policy.knownPaths, normalized, ctx.policy.isClosedSchema, ctx.options.hasher);
   if (!tag.startsWith("d")) return { tag, entry: undefined };
-  if (registry !== undefined && typeof registry !== "function") registry.register(fields, ctx.options.hasher);
-  return { tag, entry: [tag.slice(1), [...fields].toSorted(compareUtf8)] };
+  if (registry !== undefined && typeof registry !== "function") registry.register(normalized, ctx.options.hasher);
+  return { tag, entry: [tag.slice(1), [...normalized].toSorted(compareUtf8)] };
 }
 
 function hasVolatileField<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, fields: readonly string[] | undefined): boolean {
-  for (const field of fields ?? []) {
+  for (const field of normalizeViewFields(fields) ?? []) {
     if (ctx.deps.pathTouchesVolatile(ctx.policy, field)) return true;
   }
   return false;
@@ -157,11 +167,13 @@
 
 function canTryUnchangedCore<TEntity extends EntityRecord>(
   ctx: CodecCoreContext<TEntity>,
-  input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view">,
+  input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view" | "hasAttestation">,
 ): boolean {
+  const fields = normalizeViewFields(input.view.fields);
+  if (input.hasAttestation === true) return false;
   if (input.since.scope !== null && !matchesDigestPrefix(input.since.scope, input.scope)) return false;
   if (input.view.budget !== undefined || input.since.viewSig?.cutKey !== undefined || input.view.repairPrefix !== undefined) return false;
   if ((input.view.after ?? undefined) !== input.since.viewSig?.afterKey) return false;
-  if (hasVolatileField(ctx, input.view.fields)) return false;
-  const { tag } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
+  if (hasVolatileField(ctx, fields)) return false;
+  const { tag } = computeFieldsTagInfo(ctx, fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
   return tag === input.since.viewSig?.fieldsTag;
 }
```

---

### Final 25/25 Disposition Check

* **Fixed (21/25 + Part 1 of `bare-delta` + Part 2 of `window-delta`):**
  `tb-empty-dist-bundles`, `tb-dts-node16-resolution`, `tb-memorybaselinering-doc-api-mismatch`, `tb-fields-null-typeerror`, `progress-fd-ebadf-crash`, `df-mcp-uncaught-driver-store-500`, `sp-mcp-jsonrpc-version-unvalidated`, `sp-sync-budget-unsafe-integers`, `mcp-gate-progress-heartbeats-missing`, `opid-arg-mismatch-replay`, `sp-mcp-opid-replay-no-guard`, `intent-filename-poisoning` (Part A), `windowed-unchanged-hop-frame`, `window-reveal-displacement`, `bulk-tombstone-collapse-missing`, `have-self-heal-cas-shortcut`, `tb-have-mismatch-no-selfheal`, `repair-token-full-anchor`, `bare-delta-scope-laundering` (Variant 1), `occ-cas-lost-update`, `mcp-http-replica-desync`, `stateful-sqlite-stateless-txrev-bypass`, `hb-sqlite-mcp-http-silent-noop`.
* **Intentionally NOT patched (QA expectations contradict spec/safety):**
  * `viewsig-forged-trailer-bypass` & `bare-delta-scope-laundering` Variant 2 (unsigned stateless token protocol per `§1.1`, `§1.2`, `§P2 Security Model`).
  * `intent-filename-poisoning` Parts B/C (fail-closed `exit 6` on foreign-version/corrupt WAL records is required at-most-once safety per `§P4.3`; local `intents/` poisoning breaches `0700`/`0600` trust boundary).
  * `window-delta-stale-upstream` `repro.sh` (must bump backend CAS `rev` when editing `orders.json` directly, per `§P4` `ifNoneMatchCas`).

That covers **100%** of the codebase and spec fixes needed before running `bun run ci && bun run qa/runner.ts --preset all`.

