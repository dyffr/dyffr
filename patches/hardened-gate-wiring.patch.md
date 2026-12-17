```diff
--- a/scripts/gate/types.ts
+++ b/scripts/gate/types.ts
@@ -16,6 +16,8 @@ export interface PackageContext {
 
 export const PURE_PACKAGE_DIRS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle"]);
 
+export const CODE_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
+
 export const TRANSPORT_CONSOLE_ALLOW: ReadonlySet<string> = new Set([
   "packages/cli/src/channel.core.ts",
   "packages/mcp/src/stdio.core.ts",

--- a/scripts/gate/comments.ts
+++ b/scripts/gate/comments.ts
@@ -2,14 +2,13 @@ import { readFileSync, writeFileSync } from "node:fs";
 import { extname, relative } from "node:path";
 import ts from "typescript";
 import { filterNonShebang, findHashComments, stripHashComments } from "./hash-comments";
-import { type GateIssue, lineColAt } from "./types";
+import { CODE_EXTS, type GateIssue, lineColAt } from "./types";
 
 interface CommentSpan {
   pos: number;
   end: number;
 }
 
-const TS_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
 const HASH_EXTS: ReadonlySet<string> = new Set([".yml", ".yaml", ".toml"]);
 
 function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
@@ -85,7 +84,7 @@ export function checkNonTsComments(rootDir: string, files: readonly string[], is
     const rel = relative(rootDir, filePath).replaceAll("\\", "/");
     const ext = extname(filePath);
     const shell = ext === ".sh" || rel.startsWith(".githooks/");
-    if (TS_EXTS.has(ext) || (ext !== ".json" && !HASH_EXTS.has(ext) && !shell)) continue;
+    if (CODE_EXTS.has(ext) || (ext !== ".json" && !HASH_EXTS.has(ext) && !shell)) continue;
     const content = readFileSync(filePath, "utf8");
     if (ext === ".json") {
       try {
@@ -114,7 +113,7 @@ export function checkSourceFileComments(sf: ts.SourceFile, rel: string, issues:
 
 export function checkExtraTsComments(rootDir: string, files: readonly string[], checked: ReadonlySet<string>, issues: GateIssue[]): void {
   for (const filePath of files) {
-    if (!TS_EXTS.has(extname(filePath))) continue;
+    if (!CODE_EXTS.has(extname(filePath))) continue;
     const rel = relative(rootDir, filePath).replaceAll("\\", "/");
     if (!checked.has(rel))
       checkSourceFileComments(ts.createSourceFile(filePath, readFileSync(filePath, "utf8"), ts.ScriptTarget.ESNext, true), rel, issues);
@@ -127,7 +126,7 @@ export function fixRepoComments(rootDir: string, files: readonly string[], issue
     const rel = relative(rootDir, filePath).replaceAll("\\", "/");
     const ext = extname(filePath);
     const content = readFileSync(filePath, "utf8");
-    if (TS_EXTS.has(ext)) {
+    if (CODE_EXTS.has(ext)) {
       const spans = findTsCommentsInSourceFile(ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true));
       if (spans.length === 0) continue;
       const stripped = stripTsComments(content, spans);

--- a/scripts/gate/layers.ts
+++ b/scripts/gate/layers.ts
@@ -1,11 +1,13 @@
-import { type GateIssue, isProductSrc } from "./types";
+import { extname, relative } from "node:path";
+import ts from "typescript";
+import { CODE_EXTS, type GateIssue, addNodeIssue, isProductSrc } from "./types";
 
-type SrcRole = "index" | "types" | "wire" | "core";
+type SrcRole = "index" | "types" | "wiring" | "core";
 
 function classifySrcRole(relPath: string): SrcRole | null {
-  if (relPath.endsWith("/src/index.ts")) return "index";
+  if (/^(?:packages|examples)\/[^/]+\/src\/index\.ts$/.test(relPath)) return "index";
   if (relPath.endsWith(".types.ts")) return "types";
-  if (relPath.endsWith(".wire.ts")) return "wire";
+  if (relPath.endsWith(".wiring.ts")) return "wiring";
   if (relPath.endsWith(".core.ts")) return "core";
   return null;
 }
@@ -19,8 +21,8 @@ function validatePair(fromFile: string, role: SrcRole, target: string, targetRol
     pushLayerIssue(fromFile, "layer-boundary", `*.types.ts cannot import '${target}'`, issues);
   } else if (role === "core" && targetRole !== "types") {
     pushLayerIssue(fromFile, "core-isolation", `*.core.ts cannot import '${target}' (only *.types.ts allowed)`, issues);
-  } else if (role === "wire" && targetRole === "index") {
-    pushLayerIssue(fromFile, "layer-boundary", `*.wire.ts cannot import '${target}'`, issues);
+  } else if (role === "wiring" && targetRole === "index") {
+    pushLayerIssue(fromFile, "layer-boundary", `*.wiring.ts cannot import '${target}'`, issues);
   }
 }
 
@@ -48,6 +50,28 @@ function collectReachable(seeds: readonly string[], valueEdges: ReadonlyMap<stri
   return seen;
 }
 
+export function checkIndexBarrel(sf: ts.SourceFile, relPath: string, issues: GateIssue[]): void {
+  if (classifySrcRole(relPath) !== "index") return;
+  const isExample = relPath.startsWith("examples/");
+  for (const stmt of sf.statements) {
+    if (ts.isExportDeclaration(stmt)) continue;
+    if (isExample && ts.isImportDeclaration(stmt)) continue;
+    if (isExample && ts.isIfStatement(stmt) && stmt.expression.getText(sf) === "import.meta.main") continue;
+    const msg = isExample
+      ? "examples/*/src/index.ts may only import, export, and run import.meta.main"
+      : "packages/*/src/index.ts must be pure export barrel";
+    addNodeIssue(sf, relPath, stmt, "layer-barrel", msg, issues);
+  }
+}
+
+export function collectProductSrcFiles(rootDir: string, allFiles: readonly string[]): string[] {
+  const out: string[] = [];
+  for (const filePath of allFiles) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    if (isProductSrc(rel) && CODE_EXTS.has(extname(rel))) out.push(rel);
+  }
+  return out;
+}
+
 export function checkLayerArchitecture(
   productFiles: readonly string[],
   edges: ReadonlyMap<string, ReadonlySet<string>>,
@@ -61,12 +85,12 @@ export function checkLayerArchitecture(
   for (const relPath of productFiles) {
     const role = classifySrcRole(relPath);
     if (role === null) {
-      pushLayerIssue(relPath, "layer-naming", "src file must be src/index.ts, *.types.ts, *.wire.ts, or *.core.ts", issues);
+      pushLayerIssue(relPath, "layer-naming", "src file must be src/index.ts, *.types.ts, *.wiring.ts, or *.core.ts", issues);
       continue;
     }
     checkRoleEdges(relPath, role, edges.get(relPath), issues);
-    if ((role === "core" || role === "wire") && !reachable.has(relPath)) {
-      const rule = role === "core" ? "unused-core" : "unused-wire";
+    if ((role === "core" || role === "wiring") && !reachable.has(relPath)) {
+      const rule = role === "core" ? "unused-core" : "unused-wiring";
       pushLayerIssue(relPath, rule, `unused *.${role}.ts; unreachable from src/index.ts`, issues);
     }
   }

--- a/scripts/gate.ts
+++ b/scripts/gate.ts
@@ -3,13 +3,13 @@ import { join, relative } from "node:path";
 import ts from "typescript";
 import { checkBoundariesInSourceFile } from "./gate/boundaries";
 import { checkExtraTsComments, checkNonTsComments, checkSourceFileComments, fixRepoComments } from "./gate/comments";
-import { checkLayerArchitecture } from "./gate/layers";
+import { checkIndexBarrel, checkLayerArchitecture, collectProductSrcFiles } from "./gate/layers";
 import { checkPureAndPolymorphism, reportMultiFileUnionSwitches } from "./gate/pure-checks";
 import { checkQualityInSourceFile } from "./gate/quality-checks";
 import { checkCycles, collectScaffoldsAndCheckPkgJson, getJsonProp, parseJsonObject } from "./gate/scaffolds";
 import { checkTestsInSourceFile } from "./gate/test-checks";
 import { checkTypesAndPromises } from "./gate/type-checks";
-import { type GateIssue, isProductSrc } from "./gate/types";
+import type { GateIssue } from "./gate/types";
 import { loadBaseTsConfig } from "./shared";
 
 const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);
@@ -70,13 +70,12 @@ interface GateContext {
   typeCache: Map<ts.Type, "any" | "unknown" | "clean">;
   edges: Map<string, Set<string>>;
   valueEdges: Map<string, Set<string>>;
-  productFiles: string[];
   unionSwitches: Map<string, Set<string>>;
 }
 
 function checkSourceFile(ctx: GateContext, rel: string, sf: ts.SourceFile, issues: GateIssue[]): void {
-  if (isProductSrc(rel)) ctx.productFiles.push(rel);
   checkSourceFileComments(sf, rel, issues);
+  checkIndexBarrel(sf, rel, issues);
   checkTypesAndPromises(sf, rel, ctx.checker, ctx.typeCache, issues);
   checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, ctx.valueEdges, issues);
   checkQualityInSourceFile(sf, rel, ctx.scaffoldDirs, issues);
@@ -94,7 +93,6 @@ function runProgramChecks(rootDir: string, allFiles: readonly string[], scaffold
     typeCache: new Map<ts.Type, "any" | "unknown" | "clean">(),
     edges: new Map<string, Set<string>>(),
     valueEdges: new Map<string, Set<string>>(),
-    productFiles: [],
     unionSwitches: new Map<string, Set<string>>(),
   };
   const checkedRelPaths = new Set<string>();
@@ -106,7 +104,7 @@ function runProgramChecks(rootDir: string, allFiles: readonly string[], checked
   }
   checkExtraTsComments(rootDir, allFiles, checkedRelPaths, issues);
   checkCycles(ctx.edges, issues);
-  checkLayerArchitecture(ctx.productFiles, ctx.edges, ctx.valueEdges, issues);
+  checkLayerArchitecture(collectProductSrcFiles(rootDir, allFiles), ctx.edges, ctx.valueEdges, issues);
   reportMultiFileUnionSwitches(ctx.unionSwitches, issues);
   return parsed.fileNames.length;
 }

diff --git a/packages/codec/src/frame/framer.wire.ts b/packages/codec/src/frame/framer.wiring.ts
similarity index 100%
rename from packages/codec/src/frame/framer.wire.ts
rename to packages/codec/src/frame/framer.wiring.ts

--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -31,7 +31,7 @@ export type {
   TryUnchangedInput,
   ViewOptions,
 } from "./frame/framer.types";
-export { createCodec } from "./frame/framer.wire";
+export { createCodec } from "./frame/framer.wiring";
 export { buildFrameJson } from "./frame/json.core";
 export type { FrameBoundary, FrameJsonEnvelope, FrameKind, PrecondStatus } from "./frame/json.types";
 export { decodeFieldsTag, encodeFieldsTag, formatToken, formatViewSig, parseToken, parseViewSig } from "./frame/token.core";

diff --git a/packages/sdk/src/store.wire.ts b/packages/sdk/src/store.wiring.ts
similarity index 100%
rename from packages/sdk/src/store.wire.ts
rename to packages/sdk/src/store.wiring.ts

diff --git a/packages/sdk/src/app.wire.ts b/packages/sdk/src/app.wiring.ts
similarity index 100%
rename from packages/sdk/src/app.wire.ts
rename to packages/sdk/src/app.wiring.ts

--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,5 +1,5 @@
 export { UnimplementedError } from "@dyffr/codec";
-export { dyffr } from "./app.wire";
+export { dyffr } from "./app.wiring";
 export { executeMutatePipeline, executeQueryPipeline } from "./pipeline.core";
 export type {
   AppBuilderConfig,
@@ -21,4 +21,4 @@ export type {
   StoreAutoOptions,
   StoreFactory,
 } from "./sdk.types";
-export { Store } from "./store.wire";
+export { Store } from "./store.wiring";

diff --git a/examples/shop/src/shop.wire.ts b/examples/shop/src/shop.wiring.ts
similarity index 100%
rename from examples/shop/src/shop.wire.ts
rename to examples/shop/src/shop.wiring.ts

--- a/examples/shop/src/index.ts
+++ b/examples/shop/src/index.ts
@@ -1,6 +1,6 @@
 import { serveCli } from "@dyffr/cli";
 import { serveMcp } from "@dyffr/mcp";
-import { shopApp } from "./shop.wire";
+import { shopApp } from "./shop.wiring";
 
 export { shopApp };
 

diff --git a/examples/stateful-sqlite/src/sqlite.wire.ts b/examples/stateful-sqlite/src/sqlite.wiring.ts
similarity index 100%
rename from examples/stateful-sqlite/src/sqlite.wire.ts
rename to examples/stateful-sqlite/src/sqlite.wiring.ts

--- a/examples/stateful-sqlite/src/index.ts
+++ b/examples/stateful-sqlite/src/index.ts
@@ -1,6 +1,6 @@
 import { serveCli } from "@dyffr/cli";
 import { serveMcp } from "@dyffr/mcp";
-import { createStatefulSqliteApp, sqliteApp } from "./sqlite.wire";
+import { createStatefulSqliteApp, sqliteApp } from "./sqlite.wiring";
 
 export type { SqliteTask } from "./sqlite.types";
 export { createStatefulSqliteApp, sqliteApp };
```
