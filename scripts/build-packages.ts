import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import ts from "typescript";
import { loadBaseTsConfig } from "./shared";

const BUILD_ORDER: readonly string[] = [
  "contracts",
  "viewsig",
  "codec",
  "merkle",
  "store",
  "store-redis",
  "store-s3",
  "wal",
  "gate",
  "cli",
  "mcp",
  "sdk",
];

function collectTsSources(dir: string, out: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsSources(fullPath, out);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    if (
      extname(entry.name) === ".ts" &&
      !entry.name.endsWith(".d.ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".spec.ts")
    ) {
      out.push(fullPath);
    }
  }
}

function collectDistExportPaths(node: ts.Expression, out: string[]): void {
  if (ts.isStringLiteral(node)) {
    if (node.text.startsWith("./dist/")) out.push(node.text);
    return;
  }
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) collectDistExportPaths(prop.initializer, out);
    }
    return;
  }
  if (ts.isArrayLiteralExpression(node)) {
    for (const el of node.elements) collectDistExportPaths(el, out);
  }
}

function verifyPackageExportsExist(pkgDir: string): boolean {
  const pkgJsonPath = join(pkgDir, "package.json");
  const sf = ts.parseJsonText(pkgJsonPath, readFileSync(pkgJsonPath, "utf8"));
  const stmt = sf.statements[0];
  if (stmt === undefined || !ts.isExpressionStatement(stmt) || !ts.isObjectLiteralExpression(stmt.expression)) return false;
  const targets: string[] = [];
  for (const prop of stmt.expression.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.name) && prop.name.text === "exports") {
      collectDistExportPaths(prop.initializer, targets);
    }
  }
  let ok = true;
  for (const relTarget of targets) {
    if (!existsSync(resolve(pkgDir, relTarget))) {
      console.error(`build-packages: missing export target ${relTarget} in ${pkgDir}`);
      ok = false;
    }
  }
  return ok;
}

function discoverPackageDirs(packagesRoot: string): string[] {
  if (!existsSync(packagesRoot)) {
    return [];
  }
  const entries = readdirSync(packagesRoot, { withFileTypes: true });
  const existing = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pkgDir = join(packagesRoot, entry.name);
    if (existsSync(join(pkgDir, "package.json")) && existsSync(join(pkgDir, "src/index.ts"))) {
      existing.add(entry.name);
    }
  }

  const ordered: string[] = [];
  for (const name of BUILD_ORDER) {
    if (existing.has(name)) {
      ordered.push(join(packagesRoot, name));
      existing.delete(name);
    }
  }
  for (const remaining of [...existing].sort()) {
    ordered.push(join(packagesRoot, remaining));
  }
  return ordered;
}

function collectEmittedFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectEmittedFiles(fullPath, out);
    } else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".d.ts"))) {
      out.push(fullPath);
    }
  }
}

function resolveDistSpecifier(filePath: string, spec: string): string | null {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  if (/\.(?:[cm]?js|json)$/i.test(spec)) return null;
  const target = resolve(dirname(filePath), spec);
  if (existsSync(`${target}.js`) || existsSync(`${target}.d.ts`)) return `${spec}.js`;
  if (existsSync(join(target, "index.js")) || existsSync(join(target, "index.d.ts"))) {
    return `${spec.replace(/\/+$/, "")}/index.js`;
  }
  return `${spec}.js`;
}

function rewriteRelativeSpecifiers(distDir: string): void {
  const files: string[] = [];
  collectEmittedFiles(distDir, files);
  for (const filePath of files) {
    const text = readFileSync(filePath, "utf8");
    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ESNext, true);
    const edits: { readonly start: number; readonly end: number; readonly next: string }[] = [];
    const pushLit = (lit: ts.StringLiteral): void => {
      const next = resolveDistSpecifier(filePath, lit.text);
      if (next !== null) edits.push({ start: lit.getStart(sf) + 1, end: lit.getEnd() - 1, next });
    };
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
        if (ts.isStringLiteral(node.moduleSpecifier)) pushLit(node.moduleSpecifier);
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        pushLit(node.argument.literal);
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (arg !== undefined && ts.isStringLiteral(arg)) pushLit(arg);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (edits.length === 0) continue;
    let out = text;
    for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
      out = `${out.slice(0, edit.start)}${edit.next}${out.slice(edit.end)}`;
    }
    writeFileSync(filePath, out, "utf8");
  }
}

async function buildPackage(rootDir: string, pkgDir: string, baseOptions: ts.CompilerOptions): Promise<boolean> {
  const srcDir = join(pkgDir, "src");
  const distDir = join(pkgDir, "dist");

  rmSync(distDir, { recursive: true, force: true });

  const srcFiles: string[] = [];
  collectTsSources(srcDir, srcFiles);

  const emitOptions: ts.CompilerOptions = {
    ...baseOptions,
    customConditions: [],
    isolatedDeclarations: true,
    noEmit: false,
    declaration: true,
    declarationMap: true,
    sourceMap: true,
    emitDeclarationOnly: false,
    outDir: distDir,
    rootDir: srcDir,
  };

  const program = ts.createProgram(srcFiles, emitOptions);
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

  rewriteRelativeSpecifiers(distDir);
  return verifyPackageExportsExist(pkgDir);
}

async function main(): Promise<number> {
  const rootDir = process.cwd();
  const packagesRoot = resolve(rootDir, "packages");
  const pkgDirs = discoverPackageDirs(packagesRoot);

  if (pkgDirs.length === 0) {
    console.error("build-packages: no workspace packages found under packages/");
    return 1;
  }

  const baseParsed = loadBaseTsConfig(rootDir);

  for (const pkgDir of pkgDirs) {
    const ok = await buildPackage(rootDir, pkgDir, baseParsed.options);
    if (!ok) {
      console.error(`build-packages: failed on ${pkgDir}`);
      return 1;
    }
  }

  console.log(`build-packages: built ${pkgDirs.length} package(s)`);
  return 0;
}

process.exit(await main());
