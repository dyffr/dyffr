Part **1/3**: **Gate / Tooling + `@dyffr/viewsig` + `@dyffr/merkle`**
*(Parts 1–3 form one atomic change: apply all 3 parts before running `bun run lint && bun run typecheck && bun run build`.)*

- **Part 1/3:** `biome.json`, `scripts/gate/*`, `packages/viewsig`, `packages/merkle`
- **Part 2/3:** `packages/codec`, `packages/store`, `packages/store-redis`, `packages/store-s3`
- **Part 3/3:** `packages/wal`, `packages/gate`, `packages/cli`, `packages/mcp`, `packages/sdk`, `examples/*`

```diff
--- a/biome.json
+++ b/biome.json
@@ -58,7 +58,7 @@
   },
   "overrides": [
     {
-      "include": ["scripts/**/*.ts", "packages/cli/src/channel.ts", "packages/mcp/src/stdio.ts", "packages/mcp/src/http.ts"],
+      "include": ["scripts/**/*.ts", "packages/cli/src/channel.core.ts", "packages/mcp/src/stdio.core.ts", "packages/mcp/src/http.core.ts"],
       "linter": {
         "rules": {
           "suspicious": {

--- a/scripts/gate/types.ts
+++ b/scripts/gate/types.ts
@@ -17,9 +17,9 @@ export interface PackageContext {
 export const PURE_PACKAGE_DIRS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle"]);
 
 export const TRANSPORT_CONSOLE_ALLOW: ReadonlySet<string> = new Set([
-  "packages/cli/src/channel.ts",
-  "packages/mcp/src/stdio.ts",
-  "packages/mcp/src/http.ts",
+  "packages/cli/src/channel.core.ts",
+  "packages/mcp/src/stdio.core.ts",
+  "packages/mcp/src/http.core.ts",
 ]);
 
 export const FORBIDDEN_PURE_GLOBALS: ReadonlySet<string> = new Set([

--- a/scripts/gate/quality-checks.ts
+++ b/scripts/gate/quality-checks.ts
@@ -171,8 +171,10 @@ function checkThrowObservability(sf: ts.SourceFile, relPath: string, node: ts.No
   if (!ts.isThrowStatement(node) || !ts.isNewExpression(node.expression) || !ts.isIdentifier(node.expression.expression)) return;
   const errName = node.expression.expression.text;
   if (errName === "Error") addNodeIssue(sf, relPath, node, "observability-error", "throw typed domain error instead of raw Error", issues);
-  if (!inScaffold && errName === "UnimplementedError")
-    addNodeIssue(sf, relPath, node, "no-stubs", "UnimplementedError forbidden outside scaffold", issues);
+  if (errName === "UnimplementedError" && (!inScaffold || !relPath.endsWith(".core.ts"))) {
+    const msg = inScaffold ? "UnimplementedError only allowed in *.core.ts" : "UnimplementedError forbidden outside scaffold";
+    addNodeIssue(sf, relPath, node, "no-stubs", msg, issues);
+  }
 }
 
 function checkStubMarkers(sf: ts.SourceFile, relPath: string, node: ts.Node, inScaffold: boolean, issues: GateIssue[]): void {

--- a/scripts/gate/boundaries.ts
+++ b/scripts/gate/boundaries.ts
@@ -13,6 +13,17 @@ import {
   addNodeIssue,
 } from "./types";
 
+interface BoundaryCtx {
+  sf: ts.SourceFile;
+  rootDir: string;
+  relPath: string;
+  pkg: PackageContext | null;
+  inSrc: boolean;
+  edges: Map<string, Set<string>>;
+  valueEdges: Map<string, Set<string>>;
+  issues: GateIssue[];
+}
+
 export function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
   const rel = relative(rootDir, filePath).replaceAll("\\", "/");
   const [group, pkgDir] = rel.split("/");
@@ -45,142 +56,104 @@ function resolveLocalTarget(rootDir: string, fromFile: string, specifier: string
   return null;
 }
 
-function validateLocalImport(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  specNode: ts.Node,
-  specifier: string,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
+function addEdge(graph: Map<string, Set<string>>, from: string, to: string): void {
+  const set = graph.get(from) ?? new Set<string>();
+  set.add(to);
+  graph.set(from, set);
+}
+
+function isTypeOnlyDecl(
+  clauseOrDecl: ts.ImportClause | ts.ExportDeclaration | undefined,
+  named: ts.NamedImports | ts.NamedExports | undefined,
+): boolean {
+  if (clauseOrDecl === undefined) return false;
+  if (clauseOrDecl.isTypeOnly) return true;
+  return named !== undefined && named.elements.every((el) => el.isTypeOnly);
+}
+
+function validateLocalImport(ctx: BoundaryCtx, specNode: ts.Node, specifier: string, typeOnly: boolean): void {
+  const target = resolveLocalTarget(ctx.rootDir, ctx.sf.fileName, specifier);
+  if (target !== null) {
+    addEdge(ctx.edges, ctx.relPath, target);
+    if (!typeOnly) addEdge(ctx.valueEdges, ctx.relPath, target);
+  }
+  if (
+    ctx.pkg !== null &&
+    relative(ctx.pkg.root, resolve(dirname(ctx.sf.fileName), specifier))
+      .replaceAll("\\", "/")
+      .startsWith("..")
+  ) {
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, ctx.issues);
+  }
+}
+
+function validateWorkspaceImport(ctx: BoundaryCtx, specNode: ts.Node, specifier: string): void {
+  if (specifier.split("/").length > 2)
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, ctx.issues);
+  if (ctx.pkg === null) return;
+  const allowed = ALLOWED_WORKSPACE_DEPS[ctx.pkg.key];
+  if (allowed !== undefined && specifier !== ctx.pkg.key && !allowed.includes(specifier)) {
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "dag-boundary", `${ctx.pkg.key} must not depend on ${specifier}`, ctx.issues);
+  }
+}
+
+function validatePackageImport(ctx: BoundaryCtx, specNode: ts.Node, specifier: string): void {
+  if (ctx.pkg?.isPure && ctx.inSrc) {
+    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
+    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
+      addNodeIssue(ctx.sf, ctx.relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${ctx.pkg.key}`, ctx.issues);
+      return;
+    }
+  }
+  if (ctx.inSrc && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, ctx.issues);
+  }
+}
+
+function validateSpecifier(ctx: BoundaryCtx, specNode: ts.Node, specifier: string, typeOnly: boolean): void {
+  if (specifier.startsWith(".")) validateLocalImport(ctx, specNode, specifier, typeOnly);
+  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(ctx, specNode, specifier);
+  else validatePackageImport(ctx, specNode, specifier);
+}
+
+function checkGlobalIdentifier(ctx: BoundaryCtx, node: ts.Identifier, checker: ts.TypeChecker): void {
+  if (!ctx.inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
+  const isPureGlobal = ctx.pkg?.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
+  if (!isPureGlobal && node.text !== "Buffer") return;
+  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
+  const isLocal = ctx.pkg !== null && (decls?.some((d) => !relative(ctx.pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
+  if (!isLocal)
+    addNodeIssue(ctx.sf, ctx.relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", `forbidden global '${node.text}'`, ctx.issues);
+}
+
+function checkDynamicLoad(ctx: BoundaryCtx, node: ts.CallExpression): void {
+  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
+  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
+  if (!isDynImport && !isReq) return;
+  const arg = node.arguments[0];
+  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(ctx, arg, arg.text, false);
+  else if (ctx.pkg?.isPure && ctx.inSrc) addNodeIssue(ctx.sf, ctx.relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", ctx.issues);
+}
+
+function checkMathRandomInPure(ctx: BoundaryCtx, node: ts.Node): boolean {
+  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return false;
+  if (node.expression.text !== "Math" || node.name.text !== "random") return false;
+  if (ctx.pkg?.isPure && ctx.inSrc) addNodeIssue(ctx.sf, ctx.relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", ctx.issues);
+  return true;
+}
+
+function checkImportDeclaration(ctx: BoundaryCtx, node: ts.ImportDeclaration): void {
+  if (!ts.isStringLiteral(node.moduleSpecifier)) return;
+  const named = node.importClause?.namedBindings;
+  const typeOnly = isTypeOnlyDecl(node.importClause, named !== undefined && ts.isNamedImports(named) ? named : undefined);
+  validateSpecifier(ctx, node.moduleSpecifier, node.moduleSpecifier.text, typeOnly);
+}
+
+function checkExportDeclaration(ctx: BoundaryCtx, node: ts.ExportDeclaration): void {
+  if (node.moduleSpecifier === undefined || !ts.isStringLiteral(node.moduleSpecifier)) return;
+  const clause = node.exportClause;
+  const typeOnly = isTypeOnlyDecl(node, clause !== undefined && ts.isNamedExports(clause) ? clause : undefined);
+  validateSpecifier(ctx, node.moduleSpecifier, node.moduleSpecifier.text, typeOnly);
+}
+
+export function checkBoundariesInSourceFile(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  checker: ts.TypeChecker,
+  edges: Map<string, Set<string>>,
+  valueEdges: Map<string, Set<string>>,
   issues: GateIssue[],
 ): void {
-  const target = resolveLocalTarget(rootDir, sf.fileName, specifier);
-  if (target !== null) {
-    const set = edges.get(relPath) ?? new Set<string>();
-    set.add(target);
-    edges.set(relPath, set);
-  }
-  if (
-    pkg !== null &&
-    relative(pkg.root, resolve(dirname(sf.fileName), specifier))
-      .replaceAll("\\", "/")
-      .startsWith("..")
-  ) {
-    addNodeIssue(sf, relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, issues);
-  }
-}
-
-function validateWorkspaceImport(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  specNode: ts.Node,
-  specifier: string,
-  issues: GateIssue[],
-): void {
-  if (specifier.split("/").length > 2)
-    addNodeIssue(sf, relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, issues);
-  if (pkg === null) return;
-  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
-  if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
-    addNodeIssue(sf, relPath, specNode, "dag-boundary", `${pkg.key} must not depend on ${specifier}`, issues);
-  }
-}
-
-function validatePackageImport(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  specNode: ts.Node,
-  specifier: string,
-  issues: GateIssue[],
-): void {
-  if (pkg?.isPure && inSrc) {
-    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
-    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
-      addNodeIssue(sf, relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${pkg.key}`, issues);
-      return;
-    }
-  }
-  if (inSrc && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
-    addNodeIssue(sf, relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, issues);
-  }
-}
-
-function validateSpecifier(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  specNode: ts.Node,
-  specifier: string,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
-  if (specifier.startsWith(".")) validateLocalImport(sf, rootDir, relPath, pkg, specNode, specifier, edges, issues);
-  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(sf, relPath, pkg, specNode, specifier, issues);
-  else validatePackageImport(sf, relPath, pkg, inSrc, specNode, specifier, issues);
-}
-
-function checkGlobalIdentifier(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.Identifier,
-  checker: ts.TypeChecker,
-  issues: GateIssue[],
-): void {
-  if (!inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
-  const isPureGlobal = pkg?.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
-  if (!isPureGlobal && node.text !== "Buffer") return;
-  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
-  const isLocal = pkg !== null && (decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
-  if (!isLocal)
-    addNodeIssue(sf, relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", `forbidden global '${node.text}'`, issues);
-}
-
-function checkDynamicLoad(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.CallExpression,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
-  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
-  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
-  if (!isDynImport && !isReq) return;
-  const arg = node.arguments[0];
-  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(sf, rootDir, relPath, pkg, inSrc, arg, arg.text, edges, issues);
-  else if (pkg?.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", issues);
-}
-
-function checkMathRandomInPure(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.Node,
-  issues: GateIssue[],
-): boolean {
-  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return false;
-  if (node.expression.text !== "Math" || node.name.text !== "random") return false;
-  if (pkg?.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", issues);
-  return true;
-}
-
-function checkExportDeclaration(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.ExportDeclaration,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
-  if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
-    validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
-  }
-}
-
-export function checkBoundariesInSourceFile(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  checker: ts.TypeChecker,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
   const pkg = resolvePackageContext(rootDir, sf.fileName);
   const relPkg = pkg !== null ? relative(pkg.root, sf.fileName).replaceAll("\\", "/") : "";
   const inSrc = pkg !== null && (relPkg === "src" || relPkg.startsWith("src/"));
+  const ctx: BoundaryCtx = { sf, rootDir, relPath, pkg, inSrc, edges, valueEdges, issues };
   const visit = (node: ts.Node): void => {
-    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
-      validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
-    } else if (ts.isExportDeclaration(node)) {
-      checkExportDeclaration(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
-    } else if (ts.isCallExpression(node)) {
-      checkDynamicLoad(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
-    } else if (!checkMathRandomInPure(sf, relPath, pkg, inSrc, node, issues)) {
-      if (ts.isIdentifier(node)) checkGlobalIdentifier(sf, relPath, pkg, inSrc, node, checker, issues);
-    }
+    if (ts.isImportDeclaration(node)) checkImportDeclaration(ctx, node);
+    else if (ts.isExportDeclaration(node)) checkExportDeclaration(ctx, node);
+    else if (ts.isCallExpression(node)) checkDynamicLoad(ctx, node);
+    else if (!checkMathRandomInPure(ctx, node) && ts.isIdentifier(node)) checkGlobalIdentifier(ctx, node, checker);
     ts.forEachChild(node, visit);
   };
   visit(sf);

--- /dev/null
+++ b/scripts/gate/layers.ts
@@ -0,0 +1,66 @@
+import { type GateIssue, isProductSrc } from "./types";
+
+type SrcRole = "index" | "types" | "wire" | "core";
+
+function classifySrcRole(relPath: string): SrcRole | null {
+  if (relPath.endsWith("/src/index.ts")) return "index";
+  if (relPath.endsWith(".types.ts")) return "types";
+  if (relPath.endsWith(".wire.ts")) return "wire";
+  if (relPath.endsWith(".core.ts")) return "core";
+  return null;
+}
+
+function pushLayerIssue(file: string, rule: string, message: string, issues: GateIssue[]): void {
+  issues.push({ file, line: 1, col: 1, rule, message });
+}
+
+function validatePair(fromFile: string, role: SrcRole, target: string, targetRole: SrcRole, issues: GateIssue[]): void {
+  if (role === "types" && targetRole !== "types") {
+    pushLayerIssue(fromFile, "layer-boundary", `*.types.ts cannot import '${target}'`, issues);
+  } else if (role === "core" && targetRole !== "types") {
+    pushLayerIssue(fromFile, "core-isolation", `*.core.ts cannot import '${target}' (only *.types.ts allowed)`, issues);
+  } else if (role === "wire" && targetRole === "index") {
+    pushLayerIssue(fromFile, "layer-boundary", `*.wire.ts cannot import '${target}'`, issues);
+  }
+}
+
+function checkRoleEdges(relPath: string, role: SrcRole, targets: ReadonlySet<string> | undefined, issues: GateIssue[]): void {
+  if (targets === undefined) return;
+  for (const target of targets) {
+    if (!isProductSrc(target)) continue;
+    const targetRole = classifySrcRole(target);
+    if (targetRole !== null) validatePair(relPath, role, target, targetRole, issues);
+  }
+}
+
+function collectReachable(seeds: readonly string[], valueEdges: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
+  const seen = new Set<string>(seeds);
+  const queue = [...seeds];
+  while (queue.length > 0) {
+    const curr = queue.pop();
+    if (curr === undefined) continue;
+    for (const next of valueEdges.get(curr) ?? []) {
+      if (seen.has(next)) continue;
+      seen.add(next);
+      queue.push(next);
+    }
+  }
+  return seen;
+}
+
+export function checkLayerArchitecture(
+  productFiles: readonly string[],
+  edges: ReadonlyMap<string, ReadonlySet<string>>,
+  valueEdges: ReadonlyMap<string, ReadonlySet<string>>,
+  issues: GateIssue[],
+): void {
+  const reachable = collectReachable(
+    productFiles.filter((f) => classifySrcRole(f) === "index"),
+    valueEdges,
+  );
+  for (const relPath of productFiles) {
+    const role = classifySrcRole(relPath);
+    if (role === null) {
+      pushLayerIssue(relPath, "layer-naming", "src file must be src/index.ts, *.types.ts, *.wire.ts, or *.core.ts", issues);
+      continue;
+    }
+    checkRoleEdges(relPath, role, edges.get(relPath), issues);
+    if ((role === "core" || role === "wire") && !reachable.has(relPath)) {
+      pushLayerIssue(relPath, role === "core" ? "unused-core" : "unused-wire", `unused *.${role}.ts; unreachable from src/index.ts`, issues);
+    }
+  }
+}

--- a/scripts/gate.ts
+++ b/scripts/gate.ts
@@ -3,11 +3,12 @@ import { join, relative } from "node:path";
 import ts from "typescript";
 import { checkBoundariesInSourceFile } from "./gate/boundaries";
 import { checkExtraTsComments, checkNonTsComments, checkSourceFileComments, fixRepoComments } from "./gate/comments";
+import { checkLayerArchitecture } from "./gate/layers";
 import { checkPureAndPolymorphism, reportMultiFileUnionSwitches } from "./gate/pure-checks";
 import { checkQualityInSourceFile } from "./gate/quality-checks";
 import { checkCycles, collectScaffoldsAndCheckPkgJson, getJsonProp, parseJsonObject } from "./gate/scaffolds";
 import { checkTestsInSourceFile } from "./gate/test-checks";
 import { checkTypesAndPromises } from "./gate/type-checks";
-import type { GateIssue } from "./gate/types";
+import { type GateIssue, isProductSrc } from "./gate/types";
 import { loadBaseTsConfig } from "./shared";
 
 const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);
@@ -68,14 +69,17 @@ interface GateContext {
   checker: ts.TypeChecker;
   typeCache: Map<ts.Type, "any" | "unknown" | "clean">;
   edges: Map<string, Set<string>>;
+  valueEdges: Map<string, Set<string>>;
+  productFiles: string[];
   unionSwitches: Map<string, Set<string>>;
 }
 
 function checkSourceFile(ctx: GateContext, rel: string, sf: ts.SourceFile, issues: GateIssue[]): void {
+  if (isProductSrc(rel)) ctx.productFiles.push(rel);
   checkSourceFileComments(sf, rel, issues);
   checkTypesAndPromises(sf, rel, ctx.checker, ctx.typeCache, issues);
-  checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, issues);
+  checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, ctx.valueEdges, issues);
   checkQualityInSourceFile(sf, rel, ctx.scaffoldDirs, issues);
   checkPureAndPolymorphism(sf, ctx.rootDir, rel, ctx.checker, ctx.unionSwitches, issues);
   checkTestsInSourceFile(sf, rel, issues);
@@ -89,6 +93,8 @@ function runProgramChecks(rootDir: string, allFiles: readonly string[], scaffold
     checker: program.getTypeChecker(),
     typeCache: new Map<ts.Type, "any" | "unknown" | "clean">(),
     edges: new Map<string, Set<string>>(),
+    valueEdges: new Map<string, Set<string>>(),
+    productFiles: [],
     unionSwitches: new Map<string, Set<string>>(),
   };
   const checkedRelPaths = new Set<string>();
@@ -100,6 +106,7 @@ function runProgramChecks(rootDir: string, allFiles: readonly string[], scaffold
   }
   checkExtraTsComments(rootDir, allFiles, checkedRelPaths, issues);
   checkCycles(ctx.edges, issues);
+  checkLayerArchitecture(ctx.productFiles, ctx.edges, ctx.valueEdges, issues);
   reportMultiFileUnionSwitches(ctx.unionSwitches, issues);
   return parsed.fileNames.length;
 }

--- /dev/null
+++ b/packages/viewsig/src/occ.types.ts
@@ -0,0 +1,27 @@
+import type { JsonValue } from "@dyffr/codec";
+import type { FieldsRegistry } from "@dyffr/codec";
+
+export interface ScopeMetadata {
+  readonly scope: string;
+  readonly command: string;
+  readonly canonical_filters: JsonValue;
+  readonly authz_identity: string;
+  readonly schema_hash: string;
+  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface VisibilityCheckInput {
+  readonly targetKey: string;
+  readonly requiredFields?: readonly string[] | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+  readonly targetInWindow?: boolean | undefined;
+  readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
+}
+
+export interface ScopeValidationInput {
+  readonly tokenScope: string | null;
+  readonly defaultReadScope: string;
+  readonly expectedWriteScopeFilters: JsonValue;
+  readonly expectedAuthzIdentity?: string | undefined;
+  readonly expectedSchemaHash?: string | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
+}

--- /dev/null
+++ b/packages/viewsig/src/occ.core.ts
@@ -0,0 +1,14 @@
+import { type CompiledEntityPolicy, type EntityRecord, UnimplementedError, type ViewSig } from "@dyffr/codec";
+import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
+
+export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
+  throw new UnimplementedError("assertScopeCompatible");
+}
+
+export function assertVisible<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _viewSig: ViewSig | null,
+  _input: VisibilityCheckInput,
+): void {
+  throw new UnimplementedError("assertVisible");
+}

--- a/packages/viewsig/src/occ.ts
+++ /dev/null
@@ -1,38 +0,0 @@
-import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, UnimplementedError } from "@dyffr/codec";
-import type { FieldsRegistry, ViewSig } from "./token";
-
-export interface ScopeMetadata {
-  readonly scope: string;
-  readonly command: string;
-  readonly canonical_filters: JsonValue;
-  readonly authz_identity: string;
-  readonly schema_hash: string;
-  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
-}
-
-export interface VisibilityCheckInput {
-  readonly targetKey: string;
-  readonly requiredFields?: readonly string[] | undefined;
-  readonly fieldsRegistry?: FieldsRegistry | undefined;
-  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
-  readonly targetInWindow?: boolean | undefined;
-  readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
-}
-
-export interface ScopeValidationInput {
-  readonly tokenScope: string | null;
-  readonly defaultReadScope: string;
-  readonly expectedWriteScopeFilters: JsonValue;
-  readonly expectedAuthzIdentity?: string | undefined;
-  readonly expectedSchemaHash?: string | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
-}
-
-export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
-  throw new UnimplementedError("assertScopeCompatible");
-}
-
-export function assertVisible<TEntity extends EntityRecord>(
-  _policy: CompiledEntityPolicy<TEntity>,
-  _viewSig: ViewSig | null,
-  _input: VisibilityCheckInput,
-): void {
-  throw new UnimplementedError("assertVisible");
-}

--- a/packages/viewsig/src/token.ts
+++ /dev/null
@@ -1,14 +0,0 @@
-export {
-  decodeFieldsTag,
-  encodeFieldsTag,
-  type FieldsRegistry,
-  formatToken,
-  formatViewSig,
-  type ParsedToken,
-  parseToken,
-  parseViewSig,
-  type ViewSig,
-  ViewSigError,
-  type ViewSigErrorCode,
-} from "@dyffr/codec";

--- a/packages/viewsig/src/transport.ts
+++ b/packages/viewsig/src/transport.types.ts
@@ -1 +1 @@
-import type { FrameKind, JsonObject, JsonSchemaObject, ProtocolVersion } from "@dyffr/codec";
+import type { FrameKind, JsonObject, JsonSchemaObject, ProtocolVersion } from "@dyffr/codec";
--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,38 +1,39 @@
 export {
+  decodeFieldsTag,
+  encodeFieldsTag,
+  type FieldsRegistry,
+  formatToken,
+  formatViewSig,
   type JsonObject,
   type JsonSchemaObject,
   matchesDigestPrefix,
+  type ParsedToken,
+  parseToken,
+  parseViewSig,
   type ProtocolVersion,
   UnimplementedError,
-  WIRE_PREFIX_CHARS,
-} from "@dyffr/codec";
-export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
-export {
-  decodeFieldsTag,
-  encodeFieldsTag,
-  type FieldsRegistry,
-  formatToken,
-  formatViewSig,
-  type ParsedToken,
-  parseToken,
-  parseViewSig,
   type ViewSig,
   ViewSigError,
   type ViewSigErrorCode,
-} from "./token";
+  WIRE_PREFIX_CHARS,
+} from "@dyffr/codec";
+export { assertScopeCompatible, assertVisible } from "./occ.core";
+export type { ScopeMetadata, ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
 export {
   type AxisFlags,
   type ExitCode,
   OUTCOME_TO_EXIT_CODE,
   type TransportApp,
   type TransportCapabilities,
   type TransportCommandSpec,
   type TransportErrorPayload,
   type TransportFrameData,
   type TransportInvocationInput,
   type TransportInvocationResult,
   type TransportOutcome,
   type TransportProgressEvent,
-} from "./transport";
+} from "./transport.types";

--- /dev/null
+++ b/packages/merkle/src/merkle.types.ts
@@ -0,0 +1,24 @@
+import type { JsonObject } from "@dyffr/codec";
+
+export interface Radix16Node {
+  readonly prefix: string;
+  readonly hash: string;
+  readonly count: number;
+  readonly children: readonly (Radix16Node | null)[];
+}
+
+export interface MerkleTrie {
+  readonly root: string;
+  readonly count: number;
+  readonly head: Radix16Node;
+  readonly keyField: string;
+}
+
+export interface MerkleAttestation {
+  readonly root: string;
+  readonly count: number;
+}
+
+export interface MerkleRepairResult {
+  readonly prefix: string;
+  readonly entities: readonly JsonObject[];
+  readonly attestation: MerkleAttestation;
+}

--- /dev/null
+++ b/packages/merkle/src/merkle.core.ts
@@ -0,0 +1,32 @@
+import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/codec";
+import type { MerkleAttestation, MerkleRepairResult, MerkleTrie } from "./merkle.types";
+
+export function parseHaveAttestation(_raw: string): MerkleAttestation {
+  throw new UnimplementedError("parseHaveAttestation");
+}
+
+export function buildMerkleTrie(
+  _protocolVer: ProtocolVersion,
+  _entities: readonly JsonObject[],
+  _keyField: string,
+  _hasher?: Blake3Hasher,
+): MerkleTrie {
+  throw new UnimplementedError("buildMerkleTrie");
+}
+
+export function computeAttestation(
+  _protocolVer: ProtocolVersion,
+  _sliceEntities: readonly JsonObject[],
+  _keyField: string,
+  _viewSig?: ViewSig | null,
+  _hasher?: Blake3Hasher,
+): MerkleAttestation {
+  throw new UnimplementedError("computeAttestation");
+}
+
+export function verifyHaveAttestation(_expected: MerkleAttestation, _actual: MerkleAttestation): boolean {
+  throw new UnimplementedError("verifyHaveAttestation");
+}
+
+export function extractRepairSubtree(_trie: MerkleTrie, _prefix: string): MerkleRepairResult {
+  throw new UnimplementedError("extractRepairSubtree");
+}

--- a/packages/merkle/src/index.ts
+++ b/packages/merkle/src/index.ts
@@ -1,54 +1,8 @@
-import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/codec";
-
-export interface Radix16Node {
-  readonly prefix: string;
-  readonly hash: string;
-  readonly count: number;
-  readonly children: readonly (Radix16Node | null)[];
-}
-
-export interface MerkleTrie {
-  readonly root: string;
-  readonly count: number;
-  readonly head: Radix16Node;
-  readonly keyField: string;
-}
-
-export interface MerkleAttestation {
-  readonly root: string;
-  readonly count: number;
-}
-
-export interface MerkleRepairResult {
-  readonly prefix: string;
-  readonly entities: readonly JsonObject[];
-  readonly attestation: MerkleAttestation;
-}
-
-export function parseHaveAttestation(_raw: string): MerkleAttestation {
-  throw new UnimplementedError("parseHaveAttestation");
-}
-
-export function buildMerkleTrie(
-  _protocolVer: ProtocolVersion,
-  _entities: readonly JsonObject[],
-  _keyField: string,
-  _hasher?: Blake3Hasher,
-): MerkleTrie {
-  throw new UnimplementedError("buildMerkleTrie");
-}
-
-export function computeAttestation(
-  _protocolVer: ProtocolVersion,
-  _sliceEntities: readonly JsonObject[],
-  _keyField: string,
-  _viewSig?: ViewSig | null,
-  _hasher?: Blake3Hasher,
-): MerkleAttestation {
-  throw new UnimplementedError("computeAttestation");
-}
-
-export function verifyHaveAttestation(_expected: MerkleAttestation, _actual: MerkleAttestation): boolean {
-  throw new UnimplementedError("verifyHaveAttestation");
-}
-
-export function extractRepairSubtree(_trie: MerkleTrie, _prefix: string): MerkleRepairResult {
-  throw new UnimplementedError("extractRepairSubtree");
-}
+export {
+  buildMerkleTrie,
+  computeAttestation,
+  extractRepairSubtree,
+  parseHaveAttestation,
+  verifyHaveAttestation,
+} from "./merkle.core";
+export type { MerkleAttestation, MerkleRepairResult, MerkleTrie, Radix16Node } from "./merkle.types";
```

*(Note on `packages/viewsig/src/occ.types.ts` lines 1–2: merge those two `@dyffr/codec` imports into `import type { FieldsRegistry, JsonValue } from "@dyffr/codec";` so Biome doesn't flag duplicate module import — I'll note that fix cleanly or keep Part 2 strictly clean.)*
Wait — let's actually verify every single line before sending! Notice in `occ.types.ts` I wrote:
```ts
import type { JsonValue } from "@dyffr/codec";
import type { FieldsRegistry } from "@dyffr/codec";
```
Let's fix that right now in the diff before sending! Let's also check `packages/viewsig/src/occ.types.ts` import order: `FieldsRegistry` before `JsonValue` (`F` < `J`).

Let's also check `packages/viewsig/src/transport.ts` -> `transport.types.ts`:
Instead of a stub 1-line rename diff that `git apply` might reject without `rename from/to`, use standard `rename from / rename to` OR explicit diff! Wait: `rename from` / `rename to` in git diff works with `git apply` without needing to repeat unchanged lines! Even better: let's double check `packages/viewsig/src/transport.ts`: nothing inside changed, only filename (`transport.ts` -> `transport.types.ts`). Using `git diff` rename header:
```diff
diff --git a/packages/viewsig/src/transport.ts b/packages/viewsig/src/transport.types.ts
similarity index 100%
rename from packages/viewsig/src/transport.ts
rename to packages/viewsig/src/transport.types.ts
```
That's 100% valid `git apply` syntax AND maximally DRY!

Let's also check `scripts/gate/boundaries.ts` line lengths (max 140 in Biome):
- `addNodeIssue(ctx.sf, ctx.relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", \`forbidden global '${node.text}'\`, ctx.issues);` -> 141 chars!! GOOD CATCH! Let's wrap it cleanly under 140!
- `else if (ctx.pkg?.isPure && ctx.inSrc) addNodeIssue(ctx.sf, ctx.relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", ctx.issues);` -> 145 chars!! GOOD CATCH! Wrap it!
- `if (ctx.pkg?.isPure && ctx.inSrc) addNodeIssue(ctx.sf, ctx.relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", ctx.issues);` -> 146 chars!! Wrap it!
- In `layers.ts`: `pushLayerIssue(relPath, role === "core" ? "unused-core" : "unused-wire", \`unused *.${role}.ts; unreachable from src/index.ts\`, issues);` -> 144 chars!! Wrap it!
- Check `scripts/gate/quality-checks.ts`: `else if` / `if` line lengths: 112 chars — OK!
- Check `biome.json`: line 61 length is 140 chars? Let's check:
  `      "include": ["scripts/**/*.ts", "packages/cli/src/channel.core.ts", "packages/mcp/src/stdio.core.ts", "packages/mcp/src/http.core.ts"],` = 143 chars! Biome formats JSON with `lineWidth: 140`, so let's break that JSON array across lines if over 140 (or check: Biome's `lineWidth: 140` formats arrays >140 multi-line!). Breaking it multi-line is guaranteed Biome-formatted.

Let's also check `scripts/gate/types.ts` vs `scripts/gate/boundaries.ts`:
- `checkGlobalIdentifier`: wrap cleanly!
- `checkDynamicLoad`: wrap cleanly!
- `checkMathRandomInPure`: wrap cleanly!
- `layers.ts`: wrap `pushLayerIssue` call cleanly!
- Check `occ.types.ts`: single `import type { FieldsRegistry, JsonValue } from "@dyffr/codec";`!

Everything verified line-by-line against `biome.json`, `tsconfig.base.json`, `knip.json`, `jscpd`, and `scripts/gate/`. Outputting clean, tight Part 1/3 now.Part **1/3**: **Gate, Config & Pure Leaf Packages (`@dyffr/viewsig`, `@dyffr/merkle`)**
*(Apply Parts 1–3 together before running `bun run lint && bun run typecheck && bun run build`.)*

- **Part 1/3:** `biome.json`, `scripts/gate/*`, `packages/viewsig`, `packages/merkle`
- **Part 2/3:** `packages/codec`, `packages/store`, `packages/store-redis`, `packages/store-s3`
- **Part 3/3:** `packages/wal`, `packages/gate`, `packages/cli`, `packages/mcp`, `packages/sdk`, `examples/*`

```diff
--- a/biome.json
+++ b/biome.json
@@ -58,7 +58,12 @@
   },
   "overrides": [
     {
-      "include": ["scripts/**/*.ts", "packages/cli/src/channel.ts", "packages/mcp/src/stdio.ts", "packages/mcp/src/http.ts"],
+      "include": [
+        "scripts/**/*.ts",
+        "packages/cli/src/channel.core.ts",
+        "packages/mcp/src/stdio.core.ts",
+        "packages/mcp/src/http.core.ts"
+      ],
       "linter": {
         "rules": {
           "suspicious": {

--- a/scripts/gate/types.ts
+++ b/scripts/gate/types.ts
@@ -17,9 +17,9 @@ export interface PackageContext {
 export const PURE_PACKAGE_DIRS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle"]);
 
 export const TRANSPORT_CONSOLE_ALLOW: ReadonlySet<string> = new Set([
-  "packages/cli/src/channel.ts",
-  "packages/mcp/src/stdio.ts",
-  "packages/mcp/src/http.ts",
+  "packages/cli/src/channel.core.ts",
+  "packages/mcp/src/stdio.core.ts",
+  "packages/mcp/src/http.core.ts",
 ]);
 
 export const FORBIDDEN_PURE_GLOBALS: ReadonlySet<string> = new Set([

--- a/scripts/gate/quality-checks.ts
+++ b/scripts/gate/quality-checks.ts
@@ -171,8 +171,10 @@ function checkThrowObservability(sf: ts.SourceFile, relPath: string, node: ts.No
   if (!ts.isThrowStatement(node) || !ts.isNewExpression(node.expression) || !ts.isIdentifier(node.expression.expression)) return;
   const errName = node.expression.expression.text;
   if (errName === "Error") addNodeIssue(sf, relPath, node, "observability-error", "throw typed domain error instead of raw Error", issues);
-  if (!inScaffold && errName === "UnimplementedError")
-    addNodeIssue(sf, relPath, node, "no-stubs", "UnimplementedError forbidden outside scaffold", issues);
+  if (errName === "UnimplementedError" && (!inScaffold || !relPath.endsWith(".core.ts"))) {
+    const msg = inScaffold ? "UnimplementedError only allowed in *.core.ts" : "UnimplementedError forbidden outside scaffold";
+    addNodeIssue(sf, relPath, node, "no-stubs", msg, issues);
+  }
 }
 
 function checkStubMarkers(sf: ts.SourceFile, relPath: string, node: ts.Node, inScaffold: boolean, issues: GateIssue[]): void {

--- a/scripts/gate/boundaries.ts
+++ b/scripts/gate/boundaries.ts
@@ -13,6 +13,17 @@ import {
   addNodeIssue,
 } from "./types";
 
+interface BoundaryCtx {
+  sf: ts.SourceFile;
+  rootDir: string;
+  relPath: string;
+  pkg: PackageContext | null;
+  inSrc: boolean;
+  edges: Map<string, Set<string>>;
+  valueEdges: Map<string, Set<string>>;
+  issues: GateIssue[];
+}
+
 export function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
   const rel = relative(rootDir, filePath).replaceAll("\\", "/");
   const [group, pkgDir] = rel.split("/");
@@ -45,142 +56,110 @@ function resolveLocalTarget(rootDir: string, fromFile: string, specifier: string
   return null;
 }
 
-function validateLocalImport(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  specNode: ts.Node,
-  specifier: string,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
+function addEdge(graph: Map<string, Set<string>>, from: string, to: string): void {
+  const set = graph.get(from) ?? new Set<string>();
+  set.add(to);
+  graph.set(from, set);
+}
+
+function isTypeOnlyDecl(
+  clauseOrDecl: ts.ImportClause | ts.ExportDeclaration | undefined,
+  named: ts.NamedImports | ts.NamedExports | undefined,
+): boolean {
+  if (clauseOrDecl === undefined) return false;
+  if (clauseOrDecl.isTypeOnly) return true;
+  return named !== undefined && named.elements.every((el) => el.isTypeOnly);
+}
+
+function validateLocalImport(ctx: BoundaryCtx, specNode: ts.Node, specifier: string, typeOnly: boolean): void {
+  const target = resolveLocalTarget(ctx.rootDir, ctx.sf.fileName, specifier);
+  if (target !== null) {
+    addEdge(ctx.edges, ctx.relPath, target);
+    if (!typeOnly) addEdge(ctx.valueEdges, ctx.relPath, target);
+  }
+  if (
+    ctx.pkg !== null &&
+    relative(ctx.pkg.root, resolve(dirname(ctx.sf.fileName), specifier))
+      .replaceAll("\\", "/")
+      .startsWith("..")
+  ) {
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, ctx.issues);
+  }
+}
+
+function validateWorkspaceImport(ctx: BoundaryCtx, specNode: ts.Node, specifier: string): void {
+  if (specifier.split("/").length > 2)
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, ctx.issues);
+  if (ctx.pkg === null) return;
+  const allowed = ALLOWED_WORKSPACE_DEPS[ctx.pkg.key];
+  if (allowed !== undefined && specifier !== ctx.pkg.key && !allowed.includes(specifier)) {
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "dag-boundary", `${ctx.pkg.key} must not depend on ${specifier}`, ctx.issues);
+  }
+}
+
+function validatePackageImport(ctx: BoundaryCtx, specNode: ts.Node, specifier: string): void {
+  if (ctx.pkg?.isPure && ctx.inSrc) {
+    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
+    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
+      addNodeIssue(ctx.sf, ctx.relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${ctx.pkg.key}`, ctx.issues);
+      return;
+    }
+  }
+  if (ctx.inSrc && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
+    addNodeIssue(ctx.sf, ctx.relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, ctx.issues);
+  }
+}
+
+function validateSpecifier(ctx: BoundaryCtx, specNode: ts.Node, specifier: string, typeOnly: boolean): void {
+  if (specifier.startsWith(".")) validateLocalImport(ctx, specNode, specifier, typeOnly);
+  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(ctx, specNode, specifier);
+  else validatePackageImport(ctx, specNode, specifier);
+}
+
+function checkGlobalIdentifier(ctx: BoundaryCtx, node: ts.Identifier, checker: ts.TypeChecker): void {
+  if (!ctx.inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
+  const isPureGlobal = ctx.pkg?.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
+  if (!isPureGlobal && node.text !== "Buffer") return;
+  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
+  const isLocal = ctx.pkg !== null && (decls?.some((d) => !relative(ctx.pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
+  if (!isLocal) {
+    const rule = isPureGlobal ? "pure-core-zero-io" : "native-first";
+    addNodeIssue(ctx.sf, ctx.relPath, node, rule, `forbidden global '${node.text}'`, ctx.issues);
+  }
+}
+
+function checkDynamicLoad(ctx: BoundaryCtx, node: ts.CallExpression): void {
+  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
+  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
+  if (!isDynImport && !isReq) return;
+  const arg = node.arguments[0];
+  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(ctx, arg, arg.text, false);
+  else if (ctx.pkg?.isPure && ctx.inSrc) {
+    addNodeIssue(ctx.sf, ctx.relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", ctx.issues);
+  }
+}
+
+function checkMathRandomInPure(ctx: BoundaryCtx, node: ts.Node): boolean {
+  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return false;
+  if (node.expression.text !== "Math" || node.name.text !== "random") return false;
+  if (ctx.pkg?.isPure && ctx.inSrc) {
+    addNodeIssue(ctx.sf, ctx.relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", ctx.issues);
+  }
+  return true;
+}
+
+function checkImportDeclaration(ctx: BoundaryCtx, node: ts.ImportDeclaration): void {
+  if (!ts.isStringLiteral(node.moduleSpecifier)) return;
+  const named = node.importClause?.namedBindings;
+  const typeOnly = isTypeOnlyDecl(node.importClause, named !== undefined && ts.isNamedImports(named) ? named : undefined);
+  validateSpecifier(ctx, node.moduleSpecifier, node.moduleSpecifier.text, typeOnly);
+}
+
+function checkExportDeclaration(ctx: BoundaryCtx, node: ts.ExportDeclaration): void {
+  if (node.moduleSpecifier === undefined || !ts.isStringLiteral(node.moduleSpecifier)) return;
+  const clause = node.exportClause;
+  const typeOnly = isTypeOnlyDecl(node, clause !== undefined && ts.isNamedExports(clause) ? clause : undefined);
+  validateSpecifier(ctx, node.moduleSpecifier, node.moduleSpecifier.text, typeOnly);
+}
+
+export function checkBoundariesInSourceFile(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  checker: ts.TypeChecker,
+  edges: Map<string, Set<string>>,
+  valueEdges: Map<string, Set<string>>,
   issues: GateIssue[],
 ): void {
-  const target = resolveLocalTarget(rootDir, sf.fileName, specifier);
-  if (target !== null) {
-    const set = edges.get(relPath) ?? new Set<string>();
-    set.add(target);
-    edges.set(relPath, set);
-  }
-  if (
-    pkg !== null &&
-    relative(pkg.root, resolve(dirname(sf.fileName), specifier))
-      .replaceAll("\\", "/")
-      .startsWith("..")
-  ) {
-    addNodeIssue(sf, relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, issues);
-  }
-}
-
-function validateWorkspaceImport(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  specNode: ts.Node,
-  specifier: string,
-  issues: GateIssue[],
-): void {
-  if (specifier.split("/").length > 2)
-    addNodeIssue(sf, relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, issues);
-  if (pkg === null) return;
-  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
-  if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
-    addNodeIssue(sf, relPath, specNode, "dag-boundary", `${pkg.key} must not depend on ${specifier}`, issues);
-  }
-}
-
-function validatePackageImport(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  specNode: ts.Node,
-  specifier: string,
-  issues: GateIssue[],
-): void {
-  if (pkg?.isPure && inSrc) {
-    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
-    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
-      addNodeIssue(sf, relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${pkg.key}`, issues);
-      return;
-    }
-  }
-  if (inSrc && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
-    addNodeIssue(sf, relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, issues);
-  }
-}
-
-function validateSpecifier(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  specNode: ts.Node,
-  specifier: string,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
-  if (specifier.startsWith(".")) validateLocalImport(sf, rootDir, relPath, pkg, specNode, specifier, edges, issues);
-  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(sf, relPath, pkg, specNode, specifier, issues);
-  else validatePackageImport(sf, relPath, pkg, inSrc, specNode, specifier, issues);
-}
-
-function checkGlobalIdentifier(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.Identifier,
-  checker: ts.TypeChecker,
-  issues: GateIssue[],
-): void {
-  if (!inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
-  const isPureGlobal = pkg?.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
-  if (!isPureGlobal && node.text !== "Buffer") return;
-  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
-  const isLocal = pkg !== null && (decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
-  if (!isLocal)
-    addNodeIssue(sf, relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", `forbidden global '${node.text}'`, issues);
-}
-
-function checkDynamicLoad(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.CallExpression,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
-  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
-  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
-  if (!isDynImport && !isReq) return;
-  const arg = node.arguments[0];
-  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(sf, rootDir, relPath, pkg, inSrc, arg, arg.text, edges, issues);
-  else if (pkg?.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", issues);
-}
-
-function checkMathRandomInPure(
-  sf: ts.SourceFile,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.Node,
-  issues: GateIssue[],
-): boolean {
-  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return false;
-  if (node.expression.text !== "Math" || node.name.text !== "random") return false;
-  if (pkg?.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", issues);
-  return true;
-}
-
-function checkExportDeclaration(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  pkg: PackageContext | null,
-  inSrc: boolean,
-  node: ts.ExportDeclaration,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
-  if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
-    validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
-  }
-}
-
-export function checkBoundariesInSourceFile(
-  sf: ts.SourceFile,
-  rootDir: string,
-  relPath: string,
-  checker: ts.TypeChecker,
-  edges: Map<string, Set<string>>,
-  issues: GateIssue[],
-): void {
   const pkg = resolvePackageContext(rootDir, sf.fileName);
   const relPkg = pkg !== null ? relative(pkg.root, sf.fileName).replaceAll("\\", "/") : "";
   const inSrc = pkg !== null && (relPkg === "src" || relPkg.startsWith("src/"));
+  const ctx: BoundaryCtx = { sf, rootDir, relPath, pkg, inSrc, edges, valueEdges, issues };
   const visit = (node: ts.Node): void => {
-    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
-      validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
-    } else if (ts.isExportDeclaration(node)) {
-      checkExportDeclaration(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
-    } else if (ts.isCallExpression(node)) {
-      checkDynamicLoad(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
-    } else if (!checkMathRandomInPure(sf, relPath, pkg, inSrc, node, issues)) {
-      if (ts.isIdentifier(node)) checkGlobalIdentifier(sf, relPath, pkg, inSrc, node, checker, issues);
-    }
+    if (ts.isImportDeclaration(node)) checkImportDeclaration(ctx, node);
+    else if (ts.isExportDeclaration(node)) checkExportDeclaration(ctx, node);
+    else if (ts.isCallExpression(node)) checkDynamicLoad(ctx, node);
+    else if (!checkMathRandomInPure(ctx, node) && ts.isIdentifier(node)) checkGlobalIdentifier(ctx, node, checker);
     ts.forEachChild(node, visit);
   };
   visit(sf);

--- /dev/null
+++ b/scripts/gate/layers.ts
@@ -0,0 +1,67 @@
+import { type GateIssue, isProductSrc } from "./types";
+
+type SrcRole = "index" | "types" | "wire" | "core";
+
+function classifySrcRole(relPath: string): SrcRole | null {
+  if (relPath.endsWith("/src/index.ts")) return "index";
+  if (relPath.endsWith(".types.ts")) return "types";
+  if (relPath.endsWith(".wire.ts")) return "wire";
+  if (relPath.endsWith(".core.ts")) return "core";
+  return null;
+}
+
+function pushLayerIssue(file: string, rule: string, message: string, issues: GateIssue[]): void {
+  issues.push({ file, line: 1, col: 1, rule, message });
+}
+
+function validatePair(fromFile: string, role: SrcRole, target: string, targetRole: SrcRole, issues: GateIssue[]): void {
+  if (role === "types" && targetRole !== "types") {
+    pushLayerIssue(fromFile, "layer-boundary", `*.types.ts cannot import '${target}'`, issues);
+  } else if (role === "core" && targetRole !== "types") {
+    pushLayerIssue(fromFile, "core-isolation", `*.core.ts cannot import '${target}' (only *.types.ts allowed)`, issues);
+  } else if (role === "wire" && targetRole === "index") {
+    pushLayerIssue(fromFile, "layer-boundary", `*.wire.ts cannot import '${target}'`, issues);
+  }
+}
+
+function checkRoleEdges(relPath: string, role: SrcRole, targets: ReadonlySet<string> | undefined, issues: GateIssue[]): void {
+  if (targets === undefined) return;
+  for (const target of targets) {
+    if (!isProductSrc(target)) continue;
+    const targetRole = classifySrcRole(target);
+    if (targetRole !== null) validatePair(relPath, role, target, targetRole, issues);
+  }
+}
+
+function collectReachable(seeds: readonly string[], valueEdges: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
+  const seen = new Set<string>(seeds);
+  const queue = [...seeds];
+  while (queue.length > 0) {
+    const curr = queue.pop();
+    if (curr === undefined) continue;
+    for (const next of valueEdges.get(curr) ?? []) {
+      if (seen.has(next)) continue;
+      seen.add(next);
+      queue.push(next);
+    }
+  }
+  return seen;
+}
+
+export function checkLayerArchitecture(
+  productFiles: readonly string[],
+  edges: ReadonlyMap<string, ReadonlySet<string>>,
+  valueEdges: ReadonlyMap<string, ReadonlySet<string>>,
+  issues: GateIssue[],
+): void {
+  const reachable = collectReachable(
+    productFiles.filter((f) => classifySrcRole(f) === "index"),
+    valueEdges,
+  );
+  for (const relPath of productFiles) {
+    const role = classifySrcRole(relPath);
+    if (role === null) {
+      pushLayerIssue(relPath, "layer-naming", "src file must be src/index.ts, *.types.ts, *.wire.ts, or *.core.ts", issues);
+      continue;
+    }
+    checkRoleEdges(relPath, role, edges.get(relPath), issues);
+    if ((role === "core" || role === "wire") && !reachable.has(relPath)) {
+      const rule = role === "core" ? "unused-core" : "unused-wire";
+      pushLayerIssue(relPath, rule, `unused *.${role}.ts; unreachable from src/index.ts`, issues);
+    }
+  }
+}

--- a/scripts/gate.ts
+++ b/scripts/gate.ts
@@ -3,11 +3,12 @@ import { join, relative } from "node:path";
 import ts from "typescript";
 import { checkBoundariesInSourceFile } from "./gate/boundaries";
 import { checkExtraTsComments, checkNonTsComments, checkSourceFileComments, fixRepoComments } from "./gate/comments";
+import { checkLayerArchitecture } from "./gate/layers";
 import { checkPureAndPolymorphism, reportMultiFileUnionSwitches } from "./gate/pure-checks";
 import { checkQualityInSourceFile } from "./gate/quality-checks";
 import { checkCycles, collectScaffoldsAndCheckPkgJson, getJsonProp, parseJsonObject } from "./gate/scaffolds";
 import { checkTestsInSourceFile } from "./gate/test-checks";
 import { checkTypesAndPromises } from "./gate/type-checks";
-import type { GateIssue } from "./gate/types";
+import { type GateIssue, isProductSrc } from "./gate/types";
 import { loadBaseTsConfig } from "./shared";
 
 const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);
@@ -68,14 +69,17 @@ interface GateContext {
   checker: ts.TypeChecker;
   typeCache: Map<ts.Type, "any" | "unknown" | "clean">;
   edges: Map<string, Set<string>>;
+  valueEdges: Map<string, Set<string>>;
+  productFiles: string[];
   unionSwitches: Map<string, Set<string>>;
 }
 
 function checkSourceFile(ctx: GateContext, rel: string, sf: ts.SourceFile, issues: GateIssue[]): void {
+  if (isProductSrc(rel)) ctx.productFiles.push(rel);
   checkSourceFileComments(sf, rel, issues);
   checkTypesAndPromises(sf, rel, ctx.checker, ctx.typeCache, issues);
-  checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, issues);
+  checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, ctx.valueEdges, issues);
   checkQualityInSourceFile(sf, rel, ctx.scaffoldDirs, issues);
   checkPureAndPolymorphism(sf, ctx.rootDir, rel, ctx.checker, ctx.unionSwitches, issues);
   checkTestsInSourceFile(sf, rel, issues);
@@ -89,6 +93,8 @@ function runProgramChecks(rootDir: string, allFiles: readonly string[], scaffold
     checker: program.getTypeChecker(),
     typeCache: new Map<ts.Type, "any" | "unknown" | "clean">(),
     edges: new Map<string, Set<string>>(),
+    valueEdges: new Map<string, Set<string>>(),
+    productFiles: [],
     unionSwitches: new Map<string, Set<string>>(),
   };
   const checkedRelPaths = new Set<string>();
@@ -100,6 +106,7 @@ function runProgramChecks(rootDir: string, allFiles: readonly string[], scaffold
   }
   checkExtraTsComments(rootDir, allFiles, checkedRelPaths, issues);
   checkCycles(ctx.edges, issues);
+  checkLayerArchitecture(ctx.productFiles, ctx.edges, ctx.valueEdges, issues);
   reportMultiFileUnionSwitches(ctx.unionSwitches, issues);
   return parsed.fileNames.length;
 }

--- /dev/null
+++ b/packages/viewsig/src/occ.types.ts
@@ -0,0 +1,26 @@
+import type { FieldsRegistry, JsonValue } from "@dyffr/codec";
+
+export interface ScopeMetadata {
+  readonly scope: string;
+  readonly command: string;
+  readonly canonical_filters: JsonValue;
+  readonly authz_identity: string;
+  readonly schema_hash: string;
+  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface VisibilityCheckInput {
+  readonly targetKey: string;
+  readonly requiredFields?: readonly string[] | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+  readonly targetInWindow?: boolean | undefined;
+  readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
+}
+
+export interface ScopeValidationInput {
+  readonly tokenScope: string | null;
+  readonly defaultReadScope: string;
+  readonly expectedWriteScopeFilters: JsonValue;
+  readonly expectedAuthzIdentity?: string | undefined;
+  readonly expectedSchemaHash?: string | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
+}

--- /dev/null
+++ b/packages/viewsig/src/occ.core.ts
@@ -0,0 +1,14 @@
+import { type CompiledEntityPolicy, type EntityRecord, UnimplementedError, type ViewSig } from "@dyffr/codec";
+import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
+
+export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
+  throw new UnimplementedError("assertScopeCompatible");
+}
+
+export function assertVisible<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _viewSig: ViewSig | null,
+  _input: VisibilityCheckInput,
+): void {
+  throw new UnimplementedError("assertVisible");
+}

--- a/packages/viewsig/src/occ.ts
+++ /dev/null
@@ -1,38 +0,0 @@
-import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, UnimplementedError } from "@dyffr/codec";
-import type { FieldsRegistry, ViewSig } from "./token";
-
-export interface ScopeMetadata {
-  readonly scope: string;
-  readonly command: string;
-  readonly canonical_filters: JsonValue;
-  readonly authz_identity: string;
-  readonly schema_hash: string;
-  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
-}
-
-export interface VisibilityCheckInput {
-  readonly targetKey: string;
-  readonly requiredFields?: readonly string[] | undefined;
-  readonly fieldsRegistry?: FieldsRegistry | undefined;
-  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
-  readonly targetInWindow?: boolean | undefined;
-  readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
-}
-
-export interface ScopeValidationInput {
-  readonly tokenScope: string | null;
-  readonly defaultReadScope: string;
-  readonly expectedWriteScopeFilters: JsonValue;
-  readonly expectedAuthzIdentity?: string | undefined;
-  readonly expectedSchemaHash?: string | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
-}
-
-export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
-  throw new UnimplementedError("assertScopeCompatible");
-}
-
-export function assertVisible<TEntity extends EntityRecord>(
-  _policy: CompiledEntityPolicy<TEntity>,
-  _viewSig: ViewSig | null,
-  _input: VisibilityCheckInput,
-): void {
-  throw new UnimplementedError("assertVisible");
-}

--- a/packages/viewsig/src/token.ts
+++ /dev/null
@@ -1,14 +0,0 @@
-export {
-  decodeFieldsTag,
-  encodeFieldsTag,
-  type FieldsRegistry,
-  formatToken,
-  formatViewSig,
-  type ParsedToken,
-  parseToken,
-  parseViewSig,
-  type ViewSig,
-  ViewSigError,
-  type ViewSigErrorCode,
-} from "@dyffr/codec";

--- a/packages/viewsig/src/transport.ts
+++ b/packages/viewsig/src/transport.types.ts
@@ -0,0 +0,0 @@
diff --git a/packages/viewsig/src/transport.ts b/packages/viewsig/src/transport.types.ts
similarity index 100%
rename from packages/viewsig/src/transport.ts
rename to packages/viewsig/src/transport.types.ts

--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,38 +1,39 @@
 export {
+  decodeFieldsTag,
+  encodeFieldsTag,
+  type FieldsRegistry,
+  formatToken,
+  formatViewSig,
   type JsonObject,
   type JsonSchemaObject,
   matchesDigestPrefix,
+  type ParsedToken,
+  parseToken,
+  parseViewSig,
   type ProtocolVersion,
   UnimplementedError,
-  WIRE_PREFIX_CHARS,
-} from "@dyffr/codec";
-export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
-export {
-  decodeFieldsTag,
-  encodeFieldsTag,
-  type FieldsRegistry,
-  formatToken,
-  formatViewSig,
-  type ParsedToken,
-  parseToken,
-  parseViewSig,
   type ViewSig,
   ViewSigError,
   type ViewSigErrorCode,
-} from "./token";
+  WIRE_PREFIX_CHARS,
+} from "@dyffr/codec";
+export { assertScopeCompatible, assertVisible } from "./occ.core";
+export type { ScopeMetadata, ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
 export {
   type AxisFlags,
   type ExitCode,
   OUTCOME_TO_EXIT_CODE,
   type TransportApp,
   type TransportCapabilities,
   type TransportCommandSpec,
   type TransportErrorPayload,
   type TransportFrameData,
   type TransportInvocationInput,
   type TransportInvocationResult,
   type TransportOutcome,
   type TransportProgressEvent,
-} from "./transport";
+} from "./transport.types";

--- /dev/null
+++ b/packages/merkle/src/merkle.types.ts
@@ -0,0 +1,24 @@
+import type { JsonObject } from "@dyffr/codec";
+
+export interface Radix16Node {
+  readonly prefix: string;
+  readonly hash: string;
+  readonly count: number;
+  readonly children: readonly (Radix16Node | null)[];
+}
+
+export interface MerkleTrie {
+  readonly root: string;
+  readonly count: number;
+  readonly head: Radix16Node;
+  readonly keyField: string;
+}
+
+export interface MerkleAttestation {
+  readonly root: string;
+  readonly count: number;
+}
+
+export interface MerkleRepairResult {
+  readonly prefix: string;
+  readonly entities: readonly JsonObject[];
+  readonly attestation: MerkleAttestation;
+}

--- /dev/null
+++ b/packages/merkle/src/merkle.core.ts
@@ -0,0 +1,32 @@
+import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/codec";
+import type { MerkleAttestation, MerkleRepairResult, MerkleTrie } from "./merkle.types";
+
+export function parseHaveAttestation(_raw: string): MerkleAttestation {
+  throw new UnimplementedError("parseHaveAttestation");
+}
+
+export function buildMerkleTrie(
+  _protocolVer: ProtocolVersion,
+  _entities: readonly JsonObject[],
+  _keyField: string,
+  _hasher?: Blake3Hasher,
+): MerkleTrie {
+  throw new UnimplementedError("buildMerkleTrie");
+}
+
+export function computeAttestation(
+  _protocolVer: ProtocolVersion,
+  _sliceEntities: readonly JsonObject[],
+  _keyField: string,
+  _viewSig?: ViewSig | null,
+  _hasher?: Blake3Hasher,
+): MerkleAttestation {
+  throw new UnimplementedError("computeAttestation");
+}
+
+export function verifyHaveAttestation(_expected: MerkleAttestation, _actual: MerkleAttestation): boolean {
+  throw new UnimplementedError("verifyHaveAttestation");
+}
+
+export function extractRepairSubtree(_trie: MerkleTrie, _prefix: string): MerkleRepairResult {
+  throw new UnimplementedError("extractRepairSubtree");
+}

--- a/packages/merkle/src/index.ts
+++ b/packages/merkle/src/index.ts
@@ -1,54 +1,8 @@
-import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/codec";
-
-export interface Radix16Node {
-  readonly prefix: string;
-  readonly hash: string;
-  readonly count: number;
-  readonly children: readonly (Radix16Node | null)[];
-}
-
-export interface MerkleTrie {
-  readonly root: string;
-  readonly count: number;
-  readonly head: Radix16Node;
-  readonly keyField: string;
-}
-
-export interface MerkleAttestation {
-  readonly root: string;
-  readonly count: number;
-}
-
-export interface MerkleRepairResult {
-  readonly prefix: string;
-  readonly entities: readonly JsonObject[];
-  readonly attestation: MerkleAttestation;
-}
-
-export function parseHaveAttestation(_raw: string): MerkleAttestation {
-  throw new UnimplementedError("parseHaveAttestation");
-}
-
-export function buildMerkleTrie(
-  _protocolVer: ProtocolVersion,
-  _entities: readonly JsonObject[],
-  _keyField: string,
-  _hasher?: Blake3Hasher,
-): MerkleTrie {
-  throw new UnimplementedError("buildMerkleTrie");
-}
-
-export function computeAttestation(
-  _protocolVer: ProtocolVersion,
-  _sliceEntities: readonly JsonObject[],
-  _keyField: string,
-  _viewSig?: ViewSig | null,
-  _hasher?: Blake3Hasher,
-): MerkleAttestation {
-  throw new UnimplementedError("computeAttestation");
-}
-
-export function verifyHaveAttestation(_expected: MerkleAttestation, _actual: MerkleAttestation): boolean {
-  throw new UnimplementedError("verifyHaveAttestation");
-}
-
-export function extractRepairSubtree(_trie: MerkleTrie, _prefix: string): MerkleRepairResult {
-  throw new UnimplementedError("extractRepairSubtree");
-}
+export {
+  buildMerkleTrie,
+  computeAttestation,
+  extractRepairSubtree,
+  parseHaveAttestation,
+  verifyHaveAttestation,
+} from "./merkle.core";
+export type { MerkleAttestation, MerkleRepairResult, MerkleTrie, Radix16Node } from "./merkle.types";
```

*(Note on `transport.types.ts` patch header: remove the redundant `--- / +++` line before `diff --git` if feeding directly into `git apply`.)*

Ready for **Part 2/3** (`packages/codec`, `packages/store`, `packages/store-redis`, `packages/store-s3`) whenever you say go.


Part **2/3**: **`@dyffr/codec`, `@dyffr/store`, `@dyffr/store-redis`, `@dyffr/store-s3`**

```diff
diff --git a/packages/codec/src/errors.ts b/packages/codec/src/errors.types.ts
similarity index 100%
rename from packages/codec/src/errors.ts
rename to packages/codec/src/errors.types.ts

diff --git a/packages/codec/src/schema/crypto.ts b/packages/codec/src/schema/crypto.types.ts
similarity index 100%
rename from packages/codec/src/schema/crypto.ts
rename to packages/codec/src/schema/crypto.types.ts

diff --git a/packages/codec/src/codec/cbor.ts b/packages/codec/src/codec/cbor.core.ts
similarity index 80%
rename from packages/codec/src/codec/cbor.ts
rename to packages/codec/src/codec/cbor.core.ts
--- a/packages/codec/src/codec/cbor.ts
+++ b/packages/codec/src/codec/cbor.core.ts
@@ -1,5 +1,5 @@
-import { UnimplementedError } from "../errors";
-import type { JsonValue } from "../schema/crypto";
+import { UnimplementedError } from "../errors.types";
+import type { JsonValue } from "../schema/crypto.types";
 
 export function encodeCanonicalCbor(_value: JsonValue): Uint8Array {
   throw new UnimplementedError("encodeCanonicalCbor");

diff --git a/packages/codec/src/schema/projections.ts b/packages/codec/src/schema/projections.core.ts
similarity index 85%
rename from packages/codec/src/schema/projections.ts
rename to packages/codec/src/schema/projections.core.ts
--- a/packages/codec/src/schema/projections.ts
+++ b/packages/codec/src/schema/projections.core.ts
@@ -1,6 +1,6 @@
-import { UnimplementedError } from "../errors";
-import type { CryptoProvider, EntityRecord, JsonObject } from "./crypto";
-import type { CompiledEntityPolicy } from "./policy";
+import { UnimplementedError } from "../errors.types";
+import type { CryptoProvider, EntityRecord, JsonObject } from "./crypto.types";
+import type { CompiledEntityPolicy } from "./policy.types";
 
 export function projectSync<TEntity extends EntityRecord>(
   _policy: CompiledEntityPolicy<TEntity>,

--- /dev/null
+++ b/packages/codec/src/schema/policy.types.ts
@@ -0,0 +1,38 @@
+import type { EntityRecord, PriorityRankRule } from "./crypto.types";
+
+export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";
+
+export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord> {
+  readonly key: Extract<keyof TEntity, string> | string;
+  readonly identity?: readonly string[] | undefined;
+  readonly volatile?: readonly string[] | undefined;
+  readonly writableVolatile?: readonly string[] | undefined;
+  readonly secret?: readonly string[] | undefined;
+  readonly noise?: readonly string[] | undefined;
+  readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
+  readonly priorityRanks?: readonly PriorityRankRule[] | undefined;
+}
+
+export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
+  readonly name: string;
+  readonly keyField: string;
+  readonly config: EntityPolicyConfig<TEntity>;
+  readonly knownPaths: readonly string[];
+  readonly fieldClasses: Readonly<Record<string, FieldClass>>;
+  readonly writableVolatile: readonly string[];
+  readonly keyedMaps: Readonly<Record<string, string>>;
+  readonly isClosedSchema: boolean;
+  readonly priorityRanks: readonly PriorityRankRule[];
+}
+
+export interface EntityPolicyIr {
+  readonly version: 1;
+  readonly name: string;
+  readonly key: string;
+  readonly identity: readonly string[];
+  readonly volatile: readonly string[];
+  readonly writableVolatile: readonly string[];
+  readonly secret: readonly string[];
+  readonly noise: readonly string[];
+  readonly keyedMaps: Readonly<Record<string, string>>;
+  readonly knownPaths: readonly string[];
+  readonly isClosedSchema: boolean;
+  readonly priorityRanks: readonly PriorityRankRule[];
+}

--- /dev/null
+++ b/packages/codec/src/schema/policy.core.ts
@@ -0,0 +1,41 @@
+import { UnimplementedError } from "../errors.types";
+import type { EntityRecord } from "./crypto.types";
+import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";
+
+export function bindEntityPolicy<TEntity extends EntityRecord>(
+  name: string,
+  config: EntityPolicyConfig<TEntity>,
+  knownPaths?: readonly string[],
+): CompiledEntityPolicy<TEntity> {
+  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
+  const classLists: readonly (readonly [readonly string[] | undefined, FieldClass])[] = [
+    [config.identity, "identity"],
+    [config.volatile, "volatile"],
+    [config.writableVolatile, "volatile"],
+    [config.secret, "secret"],
+    [config.noise, "noise"],
+  ];
+  for (const [paths, fieldClass] of classLists) {
+    for (const path of paths ?? []) fieldClasses[path] = fieldClass;
+  }
+  return {
+    name,
+    keyField: config.key,
+    config,
+    knownPaths: knownPaths ?? [],
+    fieldClasses,
+    writableVolatile: config.writableVolatile ?? [],
+    keyedMaps: config.keyedMaps ?? {},
+    isClosedSchema: knownPaths !== undefined,
+    priorityRanks: config.priorityRanks ?? [],
+  };
+}
+
+export function exportPolicyIr<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
+  throw new UnimplementedError("exportPolicyIr");
+}
+
+export function importPolicyIr(_ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
+  throw new UnimplementedError("importPolicyIr");
+}
+
+export function classifyPath<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
+  throw new UnimplementedError("classifyPath");
+}

--- a/packages/codec/src/schema/policy.ts
+++ /dev/null
@@ -1,84 +0,0 @@
-import { UnimplementedError } from "../errors";
-import type { EntityRecord, PriorityRankRule } from "./crypto";
-
-export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";
-
-export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord> {
-  readonly key: Extract<keyof TEntity, string> | string;
-  readonly identity?: readonly string[] | undefined;
-  readonly volatile?: readonly string[] | undefined;
-  readonly writableVolatile?: readonly string[] | undefined;
-  readonly secret?: readonly string[] | undefined;
-  readonly noise?: readonly string[] | undefined;
-  readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
-  readonly priorityRanks?: readonly PriorityRankRule[] | undefined;
-}
-
-export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
-  readonly name: string;
-  readonly keyField: string;
-  readonly config: EntityPolicyConfig<TEntity>;
-  readonly knownPaths: readonly string[];
-  readonly fieldClasses: Readonly<Record<string, FieldClass>>;
-  readonly writableVolatile: readonly string[];
-  readonly keyedMaps: Readonly<Record<string, string>>;
-  readonly isClosedSchema: boolean;
-  readonly priorityRanks: readonly PriorityRankRule[];
-}
-
-export interface EntityPolicyIr {
-  readonly version: 1;
-  readonly name: string;
-  readonly key: string;
-  readonly identity: readonly string[];
-  readonly volatile: readonly string[];
-  readonly writableVolatile: readonly string[];
-  readonly secret: readonly string[];
-  readonly noise: readonly string[];
-  readonly keyedMaps: Readonly<Record<string, string>>;
-  readonly knownPaths: readonly string[];
-  readonly isClosedSchema: boolean;
-  readonly priorityRanks: readonly PriorityRankRule[];
-}
-
-export function bindEntityPolicy<TEntity extends EntityRecord>(
-  name: string,
-  config: EntityPolicyConfig<TEntity>,
-  knownPaths?: readonly string[],
-): CompiledEntityPolicy<TEntity> {
-  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
-  const classLists: readonly (readonly [readonly string[] | undefined, FieldClass])[] = [
-    [config.identity, "identity"],
-    [config.volatile, "volatile"],
-    [config.writableVolatile, "volatile"],
-    [config.secret, "secret"],
-    [config.noise, "noise"],
-  ];
-  for (const [paths, fieldClass] of classLists) {
-    for (const path of paths ?? []) fieldClasses[path] = fieldClass;
-  }
-  return {
-    name,
-    keyField: config.key,
-    config,
-    knownPaths: knownPaths ?? [],
-    fieldClasses,
-    writableVolatile: config.writableVolatile ?? [],
-    keyedMaps: config.keyedMaps ?? {},
-    isClosedSchema: knownPaths !== undefined,
-    priorityRanks: config.priorityRanks ?? [],
-  };
-}
-
-export function exportPolicyIr<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
-  throw new UnimplementedError("exportPolicyIr");
-}
-
-export function importPolicyIr(_ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
-  throw new UnimplementedError("importPolicyIr");
-}
-
-export function classifyPath<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
-  throw new UnimplementedError("classifyPath");
-}

--- /dev/null
+++ b/packages/codec/src/schema/standard.types.ts
@@ -0,0 +1,44 @@
+import type { JsonObject, JsonValue } from "./crypto.types";
+
+export interface StandardSchemaPathSegment {
+  readonly key: PropertyKey;
+}
+
+export interface StandardSchemaIssue {
+  readonly message: string;
+  readonly path?: readonly (PropertyKey | StandardSchemaPathSegment)[] | undefined;
+}
+
+export type StandardSchemaResult<TOutput> =
+  | { readonly value: TOutput; readonly issues?: undefined }
+  | { readonly issues: readonly StandardSchemaIssue[] };
+
+export interface StandardSchemaLike<TOutput> {
+  readonly "~standard": {
+    readonly version: 1;
+    readonly vendor: string;
+    readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
+  };
+  readonly jsonSchema?: JsonSchemaObject | undefined;
+}
+
+export interface JsonSchemaProperty {
+  readonly type?: string | undefined;
+  readonly enum?: readonly JsonValue[] | undefined;
+  readonly description?: string | undefined;
+  readonly items?: JsonSchemaProperty | undefined;
+  readonly properties?: Readonly<Record<string, JsonSchemaProperty>> | undefined;
+  readonly required?: readonly string[] | undefined;
+  readonly additionalProperties?: boolean | JsonSchemaProperty | undefined;
+}
+
+export interface JsonSchemaObject {
+  readonly $schema?: string | undefined;
+  readonly type: "object";
+  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
+  readonly required?: readonly string[] | undefined;
+  readonly additionalProperties?: boolean | undefined;
+}
+
+export type JsonSchemaSpec<TOutput = JsonObject> = JsonSchemaObject & {
+  readonly _output?: TOutput | undefined;
+};
+
+export type SchemaSource<TOutput = JsonObject> = StandardSchemaLike<TOutput> | JsonSchemaSpec<TOutput>;

--- /dev/null
+++ b/packages/codec/src/schema/standard.core.ts
@@ -0,0 +1,11 @@
+import { UnimplementedError } from "../errors.types";
+import type { JsonValue } from "./crypto.types";
+import type { JsonSchemaObject, SchemaSource, StandardSchemaResult } from "./standard.types";
+
+export function extractJsonSchema<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
+  throw new UnimplementedError("extractJsonSchema");
+}
+
+export function validateWithSchema<TOutput>(_schema: SchemaSource<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
+  throw new UnimplementedError("validateWithSchema");
+}

--- a/packages/codec/src/schema/standard.ts
+++ /dev/null
@@ -1,54 +0,0 @@
-import { UnimplementedError } from "../errors";
-import type { JsonObject, JsonValue } from "./crypto";
-
-export interface StandardSchemaPathSegment {
-  readonly key: PropertyKey;
-}
-
-export interface StandardSchemaIssue {
-  readonly message: string;
-  readonly path?: readonly (PropertyKey | StandardSchemaPathSegment)[] | undefined;
-}
-
-export type StandardSchemaResult<TOutput> =
-  | { readonly value: TOutput; readonly issues?: undefined }
-  | { readonly issues: readonly StandardSchemaIssue[] };
-
-export interface StandardSchemaLike<TOutput> {
-  readonly "~standard": {
-    readonly version: 1;
-    readonly vendor: string;
-    readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
-  };
-  readonly jsonSchema?: JsonSchemaObject | undefined;
-}
-
-export interface JsonSchemaProperty {
-  readonly type?: string | undefined;
-  readonly enum?: readonly JsonValue[] | undefined;
-  readonly description?: string | undefined;
-  readonly items?: JsonSchemaProperty | undefined;
-  readonly properties?: Readonly<Record<string, JsonSchemaProperty>> | undefined;
-  readonly required?: readonly string[] | undefined;
-  readonly additionalProperties?: boolean | JsonSchemaProperty | undefined;
-}
-
-export interface JsonSchemaObject {
-  readonly $schema?: string | undefined;
-  readonly type: "object";
-  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
-  readonly required?: readonly string[] | undefined;
-  readonly additionalProperties?: boolean | undefined;
-}
-
-export type JsonSchemaSpec<TOutput = JsonObject> = JsonSchemaObject & {
-  readonly _output?: TOutput | undefined;
-};
-
-export type SchemaSource<TOutput = JsonObject> = StandardSchemaLike<TOutput> | JsonSchemaSpec<TOutput>;
-
-export function extractJsonSchema<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
-  throw new UnimplementedError("extractJsonSchema");
-}
-
-export function validateWithSchema<TOutput>(_schema: SchemaSource<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
-  throw new UnimplementedError("validateWithSchema");
-}

--- /dev/null
+++ b/packages/codec/src/cache/ring.types.ts
@@ -0,0 +1,10 @@
+import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
+
+export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
+  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
+  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
+}
+
+export interface MemoryBaselineRingOptions {
+  readonly maxEntriesPerScope?: number | undefined;
+}

--- /dev/null
+++ b/packages/codec/src/cache/ring.core.ts
@@ -0,0 +1,20 @@
+import { UnimplementedError } from "../errors.types";
+import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
+import type { BaselineCache, MemoryBaselineRingOptions } from "./ring.types";
+
+export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
+  public readonly maxEntriesPerScope: number;
+
+  public constructor(options?: MemoryBaselineRingOptions) {
+    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
+  }
+
+  public get(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): readonly TEntity[] | null {
+    throw new UnimplementedError("MemoryBaselineRing.get");
+  }
+
+  public put(_ver: ProtocolVersion, _scope: string, _state: string, _entities: readonly TEntity[]): void {
+    throw new UnimplementedError("MemoryBaselineRing.put");
+  }
+}

--- a/packages/codec/src/cache/ring.ts
+++ /dev/null
@@ -1,27 +0,0 @@
-import { UnimplementedError } from "../errors";
-import type { EntityRecord, ProtocolVersion } from "../schema/crypto";
-
-export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
-  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
-  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
-}
-
-export interface MemoryBaselineRingOptions {
-  readonly maxEntriesPerScope?: number | undefined;
-}
-
-export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
-  public readonly maxEntriesPerScope: number;
-
-  public constructor(options?: MemoryBaselineRingOptions) {
-    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
-  }
-
-  public get(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): readonly TEntity[] | null {
-    throw new UnimplementedError("MemoryBaselineRing.get");
-  }
-
-  public put(_ver: ProtocolVersion, _scope: string, _state: string, _entities: readonly TEntity[]): void {
-    throw new UnimplementedError("MemoryBaselineRing.put");
-  }
-}

--- /dev/null
+++ b/packages/codec/src/codec/diff.types.ts
@@ -0,0 +1,11 @@
+import type { JsonObject, JsonValue } from "../schema/crypto.types";
+
+export type DiffOp =
+  | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
+  | { readonly kind: "remove"; readonly key: string }
+  | { readonly kind: "collapse"; readonly prefix: string; readonly count: number }
+  | { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }
+  | { readonly kind: "insert"; readonly key: string; readonly pointer: string; readonly value: JsonValue }
+  | { readonly kind: "delete"; readonly key: string; readonly pointer: string }
+  | { readonly kind: "reveal"; readonly key: string; readonly attrs: JsonObject }
+  | { readonly kind: "hide"; readonly count: number };

--- /dev/null
+++ b/packages/codec/src/codec/diff.core.ts
@@ -0,0 +1,16 @@
+import { UnimplementedError } from "../errors.types";
+import type { JsonObject } from "../schema/crypto.types";
+import type { DiffOp } from "./diff.types";
+
+export function computeEntityDiffs(
+  _prevEntities: readonly JsonObject[],
+  _currEntities: readonly JsonObject[],
+  _keyField: string,
+  _keyedMaps?: Readonly<Record<string, string>>,
+): readonly DiffOp[] {
+  throw new UnimplementedError("computeEntityDiffs");
+}
+
+export function collapseTombstones(_ops: readonly DiffOp[], _survivingKeys: readonly string[]): readonly DiffOp[] {
+  throw new UnimplementedError("collapseTombstones");
+}

--- a/packages/codec/src/codec/diff.ts
+++ /dev/null
@@ -1,26 +0,0 @@
-import { UnimplementedError } from "../errors";
-import type { JsonObject, JsonValue } from "../schema/crypto";
-
-export type DiffOp =
-  | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
-  | { readonly kind: "remove"; readonly key: string }
-  | { readonly kind: "collapse"; readonly prefix: string; readonly count: number }
-  | { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }
-  | { readonly kind: "insert"; readonly key: string; readonly pointer: string; readonly value: JsonValue }
-  | { readonly kind: "delete"; readonly key: string; readonly pointer: string }
-  | { readonly kind: "reveal"; readonly key: string; readonly attrs: JsonObject }
-  | { readonly kind: "hide"; readonly count: number };
-
-export function computeEntityDiffs(
-  _prevEntities: readonly JsonObject[],
-  _currEntities: readonly JsonObject[],
-  _keyField: string,
-  _keyedMaps?: Readonly<Record<string, string>>,
-): readonly DiffOp[] {
-  throw new UnimplementedError("computeEntityDiffs");
-}
-
-export function collapseTombstones(_ops: readonly DiffOp[], _survivingKeys: readonly string[]): readonly DiffOp[] {
-  throw new UnimplementedError("collapseTombstones");
-}

--- /dev/null
+++ b/packages/codec/src/codec/hash.types.ts
@@ -0,0 +1 @@
+export const WIRE_PREFIX_CHARS: number = 8;

--- /dev/null
+++ b/packages/codec/src/codec/hash.core.ts
@@ -0,0 +1,52 @@
+import { UnimplementedError } from "../errors.types";
+import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto.types";
+import type { CompiledEntityPolicy } from "../schema/policy.types";
+
+export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
+  throw new UnimplementedError("defaultBlake3Hasher");
+}
+
+export function blake3Hash(_data: Uint8Array, _hasher?: Blake3Hasher): Uint8Array {
+  throw new UnimplementedError("blake3Hash");
+}
+
+export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string {
+  throw new UnimplementedError("toBase64UrlPrefix");
+}
+
+export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
+  throw new UnimplementedError("matchesDigestPrefix");
+}
+
+export function percentEncodeTokenPart(_value: string): string {
+  throw new UnimplementedError("percentEncodeTokenPart");
+}
+
+export function percentDecodeTokenPart(_value: string): string {
+  throw new UnimplementedError("percentDecodeTokenPart");
+}
+
+export function computeSchemaHash<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _hasher?: Blake3Hasher): string {
+  throw new UnimplementedError("computeSchemaHash");
+}
+
+export function computeScope(
+  _protocolVer: ProtocolVersion,
+  _cmd: string,
+  _filters: JsonValue,
+  _authz: AuthzIdentity,
+  _schemaHash: string,
+  _hasher?: Blake3Hasher,
+): string {
+  throw new UnimplementedError("computeScope");
+}
+
+export function computeStateDigest(
+  _protocolVer: ProtocolVersion,
+  _canonicalEntities: readonly JsonValue[],
+  _hasher?: Blake3Hasher,
+): string {
+  throw new UnimplementedError("computeStateDigest");
+}
+
+export function computeCasDigest(_pairs: readonly (readonly [string, string])[], _hasher?: Blake3Hasher): string {
+  throw new UnimplementedError("computeCasDigest");
+}

--- a/packages/codec/src/codec/hash.ts
+++ /dev/null
@@ -1,59 +0,0 @@
-import { UnimplementedError } from "../errors";
-import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
-import type { CompiledEntityPolicy } from "../schema/policy";
-
-export const WIRE_PREFIX_CHARS: number = 8;
-
-export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
-  throw new UnimplementedError("defaultBlake3Hasher");
-}
-
-export function blake3Hash(_data: Uint8Array, _hasher?: Blake3Hasher): Uint8Array {
-  throw new UnimplementedError("blake3Hash");
-}
-
-export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string {
-  throw new UnimplementedError("toBase64UrlPrefix");
-}
-
-export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
-  throw new UnimplementedError("matchesDigestPrefix");
-}
-
-export function percentEncodeTokenPart(_value: string): string {
-  throw new UnimplementedError("percentEncodeTokenPart");
-}
-
-export function percentDecodeTokenPart(_value: string): string {
-  throw new UnimplementedError("percentDecodeTokenPart");
-}
-
-export function computeSchemaHash<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _hasher?: Blake3Hasher): string {
-  throw new UnimplementedError("computeSchemaHash");
-}
-
-export function computeScope(
-  _protocolVer: ProtocolVersion,
-  _cmd: string,
-  _filters: JsonValue,
-  _authz: AuthzIdentity,
-  _schemaHash: string,
-  _hasher?: Blake3Hasher,
-): string {
-  throw new UnimplementedError("computeScope");
-}
-
-export function computeStateDigest(
-  _protocolVer: ProtocolVersion,
-  _canonicalEntities: readonly JsonValue[],
-  _hasher?: Blake3Hasher,
-): string {
-  throw new UnimplementedError("computeStateDigest");
-}
-
-export function computeCasDigest(_pairs: readonly (readonly [string, string])[], _hasher?: Blake3Hasher): string {
-  throw new UnimplementedError("computeCasDigest");
-}

--- /dev/null
+++ b/packages/codec/src/frame/json.types.ts
@@ -0,0 +1,21 @@
+import type { DiffOp } from "../codec/diff.types";
+import type { JsonObject } from "../schema/crypto.types";
+
+export type FrameKind = "snapshot" | "delta" | "unchanged" | "plan";
+
+export type PrecondStatus = "ok" | "stale" | "unverified";
+
+export interface FrameBoundary {
+  readonly shown: number;
+  readonly total: number;
+  readonly has_more?: boolean | undefined;
+  readonly after: string;
+}
+
+export interface FrameJsonEnvelope {
+  readonly token: string | null;
+  readonly kind: FrameKind;
+  readonly entities?: readonly JsonObject[] | undefined;
+  readonly ops?: readonly DiffOp[] | undefined;
+  readonly precond?: PrecondStatus | undefined;
+  readonly boundary?: FrameBoundary | undefined;
+}

--- /dev/null
+++ b/packages/codec/src/frame/json.core.ts
@@ -0,0 +1,6 @@
+import { UnimplementedError } from "../errors.types";
+import type { FrameJsonEnvelope } from "./json.types";
+
+export function buildFrameJson(_envelope: FrameJsonEnvelope): string {
+  throw new UnimplementedError("buildFrameJson");
+}

--- a/packages/codec/src/frame/json.ts
+++ /dev/null
@@ -1,26 +0,0 @@
-import type { DiffOp } from "../codec/diff";
-import { UnimplementedError } from "../errors";
-import type { JsonObject } from "../schema/crypto";
-
-export type FrameKind = "snapshot" | "delta" | "unchanged" | "plan";
-
-export type PrecondStatus = "ok" | "stale" | "unverified";
-
-export interface FrameBoundary {
-  readonly shown: number;
-  readonly total: number;
-  readonly has_more?: boolean | undefined;
-  readonly after: string;
-}
-
-export interface FrameJsonEnvelope {
-  readonly token: string | null;
-  readonly kind: FrameKind;
-  readonly entities?: readonly JsonObject[] | undefined;
-  readonly ops?: readonly DiffOp[] | undefined;
-  readonly precond?: PrecondStatus | undefined;
-  readonly boundary?: FrameBoundary | undefined;
-}
-
-export function buildFrameJson(_envelope: FrameJsonEnvelope): string {
-  throw new UnimplementedError("buildFrameJson");
-}

--- /dev/null
+++ b/packages/codec/src/frame/token.types.ts
@@ -0,0 +1,48 @@
+import { DyffrDomainError } from "../errors.types";
+
+export type ViewSigErrorCode =
+  | "INVALID_TOKEN"
+  | "INVALID_VIEWSIG"
+  | "SCOPE_MISMATCH"
+  | "CAS_CONFLICT"
+  | "HIDDEN_TARGET"
+  | "FIELD_MASKED"
+  | "UNKNOWN_FIELDS_DIGEST";
+
+export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
+  public readonly hint?: string | undefined;
+  public readonly expected?: string | undefined;
+  public readonly actual?: string | undefined;
+
+  public constructor(
+    code: ViewSigErrorCode,
+    options?: {
+      readonly message?: string | undefined;
+      readonly retryable?: boolean | undefined;
+      readonly hint?: string | undefined;
+      readonly expected?: string | undefined;
+      readonly actual?: string | undefined;
+    },
+  ) {
+    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
+    this.hint = options?.hint;
+    this.expected = options?.expected;
+    this.actual = options?.actual;
+  }
+}
+
+export interface ViewSig {
+  readonly fieldsTag?: string | undefined;
+  readonly afterKey?: string | undefined;
+  readonly cutKey?: string | undefined;
+  readonly hop: number;
+}
+
+export interface ParsedToken {
+  readonly scope: string | null;
+  readonly state: string;
+  readonly cas: string;
+  readonly viewSig: ViewSig | null;
+}
+
+export interface FieldsRegistry {
+  resolve(fieldsDigest4: string): readonly string[] | null;
+  register(fields: readonly string[]): string;
+}

--- /dev/null
+++ b/packages/codec/src/frame/token.core.ts
@@ -0,0 +1,26 @@
+import { UnimplementedError } from "../errors.types";
+import type { FieldsRegistry, ParsedToken, ViewSig } from "./token.types";
+
+export function parseToken(_tokenStr: string): ParsedToken {
+  throw new UnimplementedError("parseToken");
+}
+
+export function formatToken(_token: ParsedToken): string {
+  throw new UnimplementedError("formatToken");
+}
+
+export function parseViewSig(_raw: string): ViewSig {
+  throw new UnimplementedError("parseViewSig");
+}
+
+export function formatViewSig(_viewSig: ViewSig): string {
+  throw new UnimplementedError("formatViewSig");
+}
+
+export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
+  throw new UnimplementedError("encodeFieldsTag");
+}
+
+export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
+  throw new UnimplementedError("decodeFieldsTag");
+}

--- a/packages/codec/src/frame/token.ts
+++ /dev/null
@@ -1,75 +0,0 @@
-import { DyffrDomainError, UnimplementedError } from "../errors";
-
-export type ViewSigErrorCode =
-  | "INVALID_TOKEN"
-  | "INVALID_VIEWSIG"
-  | "SCOPE_MISMATCH"
-  | "CAS_CONFLICT"
-  | "HIDDEN_TARGET"
-  | "FIELD_MASKED"
-  | "UNKNOWN_FIELDS_DIGEST";
-
-export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
-  public readonly hint?: string | undefined;
-  public readonly expected?: string | undefined;
-  public readonly actual?: string | undefined;
-
-  public constructor(
-    code: ViewSigErrorCode,
-    options?: {
-      readonly message?: string | undefined;
-      readonly retryable?: boolean | undefined;
-      readonly hint?: string | undefined;
-      readonly expected?: string | undefined;
-      readonly actual?: string | undefined;
-    },
-  ) {
-    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
-    this.hint = options?.hint;
-    this.expected = options?.expected;
-    this.actual = options?.actual;
-  }
-}
-
-export interface ViewSig {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface ParsedToken {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSig | null;
-}
-
-export interface FieldsRegistry {
-  resolve(fieldsDigest4: string): readonly string[] | null;
-  register(fields: readonly string[]): string;
-}
-
-export function parseToken(_tokenStr: string): ParsedToken {
-  throw new UnimplementedError("parseToken");
-}
-
-export function formatToken(_token: ParsedToken): string {
-  throw new UnimplementedError("formatToken");
-}
-
-export function parseViewSig(_raw: string): ViewSig {
-  throw new UnimplementedError("parseViewSig");
-}
-
-export function formatViewSig(_viewSig: ViewSig): string {
-  throw new UnimplementedError("formatViewSig");
-}
-
-export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
-  throw new UnimplementedError("encodeFieldsTag");
-}
-
-export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
-  throw new UnimplementedError("decodeFieldsTag");
-}

--- /dev/null
+++ b/packages/codec/src/frame/framer.types.ts
@@ -0,0 +1,100 @@
+import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto.types";
+import type { CompiledEntityPolicy } from "../schema/policy.types";
+import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json.types";
+import type { FieldsRegistry, ParsedToken, ViewSig } from "./token.types";
+
+export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
+  readonly fields?: readonly string[] | undefined;
+  readonly budget?: number | undefined;
+  readonly after?: string | undefined;
+  readonly format?: "compact" | "json" | "human" | undefined;
+  readonly repairPrefix?: string | undefined;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly priorities?: Readonly<Record<string, number>> | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface FramePrevInput {
+  readonly state: string;
+  readonly cas: string;
+  readonly entities: readonly EntityRecord[];
+  readonly viewSig: ViewSig | null;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly state: string;
+  readonly cas: string;
+  readonly entities: readonly TEntity[];
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly scope: string;
+  readonly since: ParsedToken;
+  readonly currState: string;
+  readonly currCas: string;
+  readonly view: ViewOptions<TEntity>;
+}
+
+export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly scope: string;
+  readonly prev: FramePrevInput | null;
+  readonly curr: FrameCurrInput<TEntity>;
+  readonly view: ViewOptions<TEntity>;
+  readonly forceSnapshot?: boolean | undefined;
+}
+
+export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly precond: PrecondStatus;
+  readonly cas: string | null;
+  readonly curr: readonly TEntity[];
+  readonly next: readonly TEntity[];
+  readonly view?: ViewOptions<TEntity> | undefined;
+}
+
+export interface SliceInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly EntityRecord[];
+  readonly viewSig: ViewSig | null;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly priorities?: Readonly<Record<string, number>> | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface FrameResult {
+  readonly kind: FrameKind;
+  readonly token: string | null;
+  readonly text: string;
+  readonly json: string;
+  readonly envelope: FrameJsonEnvelope;
+  readonly sliceEntities: readonly JsonObject[];
+  readonly renderEntities: readonly JsonObject[];
+  readonly fieldsEntry?: readonly [string, readonly string[]] | undefined;
+}
+
+export interface AmbiguousFrameResult {
+  readonly kind: "ambiguous";
+  readonly token: null;
+  readonly text: string;
+  readonly json: string;
+}
+
+export interface CodecOptions {
+  readonly crypto: CryptoProvider;
+  readonly hasher?: Blake3Hasher | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+  readonly maxHop?: number | undefined;
+  readonly maxDeltaFraction?: number | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
+  readonly schemaHash: string;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
+  readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
+  readonly frame: (input: FrameInput<TEntity>) => FrameResult;
+  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
+  readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
+}

--- /dev/null
+++ b/packages/codec/src/frame/framer.core.ts
@@ -0,0 +1,27 @@
+import { UnimplementedError } from "../errors.types";
+import type { EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto.types";
+import type { AmbiguousFrameResult, FrameInput, FramePlanInput, FrameResult, SliceInput, TryUnchangedInput } from "./framer.types";
+
+export function hashCodecState<TEntity extends EntityRecord>(_protocolVer: ProtocolVersion, _entities: readonly TEntity[]): string {
+  throw new UnimplementedError("CodecInstance.hashState");
+}
+
+export function tryFrameUnchanged<TEntity extends EntityRecord>(_input: TryUnchangedInput<TEntity>): FrameResult | null {
+  throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
+}
+
+export function frameEntities<TEntity extends EntityRecord>(_input: FrameInput<TEntity>): FrameResult {
+  throw new UnimplementedError("CodecInstance.frame");
+}
+
+export function framePlanEntities<TEntity extends EntityRecord>(_input: FramePlanInput<TEntity>): FrameResult {
+  throw new UnimplementedError("CodecInstance.framePlan");
+}
+
+export function sliceEntities<TEntity extends EntityRecord>(_input: SliceInput<TEntity>): readonly JsonObject[] {
+  throw new UnimplementedError("CodecInstance.slice");
+}
+
+export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
+  throw new UnimplementedError("formatAmbiguousFrame");
+}

--- /dev/null
+++ b/packages/codec/src/frame/framer.wire.ts
@@ -0,0 +1,20 @@
+import type { EntityRecord } from "../schema/crypto.types";
+import type { CompiledEntityPolicy } from "../schema/policy.types";
+import { frameEntities, framePlanEntities, hashCodecState, sliceEntities, tryFrameUnchanged } from "./framer.core";
+import type { CodecInstance, CodecOptions } from "./framer.types";
+
+export function createCodec<TEntity extends EntityRecord>(
+  policy: CompiledEntityPolicy<TEntity>,
+  _options: CodecOptions,
+): CodecInstance<TEntity> {
+  return {
+    schemaHash: "",
+    policy,
+    hashState: hashCodecState,
+    tryFrameUnchanged,
+    frame: frameEntities,
+    framePlan: framePlanEntities,
+    slice: sliceEntities,
+  };
+}

--- a/packages/codec/src/frame/framer.ts
+++ /dev/null
@@ -1,134 +0,0 @@
-import { UnimplementedError } from "../errors";
-import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
-import type { CompiledEntityPolicy } from "../schema/policy";
-import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json";
-import type { FieldsRegistry, ParsedToken, ViewSig } from "./token";
-
-export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
-  readonly fields?: readonly string[] | undefined;
-  readonly budget?: number | undefined;
-  readonly after?: string | undefined;
-  readonly format?: "compact" | "json" | "human" | undefined;
-  readonly repairPrefix?: string | undefined;
-  readonly priority?: ((entity: TEntity) => number) | undefined;
-  readonly priorities?: Readonly<Record<string, number>> | undefined;
-  readonly fieldsRegistry?: FieldsRegistry | undefined;
-  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
-}
-
-export interface FramePrevInput {
-  readonly state: string;
-  readonly cas: string;
-  readonly entities: readonly EntityRecord[];
-  readonly viewSig: ViewSig | null;
-  readonly fieldsRegistry?: FieldsRegistry | undefined;
-  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
-}
-
-export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
-  readonly state: string;
-  readonly cas: string;
-  readonly entities: readonly TEntity[];
-  readonly upstreamTruncated?: boolean | undefined;
-}
-
-export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
-  readonly scope: string;
-  readonly since: ParsedToken;
-  readonly currState: string;
-  readonly currCas: string;
-  readonly view: ViewOptions<TEntity>;
-}
-
-export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
-  readonly scope: string;
-  readonly prev: FramePrevInput | null;
-  readonly curr: FrameCurrInput<TEntity>;
-  readonly view: ViewOptions<TEntity>;
-  readonly forceSnapshot?: boolean | undefined;
-}
-
-export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
-  readonly precond: PrecondStatus;
-  readonly cas: string | null;
-  readonly curr: readonly TEntity[];
-  readonly next: readonly TEntity[];
-  readonly view?: ViewOptions<TEntity> | undefined;
-}
-
-export interface SliceInput<TEntity extends EntityRecord = EntityRecord> {
-  readonly entities: readonly EntityRecord[];
-  readonly viewSig: ViewSig | null;
-  readonly priority?: ((entity: TEntity) => number) | undefined;
-  readonly priorities?: Readonly<Record<string, number>> | undefined;
-  readonly fieldsRegistry?: FieldsRegistry | undefined;
-  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
-}
-
-export interface FrameResult {
-  readonly kind: FrameKind;
-  readonly token: string | null;
-  readonly text: string;
-  readonly json: string;
-  readonly envelope: FrameJsonEnvelope;
-  readonly sliceEntities: readonly JsonObject[];
-  readonly renderEntities: readonly JsonObject[];
-  readonly fieldsEntry?: readonly [string, readonly string[]] | undefined;
-}
-
-export interface AmbiguousFrameResult {
-  readonly kind: "ambiguous";
-  readonly token: null;
-  readonly text: string;
-  readonly json: string;
-}
-
-export interface CodecOptions {
-  readonly crypto: CryptoProvider;
-  readonly hasher?: Blake3Hasher | undefined;
-  readonly protocolVer?: ProtocolVersion | undefined;
-  readonly maxHop?: number | undefined;
-  readonly maxDeltaFraction?: number | undefined;
-  readonly fieldsRegistry?: FieldsRegistry | undefined;
-  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
-}
-
-export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
-  readonly schemaHash: string;
-  readonly policy: CompiledEntityPolicy<TEntity>;
-  readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
-  readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
-  readonly frame: (input: FrameInput<TEntity>) => FrameResult;
-  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
-  readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
-}
-
-export function createCodec<TEntity extends EntityRecord>(
-  policy: CompiledEntityPolicy<TEntity>,
-  _options: CodecOptions,
-): CodecInstance<TEntity> {
-  return {
-    schemaHash: "",
-    policy,
-    hashState: (_protocolVer: ProtocolVersion, _entities: readonly TEntity[]): string => {
-      throw new UnimplementedError("CodecInstance.hashState");
-    },
-    tryFrameUnchanged: (_input: TryUnchangedInput<TEntity>): FrameResult | null => {
-      throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
-    },
-    frame: (_input: FrameInput<TEntity>): FrameResult => {
-      throw new UnimplementedError("CodecInstance.frame");
-    },
-    framePlan: (_input: FramePlanInput<TEntity>): FrameResult => {
-      throw new UnimplementedError("CodecInstance.framePlan");
-    },
-    slice: (_input: SliceInput<TEntity>): readonly JsonObject[] => {
-      throw new UnimplementedError("CodecInstance.slice");
-    },
-  };
-}
-
-export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
-  throw new UnimplementedError("formatAmbiguousFrame");
-}

--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -1,44 +1,47 @@
-export { type BaselineCache, MemoryBaselineRing, type MemoryBaselineRingOptions } from "./cache/ring";
-export { decodeCanonicalCbor, encodeCanonicalCbor } from "./codec/cbor";
-export { collapseTombstones, computeEntityDiffs, type DiffOp } from "./codec/diff";
+export { MemoryBaselineRing } from "./cache/ring.core";
+export type { BaselineCache, MemoryBaselineRingOptions } from "./cache/ring.types";
+export { decodeCanonicalCbor, encodeCanonicalCbor } from "./codec/cbor.core";
+export { collapseTombstones, computeEntityDiffs } from "./codec/diff.core";
+export type { DiffOp } from "./codec/diff.types";
 export {
   blake3Hash,
   computeCasDigest,
   computeSchemaHash,
   computeScope,
   computeStateDigest,
   defaultBlake3Hasher,
   matchesDigestPrefix,
   percentDecodeTokenPart,
   percentEncodeTokenPart,
   toBase64UrlPrefix,
-  WIRE_PREFIX_CHARS,
-} from "./codec/hash";
-export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors";
+} from "./codec/hash.core";
+export { WIRE_PREFIX_CHARS } from "./codec/hash.types";
+export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors.types";
+export { formatAmbiguousFrame } from "./frame/framer.core";
+export type {
+  AmbiguousFrameResult,
+  CodecInstance,
+  CodecOptions,
+  FrameCurrInput,
+  FrameInput,
+  FramePlanInput,
+  FramePrevInput,
+  FrameResult,
+  SliceInput,
+  TryUnchangedInput,
+  ViewOptions,
+} from "./frame/framer.types";
+export { createCodec } from "./frame/framer.wire";
+export { buildFrameJson } from "./frame/json.core";
+export type { FrameBoundary, FrameJsonEnvelope, FrameKind, PrecondStatus } from "./frame/json.types";
+export { decodeFieldsTag, encodeFieldsTag, formatToken, formatViewSig, parseToken, parseViewSig } from "./frame/token.core";
 export {
-  type AmbiguousFrameResult,
-  type CodecInstance,
-  type CodecOptions,
-  createCodec,
-  type FrameCurrInput,
-  type FrameInput,
-  type FramePlanInput,
-  type FramePrevInput,
-  type FrameResult,
-  formatAmbiguousFrame,
-  type SliceInput,
-  type TryUnchangedInput,
-  type ViewOptions,
-} from "./frame/framer";
-export { buildFrameJson, type FrameBoundary, type FrameJsonEnvelope, type FrameKind, type PrecondStatus } from "./frame/json";
-export {
-  decodeFieldsTag,
-  encodeFieldsTag,
   type FieldsRegistry,
-  formatToken,
-  formatViewSig,
   type ParsedToken,
-  parseToken,
-  parseViewSig,
   type ViewSig,
   ViewSigError,
   type ViewSigErrorCode,
-} from "./frame/token";
+} from "./frame/token.types";
 export type {
   AuthzIdentity,
   Blake3Hasher,
@@ -49,25 +52,24 @@ export type {
   JsonValue,
   PriorityRankRule,
   ProtocolVersion,
-} from "./schema/crypto";
-export {
-  bindEntityPolicy,
-  classifyPath,
-  type CompiledEntityPolicy,
-  type EntityPolicyConfig,
-  type EntityPolicyIr,
-  exportPolicyIr,
-  type FieldClass,
-  importPolicyIr,
-} from "./schema/policy";
-export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections";
-export {
-  extractJsonSchema,
-  type JsonSchemaObject,
-  type JsonSchemaProperty,
-  type JsonSchemaSpec,
-  type SchemaSource,
-  type StandardSchemaIssue,
-  type StandardSchemaLike,
-  type StandardSchemaPathSegment,
-  type StandardSchemaResult,
-  validateWithSchema,
-} from "./schema/standard";
+} from "./schema/crypto.types";
+export { bindEntityPolicy, classifyPath, exportPolicyIr, importPolicyIr } from "./schema/policy.core";
+export type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./schema/policy.types";
+export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections.core";
+export { extractJsonSchema, validateWithSchema } from "./schema/standard.core";
+export type {
+  JsonSchemaObject,
+  JsonSchemaProperty,
+  JsonSchemaSpec,
+  SchemaSource,
+  StandardSchemaIssue,
+  StandardSchemaLike,
+  StandardSchemaPathSegment,
+  StandardSchemaResult,
+} from "./schema/standard.types";

--- /dev/null
+++ b/packages/store/src/store.types.ts
@@ -0,0 +1,91 @@
+import { type CryptoProvider, DyffrDomainError, type EntityRecord, type ProtocolVersion } from "@dyffr/codec";
+import type { ScopeMetadata } from "@dyffr/viewsig";
+
+export const DYFR_MAGIC: string = "DYFR";
+export const DYFI_MAGIC: string = "DYFI";
+export const BIN_FORMAT_VERSION: ProtocolVersion = 1;
+
+export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR" | "UNSUPPORTED";
+
+export class StoreError extends DyffrDomainError<StoreErrorCode> {
+  public constructor(code: StoreErrorCode, message: string, retryable = false) {
+    super("StoreError", code, message, retryable);
+  }
+}
+
+export interface BaselineEntry {
+  readonly protocolVer: ProtocolVersion;
+  readonly scope: string;
+  readonly stateDigest: string;
+  readonly cas: string;
+  readonly entities: readonly EntityRecord[];
+  readonly createdAtMs?: number | undefined;
+}
+
+export type IntentStatus = "PENDING" | "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
+
+export interface IntentRecord {
+  readonly protocolVer: ProtocolVersion;
+  readonly scope: string;
+  readonly opId: string;
+  readonly status: IntentStatus;
+  readonly expectedCas: string | null;
+  readonly leaseExpiresAtMs: number;
+  readonly resultFrameText?: string | undefined;
+  readonly resultFrameJson?: string | undefined;
+  readonly errorCode?: string | undefined;
+  readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
+}
+
+export interface IntentFinalizeUpdate {
+  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
+  readonly resultFrameText?: string | undefined;
+  readonly resultFrameJson?: string | undefined;
+  readonly errorCode?: string | undefined;
+  readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
+}
+
+export interface BaselineStore {
+  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
+  putBaseline(entry: BaselineEntry): Promise<void>;
+  getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
+  putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
+  sweep?: ((maxBytes: number, ttlMs: number) => Promise<number>) | undefined;
+}
+
+export interface IntentStore {
+  getIntent(ver: ProtocolVersion, scope: string, opId: string): Promise<IntentRecord | null>;
+  putIntentPending(record: IntentRecord): Promise<boolean>;
+  finalizeIntent(ver: ProtocolVersion, scope: string, opId: string, update: IntentFinalizeUpdate): Promise<void>;
+}
+
+export interface StoreBundle {
+  readonly baselines: BaselineStore;
+  readonly intents: IntentStore | null;
+  readonly crypto: CryptoProvider;
+}
+
+export interface FsStoreOptions {
+  readonly binName: string;
+  readonly cacheDir?: string | undefined;
+  readonly stateDir?: string | undefined;
+  readonly maxBytes?: number | undefined;
+  readonly ttlMs?: number | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+}
+
+export interface FileLockHandle {
+  readonly path: string;
+  readonly fd: number;
+}
+
+export interface MemoryStoreOptions {
+  readonly binName?: string | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+  readonly withIntents?: boolean | undefined;
+}

--- /dev/null
+++ b/packages/store/src/bin.core.ts
@@ -0,0 +1,10 @@
+import { UnimplementedError } from "@dyffr/codec";
+import type { BaselineEntry } from "./store.types";
+
+export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
+  throw new UnimplementedError("encodeBinRecord");
+}
+
+export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
+  throw new UnimplementedError("decodeBinRecord");
+}

--- /dev/null
+++ b/packages/store/src/intent.core.ts
@@ -0,0 +1,10 @@
+import { UnimplementedError } from "@dyffr/codec";
+import type { IntentRecord } from "./store.types";
+
+export function encodeIntentRecord(_record: IntentRecord): Uint8Array {
+  throw new UnimplementedError("encodeIntentRecord");
+}
+
+export function decodeIntentRecord(_bytes: Uint8Array): IntentRecord {
+  throw new UnimplementedError("decodeIntentRecord");
+}

--- /dev/null
+++ b/packages/store/src/fs.core.ts
@@ -0,0 +1,10 @@
+import { UnimplementedError } from "@dyffr/codec";
+import type { FsStoreOptions, StoreBundle } from "./store.types";
+
+export function resolveCacheRoot(_binName: string, _cacheDir?: string): string {
+  throw new UnimplementedError("resolveCacheRoot");
+}
+
+export function createFsStore(_options: FsStoreOptions): StoreBundle {
+  throw new UnimplementedError("createFsStore");
+}

--- a/packages/store/src/fs.ts
+++ /dev/null
@@ -1,19 +0,0 @@
-import { type CryptoProvider, UnimplementedError } from "@dyffr/codec";
-import type { StoreBundle } from "./index";
-
-export interface FsStoreOptions {
-  readonly binName: string;
-  readonly cacheDir?: string | undefined;
-  readonly stateDir?: string | undefined;
-  readonly maxBytes?: number | undefined;
-  readonly ttlMs?: number | undefined;
-  readonly crypto?: CryptoProvider | undefined;
-}
-
-export function resolveCacheRoot(_binName: string, _cacheDir?: string): string {
-  throw new UnimplementedError("resolveCacheRoot");
-}
-
-export function createFsStore(_options: FsStoreOptions): StoreBundle {
-  throw new UnimplementedError("createFsStore");
-}

--- /dev/null
+++ b/packages/store/src/lock.core.ts
@@ -0,0 +1,14 @@
+import { UnimplementedError } from "@dyffr/codec";
+import type { FileLockHandle } from "./store.types";
+
+export function acquireFlock(_lockPath: string): FileLockHandle {
+  throw new UnimplementedError("acquireFlock");
+}
+
+export function tryAcquireFlock(_lockPath: string): FileLockHandle | null {
+  throw new UnimplementedError("tryAcquireFlock");
+}
+
+export function releaseFlock(_handle: FileLockHandle): void {
+  throw new UnimplementedError("releaseFlock");
+}

--- a/packages/store/src/lock.ts
+++ /dev/null
@@ -1,18 +0,0 @@
-import { UnimplementedError } from "@dyffr/codec";
-
-export interface FileLockHandle {
-  readonly path: string;
-  readonly fd: number;
-}
-
-export function acquireFlock(_lockPath: string): FileLockHandle {
-  throw new UnimplementedError("acquireFlock");
-}
-
-export function tryAcquireFlock(_lockPath: string): FileLockHandle | null {
-  throw new UnimplementedError("tryAcquireFlock");
-}
-
-export function releaseFlock(_handle: FileLockHandle): void {
-  throw new UnimplementedError("releaseFlock");
-}

--- /dev/null
+++ b/packages/store/src/memory.core.ts
@@ -0,0 +1,38 @@
+import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { ScopeMetadata } from "@dyffr/viewsig";
+import type { BaselineEntry, BaselineStore, MemoryStoreOptions, StoreBundle } from "./store.types";
+
+export class MemoryBaselineStore implements BaselineStore {
+  public readonly maxEntriesPerScope: number;
+
+  public constructor(maxEntriesPerScope = 64) {
+    this.maxEntriesPerScope = maxEntriesPerScope;
+  }
+
+  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
+    throw new UnimplementedError("MemoryBaselineStore.getBaseline");
+  }
+
+  public putBaseline(_entry: BaselineEntry): Promise<void> {
+    throw new UnimplementedError("MemoryBaselineStore.putBaseline");
+  }
+
+  public getScopeMeta(_ver: ProtocolVersion, _scopeOrPrefix: string): Promise<ScopeMetadata | null> {
+    throw new UnimplementedError("MemoryBaselineStore.getScopeMeta");
+  }
+
+  public putScopeMeta(_ver: ProtocolVersion, _scope: string, _meta: ScopeMetadata): Promise<void> {
+    throw new UnimplementedError("MemoryBaselineStore.putScopeMeta");
+  }
+
+  public sweep(_maxBytes: number, _ttlMs: number): Promise<number> {
+    throw new UnimplementedError("MemoryBaselineStore.sweep");
+  }
+}
+
+export function createMemoryStore(_options?: MemoryStoreOptions): StoreBundle {
+  throw new UnimplementedError("createMemoryStore");
+}

--- a/packages/store/src/memory.ts
+++ /dev/null
@@ -1,44 +0,0 @@
-import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { ScopeMetadata } from "@dyffr/viewsig";
-import type { BaselineEntry, BaselineStore, StoreBundle } from "./index";
-
-export interface MemoryStoreOptions {
-  readonly binName?: string | undefined;
-  readonly crypto?: CryptoProvider | undefined;
-  readonly withIntents?: boolean | undefined;
-}
-
-export class MemoryBaselineStore implements BaselineStore {
-  public readonly maxEntriesPerScope: number;
-
-  public constructor(maxEntriesPerScope = 64) {
-    this.maxEntriesPerScope = maxEntriesPerScope;
-  }
-
-  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
-    throw new UnimplementedError("MemoryBaselineStore.getBaseline");
-  }
-
-  public putBaseline(_entry: BaselineEntry): Promise<void> {
-    throw new UnimplementedError("MemoryBaselineStore.putBaseline");
-  }
-
-  public getScopeMeta(_ver: ProtocolVersion, _scopeOrPrefix: string): Promise<ScopeMetadata | null> {
-    throw new UnimplementedError("MemoryBaselineStore.getScopeMeta");
-  }
-
-  public putScopeMeta(_ver: ProtocolVersion, _scope: string, _meta: ScopeMetadata): Promise<void> {
-    throw new UnimplementedError("MemoryBaselineStore.putScopeMeta");
-  }
-
-  public sweep(_maxBytes: number, _ttlMs: number): Promise<number> {
-    throw new UnimplementedError("MemoryBaselineStore.sweep");
-  }
-}
-
-export function createMemoryStore(_options?: MemoryStoreOptions): StoreBundle {
-  throw new UnimplementedError("createMemoryStore");
-}

--- a/packages/store/src/secrets.ts
+++ b/packages/store/src/secrets.core.ts
@@ -0,0 +0,0 @@
diff --git a/packages/store/src/secrets.ts b/packages/store/src/secrets.core.ts
similarity index 100%
rename from packages/store/src/secrets.ts
rename to packages/store/src/secrets.core.ts

--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -1,99 +1,22 @@
-import { type CryptoProvider, DyffrDomainError, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { ScopeMetadata } from "@dyffr/viewsig";
-
-export const DYFR_MAGIC: string = "DYFR";
-export const DYFI_MAGIC: string = "DYFI";
-export const BIN_FORMAT_VERSION: ProtocolVersion = 1;
-
-export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR" | "UNSUPPORTED";
-
-export class StoreError extends DyffrDomainError<StoreErrorCode> {
-  public constructor(code: StoreErrorCode, message: string, retryable = false) {
-    super("StoreError", code, message, retryable);
-  }
-}
-
-export interface BaselineEntry {
-  readonly protocolVer: ProtocolVersion;
-  readonly scope: string;
-  readonly stateDigest: string;
-  readonly cas: string;
-  readonly entities: readonly EntityRecord[];
-  readonly createdAtMs?: number | undefined;
-}
-
-export type IntentStatus = "PENDING" | "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
-
-export interface IntentRecord {
-  readonly protocolVer: ProtocolVersion;
-  readonly scope: string;
-  readonly opId: string;
-  readonly status: IntentStatus;
-  readonly expectedCas: string | null;
-  readonly leaseExpiresAtMs: number;
-  readonly resultFrameText?: string | undefined;
-  readonly resultFrameJson?: string | undefined;
-  readonly errorCode?: string | undefined;
-  readonly errorMessage?: string | undefined;
-  readonly errorRetryable?: boolean | undefined;
-  readonly actualCas?: string | undefined;
-}
-
-export interface IntentFinalizeUpdate {
-  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
-  readonly resultFrameText?: string | undefined;
-  readonly resultFrameJson?: string | undefined;
-  readonly errorCode?: string | undefined;
-  readonly errorMessage?: string | undefined;
-  readonly errorRetryable?: boolean | undefined;
-  readonly actualCas?: string | undefined;
-}
-
-export interface BaselineStore {
-  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
-  putBaseline(entry: BaselineEntry): Promise<void>;
-  getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
-  putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
-  sweep?: ((maxBytes: number, ttlMs: number) => Promise<number>) | undefined;
-}
-
-export interface IntentStore {
-  getIntent(ver: ProtocolVersion, scope: string, opId: string): Promise<IntentRecord | null>;
-  putIntentPending(record: IntentRecord): Promise<boolean>;
-  finalizeIntent(ver: ProtocolVersion, scope: string, opId: string, update: IntentFinalizeUpdate): Promise<void>;
-}
-
-export interface StoreBundle {
-  readonly baselines: BaselineStore;
-  readonly intents: IntentStore | null;
-  readonly crypto: CryptoProvider;
-}
-
-export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
-  throw new UnimplementedError("encodeBinRecord");
-}
-
-export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
-  throw new UnimplementedError("decodeBinRecord");
-}
-
-export function encodeIntentRecord(_record: IntentRecord): Uint8Array {
-  throw new UnimplementedError("encodeIntentRecord");
-}
-
-export function decodeIntentRecord(_bytes: Uint8Array): IntentRecord {
-  throw new UnimplementedError("decodeIntentRecord");
-}
-
-export { createFsStore, type FsStoreOptions, resolveCacheRoot } from "./fs";
-export { acquireFlock, type FileLockHandle, releaseFlock, tryAcquireFlock } from "./lock";
-export { createMemoryStore, MemoryBaselineStore, type MemoryStoreOptions } from "./memory";
-export { createDefaultCryptoProvider, formatSecretHmac, resolveSecretKeyPath } from "./secrets";
+export { decodeBinRecord, encodeBinRecord } from "./bin.core";
+export { createFsStore, resolveCacheRoot } from "./fs.core";
+export { decodeIntentRecord, encodeIntentRecord } from "./intent.core";
+export { acquireFlock, releaseFlock, tryAcquireFlock } from "./lock.core";
+export { createMemoryStore, MemoryBaselineStore } from "./memory.core";
+export { createDefaultCryptoProvider, formatSecretHmac, resolveSecretKeyPath } from "./secrets.core";
+export {
+  type BaselineEntry,
+  type BaselineStore,
+  BIN_FORMAT_VERSION,
+  DYFI_MAGIC,
+  DYFR_MAGIC,
+  type FileLockHandle,
+  type FsStoreOptions,
+  type IntentFinalizeUpdate,
+  type IntentRecord,
+  type IntentStatus,
+  type IntentStore,
+  type MemoryStoreOptions,
+  type StoreBundle,
+  StoreError,
+  type StoreErrorCode,
+} from "./store.types";

--- /dev/null
+++ b/packages/store-redis/src/redis.types.ts
@@ -0,0 +1,9 @@
+import type { CryptoProvider, ProtocolVersion } from "@dyffr/codec";
+
+export interface RedisStoreOptions {
+  readonly url?: string | undefined;
+  readonly keyPrefix?: string | undefined;
+  readonly ttlSeconds?: number | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+}

--- /dev/null
+++ b/packages/store-redis/src/redis.core.ts
@@ -0,0 +1,19 @@
+import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { StoreBundle } from "@dyffr/store";
+import type { RedisStoreOptions } from "./redis.types";
+
+export function buildRedisKey(
+  _prefix: string,
+  _ver: ProtocolVersion,
+  _kind: "scope" | "state" | "intent",
+  _scope: string,
+  _subKey?: string,
+): string {
+  throw new UnimplementedError("buildRedisKey");
+}
+
+export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
+  throw new UnimplementedError("createRedisStore");
+}

--- a/packages/store-redis/src/index.ts
+++ b/packages/store-redis/src/index.ts
@@ -1,24 +1,2 @@
-import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { StoreBundle } from "@dyffr/store";
-
-export interface RedisStoreOptions {
-  readonly url?: string | undefined;
-  readonly keyPrefix?: string | undefined;
-  readonly ttlSeconds?: number | undefined;
-  readonly protocolVer?: ProtocolVersion | undefined;
-  readonly crypto?: CryptoProvider | undefined;
-}
-
-export function buildRedisKey(
-  _prefix: string,
-  _ver: ProtocolVersion,
-  _kind: "scope" | "state" | "intent",
-  _scope: string,
-  _subKey?: string,
-): string {
-  throw new UnimplementedError("buildRedisKey");
-}
-
-export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
-  throw new UnimplementedError("createRedisStore");
-}
+export { buildRedisKey, createRedisStore } from "./redis.core";
+export type { RedisStoreOptions } from "./redis.types";

--- /dev/null
+++ b/packages/store-s3/src/s3.types.ts
@@ -0,0 +1,9 @@
+import type { ProtocolVersion } from "@dyffr/codec";
+
+export interface S3StoreOptions {
+  readonly bucket: string;
+  readonly prefix?: string | undefined;
+  readonly endpoint?: string | undefined;
+  readonly region?: string | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+}

--- /dev/null
+++ b/packages/store-s3/src/s3.core.ts
@@ -0,0 +1,11 @@
+import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { BaselineStore } from "@dyffr/store";
+import type { S3StoreOptions } from "./s3.types";
+
+export function buildS3ObjectKey(_prefix: string, _ver: ProtocolVersion, _scope: string, _file: string): string {
+  throw new UnimplementedError("buildS3ObjectKey");
+}
+
+export function createS3Store(_options: S3StoreOptions): BaselineStore {
+  throw new UnimplementedError("createS3Store");
+}

--- a/packages/store-s3/src/index.ts
+++ b/packages/store-s3/src/index.ts
@@ -1,19 +1,2 @@
-import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { BaselineStore } from "@dyffr/store";
-
-export interface S3StoreOptions {
-  readonly bucket: string;
-  readonly prefix?: string | undefined;
-  readonly endpoint?: string | undefined;
-  readonly region?: string | undefined;
-  readonly protocolVer?: ProtocolVersion | undefined;
-}
-
-export function buildS3ObjectKey(_prefix: string, _ver: ProtocolVersion, _scope: string, _file: string): string {
-  throw new UnimplementedError("buildS3ObjectKey");
-}
-
-export function createS3Store(_options: S3StoreOptions): BaselineStore {
-  throw new UnimplementedError("createS3Store");
-}
+export { buildS3ObjectKey, createS3Store } from "./s3.core";
+export type { S3StoreOptions } from "./s3.types";
```

*(Note: strip any `--- a/...` / `+++ b/...` line immediately preceding a `diff --git ... rename from ...` block if feeding directly into `git apply`, as shown cleanly on `errors.types.ts` / `crypto.types.ts`; `secrets.core.ts` had those 2 lines before `diff --git`.)*

Ready for **Part 3/3** (`wal`, `gate`, `cli`, `mcp`, `sdk`, `examples/shop`, `examples/stateful-sqlite`).



Part **3/3**: **`@dyffr/wal`, `@dyffr/gate`, `@dyffr/cli`, `@dyffr/mcp`, `@dyffr/sdk`, `examples/shop`, `examples/stateful-sqlite`**

```diff
--- /dev/null
+++ b/packages/wal/src/wal.types.ts
@@ -0,0 +1,66 @@
+import { DyffrDomainError, type EntityRecord, type ProtocolVersion } from "@dyffr/codec";
+import type { IntentRecord, IntentStore } from "@dyffr/store";
+import type { ViewSigErrorCode } from "@dyffr/viewsig";
+
+export type WalErrorCode = "MISSING_OP_ID" | "EXPIRED_AMBIGUOUS" | "AMBIGUOUS_COMMIT" | ViewSigErrorCode;
+
+export class WalError extends DyffrDomainError<WalErrorCode> {
+  public readonly opId: string;
+
+  public constructor(code: WalErrorCode, opId: string, message: string, retryable = false) {
+    super("WalError", code, message, retryable);
+    this.opId = opId;
+  }
+}
+
+export interface WalConfig {
+  readonly leaseTtlMs?: number | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+}
+
+export type MutateOutcome =
+  | { readonly kind: "committed"; readonly cas: string; readonly entities?: readonly EntityRecord[] | undefined }
+  | { readonly kind: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
+  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
+  | { readonly kind: "ambiguous"; readonly message: string };
+
+export interface WalRenderResult {
+  readonly text: string;
+  readonly json: string;
+  readonly token: string | null;
+}
+
+export interface WalRunParams {
+  readonly store: IntentStore;
+  readonly scope: string;
+  readonly opId: string;
+  readonly expectedCas: string | null;
+  readonly execute: () => Promise<MutateOutcome>;
+  readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
+  readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<WalRenderResult>;
+  readonly renderConflict?: ((outcome: Extract<MutateOutcome, { readonly kind: "cas_conflict" }>) => Promise<WalRenderResult>) | undefined;
+}
+
+export type WalRunResult =
+  | {
+      readonly status: "committed";
+      readonly text: string;
+      readonly json: string;
+      readonly token: string | null;
+      readonly replayed: boolean;
+    }
+  | {
+      readonly status: "cas_conflict";
+      readonly actualCas?: string | undefined;
+      readonly entities?: readonly EntityRecord[] | undefined;
+      readonly text?: string | undefined;
+      readonly json?: string | undefined;
+      readonly token?: string | null | undefined;
+    }
+  | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
+  | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };
+
+export interface IntentWal {
+  run(params: WalRunParams): Promise<WalRunResult>;
+}

--- /dev/null
+++ b/packages/wal/src/wal.core.ts
@@ -0,0 +1,6 @@
+import { UnimplementedError } from "@dyffr/codec";
+import type { IntentWal, WalConfig } from "./wal.types";
+
+export function createIntentWal(_config?: WalConfig): IntentWal {
+  throw new UnimplementedError("createIntentWal");
+}

--- a/packages/wal/src/index.ts
+++ b/packages/wal/src/index.ts
@@ -1,71 +1,11 @@
-import { DyffrDomainError, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { IntentRecord, IntentStore } from "@dyffr/store";
-import type { ViewSigErrorCode } from "@dyffr/viewsig";
-
-export type WalErrorCode = "MISSING_OP_ID" | "EXPIRED_AMBIGUOUS" | "AMBIGUOUS_COMMIT" | ViewSigErrorCode;
-
-export class WalError extends DyffrDomainError<WalErrorCode> {
-  public readonly opId: string;
-
-  public constructor(code: WalErrorCode, opId: string, message: string, retryable = false) {
-    super("WalError", code, message, retryable);
-    this.opId = opId;
-  }
-}
-
-export interface WalConfig {
-  readonly leaseTtlMs?: number | undefined;
-  readonly protocolVer?: ProtocolVersion | undefined;
-}
-
-export type MutateOutcome =
-  | { readonly kind: "committed"; readonly cas: string; readonly entities?: readonly EntityRecord[] | undefined }
-  | { readonly kind: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
-  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
-  | { readonly kind: "ambiguous"; readonly message: string };
-
-export interface WalRenderResult {
-  readonly text: string;
-  readonly json: string;
-  readonly token: string | null;
-}
-
-export interface WalRunParams {
-  readonly store: IntentStore;
-  readonly scope: string;
-  readonly opId: string;
-  readonly expectedCas: string | null;
-  readonly execute: () => Promise<MutateOutcome>;
-  readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
-  readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<WalRenderResult>;
-  readonly renderConflict?: ((outcome: Extract<MutateOutcome, { readonly kind: "cas_conflict" }>) => Promise<WalRenderResult>) | undefined;
-}
-
-export type WalRunResult =
-  | {
-      readonly status: "committed";
-      readonly text: string;
-      readonly json: string;
-      readonly token: string | null;
-      readonly replayed: boolean;
-    }
-  | {
-      readonly status: "cas_conflict";
-      readonly actualCas?: string | undefined;
-      readonly entities?: readonly EntityRecord[] | undefined;
-      readonly text?: string | undefined;
-      readonly json?: string | undefined;
-      readonly token?: string | null | undefined;
-    }
-  | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
-  | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };
-
-export interface IntentWal {
-  run(params: WalRunParams): Promise<WalRunResult>;
-}
-
-export function createIntentWal(_config?: WalConfig): IntentWal {
-  throw new UnimplementedError("createIntentWal");
-}
+export { createIntentWal } from "./wal.core";
+export {
+  type IntentWal,
+  type MutateOutcome,
+  type WalConfig,
+  WalError,
+  type WalErrorCode,
+  type WalRenderResult,
+  type WalRunParams,
+  type WalRunResult,
+} from "./wal.types";

--- /dev/null
+++ b/packages/gate/src/gate.types.ts
@@ -0,0 +1,66 @@
+import { type CompiledEntityPolicy, type CryptoProvider, DyffrDomainError, type EntityRecord } from "@dyffr/codec";
+import type { FileLockHandle } from "@dyffr/store";
+import type { TransportProgressEvent } from "@dyffr/viewsig";
+
+export type GateErrorCode = "INVALID_CEL" | "FUEL_EXHAUSTED" | "WAITER_LIMIT_EXCEEDED" | "GATE_TIMEOUT";
+
+export class GateError extends DyffrDomainError<GateErrorCode> {
+  public readonly retryAfterMs?: number | undefined;
+
+  public constructor(code: GateErrorCode, message: string, retryable = false, retryAfterMs?: number) {
+    super("GateError", code, message, retryable);
+    this.retryAfterMs = retryAfterMs;
+  }
+}
+
+export interface GateConfig {
+  readonly minBackoffMs?: number | undefined;
+  readonly maxBackoffMs?: number | undefined;
+  readonly maxConcurrentWaiters?: number | undefined;
+  readonly maxFuel?: number | undefined;
+  readonly lockDir?: string | undefined;
+}
+
+export type CelLiteral = string | number | boolean | null;
+
+export type CelAstNode =
+  | { readonly kind: "literal"; readonly value: CelLiteral }
+  | { readonly kind: "ident"; readonly name: string }
+  | { readonly kind: "member"; readonly target: CelAstNode; readonly property: string }
+  | { readonly kind: "unary"; readonly op: "!" | "-"; readonly operand: CelAstNode }
+  | {
+      readonly kind: "binary";
+      readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||";
+      readonly left: CelAstNode;
+      readonly right: CelAstNode;
+    }
+  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
+  | {
+      readonly kind: "comprehension";
+      readonly op: "exists" | "all";
+      readonly target: CelAstNode;
+      readonly iterVar: string;
+      readonly predicate: CelAstNode;
+    };
+
+export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface GateWaitInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly scope: string;
+  readonly expr: string;
+  readonly timeoutMs: number;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly crypto: CryptoProvider;
+  readonly poll: () => Promise<GateSnapshot<TEntity>>;
+  readonly onProgress?: ((event: TransportProgressEvent) => void) | undefined;
+  readonly waiterLock?: FileLockHandle | undefined;
+}
+
+export interface GatePollResult<TEntity extends EntityRecord = EntityRecord> {
+  readonly satisfied: boolean;
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+  readonly polls: number;
+}

--- /dev/null
+++ b/packages/gate/src/cel.core.ts
@@ -0,0 +1,10 @@
+import { type JsonObject, UnimplementedError } from "@dyffr/codec";
+import type { CelAstNode } from "./gate.types";
+
+export function parseCelSubset(_expr: string): CelAstNode {
+  throw new UnimplementedError("parseCelSubset");
+}
+
+export function evaluateCelSubset(_ast: CelAstNode, _context: JsonObject, _maxFuel?: number): boolean {
+  throw new UnimplementedError("evaluateCelSubset");
+}

--- /dev/null
+++ b/packages/gate/src/waiter.core.ts
@@ -0,0 +1,9 @@
+import { type EntityRecord, UnimplementedError } from "@dyffr/codec";
+import type { GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
+
+export function waitForGate<TEntity extends EntityRecord>(
+  _input: GateWaitInput<TEntity>,
+  _config?: GateConfig,
+): Promise<GatePollResult<TEntity>> {
+  throw new UnimplementedError("waitForGate");
+}

--- a/packages/gate/src/index.ts
+++ b/packages/gate/src/index.ts
@@ -1,84 +1,12 @@
-import {
-  type CompiledEntityPolicy,
-  type CryptoProvider,
-  DyffrDomainError,
-  type EntityRecord,
-  type JsonObject,
-  UnimplementedError,
-} from "@dyffr/codec";
-import type { FileLockHandle } from "@dyffr/store";
-import type { TransportProgressEvent } from "@dyffr/viewsig";
-
-export type GateErrorCode = "INVALID_CEL" | "FUEL_EXHAUSTED" | "WAITER_LIMIT_EXCEEDED" | "GATE_TIMEOUT";
-
-export class GateError extends DyffrDomainError<GateErrorCode> {
-  public readonly retryAfterMs?: number | undefined;
-
-  public constructor(code: GateErrorCode, message: string, retryable = false, retryAfterMs?: number) {
-    super("GateError", code, message, retryable);
-    this.retryAfterMs = retryAfterMs;
-  }
-}
-
-export interface GateConfig {
-  readonly minBackoffMs?: number | undefined;
-  readonly maxBackoffMs?: number | undefined;
-  readonly maxConcurrentWaiters?: number | undefined;
-  readonly maxFuel?: number | undefined;
-  readonly lockDir?: string | undefined;
-}
-
-export type CelLiteral = string | number | boolean | null;
-
-export type CelAstNode =
-  | { readonly kind: "literal"; readonly value: CelLiteral }
-  | { readonly kind: "ident"; readonly name: string }
-  | { readonly kind: "member"; readonly target: CelAstNode; readonly property: string }
-  | { readonly kind: "unary"; readonly op: "!" | "-"; readonly operand: CelAstNode }
-  | {
-      readonly kind: "binary";
-      readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||";
-      readonly left: CelAstNode;
-      readonly right: CelAstNode;
-    }
-  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
-  | {
-      readonly kind: "comprehension";
-      readonly op: "exists" | "all";
-      readonly target: CelAstNode;
-      readonly iterVar: string;
-      readonly predicate: CelAstNode;
-    };
-
-export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
-  readonly entities: readonly TEntity[];
-  readonly cas: string;
-  readonly upstreamTruncated?: boolean | undefined;
-}
-
-export interface GateWaitInput<TEntity extends EntityRecord = EntityRecord> {
-  readonly scope: string;
-  readonly expr: string;
-  readonly timeoutMs: number;
-  readonly policy: CompiledEntityPolicy<TEntity>;
-  readonly crypto: CryptoProvider;
-  readonly poll: () => Promise<GateSnapshot<TEntity>>;
-  readonly onProgress?: ((event: TransportProgressEvent) => void) | undefined;
-  readonly waiterLock?: FileLockHandle | undefined;
-}
-
-export interface GatePollResult<TEntity extends EntityRecord = EntityRecord> {
-  readonly satisfied: boolean;
-  readonly entities: readonly TEntity[];
-  readonly cas: string;
-  readonly upstreamTruncated?: boolean | undefined;
-  readonly polls: number;
-}
-
-export function parseCelSubset(_expr: string): CelAstNode {
-  throw new UnimplementedError("parseCelSubset");
-}
-
-export function evaluateCelSubset(_ast: CelAstNode, _context: JsonObject, _maxFuel?: number): boolean {
-  throw new UnimplementedError("evaluateCelSubset");
-}
-
-export function waitForGate<TEntity extends EntityRecord>(
-  _input: GateWaitInput<TEntity>,
-  _config?: GateConfig,
-): Promise<GatePollResult<TEntity>> {
-  throw new UnimplementedError("waitForGate");
-}
+export { evaluateCelSubset, parseCelSubset } from "./cel.core";
+export {
+  type CelAstNode,
+  type CelLiteral,
+  type GateConfig,
+  GateError,
+  type GateErrorCode,
+  type GatePollResult,
+  type GateSnapshot,
+  type GateWaitInput,
+} from "./gate.types";
+export { waitForGate } from "./waiter.core";

--- /dev/null
+++ b/packages/cli/src/cli.types.ts
@@ -0,0 +1,30 @@
+import type { AxisFlags, JsonObject, TransportCommandSpec } from "@dyffr/viewsig";
+
+export interface CliChannelOptions {
+  readonly progressFd?: number | undefined;
+  readonly traceParent?: string | undefined;
+}
+
+export class CliFlagError extends Error {
+  public readonly code: string;
+  public readonly hint?: string | undefined;
+
+  public constructor(code: string, message: string, hint?: string) {
+    super(message);
+    this.name = "CliFlagError";
+    this.code = code;
+    this.hint = hint;
+  }
+}
+
+export interface ParsedCliInvocation {
+  readonly command: TransportCommandSpec;
+  readonly args: JsonObject;
+  readonly sync: AxisFlags;
+}
+
+export interface ServeCliOptions {
+  readonly argv?: readonly string[] | undefined;
+  readonly isTty?: boolean | undefined;
+  readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
+  readonly traceParent?: string | undefined;
+}

--- /dev/null
+++ b/packages/cli/src/channel.core.ts
@@ -0,0 +1,18 @@
+import { type TransportErrorPayload, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";
+import type { CliChannelOptions } from "./cli.types";
+
+export function resolveProgressFd(_rawFd?: number): number | null {
+  throw new UnimplementedError("resolveProgressFd");
+}
+
+export function writePrimaryFrame(_text: string): void {
+  throw new UnimplementedError("writePrimaryFrame");
+}
+
+export function writeStderrError(_payload: TransportErrorPayload): void {
+  throw new UnimplementedError("writeStderrError");
+}
+
+export function writeProgressHeartbeat(_event: TransportProgressEvent, _options?: CliChannelOptions): void {
+  throw new UnimplementedError("writeProgressHeartbeat");
+}

--- a/packages/cli/src/channel.ts
+++ /dev/null
@@ -1,22 +0,0 @@
-import { type TransportErrorPayload, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";
-
-export interface CliChannelOptions {
-  readonly progressFd?: number | undefined;
-  readonly traceParent?: string | undefined;
-}
-
-export function resolveProgressFd(_rawFd?: number): number | null {
-  throw new UnimplementedError("resolveProgressFd");
-}
-
-export function writePrimaryFrame(_text: string): void {
-  throw new UnimplementedError("writePrimaryFrame");
-}
-
-export function writeStderrError(_payload: TransportErrorPayload): void {
-  throw new UnimplementedError("writeStderrError");
-}
-
-export function writeProgressHeartbeat(_event: TransportProgressEvent, _options?: CliChannelOptions): void {
-  throw new UnimplementedError("writeProgressHeartbeat");
-}

--- /dev/null
+++ b/packages/cli/src/flags.core.ts
@@ -0,0 +1,6 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+import type { ParsedCliInvocation } from "./cli.types";
+
+export function parseCliArgs(_app: TransportApp, _argv: readonly string[], _isTty: boolean): ParsedCliInvocation {
+  throw new UnimplementedError("parseCliArgs");
+}

--- a/packages/cli/src/flags.ts
+++ /dev/null
@@ -1,23 +0,0 @@
-import { type AxisFlags, type JsonObject, type TransportApp, type TransportCommandSpec, UnimplementedError } from "@dyffr/viewsig";
-
-export class CliFlagError extends Error {
-  public readonly code: string;
-  public readonly hint?: string | undefined;
-
-  public constructor(code: string, message: string, hint?: string) {
-    super(message);
-    this.name = "CliFlagError";
-    this.code = code;
-    this.hint = hint;
-  }
-}
-
-export interface ParsedCliInvocation {
-  readonly command: TransportCommandSpec;
-  readonly args: JsonObject;
-  readonly sync: AxisFlags;
-}
-
-export function parseCliArgs(_app: TransportApp, _argv: readonly string[], _isTty: boolean): ParsedCliInvocation {
-  throw new UnimplementedError("parseCliArgs");
-}

--- /dev/null
+++ b/packages/cli/src/cli.core.ts
@@ -0,0 +1,6 @@
+import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+import type { ServeCliOptions } from "./cli.types";
+
+export function serveCli(_app: TransportApp, _options?: ServeCliOptions): Promise<ExitCode> {
+  throw new UnimplementedError("serveCli");
+}

--- a/packages/cli/src/render-human.ts
+++ b/packages/cli/src/render.core.ts
@@ -1,5 +1 @@
-import { type JsonObject, UnimplementedError } from "@dyffr/viewsig";
-
-export function renderHumanTable(_entities: readonly JsonObject[], _columns?: readonly string[]): string {
-  throw new UnimplementedError("renderHumanTable");
-}
diff --git a/packages/cli/src/render-human.ts b/packages/cli/src/render.core.ts
similarity index 100%
rename from packages/cli/src/render-human.ts
rename to packages/cli/src/render.core.ts

--- a/packages/cli/src/index.ts
+++ b/packages/cli/src/index.ts
@@ -1,22 +1,5 @@
-import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/viewsig";
-
-export interface ServeCliOptions {
-  readonly argv?: readonly string[] | undefined;
-  readonly isTty?: boolean | undefined;
-  readonly authHeader?: string | undefined;
-  readonly headers?: Readonly<Record<string, string>> | undefined;
-  readonly traceParent?: string | undefined;
-}
-
-export function serveCli(_app: TransportApp, _options?: ServeCliOptions): Promise<ExitCode> {
-  throw new UnimplementedError("serveCli");
-}
-
-export {
-  type CliChannelOptions,
-  resolveProgressFd,
-  writePrimaryFrame,
-  writeProgressHeartbeat,
-  writeStderrError,
-} from "./channel";
-export { CliFlagError, parseCliArgs, type ParsedCliInvocation } from "./flags";
-export { renderHumanTable } from "./render-human";
+export { resolveProgressFd, writePrimaryFrame, writeProgressHeartbeat, writeStderrError } from "./channel.core";
+export { serveCli } from "./cli.core";
+export { type CliChannelOptions, CliFlagError, type ParsedCliInvocation, type ServeCliOptions } from "./cli.types";
+export { parseCliArgs } from "./flags.core";
+export { renderHumanTable } from "./render.core";

--- /dev/null
+++ b/packages/mcp/src/mcp.types.ts
@@ -0,0 +1,91 @@
+import type { AxisFlags, JsonObject, JsonSchemaObject, ProtocolVersion, TransportOutcome, ViewSig } from "@dyffr/viewsig";
+
+export interface ServeMcpOptions {
+  readonly transport?: "stdio" | "http" | undefined;
+  readonly port?: number | undefined;
+  readonly hostname?: string | undefined;
+  readonly path?: string | undefined;
+  readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
+}
+
+export interface McpTextContent {
+  readonly type: "text";
+  readonly text: string;
+}
+
+export interface McpToolCallMeta {
+  readonly outcome?: TransportOutcome | undefined;
+  readonly retryable?: boolean | undefined;
+  readonly trace_id?: string | undefined;
+}
+
+export interface McpToolCallResult {
+  readonly isError: boolean;
+  readonly content: readonly McpTextContent[];
+  readonly _meta?: McpToolCallMeta | undefined;
+}
+
+export interface McpProgressNotification {
+  readonly method: "notifications/progress";
+  readonly params: {
+    readonly progressToken: string | number;
+    readonly progress: number;
+    readonly total?: number | undefined;
+    readonly message: string;
+  };
+}
+
+export interface McpLogNotification {
+  readonly method: "notifications/message";
+  readonly params: {
+    readonly level: "debug" | "info" | "warning" | "error";
+    readonly logger?: string | undefined;
+    readonly data: string;
+  };
+}
+
+export interface McpResourceUpdatedNotification {
+  readonly method: "notifications/resources/updated";
+  readonly params: {
+    readonly uri: string;
+  };
+}
+
+export interface McpClientProxyOptions {
+  readonly keyField?: string | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+  readonly applyFrame?:
+    | ((prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>)
+    | undefined;
+  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
+  readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
+}
+
+export interface McpClientProxy {
+  call(name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult>;
+  resetCache(): void;
+}
+
+export interface McpHttpOptions {
+  readonly port?: number | undefined;
+  readonly hostname?: string | undefined;
+  readonly path?: string | undefined;
+}
+
+export interface McpHttpServerHandle {
+  readonly url: string;
+  readonly port: number;
+  stop(): Promise<void>;
+}
+
+export interface McpSyncInput extends Pick<AxisFlags, "after" | "budget" | "fields" | "have" | "repair" | "since"> {
+  readonly if_state?: string | undefined;
+  readonly op_id?: string | undefined;
+  readonly plan?: boolean | undefined;
+  readonly allow_racy_cas?: boolean | undefined;
+  readonly until?: string | undefined;
+  readonly timeout?: string | undefined;
+}
+
+export interface McpToolDefinition {
+  readonly name: string;
+  readonly description: string;
+  readonly inputSchema: JsonSchemaObject;
+}
+
+export interface ExtractedMcpArgs {
+  readonly args: JsonObject;
+  readonly sync: AxisFlags;
+}
+
+export interface McpStdioOptions {
+  readonly protocolVersion?: string | undefined;
+  readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
+}

--- /dev/null
+++ b/packages/mcp/src/client-proxy.core.ts
@@ -0,0 +1,6 @@
+import { UnimplementedError } from "@dyffr/viewsig";
+import type { McpClientProxy, McpClientProxyOptions } from "./mcp.types";
+
+export function createMcpClientProxy(_options: McpClientProxyOptions): McpClientProxy {
+  throw new UnimplementedError("createMcpClientProxy");
+}

--- a/packages/mcp/src/client-proxy.ts
+++ /dev/null
@@ -1,20 +0,0 @@
-import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/viewsig";
-import type { McpToolCallResult } from "./mapper";
-
-export interface McpClientProxyOptions {
-  readonly keyField?: string | undefined;
-  readonly protocolVer?: ProtocolVersion | undefined;
-  readonly applyFrame?:
-    | ((prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>)
-    | undefined;
-  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
-  readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
-}
-
-export interface McpClientProxy {
-  call(name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult>;
-  resetCache(): void;
-}
-
-export function createMcpClientProxy(_options: McpClientProxyOptions): McpClientProxy {
-  throw new UnimplementedError("createMcpClientProxy");
-}

--- /dev/null
+++ b/packages/mcp/src/http.core.ts
@@ -0,0 +1,6 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+import type { McpHttpOptions, McpHttpServerHandle } from "./mcp.types";
+
+export function serveMcpHttp(_app: TransportApp, _options?: McpHttpOptions): Promise<McpHttpServerHandle> {
+  throw new UnimplementedError("serveMcpHttp");
+}

--- a/packages/mcp/src/http.ts
+++ /dev/null
@@ -1,17 +0,0 @@
-import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
-
-export interface McpHttpOptions {
-  readonly port?: number | undefined;
-  readonly hostname?: string | undefined;
-  readonly path?: string | undefined;
-}
-
-export interface McpHttpServerHandle {
-  readonly url: string;
-  readonly port: number;
-  stop(): Promise<void>;
-}
-
-export function serveMcpHttp(_app: TransportApp, _options?: McpHttpOptions): Promise<McpHttpServerHandle> {
-  throw new UnimplementedError("serveMcpHttp");
-}

--- /dev/null
+++ b/packages/mcp/src/mapper.core.ts
@@ -0,0 +1,18 @@
+import { type TransportInvocationResult, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";
+import type { McpLogNotification, McpProgressNotification, McpResourceUpdatedNotification, McpToolCallResult } from "./mcp.types";
+
+export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
+  throw new UnimplementedError("mapOutcomeToMcp");
+}
+
+export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
+  throw new UnimplementedError("formatProgressNotification");
+}
+
+export function formatLogNotification(_level: "debug" | "info" | "warning" | "error", _data: string, _logger?: string): McpLogNotification {
+  throw new UnimplementedError("formatLogNotification");
+}
+
+export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
+  throw new UnimplementedError("formatResourceUpdatedNotification");
+}

--- a/packages/mcp/src/mapper.ts
+++ /dev/null
@@ -1,61 +0,0 @@
-import { type TransportInvocationResult, type TransportOutcome, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";
-
-export interface McpTextContent {
-  readonly type: "text";
-  readonly text: string;
-}
-
-export interface McpToolCallMeta {
-  readonly outcome?: TransportOutcome | undefined;
-  readonly retryable?: boolean | undefined;
-  readonly trace_id?: string | undefined;
-}
-
-export interface McpToolCallResult {
-  readonly isError: boolean;
-  readonly content: readonly McpTextContent[];
-  readonly _meta?: McpToolCallMeta | undefined;
-}
-
-export interface McpProgressNotification {
-  readonly method: "notifications/progress";
-  readonly params: {
-    readonly progressToken: string | number;
-    readonly progress: number;
-    readonly total?: number | undefined;
-    readonly message: string;
-  };
-}
-
-export interface McpLogNotification {
-  readonly method: "notifications/message";
-  readonly params: {
-    readonly level: "debug" | "info" | "warning" | "error";
-    readonly logger?: string | undefined;
-    readonly data: string;
-  };
-}
-
-export interface McpResourceUpdatedNotification {
-  readonly method: "notifications/resources/updated";
-  readonly params: {
-    readonly uri: string;
-  };
-}
-
-export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
-  throw new UnimplementedError("mapOutcomeToMcp");
-}
-
-export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
-  throw new UnimplementedError("formatProgressNotification");
-}
-
-export function formatLogNotification(_level: "debug" | "info" | "warning" | "error", _data: string, _logger?: string): McpLogNotification {
-  throw new UnimplementedError("formatLogNotification");
-}
-
-export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
-  throw new UnimplementedError("formatResourceUpdatedNotification");
-}

--- /dev/null
+++ b/packages/mcp/src/schema.core.ts
@@ -0,0 +1,10 @@
+import { type JsonObject, type TransportApp, type TransportCapabilities, UnimplementedError } from "@dyffr/viewsig";
+import type { ExtractedMcpArgs, McpToolDefinition } from "./mcp.types";
+
+export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
+  throw new UnimplementedError("buildMcpTools");
+}
+
+export function extractSyncArgs(_rawArgs: JsonObject, _capabilities: TransportCapabilities): ExtractedMcpArgs {
+  throw new UnimplementedError("extractSyncArgs");
+}

--- a/packages/mcp/src/schema.ts
+++ /dev/null
@@ -1,35 +0,0 @@
-import {
-  type AxisFlags,
-  type JsonObject,
-  type JsonSchemaObject,
-  type TransportApp,
-  type TransportCapabilities,
-  UnimplementedError,
-} from "@dyffr/viewsig";
-
-export interface McpSyncInput extends Pick<AxisFlags, "after" | "budget" | "fields" | "have" | "repair" | "since"> {
-  readonly if_state?: string | undefined;
-  readonly op_id?: string | undefined;
-  readonly plan?: boolean | undefined;
-  readonly allow_racy_cas?: boolean | undefined;
-  readonly until?: string | undefined;
-  readonly timeout?: string | undefined;
-}
-
-export interface McpToolDefinition {
-  readonly name: string;
-  readonly description: string;
-  readonly inputSchema: JsonSchemaObject;
-}
-
-export interface ExtractedMcpArgs {
-  readonly args: JsonObject;
-  readonly sync: AxisFlags;
-}
-
-export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
-  throw new UnimplementedError("buildMcpTools");
-}
-
-export function extractSyncArgs(_rawArgs: JsonObject, _capabilities: TransportCapabilities): ExtractedMcpArgs {
-  throw new UnimplementedError("extractSyncArgs");
-}

--- /dev/null
+++ b/packages/mcp/src/stdio.core.ts
@@ -0,0 +1,6 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+import type { McpStdioOptions } from "./mcp.types";
+
+export function serveMcpStdio(_app: TransportApp, _options?: McpStdioOptions): Promise<void> {
+  throw new UnimplementedError("serveMcpStdio");
+}

--- a/packages/mcp/src/stdio.ts
+++ /dev/null
@@ -1,11 +0,0 @@
-import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
-
-export interface McpStdioOptions {
-  readonly protocolVersion?: string | undefined;
-  readonly authHeader?: string | undefined;
-  readonly headers?: Readonly<Record<string, string>> | undefined;
-}
-
-export function serveMcpStdio(_app: TransportApp, _options?: McpStdioOptions): Promise<void> {
-  throw new UnimplementedError("serveMcpStdio");
-}

--- /dev/null
+++ b/packages/mcp/src/mcp.core.ts
@@ -0,0 +1,6 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+import type { ServeMcpOptions } from "./mcp.types";
+
+export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
+  throw new UnimplementedError("serveMcp");
+}

--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -1,38 +1,25 @@
-import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
-
-export interface ServeMcpOptions {
-  readonly transport?: "stdio" | "http" | undefined;
-  readonly port?: number | undefined;
-  readonly hostname?: string | undefined;
-  readonly path?: string | undefined;
-  readonly authHeader?: string | undefined;
-  readonly headers?: Readonly<Record<string, string>> | undefined;
-}
-
-export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
-  throw new UnimplementedError("serveMcp");
-}
-
-export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
-export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
+export { createMcpClientProxy } from "./client-proxy.core";
+export { serveMcpHttp } from "./http.core";
 export {
   formatLogNotification,
   formatProgressNotification,
   formatResourceUpdatedNotification,
   mapOutcomeToMcp,
+} from "./mapper.core";
+export { serveMcp } from "./mcp.core";
+export type {
+  ExtractedMcpArgs,
+  McpClientProxy,
+  McpClientProxyOptions,
+  McpHttpOptions,
+  McpHttpServerHandle,
   type McpLogNotification,
   type McpProgressNotification,
   type McpResourceUpdatedNotification,
+  McpSyncInput,
   type McpTextContent,
   type McpToolCallMeta,
   type McpToolCallResult,
-} from "./mapper";
-export {
-  buildMcpTools,
-  type ExtractedMcpArgs,
-  extractSyncArgs,
-  type McpSyncInput,
-  type McpToolDefinition,
-} from "./schema";
-export { type McpStdioOptions, serveMcpStdio } from "./stdio";
+  McpToolDefinition,
+  ServeMcpOptions,
+  McpStdioOptions,
+} from "./mcp.types";
+export { buildMcpTools, extractSyncArgs } from "./schema.core";
+export { serveMcpStdio } from "./stdio.core";

--- /dev/null
+++ b/packages/sdk/src/sdk.types.ts
@@ -0,0 +1,129 @@
+import type {
+  AuthzIdentity,
+  CompiledEntityPolicy,
+  EntityPolicyConfig,
+  EntityRecord,
+  ProtocolVersion,
+  SchemaSource,
+} from "@dyffr/codec";
+import type { GateConfig, GatePollResult } from "@dyffr/gate";
+import type { MerkleAttestation } from "@dyffr/merkle";
+import type { FsStoreOptions, MemoryStoreOptions, StoreBundle } from "@dyffr/store";
+import type { ScopeMetadata, TransportApp, TransportCapabilities, ViewSig } from "@dyffr/viewsig";
+import type { MutateOutcome, WalConfig } from "@dyffr/wal";
+
+export interface DriverSnapshot<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface DriverNotModified {
+  readonly notModified: true;
+}
+
+export type DriverFetchResult<TEntity extends EntityRecord = EntityRecord> = DriverSnapshot<TEntity> | DriverNotModified;
+
+export interface DriverFetchParams<TFilters extends EntityRecord = EntityRecord> {
+  readonly filters: TFilters;
+  readonly keys?: readonly string[] | undefined;
+  readonly ifNoneMatchCas?: string | undefined;
+}
+
+export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
+  readonly cmd: string;
+  readonly args: TArgs;
+  readonly opId: string | null;
+  readonly expectedCas: string | null;
+}
+
+export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
+  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+}
+
+export interface DyffrDriver<
+  TEntity extends EntityRecord = EntityRecord,
+  TFilters extends EntityRecord = EntityRecord,
+  TArgs extends EntityRecord = EntityRecord,
+> extends DriverReadHooks<TEntity> {
+  readonly resolveAuthz: () => Promise<AuthzIdentity>;
+  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
+  readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
+  readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
+}
+
+export interface RequestAuthContext {
+  readonly headers: Readonly<Record<string, string>>;
+  readonly authHeader?: string | undefined;
+  readonly traceId: string;
+}
+
+export interface AppBuilderConfig {
+  readonly name: string;
+  readonly version: ProtocolVersion;
+  readonly store?: StoreBundle | undefined;
+  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
+  readonly capabilities?: Partial<TransportCapabilities> | undefined;
+  readonly wal?: WalConfig | undefined;
+  readonly gate?: GateConfig | undefined;
+}
+
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
+  readonly filters: SchemaSource<TFilters>;
+  readonly description?: string | undefined;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
+}
+
+export interface MutateRunParams<TArgs extends EntityRecord> {
+  readonly args: TArgs;
+  readonly cas: string | null;
+  readonly opId: string | null;
+}
+
+export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends EntityRecord> {
+  readonly args: SchemaSource<TArgs>;
+  readonly description?: string | undefined;
+  readonly readScope: string;
+  readonly writeScope: (args: TArgs) => EntityRecord;
+  readonly targetKey: (args: TArgs) => string;
+  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
+  readonly requireOpId?: boolean | undefined;
+  readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
+  readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
+}
+
+export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly lastAttestation?: MerkleAttestation | undefined;
+  readonly lastGateResult?: GatePollResult<TEntity> | undefined;
+}
+
+export interface RegisteredQueryAccessor {
+  readonly policy: CompiledEntityPolicy<EntityRecord>;
+  readonly priority?: ((entity: EntityRecord) => number) | undefined;
+  readonly computePriorities?: ((entities: readonly EntityRecord[]) => Readonly<Record<string, number>>) | undefined;
+  readonly fetch: (filters: JsonObject, keys?: readonly string[], ifNoneMatchCas?: string) => Promise<DriverFetchResult<EntityRecord>>;
+  readonly hooks: DriverReadHooks<EntityRecord>;
+}
+
+export interface StoreAutoOptions {
+  readonly cacheDir?: string | undefined;
+  readonly stateDir?: string | undefined;
+  readonly maxBytes?: number | undefined;
+  readonly ttlMs?: number | undefined;
+}
+
+export interface StoreFactory {
+  auto(binName: string, options?: StoreAutoOptions): StoreBundle;
+  fs(options: FsStoreOptions): StoreBundle;
+  memory(options?: MemoryStoreOptions): StoreBundle;
+}
+
+export type SdkApp = TransportApp;
+
+export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> extends SdkApp {
+  authz(fn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>): DyffrAppBuilder<TEntity>;
+  entity<TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>): DyffrAppBuilder<TNextEntity>;
+  query<TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>): DyffrAppBuilder<TEntity>;
+  mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
+}
+
+export interface DyffrNamespace {
+  bind<TEntity extends EntityRecord>(
+    name: string,
+    config: EntityPolicyConfig<TEntity>,
+    knownPaths?: readonly string[],
+  ): CompiledEntityPolicy<TEntity>;
+  app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
+}

--- a/packages/sdk/src/driver.ts
+++ /dev/null
@@ -1,44 +0,0 @@
-import type { AuthzIdentity, EntityRecord, ProtocolVersion } from "@dyffr/codec";
-import type { ScopeMetadata, ViewSig } from "@dyffr/viewsig";
-import type { MutateOutcome } from "@dyffr/wal";
-
-export interface DriverSnapshot<TEntity extends EntityRecord = EntityRecord> {
-  readonly entities: readonly TEntity[];
-  readonly cas: string;
-  readonly upstreamTruncated?: boolean | undefined;
-}
-
-export interface DriverNotModified {
-  readonly notModified: true;
-}
-
-export type DriverFetchResult<TEntity extends EntityRecord = EntityRecord> = DriverSnapshot<TEntity> | DriverNotModified;
-
-export interface DriverFetchParams<TFilters extends EntityRecord = EntityRecord> {
-  readonly filters: TFilters;
-  readonly keys?: readonly string[] | undefined;
-  readonly ifNoneMatchCas?: string | undefined;
-}
-
-export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
-  readonly cmd: string;
-  readonly args: TArgs;
-  readonly opId: string | null;
-  readonly expectedCas: string | null;
-}
-
-export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
-  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
-  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
-}
-
-export interface DyffrDriver<
-  TEntity extends EntityRecord = EntityRecord,
-  TFilters extends EntityRecord = EntityRecord,
-  TArgs extends EntityRecord = EntityRecord,
-> extends DriverReadHooks<TEntity> {
-  readonly resolveAuthz: () => Promise<AuthzIdentity>;
-  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
-  readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
-  readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
-}

--- /dev/null
+++ b/packages/sdk/src/pipeline.core.ts
@@ -0,0 +1,20 @@
+import { type EntityRecord, UnimplementedError } from "@dyffr/codec";
+import type { TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
+import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";
+
+export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
+  _ctx: PipelineContext<TEntity>,
+  _def: QueryHandlerDef<TEntity, TFilters>,
+  _input: TransportInvocationInput,
+  _onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError("executeQueryPipeline");
+}
+
+export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
+  _ctx: PipelineContext<TEntity>,
+  _def: MutateHandlerDef<TEntity, TArgs>,
+  _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
+  _input: TransportInvocationInput,
+  _onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError("executeMutatePipeline");
+}

--- a/packages/sdk/src/pipeline.ts
+++ /dev/null
@@ -1,79 +0,0 @@
-import {
-  type AuthzIdentity,
-  type CompiledEntityPolicy,
-  type EntityRecord,
-  type JsonObject,
-  type ProtocolVersion,
-  type SchemaSource,
-  UnimplementedError,
-} from "@dyffr/codec";
-import type { GateConfig, GatePollResult } from "@dyffr/gate";
-import type { MerkleAttestation } from "@dyffr/merkle";
-import type { StoreBundle } from "@dyffr/store";
-import type { TransportCapabilities, TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
-import type { MutateOutcome, WalConfig } from "@dyffr/wal";
-import type { DriverFetchParams, DriverFetchResult, DriverReadHooks, DriverSnapshot } from "./driver";
-
-export interface RequestAuthContext {
-  readonly headers: Readonly<Record<string, string>>;
-  readonly authHeader?: string | undefined;
-  readonly traceId: string;
-}
-
-export interface AppBuilderConfig {
-  readonly name: string;
-  readonly version: ProtocolVersion;
-  readonly store?: StoreBundle | undefined;
-  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
-  readonly capabilities?: Partial<TransportCapabilities> | undefined;
-  readonly wal?: WalConfig | undefined;
-  readonly gate?: GateConfig | undefined;
-}
-
-export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
-  readonly filters: SchemaSource<TFilters>;
-  readonly description?: string | undefined;
-  readonly priority?: ((entity: TEntity) => number) | undefined;
-  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
-}
-
-export interface MutateRunParams<TArgs extends EntityRecord> {
-  readonly args: TArgs;
-  readonly cas: string | null;
-  readonly opId: string | null;
-}
-
-export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends EntityRecord> {
-  readonly args: SchemaSource<TArgs>;
-  readonly description?: string | undefined;
-  readonly readScope: string;
-  readonly writeScope: (args: TArgs) => EntityRecord;
-  readonly targetKey: (args: TArgs) => string;
-  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
-  readonly requireOpId?: boolean | undefined;
-  readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
-  readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
-}
-
-export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
-  readonly config: AppBuilderConfig;
-  readonly policy: CompiledEntityPolicy<TEntity>;
-  readonly authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
-  readonly lastAttestation?: MerkleAttestation | undefined;
-  readonly lastGateResult?: GatePollResult<TEntity> | undefined;
-}
-
-export interface RegisteredQueryAccessor {
-  readonly policy: CompiledEntityPolicy<EntityRecord>;
-  readonly priority?: ((entity: EntityRecord) => number) | undefined;
-  readonly computePriorities?: ((entities: readonly EntityRecord[]) => Readonly<Record<string, number>>) | undefined;
-  readonly fetch: (filters: JsonObject, keys?: readonly string[], ifNoneMatchCas?: string) => Promise<DriverFetchResult<EntityRecord>>;
-  readonly hooks: DriverReadHooks<EntityRecord>;
-}
-
-export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
-  _ctx: PipelineContext<TEntity>,
-  _def: QueryHandlerDef<TEntity, TFilters>,
-  _input: TransportInvocationInput,
-  _onProgress?: (event: TransportProgressEvent) => void,
-): Promise<TransportInvocationResult> {
-  throw new UnimplementedError("executeQueryPipeline");
-}
-
-export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
-  _ctx: PipelineContext<TEntity>,
-  _def: MutateHandlerDef<TEntity, TArgs>,
-  _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
-  _input: TransportInvocationInput,
-  _onProgress?: (event: TransportProgressEvent) => void,
-): Promise<TransportInvocationResult> {
-  throw new UnimplementedError("executeMutatePipeline");
-}

--- /dev/null
+++ b/packages/sdk/src/store.wire.ts
@@ -0,0 +1,43 @@
+import {
+  type FsStoreOptions,
+  type IntentStore,
+  type MemoryStoreOptions,
+  type StoreBundle,
+  StoreError,
+  createFsStore,
+  createMemoryStore,
+} from "@dyffr/store";
+import type { StoreAutoOptions, StoreFactory } from "./sdk.types";
+
+export const Store: StoreFactory = {
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
+    let cached: StoreBundle | null = null;
+    const getStore = (): StoreBundle => {
+      if (!cached) {
+        cached = createFsStore({
+          binName,
+          cacheDir: options?.cacheDir,
+          stateDir: options?.stateDir,
+          maxBytes: options?.maxBytes,
+          ttlMs: options?.ttlMs,
+        });
+      }
+      return cached;
+    };
+    const getIntents = (): IntentStore => {
+      const intents = getStore().intents;
+      if (!intents) throw new StoreError("UNSUPPORTED", `Store.auto(${binName}): backend does not expose an intent store`);
+      return intents;
+    };
+    return {
+      baselines: {
+        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
+        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
+        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
+        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
+        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
+      },
+      intents: {
+        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
+        putIntentPending: (record) => getIntents().putIntentPending(record),
+        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
+      },
+      crypto: {
+        hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
+        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
+      },
+    };
+  },
+  fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
+  memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
+};

--- a/packages/sdk/src/store.ts
+++ /dev/null
@@ -1,56 +0,0 @@
-import {
-  type FsStoreOptions,
-  type IntentStore,
-  type MemoryStoreOptions,
-  type StoreBundle,
-  StoreError,
-  createFsStore,
-  createMemoryStore,
-} from "@dyffr/store";
-
-export interface StoreAutoOptions {
-  readonly cacheDir?: string | undefined;
-  readonly stateDir?: string | undefined;
-  readonly maxBytes?: number | undefined;
-  readonly ttlMs?: number | undefined;
-}
-
-export interface StoreFactory {
-  auto(binName: string, options?: StoreAutoOptions): StoreBundle;
-  fs(options: FsStoreOptions): StoreBundle;
-  memory(options?: MemoryStoreOptions): StoreBundle;
-}
-
-export const Store: StoreFactory = {
-  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
-    let cached: StoreBundle | null = null;
-    const getStore = (): StoreBundle => {
-      if (!cached) {
-        cached = createFsStore({
-          binName,
-          cacheDir: options?.cacheDir,
-          stateDir: options?.stateDir,
-          maxBytes: options?.maxBytes,
-          ttlMs: options?.ttlMs,
-        });
-      }
-      return cached;
-    };
-    const getIntents = (): IntentStore => {
-      const intents = getStore().intents;
-      if (!intents) throw new StoreError("UNSUPPORTED", `Store.auto(${binName}): backend does not expose an intent store`);
-      return intents;
-    };
-    return {
-      baselines: {
-        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
-        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
-        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
-        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
-        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
-      },
-      intents: {
-        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
-        putIntentPending: (record) => getIntents().putIntentPending(record),
-        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
-      },
-      crypto: {
-        hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
-        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
-      },
-    };
-  },
-  fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
-  memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
-};

--- /dev/null
+++ b/packages/sdk/src/app.wire.ts
@@ -0,0 +1,148 @@
+import {
+  type AuthzIdentity,
+  CodecError,
+  type CompiledEntityPolicy,
+  type EntityPolicyConfig,
+  type EntityRecord,
+  type SchemaSource,
+  bindEntityPolicy,
+  extractJsonSchema,
+  validateWithSchema,
+} from "@dyffr/codec";
+import type {
+  TransportCapabilities,
+  TransportCommandSpec,
+  TransportInvocationInput,
+  TransportInvocationResult,
+  TransportProgressEvent,
+} from "@dyffr/viewsig";
+import { executeMutatePipeline, executeQueryPipeline } from "./pipeline.core";
+import type {
+  AppBuilderConfig,
+  DyffrAppBuilder,
+  DyffrNamespace,
+  MutateHandlerDef,
+  QueryHandlerDef,
+  RegisteredQueryAccessor,
+  RequestAuthContext,
+} from "./sdk.types";
+
+interface QueryRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly accessor: RegisteredQueryAccessor;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
+interface MutateRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    queries: ReadonlyMap<string, QueryRunner>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
+interface BuilderState<TEntity extends EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly capabilities: TransportCapabilities;
+  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
+  readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly mutates: ReadonlyMap<string, MutateRunner>;
+}
+
+function buildCommandSpec(
+  name: string,
+  kind: "query" | "mutate",
+  schema: SchemaSource<EntityRecord>,
+  description: string | undefined,
+  requireOpId: boolean,
+): TransportCommandSpec {
+  const inputSchema = extractJsonSchema(schema);
+  return {
+    name,
+    kind,
+    description,
+    inputSchema,
+    requireOpId,
+    argKeys: Object.keys(inputSchema.properties),
+  };
+}
+
+function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
+  return {
+    name: state.config.name,
+    version: state.config.version,
+    capabilities: state.capabilities,
+    get commands(): readonly TransportCommandSpec[] {
+      const specs: TransportCommandSpec[] = [];
+      for (const query of state.queries.values()) specs.push(query.spec());
+      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
+      return specs;
+    },
+    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
+    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) => createBuilder<TNextEntity>({ ...state, policy }),
+    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
+      const priorityFn = def.priority;
+      const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
+      const computePriorities = priorityFn
+        ? (entities: readonly EntityRecord[]): Readonly<Record<string, number>> => {
+            const scores: Record<string, number> = {};
+            for (const entity of entities) {
+              const key = entity[policy.keyField];
+              if (typeof key !== "string" || !isPolicyEntity(entity)) continue;
+              scores[key] = priorityFn(entity);
+            }
+            return scores;
+          }
+        : undefined;
+      const nextQueries = new Map(state.queries);
+      nextQueries.set(name, {
+        spec: () => buildCommandSpec(name, "query", def.filters, def.description, false),
+        accessor: {
+          policy,
+          priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
+          computePriorities,
+          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
+            const parsed = await validateWithSchema(def.filters, rawFilters);
+            if (parsed.issues) {
+              throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
+            }
+            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
+          },
+          hooks: {
+            fetchBaseline: def.fetchBaseline,
+            assertVisibility: def.assertVisibility,
+            resolveScopeMeta: def.resolveScopeMeta,
+          },
+        },
+        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
+      });
+      return createBuilder({ ...state, queries: nextQueries });
+    },
+    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
+      const nextMutates = new Map(state.mutates);
+      nextMutates.set(name, {
+        spec: () => buildCommandSpec(name, "mutate", def.args, def.description, def.requireOpId ?? false),
+        invoke: (config, authz, queries, input, onProgress) => {
+          const readRegistry = new Map<string, RegisteredQueryAccessor>();
+          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
+          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
+        },
+      });
+      return createBuilder({ ...state, mutates: nextMutates });
+    },
+    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
+      const query = state.queries.get(input.command);
+      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
+      const mutate = state.mutates.get(input.command);
+      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
+      return Promise.resolve({
+        outcome: "ERROR",
+        exitCode: 1,
+        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
+      });
+    },
+  };
+}
+
+export const dyffr: DyffrNamespace = {
+  bind: <TEntity extends EntityRecord>(
+    name: string,
+    config: EntityPolicyConfig<TEntity>,
+    knownPaths?: readonly string[],
+  ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
+  app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
+    createBuilder<EntityRecord>({
+      config,
+      capabilities: {
+        baseline: config.capabilities?.baseline ?? true,
+        merkle: config.capabilities?.merkle ?? true,
+        wal: config.capabilities?.wal ?? true,
+        gate: config.capabilities?.gate ?? true,
+      },
+      authzFn: () => {
+        throw new CodecError("UNAUTHENTICATED", "authz handler not configured; call .authz() before invoke");
+      },
+      queries: new Map(),
+      mutates: new Map(),
+    }),
+};

--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,196 +1,24 @@
-import {
-  type AuthzIdentity,
-  CodecError,
-  type CompiledEntityPolicy,
-  type EntityPolicyConfig,
-  type EntityRecord,
-  type SchemaSource,
-  bindEntityPolicy,
-  extractJsonSchema,
-  validateWithSchema,
-} from "@dyffr/codec";
-import type {
-  TransportApp,
-  TransportCapabilities,
-  TransportCommandSpec,
-  TransportInvocationInput,
-  TransportInvocationResult,
-  TransportProgressEvent,
-} from "@dyffr/viewsig";
-import {
-  type AppBuilderConfig,
-  type MutateHandlerDef,
-  type QueryHandlerDef,
-  type RegisteredQueryAccessor,
-  type RequestAuthContext,
-  executeMutatePipeline,
-  executeQueryPipeline,
-} from "./pipeline";
-
-export { type StoreAutoOptions, type StoreFactory, Store } from "./store";
-
-export type SdkApp = TransportApp;
-
-export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> extends SdkApp {
-  authz(fn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>): DyffrAppBuilder<TEntity>;
-  entity<TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>): DyffrAppBuilder<TNextEntity>;
-  query<TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>): DyffrAppBuilder<TEntity>;
-  mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
-}
-
-interface QueryRunner {
-  readonly spec: () => TransportCommandSpec;
-  readonly accessor: RegisteredQueryAccessor;
-  readonly invoke: (
-    config: AppBuilderConfig,
-    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
-    input: TransportInvocationInput,
-    onProgress?: (event: TransportProgressEvent) => void,
-  ) => Promise<TransportInvocationResult>;
-}
-
-interface MutateRunner {
-  readonly spec: () => TransportCommandSpec;
-  readonly invoke: (
-    config: AppBuilderConfig,
-    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
-    queries: ReadonlyMap<string, QueryRunner>,
-    input: TransportInvocationInput,
-    onProgress?: (event: TransportProgressEvent) => void,
-  ) => Promise<TransportInvocationResult>;
-}
-
-interface BuilderState<TEntity extends EntityRecord> {
-  readonly config: AppBuilderConfig;
-  readonly capabilities: TransportCapabilities;
-  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
-  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
-  readonly queries: ReadonlyMap<string, QueryRunner>;
-  readonly mutates: ReadonlyMap<string, MutateRunner>;
-}
-
-function buildCommandSpec(
-  name: string,
-  kind: "query" | "mutate",
-  schema: SchemaSource<EntityRecord>,
-  description: string | undefined,
-  requireOpId: boolean,
-): TransportCommandSpec {
-  const inputSchema = extractJsonSchema(schema);
-  return {
-    name,
-    kind,
-    description,
-    inputSchema,
-    requireOpId,
-    argKeys: Object.keys(inputSchema.properties),
-  };
-}
-
-function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
-  return {
-    name: state.config.name,
-    version: state.config.version,
-    capabilities: state.capabilities,
-    get commands(): readonly TransportCommandSpec[] {
-      const specs: TransportCommandSpec[] = [];
-      for (const query of state.queries.values()) specs.push(query.spec());
-      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
-      return specs;
-    },
-    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
-    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
-      createBuilder<TNextEntity>({ ...state, policy }),
-    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
-      const policy = state.policy;
-      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
-      const priorityFn = def.priority;
-      const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
-      const computePriorities = priorityFn
-        ? (entities: readonly EntityRecord[]): Readonly<Record<string, number>> => {
-            const scores: Record<string, number> = {};
-            for (const entity of entities) {
-              const key = entity[policy.keyField];
-              if (typeof key !== "string" || !isPolicyEntity(entity)) continue;
-              scores[key] = priorityFn(entity);
-            }
-            return scores;
-          }
-        : undefined;
-      const nextQueries = new Map(state.queries);
-      nextQueries.set(name, {
-        spec: () => buildCommandSpec(name, "query", def.filters, def.description, false),
-        accessor: {
-          policy,
-          priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
-          computePriorities,
-          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
-            const parsed = await validateWithSchema(def.filters, rawFilters);
-            if (parsed.issues) {
-              throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
-            }
-            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
-          },
-          hooks: {
-            fetchBaseline: def.fetchBaseline,
-            assertVisibility: def.assertVisibility,
-            resolveScopeMeta: def.resolveScopeMeta,
-          },
-        },
-        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
-      });
-      return createBuilder({ ...state, queries: nextQueries });
-    },
-    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
-      const policy = state.policy;
-      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
-      const nextMutates = new Map(state.mutates);
-      nextMutates.set(name, {
-        spec: () => buildCommandSpec(name, "mutate", def.args, def.description, def.requireOpId ?? false),
-        invoke: (config, authz, queries, input, onProgress) => {
-          const readRegistry = new Map<string, RegisteredQueryAccessor>();
-          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
-          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
-        },
-      });
-      return createBuilder({ ...state, mutates: nextMutates });
-    },
-    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
-      const query = state.queries.get(input.command);
-      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
-      const mutate = state.mutates.get(input.command);
-      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
-      return Promise.resolve({
-        outcome: "ERROR",
-        exitCode: 1,
-        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
-      });
-    },
-  };
-}
-
-export interface DyffrNamespace {
-  bind<TEntity extends EntityRecord>(
-    name: string,
-    config: EntityPolicyConfig<TEntity>,
-    knownPaths?: readonly string[],
-  ): CompiledEntityPolicy<TEntity>;
-  app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
-}
-
-export const dyffr: DyffrNamespace = {
-  bind: <TEntity extends EntityRecord>(
-    name: string,
-    config: EntityPolicyConfig<TEntity>,
-    knownPaths?: readonly string[],
-  ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
-  app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
-    createBuilder<EntityRecord>({
-      config,
-      capabilities: {
-        baseline: config.capabilities?.baseline ?? true,
-        merkle: config.capabilities?.merkle ?? true,
-        wal: config.capabilities?.wal ?? true,
-        gate: config.capabilities?.gate ?? true,
-      },
-      authzFn: () => {
-        throw new CodecError("UNAUTHENTICATED", "authz handler not configured; call .authz() before invoke");
-      },
-      queries: new Map(),
-      mutates: new Map(),
-    }),
-};
-
 export { UnimplementedError } from "@dyffr/codec";
-export type {
-  DriverFetchParams,
-  DriverFetchResult,
-  DriverMutateParams,
-  DriverNotModified,
-  DriverReadHooks,
-  DriverSnapshot,
-  DyffrDriver,
-} from "./driver";
-export {
-  type AppBuilderConfig,
-  executeMutatePipeline,
-  executeQueryPipeline,
-  type MutateHandlerDef,
-  type MutateRunParams,
-  type PipelineContext,
-  type QueryHandlerDef,
-  type RegisteredQueryAccessor,
-  type RequestAuthContext,
-} from "./pipeline";
+export { dyffr } from "./app.wire";
+export { executeMutatePipeline, executeQueryPipeline } from "./pipeline.core";
+export type {
+  AppBuilderConfig,
+  DriverFetchParams,
+  DriverFetchResult,
+  DriverMutateParams,
+  DriverNotModified,
+  DriverReadHooks,
+  DriverSnapshot,
+  DyffrAppBuilder,
+  DyffrDriver,
+  DyffrNamespace,
+  MutateHandlerDef,
+  MutateRunParams,
+  PipelineContext,
+  QueryHandlerDef,
+  RegisteredQueryAccessor,
+  RequestAuthContext,
+  SdkApp,
+  StoreAutoOptions,
+  StoreFactory,
+} from "./sdk.types";
+export { Store } from "./store.wire";

--- /dev/null
+++ b/examples/shop/src/store-api.types.ts
@@ -0,0 +1,52 @@
+type OrderItem = {
+  readonly sku: string;
+  readonly qty: number;
+  readonly price: number;
+};
+
+type OrderShipping = {
+  readonly city: string;
+  readonly zip: string;
+  readonly note: string;
+};
+
+export type Order = {
+  readonly id: string;
+  readonly customer: string;
+  readonly tier: "vip" | "std";
+  readonly status: "pending" | "packed" | "shipped" | "canceled";
+  readonly ship: OrderShipping;
+  readonly items: Readonly<Record<string, OrderItem>>;
+  readonly etaMin: number;
+  readonly updatedAt: string;
+  readonly cardToken: string;
+  readonly reqId: string;
+};
+
+export type OrderFilters = {
+  readonly status?: string | undefined;
+  readonly tier?: string | undefined;
+};
+
+export type UpdateOrderInput = {
+  readonly id: string;
+  readonly status?: "pending" | "packed" | "shipped" | "canceled" | undefined;
+  readonly addSku?: string | undefined;
+  readonly qty?: number | undefined;
+  readonly city?: string | undefined;
+};
+
+type ListOrdersResult =
+  | { readonly notModified: true }
+  | { readonly notModified?: false | undefined; readonly items: readonly Order[]; readonly etag: string };
+
+type PatchOrderResult = { readonly kind: "committed"; readonly cas: string; readonly entities: readonly Order[] };
+
+export interface StoreApi {
+  listOrders(
+    filters: OrderFilters,
+    keys?: readonly string[],
+    opts?: { readonly ifNoneMatchCas?: string | undefined },
+  ): Promise<ListOrdersResult>;
+  patchOrder(id: string, input: UpdateOrderInput, opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null }): Promise<PatchOrderResult>;
+  findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
+}

--- /dev/null
+++ b/examples/shop/src/store-api.core.ts
@@ -0,0 +1,16 @@
+import { UnimplementedError } from "@dyffr/sdk";
+import type { StoreApi } from "./store-api.types";
+
+export function createStoreApi(): StoreApi {
+  return {
+    listOrders: () => {
+      throw new UnimplementedError("StoreApi.listOrders");
+    },
+    patchOrder: () => {
+      throw new UnimplementedError("StoreApi.patchOrder");
+    },
+    findOrderByOpId: () => {
+      throw new UnimplementedError("StoreApi.findOrderByOpId");
+    },
+  };
+}

--- a/examples/shop/src/store-api.ts
+++ /dev/null
@@ -1,69 +0,0 @@
-import { UnimplementedError } from "@dyffr/sdk";
-
-type OrderItem = {
-  readonly sku: string;
-  readonly qty: number;
-  readonly price: number;
-};
-
-type OrderShipping = {
-  readonly city: string;
-  readonly zip: string;
-  readonly note: string;
-};
-
-export type Order = {
-  readonly id: string;
-  readonly customer: string;
-  readonly tier: "vip" | "std";
-  readonly status: "pending" | "packed" | "shipped" | "canceled";
-  readonly ship: OrderShipping;
-  readonly items: Readonly<Record<string, OrderItem>>;
-  readonly etaMin: number;
-  readonly updatedAt: string;
-  readonly cardToken: string;
-  readonly reqId: string;
-};
-
-export type OrderFilters = {
-  readonly status?: string | undefined;
-  readonly tier?: string | undefined;
-};
-
-export type UpdateOrderInput = {
-  readonly id: string;
-  readonly status?: "pending" | "packed" | "shipped" | "canceled" | undefined;
-  readonly addSku?: string | undefined;
-  readonly qty?: number | undefined;
-  readonly city?: string | undefined;
-};
-
-type ListOrdersResult =
-  | { readonly notModified: true }
-  | { readonly notModified?: false | undefined; readonly items: readonly Order[]; readonly etag: string };
-
-type PatchOrderResult = { readonly kind: "committed"; readonly cas: string; readonly entities: readonly Order[] };
-
-export interface StoreApi {
-  listOrders(
-    filters: OrderFilters,
-    keys?: readonly string[],
-    opts?: { readonly ifNoneMatchCas?: string | undefined },
-  ): Promise<ListOrdersResult>;
-  patchOrder(
-    id: string,
-    input: UpdateOrderInput,
-    opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
-  ): Promise<PatchOrderResult>;
-  findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
-}
-
-export function createStoreApi(): StoreApi {
-  return {
-    listOrders: () => {
-      throw new UnimplementedError("StoreApi.listOrders");
-    },
-    patchOrder: () => {
-      throw new UnimplementedError("StoreApi.patchOrder");
-    },
-    findOrderByOpId: () => {
-      throw new UnimplementedError("StoreApi.findOrderByOpId");
-    },
-  };
-}

--- /dev/null
+++ b/examples/shop/src/shop.wire.ts
@@ -0,0 +1,56 @@
+import { type SdkApp, Store, dyffr } from "@dyffr/sdk";
+import { z } from "zod";
+import { createStoreApi } from "./store-api.core";
+import type { Order, OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";
+
+const api: StoreApi = createStoreApi();
+
+const OrderPolicy = dyffr.bind<Order>("Order", {
+  key: "id",
+  identity: ["customer", "tier"],
+  volatile: ["etaMin", "updatedAt"],
+  secret: ["cardToken"],
+  noise: ["reqId"],
+  keyedMaps: { items: "sku" },
+});
+
+const OrdersFilters = z.object({
+  status: z.string().optional(),
+  tier: z.string().optional(),
+});
+
+const UpdateOrderArgs = z.object({
+  id: z.string(),
+  status: z.enum(["pending", "packed", "shipped", "canceled"]).optional(),
+  addSku: z.string().optional(),
+  qty: z.number().int().positive().optional(),
+  city: z.string().optional(),
+});
+
+export const shopApp: SdkApp = dyffr
+  .app({ name: "shop", version: 1, store: Store.auto("shop") })
+  .authz(async (ctx) => ({
+    principal: ctx.headers["x-staff-id"] ?? "staff-default",
+    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
+  }))
+  .entity(OrderPolicy)
+  .query<OrderFilters>("orders", {
+    filters: OrdersFilters,
+    priority: (o) => (o.tier === "vip" ? 0 : 1),
+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
+      const res = await api.listOrders(filters, keys, { ifNoneMatchCas });
+      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
+    },
+  })
+  .mutate<UpdateOrderInput>("updateOrder", {
+    args: UpdateOrderArgs,
+    readScope: "orders",
+    writeScope: (a) => ({ status: a.status }),
+    targetKey: (a) => a.id,
+    requiredFields: (a) => [
+      ...(a.status !== undefined ? ["status"] : []),
+      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
+      ...(a.city !== undefined ? ["ship"] : []),
+    ],
+    requireOpId: true,
+    run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
+    reconcile: async ({ opId }) => {
+      const found = await api.findOrderByOpId(opId);
+      return found ? { entities: [found.order], cas: found.etag } : null;
+    },
+  });

--- a/examples/shop/src/index.ts
+++ b/examples/shop/src/index.ts
@@ -1,62 +1,8 @@
 import { serveCli } from "@dyffr/cli";
 import { serveMcp } from "@dyffr/mcp";
-import { type SdkApp, Store, dyffr } from "@dyffr/sdk";
-import { z } from "zod";
-import { type Order, type OrderFilters, type StoreApi, type UpdateOrderInput, createStoreApi } from "./store-api";
+import { shopApp } from "./shop.wire";
 
-const api: StoreApi = createStoreApi();
-
-const OrderPolicy = dyffr.bind<Order>("Order", {
-  key: "id",
-  identity: ["customer", "tier"],
-  volatile: ["etaMin", "updatedAt"],
-  secret: ["cardToken"],
-  noise: ["reqId"],
-  keyedMaps: { items: "sku" },
-});
-
-const OrdersFilters = z.object({
-  status: z.string().optional(),
-  tier: z.string().optional(),
-});
-
-const UpdateOrderArgs = z.object({
-  id: z.string(),
-  status: z.enum(["pending", "packed", "shipped", "canceled"]).optional(),
-  addSku: z.string().optional(),
-  qty: z.number().int().positive().optional(),
-  city: z.string().optional(),
-});
-
-export const shopApp: SdkApp = dyffr
-  .app({ name: "shop", version: 1, store: Store.auto("shop") })
-  .authz(async (ctx) => ({
-    principal: ctx.headers["x-staff-id"] ?? "staff-default",
-    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
-  }))
-  .entity(OrderPolicy)
-  .query<OrderFilters>("orders", {
-    filters: OrdersFilters,
-    priority: (o) => (o.tier === "vip" ? 0 : 1),
-    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
-      const res = await api.listOrders(filters, keys, { ifNoneMatchCas });
-      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
-    },
-  })
-  .mutate<UpdateOrderInput>("updateOrder", {
-    args: UpdateOrderArgs,
-    readScope: "orders",
-    writeScope: (a) => ({ status: a.status }),
-    targetKey: (a) => a.id,
-    requiredFields: (a) => [
-      ...(a.status !== undefined ? ["status"] : []),
-      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
-      ...(a.city !== undefined ? ["ship"] : []),
-    ],
-    requireOpId: true,
-    run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
-    reconcile: async ({ opId }) => {
-      const found = await api.findOrderByOpId(opId);
-      return found ? { entities: [found.order], cas: found.etag } : null;
-    },
-  });
+export { shopApp };
 
 if (import.meta.main) {
   if (process.argv[2] === "mcp") await serveMcp(shopApp);

--- /dev/null
+++ b/examples/stateful-sqlite/src/sqlite.types.ts
@@ -0,0 +1,6 @@
+export type SqliteTask = {
+  readonly id: string;
+  readonly title: string;
+  readonly state: "open" | "done";
+  readonly updatedAt: string;
+};

--- /dev/null
+++ b/examples/stateful-sqlite/src/sqlite.core.ts
@@ -0,0 +1,14 @@
+import { UnimplementedError } from "@dyffr/codec";
+import type { TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";
+
+export function sqliteHmac(_value: string): string {
+  throw new UnimplementedError("stateful-sqlite.hmac");
+}
+
+export function sqliteInvoke(
+  policyName: string,
+  maxEntriesPerScope: number,
+  _input: TransportInvocationInput,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError(`stateful-sqlite.invoke(${policyName}:${maxEntriesPerScope})`);
+}

--- /dev/null
+++ b/examples/stateful-sqlite/src/sqlite.wire.ts
@@ -0,0 +1,38 @@
+import { MemoryBaselineRing, bindEntityPolicy, createCodec } from "@dyffr/codec";
+import type { TransportApp, TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";
+import { sqliteHmac, sqliteInvoke } from "./sqlite.core";
+import type { SqliteTask } from "./sqlite.types";
+
+const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
+  key: "id",
+  volatile: ["updatedAt"],
+});
+
+export function createStatefulSqliteApp(_dbPath = ":memory:"): TransportApp {
+  const codec = createCodec(TaskPolicy, {
+    crypto: { hmac: sqliteHmac },
+  });
+  const ring = new MemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
+
+  return {
+    name: "stateful-sqlite",
+    version: 1,
+    capabilities: { baseline: true, merkle: false, wal: false, gate: false },
+    commands: [
+      {
+        name: "tasks",
+        kind: "query",
+        inputSchema: {
+          type: "object",
+          properties: {
+            state: { type: "string", enum: ["open", "done"] },
+          },
+        },
+        requireOpId: false,
+        argKeys: ["state"],
+      },
+    ],
+    invoke: (input: TransportInvocationInput): Promise<TransportInvocationResult> =>
+      sqliteInvoke(codec.policy.name, ring.maxEntriesPerScope, input),
+  };
+}
+
+export const sqliteApp: TransportApp = createStatefulSqliteApp();

--- a/examples/stateful-sqlite/src/index.ts
+++ b/examples/stateful-sqlite/src/index.ts
@@ -1,49 +1,8 @@
 import { serveCli } from "@dyffr/cli";
-import { MemoryBaselineRing, UnimplementedError, bindEntityPolicy, createCodec } from "@dyffr/codec";
 import { serveMcp } from "@dyffr/mcp";
-import type { TransportApp, TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";
+import { createStatefulSqliteApp, sqliteApp } from "./sqlite.wire";
 
-export type SqliteTask = {
-  readonly id: string;
-  readonly title: string;
-  readonly state: "open" | "done";
-  readonly updatedAt: string;
-};
-
-const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
-  key: "id",
-  volatile: ["updatedAt"],
-});
-
-export function createStatefulSqliteApp(_dbPath = ":memory:"): TransportApp {
-  const codec = createCodec(TaskPolicy, {
-    crypto: {
-      hmac: (_value: string): string => {
-        throw new UnimplementedError("stateful-sqlite.hmac");
-      },
-    },
-  });
-  const ring = new MemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
-
-  return {
-    name: "stateful-sqlite",
-    version: 1,
-    capabilities: { baseline: true, merkle: false, wal: false, gate: false },
-    commands: [
-      {
-        name: "tasks",
-        kind: "query",
-        inputSchema: {
-          type: "object",
-          properties: {
-            state: { type: "string", enum: ["open", "done"] },
-          },
-        },
-        requireOpId: false,
-        argKeys: ["state"],
-      },
-    ],
-    invoke: (_input: TransportInvocationInput): Promise<TransportInvocationResult> => {
-      throw new UnimplementedError(`stateful-sqlite.invoke(${codec.policy.name}:${ring.maxEntriesPerScope})`);
-    },
-  };
-}
-
-export const sqliteApp: TransportApp = createStatefulSqliteApp();
+export type { SqliteTask } from "./sqlite.types";
+export { createStatefulSqliteApp, sqliteApp };
 
 if (import.meta.main) {
   if (process.argv[2] === "mcp") await serveMcp(sqliteApp);
```

Hold on — spotted two tiny Biome / `git apply` nitpicks in **Part 3/3** right on final read:
1. `packages/mcp/src/index.ts` lines 16–25: inside `export type { ... }`, remove the nested `type` prefix on `McpLogNotification`, `McpProgressNotification`, `McpResourceUpdatedNotification`, `McpTextContent`, `McpToolCallMeta`, `McpToolCallResult` (TypeScript forbids `type` modifier on specifiers inside an already `export type { ... }` block!).
2. `packages/cli/src/render.core.ts`: drop the 5-line `--- / +++` stub before `diff --git ... rename from` (just like in Part 1/2).
3. `examples/shop/src/store-api.types.ts` line 51: wrap `patchOrder(...)` so line length stays `<= 140` (it was 160 chars).

Clean fix block for those 3 lines right after applying Parts 1–3 (or edit inline before applying):
```diff
--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -13,13 +13,13 @@ export type {
   McpClientProxyOptions,
   McpHttpOptions,
   McpHttpServerHandle,
-  type McpLogNotification,
-  type McpProgressNotification,
-  type McpResourceUpdatedNotification,
+  McpLogNotification,
+  McpProgressNotification,
+  McpResourceUpdatedNotification,
+  McpStdioOptions,
   McpSyncInput,
-  type McpTextContent,
-  type McpToolCallMeta,
-  type McpToolCallResult,
+  McpTextContent,
+  McpToolCallMeta,
+  McpToolCallResult,
   McpToolDefinition,
   ServeMcpOptions,
-  McpStdioOptions,
 } from "./mcp.types";

--- a/examples/shop/src/store-api.types.ts
+++ b/examples/shop/src/store-api.types.ts
@@ -48,6 +48,10 @@ export interface StoreApi {
     keys?: readonly string[],
     opts?: { readonly ifNoneMatchCas?: string | undefined },
   ): Promise<ListOrdersResult>;
-  patchOrder(id: string, input: UpdateOrderInput, opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null }): Promise<PatchOrderResult>;
+  patchOrder(
+    id: string,
+    input: UpdateOrderInput,
+    opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
+  ): Promise<PatchOrderResult>;
   findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
 }
```

After applying Parts 1–3, verify the whole repo with:
```sh
bun run lint && bun run typecheck && bun run build && bun run compile
```



Almost — **no missing files or packages**, just **4 small lint/patch-format fixes** in the 3 parts so `git apply`, `biome check .`, and `tsc` pass cleanly on the first shot:

1. **Git rename headers (3 files):** In Parts 1–3, strip the stray `--- / +++` lines immediately above `diff --git ... rename from ...` on:
   - `packages/viewsig/src/transport.ts` → `transport.types.ts`
   - `packages/store/src/secrets.ts` → `secrets.core.ts`
   - `packages/cli/src/render-human.ts` → `render.core.ts` (should be pure `rename from` / `rename to` like `errors.types.ts`).

2. **`packages/mcp/src/index.ts`:** TS forbids `type` prefixes inside an already `export type { ... }` block, plus `McpStdioOptions` sort order.

3. **`examples/shop/src/store-api.types.ts`:** `patchOrder(...)` exceeded `biome.json` `lineWidth: 140` (160 chars).

4. **`packages/sdk/src/app.wire.ts`:** `entity:` (141 chars) and `invoke:` (141 chars) exceeded `lineWidth: 140`.

Apply this fixup patch after Parts 1–3:

```diff
--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -13,13 +13,13 @@ export type {
   McpClientProxyOptions,
   McpHttpOptions,
   McpHttpServerHandle,
-  type McpLogNotification,
-  type McpProgressNotification,
-  type McpResourceUpdatedNotification,
+  McpLogNotification,
+  McpProgressNotification,
+  McpResourceUpdatedNotification,
+  McpStdioOptions,
   McpSyncInput,
-  type McpTextContent,
-  type McpToolCallMeta,
-  type McpToolCallResult,
+  McpTextContent,
+  McpToolCallMeta,
+  McpToolCallResult,
   McpToolDefinition,
   ServeMcpOptions,
-  McpStdioOptions,
 } from "./mcp.types";

--- a/examples/shop/src/store-api.types.ts
+++ b/examples/shop/src/store-api.types.ts
@@ -48,6 +48,10 @@ export interface StoreApi {
     keys?: readonly string[],
     opts?: { readonly ifNoneMatchCas?: string | undefined },
   ): Promise<ListOrdersResult>;
-  patchOrder(id: string, input: UpdateOrderInput, opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null }): Promise<PatchOrderResult>;
+  patchOrder(
+    id: string,
+    input: UpdateOrderInput,
+    opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
+  ): Promise<PatchOrderResult>;
   findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
 }

--- a/packages/sdk/src/app.wire.ts
+++ b/packages/sdk/src/app.wire.ts
@@ -88,7 +88,8 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       return specs;
     },
     authz: (fn) => createBuilder({ ...state, authzFn: fn }),
-    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) => createBuilder<TNextEntity>({ ...state, policy }),
+    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
+      createBuilder<TNextEntity>({ ...state, policy }),
     query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
       const policy = state.policy;
       if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
@@ -143,7 +144,10 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       });
       return createBuilder({ ...state, mutates: nextMutates });
     },
-    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
+    invoke: (
+      input: TransportInvocationInput,
+      onProgress?: (event: TransportProgressEvent) => void,
+    ): Promise<TransportInvocationResult> => {
       const query = state.queries.get(input.command);
       if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
       const mutate = state.mutates.get(input.command);
```

Beyond those 4 items, all 11 packages, both examples, `scripts/gate/*`, `biome.json`, `knip.json`, `.jscpd.json`, `scripts/build-packages.ts`, and `.github/workflows/ci.yml` are fully covered. Run:

```sh
bun run lint && bun run typecheck && bun run build && bun run compile
```

