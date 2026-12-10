import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { checkBoundariesInSourceFile } from "./gate/boundaries";
import { checkExtraTsComments, checkNonTsComments, checkSourceFileComments, fixRepoComments } from "./gate/comments";
import { checkLayerContracts } from "./gate/layer-contracts";
import { checkLayerArchitecture, collectProductSrcFiles } from "./gate/layers";
import { checkPureAndPolymorphism, reportMultiFileUnionSwitches } from "./gate/pure-checks";
import { checkQualityInSourceFile } from "./gate/quality-checks";
import { checkCycles, collectScaffoldsAndCheckPkgJson, getJsonProp, parseJsonObject } from "./gate/scaffolds";
import { checkTestsInSourceFile } from "./gate/test-checks";
import { checkTypesAndPromises } from "./gate/type-checks";
import type { GateIssue } from "./gate/types";
import { loadBaseTsConfig } from "./shared";

const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);

function collectFiles(rootDir: string, currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
      if (rel === "docs" || rel.startsWith("docs/") || rel === "core/target" || rel.startsWith("core/target/")) continue;
      collectFiles(rootDir, fullPath, out);
      continue;
    }
    if (entry.isFile()) out.push(fullPath);
  }
}

function checkBunRuntime(issues: GateIssue[]): void {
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
}

function checkKnipIgnoreOnlyScaffolds(rootDir: string, scaffoldDirs: ReadonlySet<string>, issues: GateIssue[]): void {
  const obj = parseJsonObject(join(rootDir, "knip.json"));
  const ignoreProp = obj !== null ? getJsonProp(obj, "ignore") : null;
  if (ignoreProp === null || !ts.isArrayLiteralExpression(ignoreProp)) return;
  for (const el of ignoreProp.elements) {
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
  typeCache: Map<ts.Type, "any" | "unknown" | "clean">;
  edges: Map<string, Set<string>>;
  valueEdges: Map<string, Set<string>>;
  unionSwitches: Map<string, Set<string>>;
}

function checkSourceFile(ctx: GateContext, rel: string, sf: ts.SourceFile, issues: GateIssue[]): void {
  checkSourceFileComments(sf, rel, issues);
  checkLayerContracts(sf, ctx.rootDir, rel, ctx.checker, issues);
  checkTypesAndPromises(sf, rel, ctx.checker, ctx.typeCache, issues);
  checkBoundariesInSourceFile(sf, ctx.rootDir, rel, ctx.checker, ctx.edges, ctx.valueEdges, issues);
  checkQualityInSourceFile(sf, rel, ctx.scaffoldDirs, issues);
  checkPureAndPolymorphism(sf, ctx.rootDir, rel, ctx.checker, ctx.unionSwitches, issues);
  checkTestsInSourceFile(sf, rel, issues);
}

function runProgramChecks(rootDir: string, allFiles: readonly string[], scaffoldDirs: ReadonlySet<string>, issues: GateIssue[]): number {
  const parsed = loadBaseTsConfig(rootDir);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const ctx: GateContext = {
    rootDir,
    scaffoldDirs,
    checker: program.getTypeChecker(),
    typeCache: new Map<ts.Type, "any" | "unknown" | "clean">(),
    edges: new Map<string, Set<string>>(),
    valueEdges: new Map<string, Set<string>>(),
    unionSwitches: new Map<string, Set<string>>(),
  };
  const checkedRelPaths = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (isVendoredSourceFile(sf)) continue;
    const rel = relative(rootDir, sf.fileName).replaceAll("\\", "/");
    checkedRelPaths.add(rel);
    checkSourceFile(ctx, rel, sf, issues);
  }
  checkExtraTsComments(rootDir, allFiles, checkedRelPaths, issues);
  checkCycles(ctx.edges, issues);
  checkLayerArchitecture(collectProductSrcFiles(rootDir, allFiles), ctx.edges, ctx.valueEdges, issues);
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

function checkPackageTestsExist(rootDir: string, allFiles: readonly string[], issues: GateIssue[]): void {
  const pkgsWithJson = new Set<string>();
  const pkgsWithTests = new Set<string>();
  for (const filePath of allFiles) {
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    const [group, pkg] = rel.split("/");
    if (group !== "packages" || pkg === undefined) continue;
    if (rel === `packages/${pkg}/package.json`) pkgsWithJson.add(pkg);
    else if (rel.endsWith(".test.ts") || rel.endsWith(".spec.ts")) pkgsWithTests.add(pkg);
  }
  for (const pkg of pkgsWithJson) {
    if (!pkgsWithTests.has(pkg))
      issues.push({
        file: `packages/${pkg}/package.json`,
        line: 1,
        col: 1,
        rule: "no-untested-package",
        message: `${pkg} lacks *.test.ts`,
      });
  }
}

function collectReferencedPlanCaseIds(rootDir: string, allFiles: readonly string[]): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const tagPattern = /\[([A-Z]+(?:-[A-Z]+)*-\d{3})\]/g;
  for (const filePath of allFiles) {
    if (!filePath.endsWith(".test.ts") && !filePath.endsWith(".spec.ts")) continue;
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    const text = readFileSync(filePath, "utf8");
    for (const match of text.matchAll(tagPattern)) {
      const id = match[1];
      if (id !== undefined && !found.has(id)) found.set(id, rel);
    }
  }
  return found;
}

function checkTestPlanCoherence(
  rootDir: string,
  allFiles: readonly string[],
  strictMode: boolean,
  issues: GateIssue[],
): void {
  const planRel = "docs/test-plan.json";
  const obj = parseJsonObject(join(rootDir, planRel));
  if (obj === null) {
    issues.push({ file: planRel, line: 1, col: 1, rule: "test-plan-invalid", message: "missing or invalid docs/test-plan.json" });
    return;
  }
  const suitesProp = getJsonProp(obj, "suites");
  if (suitesProp === null || !ts.isArrayLiteralExpression(suitesProp)) {
    issues.push({ file: planRel, line: 1, col: 1, rule: "test-plan-invalid", message: "suites must be an array" });
    return;
  }
  const totalSuitesProp = getJsonProp(obj, "total_suites");
  if (totalSuitesProp !== null && ts.isNumericLiteral(totalSuitesProp) && Number(totalSuitesProp.text) !== suitesProp.elements.length) {
    issues.push({ file: planRel, line: 1, col: 1, rule: "test-plan-count", message: "total_suites mismatches suites length" });
  }
  const seenIds = new Set<string>();
  let countedCases = 0;
  for (const suiteEl of suitesProp.elements) {
    if (!ts.isObjectLiteralExpression(suiteEl)) continue;
    const casesProp = getJsonProp(suiteEl, "cases");
    if (casesProp === null || !ts.isArrayLiteralExpression(casesProp)) continue;
    countedCases += casesProp.elements.length;
    for (const caseEl of casesProp.elements) {
      if (!ts.isObjectLiteralExpression(caseEl)) continue;
      const idProp = getJsonProp(caseEl, "id");
      if (idProp === null || !ts.isStringLiteral(idProp)) continue;
      if (seenIds.has(idProp.text)) {
        issues.push({ file: planRel, line: 1, col: 1, rule: "test-plan-duplicate-id", message: `duplicate case id ${idProp.text}` });
      }
      seenIds.add(idProp.text);
    }
  }
  const totalCasesProp = getJsonProp(obj, "total_cases");
  if (totalCasesProp !== null && ts.isNumericLiteral(totalCasesProp) && Number(totalCasesProp.text) !== countedCases) {
    issues.push({ file: planRel, line: 1, col: 1, rule: "test-plan-count", message: "total_cases mismatches actual case count" });
  }
  const referenced = collectReferencedPlanCaseIds(rootDir, allFiles);
  for (const [refId, file] of referenced) {
    if (!seenIds.has(refId)) {
      issues.push({ file, line: 1, col: 1, rule: "test-plan-unknown-id", message: `unknown plan case tag [${refId}]` });
    }
  }
  if (strictMode) {
    for (const id of seenIds) {
      if (!referenced.has(id)) {
        issues.push({ file: planRel, line: 1, col: 1, rule: "test-plan-uncovered-id", message: `plan case ${id} lacks [${id}] test` });
      }
    }
  }
}

function runGate(): number {
  const rootDir = process.cwd();
  const fixComments = process.argv.includes("--fix-comments");
  const strictMode = process.argv.includes("--strict");
  const allFiles: string[] = [];
  collectFiles(rootDir, rootDir, allFiles);
  const issues: GateIssue[] = [];
  checkBunRuntime(issues);
  if (fixComments) return runFixCommentsMode(rootDir, allFiles, issues);
  checkNonTsComments(rootDir, allFiles, issues);
  const scaffoldDirs = collectScaffoldsAndCheckPkgJson(rootDir, allFiles, strictMode, issues);
  checkPackageTestsExist(rootDir, allFiles, issues);
  checkTestPlanCoherence(rootDir, allFiles, strictMode, issues);
  checkKnipIgnoreOnlyScaffolds(rootDir, scaffoldDirs, issues);
  const tsFileCount = runProgramChecks(rootDir, allFiles, scaffoldDirs, issues);
  if (issues.length > 0) {
    reportIssues(issues);
    console.error(`gate failed with ${issues.length} violation(s)`);
    return 1;
  }
  console.log(`gate ok (${tsFileCount} ts files, ${allFiles.length} repo files checked)`);
  return 0;
}

process.exit(runGate());
