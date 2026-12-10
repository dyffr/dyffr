import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { getJsonProp, parseJsonObject } from "./scaffolds";
import type { GateIssue } from "./types";

const CASE_ID_RE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*-\d{3}$/;
const CASE_TAG_RE = /\[([A-Z0-9]+(?:-[A-Z0-9]+)*-\d{3})\]/g;
const PLAN_REL = "docs/test-plan.json";
const REQUIRED_CASE_STRINGS: readonly string[] = ["area", "title", "target"];
const VALID_CASE_TYPES: ReadonlySet<string> = new Set(["static", "unit", "property", "integration", "concurrency", "e2e"]);

type TestCalleeKind = "active" | "skipped" | "only";

interface SourceLoc {
  readonly line: number;
  readonly col: number;
}

function isTestFnName(name: string): boolean {
  return name === "test" || name === "it" || name === "describe";
}

function isSkippedTestFnName(name: string): boolean {
  return name === "xtest" || name === "xit" || name === "xdescribe";
}

function isEachLikeTestCallee(expr: ts.CallExpression): boolean {
  const inner = expr.expression;
  if (!ts.isPropertyAccessExpression(inner) || !ts.isIdentifier(inner.expression)) return false;
  if (!isTestFnName(inner.expression.text)) return false;
  const mod = inner.name.text;
  return mod === "each" || mod === "skipIf" || mod === "if";
}

function classifyTestCallee(expr: ts.LeftHandSideExpression): TestCalleeKind | null {
  if (ts.isIdentifier(expr)) {
    if (isTestFnName(expr.text)) return "active";
    return isSkippedTestFnName(expr.text) ? "skipped" : null;
  }
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && isTestFnName(expr.expression.text)) {
    if (expr.name.text === "skip" || expr.name.text === "todo") return "skipped";
    if (expr.name.text === "only") return "only";
    return "active";
  }
  if (ts.isCallExpression(expr) && isEachLikeTestCallee(expr)) return "active";
  return null;
}

function issueNodeLoc(node: ts.Node): SourceLoc {
  const sf = node.getSourceFile();
  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return { line: pos.line + 1, col: pos.character + 1 };
}

function extractTitleText(arg: ts.Expression): string | null {
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  if (ts.isCallExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === "planCase") {
    const first = arg.arguments[0];
    if (first !== undefined && ts.isStringLiteral(first)) return `[${first.text}]`;
  }
  return null;
}

function recordActiveCaseTag(id: string, rel: string, filesById: Map<string, Set<string>>): void {
  let files = filesById.get(id);
  if (files === undefined) {
    files = new Set<string>();
    filesById.set(id, files);
  }
  files.add(rel);
}

function pushTestFileIssue(issues: GateIssue[], rel: string, loc: SourceLoc, rule: string, message: string): void {
  issues.push({ file: rel, line: loc.line, col: loc.col, rule, message });
}

function collectTitleCaseTags(
  title: string,
  rel: string,
  kind: TestCalleeKind,
  loc: SourceLoc,
  filesById: Map<string, Set<string>>,
  issues: GateIssue[],
): number {
  let count = 0;
  for (const match of title.matchAll(CASE_TAG_RE)) {
    const id = match[1];
    if (id === undefined) continue;
    if (kind === "skipped") {
      pushTestFileIssue(issues, rel, loc, "test-plan-skipped-case", `registered case [${id}] is skipped/todo`);
      continue;
    }
    recordActiveCaseTag(id, rel, filesById);
    count += 1;
  }
  return count;
}

function scanTestFileTags(filePath: string, rel: string, filesById: Map<string, Set<string>>, issues: GateIssue[]): number {
  const sf = ts.createSourceFile(filePath, readFileSync(filePath, "utf8"), ts.ScriptTarget.Latest, true);
  let activeCount = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const kind = classifyTestCallee(node.expression);
      const titleArg = node.arguments[0];
      const loc = issueNodeLoc(node);
      if (kind === "only") {
        pushTestFileIssue(issues, rel, loc, "no-focused-test", "focused .only test forbidden in CI");
      }
      if (kind !== null && titleArg !== undefined) {
        const title = extractTitleText(titleArg);
        if (title !== null) activeCount += collectTitleCaseTags(title, rel, kind, loc, filesById, issues);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return activeCount;
}

function scanAllTestFiles(rootDir: string, allFiles: readonly string[], issues: GateIssue[]): Map<string, Set<string>> {
  const filesById = new Map<string, Set<string>>();
  for (const filePath of allFiles) {
    if (!filePath.endsWith(".test.ts") && !filePath.endsWith(".spec.ts")) continue;
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    const activeCount = scanTestFileTags(filePath, rel, filesById, issues);
    if (activeCount === 0) {
      pushTestFileIssue(issues, rel, { line: 1, col: 1 }, "test-plan-unplanned-file", "test file lacks any [CASE-ID] registry tag");
    }
  }
  return filesById;
}

function isNonEmptyStringProp(prop: ts.Expression | null): prop is ts.StringLiteral {
  return prop !== null && ts.isStringLiteral(prop) && prop.text.trim().length > 0;
}

function isNonEmptyArrayProp(prop: ts.Expression | null): prop is ts.ArrayLiteralExpression {
  return prop !== null && ts.isArrayLiteralExpression(prop) && prop.elements.length > 0;
}

function pushPlanIssue(issues: GateIssue[], rule: string, message: string): void {
  issues.push({ file: PLAN_REL, line: 1, col: 1, rule, message });
}

function validateCaseTestFile(
  caseEl: ts.ObjectLiteralExpression,
  id: string,
  filesById: ReadonlyMap<string, ReadonlySet<string>>,
  allRelSet: ReadonlySet<string>,
  issues: GateIssue[],
): void {
  const testFileProp = getJsonProp(caseEl, "test_file");
  if (testFileProp === null) return;
  if (!ts.isStringLiteral(testFileProp) || (!testFileProp.text.endsWith(".test.ts") && !testFileProp.text.endsWith(".spec.ts"))) {
    pushPlanIssue(issues, "test-plan-schema", `case ${id} invalid test_file`);
    return;
  }
  if (!allRelSet.has(testFileProp.text)) {
    pushPlanIssue(issues, "test-plan-missing-test-file", `case ${id} missing test_file ${testFileProp.text}`);
    return;
  }
  const owners = filesById.get(id);
  if (owners === undefined || !owners.has(testFileProp.text)) {
    pushPlanIssue(issues, "test-plan-wrong-test-file", `${testFileProp.text} does not implement [${id}]`);
  }
}

function validatePlanCase(
  caseEl: ts.ObjectLiteralExpression,
  seenIds: Set<string>,
  filesById: ReadonlyMap<string, ReadonlySet<string>>,
  allRelSet: ReadonlySet<string>,
  issues: GateIssue[],
): void {
  const idProp = getJsonProp(caseEl, "id");
  if (idProp === null || !ts.isStringLiteral(idProp) || !CASE_ID_RE.test(idProp.text)) {
    pushPlanIssue(issues, "test-plan-schema", "case missing valid id");
    return;
  }
  const id = idProp.text;
  if (seenIds.has(id)) {
    pushPlanIssue(issues, "test-plan-duplicate-id", `duplicate case ${id}`);
  }
  seenIds.add(id);
  const typeProp = getJsonProp(caseEl, "type");
  if (typeProp === null || !ts.isStringLiteral(typeProp) || !VALID_CASE_TYPES.has(typeProp.text)) {
    pushPlanIssue(issues, "test-plan-schema", `case ${id} invalid type`);
  }
  for (const key of REQUIRED_CASE_STRINGS) {
    if (!isNonEmptyStringProp(getJsonProp(caseEl, key))) {
      pushPlanIssue(issues, "test-plan-schema", `case ${id} missing ${key}`);
    }
  }
  if (!isNonEmptyArrayProp(getJsonProp(caseEl, "expected"))) {
    pushPlanIssue(issues, "test-plan-schema", `case ${id} expected must be non-empty`);
  }
  validateCaseTestFile(caseEl, id, filesById, allRelSet, issues);
}

function checkSuiteId(suiteEl: ts.ObjectLiteralExpression, seenSuites: Set<string>, issues: GateIssue[]): void {
  const sidProp = getJsonProp(suiteEl, "suite_id");
  if (!isNonEmptyStringProp(sidProp)) {
    pushPlanIssue(issues, "test-plan-schema", "suite missing suite_id");
    return;
  }
  if (seenSuites.has(sidProp.text)) {
    pushPlanIssue(issues, "test-plan-duplicate-suite", `duplicate suite ${sidProp.text}`);
    return;
  }
  seenSuites.add(sidProp.text);
}

function validatePlanSuites(
  obj: ts.ObjectLiteralExpression,
  filesById: ReadonlyMap<string, ReadonlySet<string>>,
  allRelSet: ReadonlySet<string>,
  issues: GateIssue[],
): ReadonlySet<string> {
  const seenIds = new Set<string>();
  const seenSuites = new Set<string>();
  const suitesProp = getJsonProp(obj, "suites");
  if (!isNonEmptyArrayProp(suitesProp)) {
    pushPlanIssue(issues, "test-plan-invalid", "suites must be a non-empty array");
    return seenIds;
  }
  const totalSuitesProp = getJsonProp(obj, "total_suites");
  if (totalSuitesProp === null || !ts.isNumericLiteral(totalSuitesProp) || Number(totalSuitesProp.text) !== suitesProp.elements.length) {
    pushPlanIssue(issues, "test-plan-count", "total_suites mismatches suites length");
  }
  let countedCases = 0;
  for (const suiteEl of suitesProp.elements) {
    if (!ts.isObjectLiteralExpression(suiteEl)) continue;
    checkSuiteId(suiteEl, seenSuites, issues);
    const casesProp = getJsonProp(suiteEl, "cases");
    if (!isNonEmptyArrayProp(casesProp)) {
      pushPlanIssue(issues, "test-plan-schema", "suite missing non-empty cases");
      continue;
    }
    countedCases += casesProp.elements.length;
    for (const caseEl of casesProp.elements) {
      if (ts.isObjectLiteralExpression(caseEl)) validatePlanCase(caseEl, seenIds, filesById, allRelSet, issues);
    }
  }
  const totalCasesProp = getJsonProp(obj, "total_cases");
  if (totalCasesProp === null || !ts.isNumericLiteral(totalCasesProp) || Number(totalCasesProp.text) !== countedCases) {
    pushPlanIssue(issues, "test-plan-count", "total_cases mismatches actual case count");
  }
  return seenIds;
}

function checkPlanProtocolVersion(obj: ts.ObjectLiteralExpression, issues: GateIssue[]): void {
  const verProp = getJsonProp(obj, "protocol_version");
  if (verProp === null || !ts.isNumericLiteral(verProp) || Number(verProp.text) !== 1) {
    pushPlanIssue(issues, "test-plan-schema", "protocol_version must be 1");
  }
}

export function checkTestPlanCoherence(rootDir: string, allFiles: readonly string[], issues: GateIssue[]): void {
  const obj = parseJsonObject(join(rootDir, PLAN_REL));
  if (obj === null) {
    pushPlanIssue(issues, "test-plan-invalid", "missing or invalid docs/test-plan.json");
    return;
  }
  checkPlanProtocolVersion(obj, issues);
  const allRelSet = new Set<string>(allFiles.map((filePath) => relative(rootDir, filePath).replaceAll("\\", "/")));
  const filesById = scanAllTestFiles(rootDir, allFiles, issues);
  const registeredIds = validatePlanSuites(obj, filesById, allRelSet, issues);
  for (const [refId, files] of filesById) {
    if (registeredIds.has(refId)) continue;
    for (const file of files) {
      issues.push({ file, line: 1, col: 1, rule: "test-plan-unknown-id", message: `unregistered plan case tag [${refId}]` });
    }
  }
  for (const id of registeredIds) {
    if (!filesById.has(id)) pushPlanIssue(issues, "test-plan-missing-case", `missing test in codebase for [${id}]`);
  }
}
