import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { checkBoundariesInSourceFile } from "./gate/boundaries";
import { checkNonTsComments, checkSourceFileComments, fixRepoComments } from "./gate/comments";
import { checkPureAndPolymorphism, reportMultiFileUnionSwitches } from "./gate/pure-checks";
import { checkQualityInSourceFile } from "./gate/quality-checks";
import { checkCycles, collectScaffoldsAndCheckPkgJson } from "./gate/scaffolds";
import { checkTestsInSourceFile } from "./gate/test-checks";
import { checkTypesAndPromises } from "./gate/type-checks";
import type { GateIssue } from "./gate/types";

const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);

function collectFiles(rootDir: string, currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
      if (rel === "docs" || rel.startsWith("docs/")) continue;
      collectFiles(rootDir, fullPath, out);
      continue;
    }
    if (entry.isFile()) out.push(fullPath);
  }
}

function checkBunCanaryRuntime(issues: GateIssue[]): void {
  const bunVer = process.versions.bun;
  if (bunVer === undefined) {
    issues.push({ file: "package.json", line: 1, col: 1, rule: "bun-canary-required", message: "must run under Bun canary, not Node" });
    return;
  }
  const [majStr, minStr] = bunVer.split(".");
  const major = Number(majStr ?? "0");
  const minor = Number(minStr ?? "0");
  if (major < 1 || (major === 1 && minor < 4)) {
    issues.push({ file: "package.json", line: 1, col: 1, rule: "bun-canary-required", message: `Bun ${bunVer} requires >=1.4.0-canary` });
  }
  const proc = Bun.spawnSync([process.execPath, "--revision"], { stdout: "pipe", stderr: "pipe" });
  const rev = new TextDecoder().decode(proc.stdout).trim();
  if (proc.exitCode !== 0 || !rev.includes("-canary.")) {
    issues.push({
      file: "package.json",
      line: 1,
      col: 1,
      rule: "bun-canary-required",
      message: `regular Bun '${rev || bunVer}' forbidden`,
    });
  }
}

function checkKnipIgnoreOnlyScaffolds(rootDir: string, scaffoldDirs: ReadonlySet<string>, issues: GateIssue[]): void {
  const knipPath = resolve(rootDir, "knip.json");
  const sf = ts.parseJsonText(knipPath, readFileSync(knipPath, "utf8"));
  const stmt = sf.statements[0];
  if (stmt === undefined || !ts.isExpressionStatement(stmt) || !ts.isObjectLiteralExpression(stmt.expression)) return;
  const ignoreProp = stmt.expression.properties.find(
    (p) => ts.isPropertyAssignment(p) && ts.isStringLiteral(p.name) && p.name.text === "ignore",
  );
  if (ignoreProp === undefined || !ts.isPropertyAssignment(ignoreProp) || !ts.isArrayLiteralExpression(ignoreProp.initializer)) return;
  for (const el of ignoreProp.initializer.elements) {
    if (!ts.isStringLiteral(el)) continue;
    const prefix = el.text.replace(/\/\*\*$/, "");
    if (!scaffoldDirs.has(prefix)) {
      issues.push({
        file: "knip.json",
        line: 1,
        col: 1,
        rule: "yagni-knip-lock",
        message: `knip ignore '${el.text}' lacks dyffrScaffold: true`,
      });
    }
  }
}

function isVendoredSourceFile(sf: ts.SourceFile): boolean {
  return (
    sf.fileName.includes("/node_modules/") ||
    sf.fileName.includes("\\node_modules\\") ||
    sf.fileName.includes("/dist/") ||
    sf.fileName.includes("\\dist\\")
  );
}

interface GateContext {
  rootDir: string;
  scaffoldDirs: ReadonlySet<string>;
  checker: ts.TypeChecker;
  typeCache: Map<ts.Type, "any" | "unknown">;
  edges: Map<string, Set<string>>;
  unionSwitches: Map<string, Set<string>>;
}

function checkSourceFile(ctx: GateContext, rel: string, sf: ts.SourceFile, issues: GateIssue[]): void {
  checkSourceFileComments(sf, rel, issues);
  checkTypesAndPromises(sf, rel, ctx.checker, ctx.typeCache, issues);
  checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, issues);
  checkQualityInSourceFile(sf, rel, ctx.scaffoldDirs, issues);
  checkPureAndPolymorphism(sf, ctx.rootDir, rel, ctx.checker, ctx.unionSwitches, issues);
  checkTestsInSourceFile(sf, rel, issues);
}

function runProgramChecks(rootDir: string, scaffoldDirs: ReadonlySet<string>, issues: GateIssue[]): number {
  const configSf = ts.readJsonConfigFile(resolve(rootDir, "tsconfig.base.json"), ts.sys.readFile);
  const parsed = ts.parseJsonSourceFileConfigFileContent(configSf, ts.sys, rootDir);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const ctx: GateContext = {
    rootDir,
    scaffoldDirs,
    checker: program.getTypeChecker(),
    typeCache: new Map<ts.Type, "any" | "unknown">(),
    edges: new Map<string, Set<string>>(),
    unionSwitches: new Map<string, Set<string>>(),
  };
  for (const sf of program.getSourceFiles()) {
    if (isVendoredSourceFile(sf)) continue;
    checkSourceFile(ctx, relative(rootDir, sf.fileName).replaceAll("\\", "/"), sf, issues);
  }
  checkCycles(ctx.edges, issues);
  reportMultiFileUnionSwitches(ctx.unionSwitches, issues);
  return parsed.fileNames.length;
}

function reportIssues(issues: readonly GateIssue[]): void {
  for (const issue of issues) console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
}

function runFixCommentsMode(rootDir: string, allFiles: readonly string[], issues: GateIssue[]): number {
  const cleaned = fixRepoComments(rootDir, allFiles, issues);
  console.log(`comments:clean removed comments from ${cleaned} file(s)`);
  reportIssues(issues);
  return issues.length > 0 ? 1 : 0;
}

function runGate(): number {
  const rootDir = process.cwd();
  const fixComments = process.argv.includes("--fix-comments");
  const strictMode = process.argv.includes("--strict");
  const allFiles: string[] = [];
  collectFiles(rootDir, rootDir, allFiles);
  const issues: GateIssue[] = [];
  checkBunCanaryRuntime(issues);
  if (fixComments) return runFixCommentsMode(rootDir, allFiles, issues);
  checkNonTsComments(rootDir, allFiles, issues);
  const scaffoldDirs = collectScaffoldsAndCheckPkgJson(rootDir, allFiles, strictMode, issues);
  checkKnipIgnoreOnlyScaffolds(rootDir, scaffoldDirs, issues);
  const tsFileCount = runProgramChecks(rootDir, scaffoldDirs, issues);
  if (issues.length > 0) {
    reportIssues(issues);
    console.error(`gate failed with ${issues.length} violation(s)`);
    return 1;
  }
  console.log(`gate ok (${tsFileCount} ts files, ${allFiles.length} repo files checked)`);
  return 0;
}

process.exit(runGate());
