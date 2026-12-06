import { existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import {
  ALLOWED_WORKSPACE_DEPS,
  FORBIDDEN_NODE_BARE,
  FORBIDDEN_PURE_GLOBALS,
  type GateIssue,
  NATIVE_REPLACED_NODE_IMPORTS,
  PURE_PACKAGE_DIRS,
  type PackageContext,
  addNodeIssue,
} from "./types";

export function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
  const [group, pkgDir] = rel.split("/");
  if (group === "packages" && pkgDir !== undefined) {
    return {
      key: `@dyffr/${pkgDir}`,
      dirPrefix: `packages/${pkgDir}`,
      root: resolve(rootDir, "packages", pkgDir),
      isPure: PURE_PACKAGE_DIRS.has(pkgDir),
    };
  }
  if (group === "examples" && pkgDir !== undefined) {
    return { key: `examples/${pkgDir}`, dirPrefix: `examples/${pkgDir}`, root: resolve(rootDir, "examples", pkgDir), isPure: false };
  }
  return null;
}

function isTypeOnlyPosition(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node.parent;
  while (curr !== undefined) {
    if (ts.isTypeNode(curr)) return true;
    curr = curr.parent;
  }
  return false;
}

function isPropertyOrDeclName(ident: ts.Identifier): boolean {
  const parent = ident.parent;
  if (parent === undefined) return false;
  if (ts.isBindingElement(parent)) return parent.propertyName === ident;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === ident;
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isMethodDeclaration(parent)
  ) {
    return parent.name === ident;
  }
  return ts.getNameOfDeclaration(parent as ts.Declaration) === ident;
}

function resolveLocalTarget(rootDir: string, fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (existsSync(candidate)) return relative(rootDir, candidate).replaceAll("\\", "/");
  }
  return null;
}

function validateLocalImport(
  sf: ts.SourceFile,
  rootDir: string,
  relPath: string,
  pkg: PackageContext | null,
  specNode: ts.Node,
  specifier: string,
  edges: Map<string, Set<string>>,
  issues: GateIssue[],
): void {
  const target = resolveLocalTarget(rootDir, sf.fileName, specifier);
  if (target !== null) {
    const set = edges.get(relPath) ?? new Set<string>();
    set.add(target);
    edges.set(relPath, set);
  }
  if (
    pkg !== null &&
    relative(pkg.root, resolve(dirname(sf.fileName), specifier))
      .replaceAll("\\", "/")
      .startsWith("..")
  ) {
    addNodeIssue(sf, relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, issues);
  }
}

function validateWorkspaceImport(
  sf: ts.SourceFile,
  relPath: string,
  pkg: PackageContext | null,
  specNode: ts.Node,
  specifier: string,
  issues: GateIssue[],
): void {
  if (specifier.split("/").length > 2)
    addNodeIssue(sf, relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, issues);
  if (pkg === null) return;
  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
  if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
    addNodeIssue(sf, relPath, specNode, "dag-boundary", `${pkg.key} must not depend on ${specifier}`, issues);
  }
}

function validatePackageImport(
  sf: ts.SourceFile,
  relPath: string,
  pkg: PackageContext | null,
  inSrc: boolean,
  specNode: ts.Node,
  specifier: string,
  issues: GateIssue[],
): void {
  if (pkg?.isPure && inSrc) {
    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
      addNodeIssue(sf, relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${pkg.key}`, issues);
      return;
    }
  }
  if (inSrc && pkg?.key !== "@dyffr/store" && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
    addNodeIssue(sf, relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, issues);
  }
}

function validateSpecifier(
  sf: ts.SourceFile,
  rootDir: string,
  relPath: string,
  pkg: PackageContext | null,
  inSrc: boolean,
  specNode: ts.Node,
  specifier: string,
  edges: Map<string, Set<string>>,
  issues: GateIssue[],
): void {
  if (specifier.startsWith(".")) validateLocalImport(sf, rootDir, relPath, pkg, specNode, specifier, edges, issues);
  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(sf, relPath, pkg, specNode, specifier, issues);
  else validatePackageImport(sf, relPath, pkg, inSrc, specNode, specifier, issues);
}

function checkGlobalIdentifier(
  sf: ts.SourceFile,
  relPath: string,
  pkg: PackageContext | null,
  inSrc: boolean,
  node: ts.Identifier,
  checker: ts.TypeChecker,
  issues: GateIssue[],
): void {
  if (!inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
  const isPureGlobal = pkg?.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
  if (!isPureGlobal && node.text !== "Buffer") return;
  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
  const isLocal = pkg !== null && (decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
  if (!isLocal)
    addNodeIssue(sf, relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", `forbidden global '${node.text}'`, issues);
}

function checkDynamicLoad(
  sf: ts.SourceFile,
  rootDir: string,
  relPath: string,
  pkg: PackageContext | null,
  inSrc: boolean,
  node: ts.CallExpression,
  edges: Map<string, Set<string>>,
  issues: GateIssue[],
): void {
  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
  if (!isDynImport && !isReq) return;
  const arg = node.arguments[0];
  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(sf, rootDir, relPath, pkg, inSrc, arg, arg.text, edges, issues);
  else if (pkg?.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", issues);
}

function checkMathRandomInPure(
  sf: ts.SourceFile,
  relPath: string,
  pkg: PackageContext | null,
  inSrc: boolean,
  node: ts.Node,
  issues: GateIssue[],
): boolean {
  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return false;
  if (node.expression.text !== "Math" || node.name.text !== "random") return false;
  if (pkg?.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", issues);
  return true;
}

function checkExportDeclaration(
  sf: ts.SourceFile,
  rootDir: string,
  relPath: string,
  pkg: PackageContext | null,
  inSrc: boolean,
  node: ts.ExportDeclaration,
  edges: Map<string, Set<string>>,
  issues: GateIssue[],
): void {
  if (node.exportClause === undefined) addNodeIssue(sf, relPath, node, "high-cohesion", "wildcard export * forbidden", issues);
  if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
    validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
  }
}

export function checkBoundariesInSourceFile(
  sf: ts.SourceFile,
  rootDir: string,
  relPath: string,
  checker: ts.TypeChecker,
  edges: Map<string, Set<string>>,
  issues: GateIssue[],
): void {
  const pkg = resolvePackageContext(rootDir, sf.fileName);
  const relPkg = pkg !== null ? relative(pkg.root, sf.fileName).replaceAll("\\", "/") : "";
  const inSrc = pkg !== null && (relPkg === "src" || relPkg.startsWith("src/"));
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
    } else if (ts.isExportDeclaration(node)) {
      checkExportDeclaration(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
    } else if (ts.isCallExpression(node)) {
      checkDynamicLoad(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
    } else if (!checkMathRandomInPure(sf, relPath, pkg, inSrc, node, issues)) {
      if (ts.isIdentifier(node)) checkGlobalIdentifier(sf, relPath, pkg, inSrc, node, checker, issues);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
