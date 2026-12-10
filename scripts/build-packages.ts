import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { extname, join, resolve } from "node:path";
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

async function buildPackage(rootDir: string, pkgDir: string, baseOptions: ts.CompilerOptions): Promise<boolean> {
  const srcDir = join(pkgDir, "src");
  const distDir = join(pkgDir, "dist");
  const entrypoint = join(srcDir, "index.ts");

  rmSync(distDir, { recursive: true, force: true });

  const bundle = await Bun.build({
    entrypoints: [entrypoint],
    outdir: distDir,
    root: srcDir,
    target: "bun",
    format: "esm",
    splitting: false,
    sourcemap: "external",
    packages: "external",
  });

  if (!bundle.success) {
    for (const log of bundle.logs) {
      console.error(log.message);
    }
    return false;
  }

  const srcFiles: string[] = [];
  collectTsSources(srcDir, srcFiles);

  const dtsOptions: ts.CompilerOptions = {
    ...baseOptions,
    customConditions: [],
    isolatedDeclarations: true,
    noEmit: false,
    declaration: true,
    declarationMap: true,
    emitDeclarationOnly: true,
    outDir: distDir,
    rootDir: srcDir,
  };

  const program = ts.createProgram(srcFiles, dtsOptions);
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
