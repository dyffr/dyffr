import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import ts from "typescript";

interface GateIssue {
  file: string;
  line: number;
  col: number;
  rule: string;
  message: string;
}

interface CommentSpan {
  pos: number;
  end: number;
}

interface HashCommentHit {
  line: number;
  col: number;
  commentStart: number;
}

interface PackageContext {
  key: string;
  root: string;
  isPure: boolean;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);
const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const HASH_EXTS = new Set([".yml", ".yaml", ".toml"]);
const PURE_PACKAGE_DIRS = new Set(["codec", "viewsig", "merkle"]);

const FORBIDDEN_PURE_GLOBALS = new Set([
  "Bun",
  "Buffer",
  "XMLHttpRequest",
  "WebSocket",
  "clearImmediate",
  "clearInterval",
  "clearTimeout",
  "fetch",
  "process",
  "require",
  "setImmediate",
  "setInterval",
  "setTimeout",
]);

const FORBIDDEN_NODE_BARE = new Set([
  "buffer",
  "child_process",
  "crypto",
  "dgram",
  "events",
  "fs",
  "fs/promises",
  "http",
  "https",
  "net",
  "os",
  "path",
  "stream",
  "timers",
  "timers/promises",
  "url",
  "util",
  "worker_threads",
]);

const ALLOWED_WORKSPACE_DEPS: Record<string, readonly string[]> = {
  "@dyffr/codec": [],
  "@dyffr/viewsig": ["@dyffr/codec"],
  "@dyffr/merkle": ["@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/store": ["@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/store-redis": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/store-s3": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/wal": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/gate": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/cli": ["@dyffr/viewsig"],
  "@dyffr/mcp": ["@dyffr/viewsig"],
  "@dyffr/sdk": [
    "@dyffr/codec",
    "@dyffr/viewsig",
    "@dyffr/merkle",
    "@dyffr/store",
    "@dyffr/wal",
    "@dyffr/gate",
  ],
  "examples/shop": ["@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp", "@dyffr/codec", "@dyffr/viewsig"],
  "examples/stateful-sqlite": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/cli", "@dyffr/mcp"],
};

function collectFiles(rootDir: string, currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
      if (rel === "docs" || rel.startsWith("docs/")) {
        continue;
      }
      collectFiles(rootDir, fullPath, out);
      continue;
    }
    if (entry.isFile()) {
      out.push(fullPath);
    }
  }
}

function lineColAt(content: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lastNl = -1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i++) {
    if (content.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, col: limit - lastNl };
}

function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
  if (ts.isJSDoc(node)) {
    return;
  }
  const children = node.getChildren(sf);
  if (children.length === 0) {
    if (node.kind !== ts.SyntaxKind.SyntaxList) {
      out.push(node);
    }
    return;
  }
  for (const child of children) {
    collectLeafTokens(child, sf, out);
  }
}

function findTsComments(filePath: string, content: string): CommentSpan[] {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true);
  const tokens: ts.Node[] = [];
  collectLeafTokens(sf, sf, tokens);
  const byPos = new Map<number, CommentSpan>();
  const addRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
    if (ranges === undefined) {
      return;
    }
    for (const range of ranges) {
      if (!byPos.has(range.pos)) {
        byPos.set(range.pos, { pos: range.pos, end: range.end });
      }
    }
  };
  for (const token of tokens) {
    addRanges(ts.getLeadingCommentRanges(content, token.pos));
    addRanges(ts.getTrailingCommentRanges(content, token.end));
  }
  return [...byPos.values()].sort((a, b) => a.pos - b.pos);
}

function isIdentChar(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  return /^[A-Za-z0-9_$]$/.test(ch);
}

function needsSpaceBetween(prevChar: string | undefined, nextChar: string | undefined): boolean {
  if (isIdentChar(prevChar) && isIdentChar(nextChar)) {
    return true;
  }
  if (prevChar === "+" && nextChar === "+") {
    return true;
  }
  if (prevChar === "-" && nextChar === "-") {
    return true;
  }
  if (prevChar === "/" && (nextChar === "/" || nextChar === "*")) {
    return true;
  }
  if (prevChar === "*" && nextChar === "/") {
    return true;
  }
  return false;
}

function stripTsComments(content: string, spans: readonly CommentSpan[]): string {
  if (spans.length === 0) {
    return content;
  }
  const chunks: string[] = [];
  const touchedLines = new Set<number>();
  let cursor = 0;
  let currentLine = 0;

  for (const span of spans) {
    if (span.pos < cursor) {
      continue;
    }
    const kept = content.slice(cursor, span.pos);
    chunks.push(kept);
    for (let i = 0; i < kept.length; i++) {
      if (kept.charCodeAt(i) === 10) {
        currentLine++;
      }
    }
    touchedLines.add(currentLine);
    const prevChar = span.pos > 0 ? content[span.pos - 1] : undefined;
    const nextChar = span.end < content.length ? content[span.end] : undefined;
    const isSingleLine = !content.slice(span.pos, span.end).includes("\n");
    if (isSingleLine && needsSpaceBetween(prevChar, nextChar)) {
      chunks.push(" ");
    }
    cursor = span.end;
  }

  chunks.push(content.slice(cursor));
  const joined = chunks.join("");
  const lines = joined.split("\n");
  const outLines: string[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    if (!touchedLines.has(idx)) {
      outLines.push(line);
      continue;
    }
    const hasCr = line.endsWith("\r");
    const rawBody = hasCr ? line.slice(0, -1) : line;
    const trimmed = rawBody.replace(/[ \t]+$/, "");
    if (trimmed === "") {
      continue;
    }
    outLines.push(hasCr ? `${trimmed}\r` : trimmed);
  }

  return outLines.join("\n");
}

function isShellOrHookFile(relPath: string, ext: string): boolean {
  return ext === ".sh" || relPath.startsWith(".githooks/");
}

function filterNonShebangHashHits(
  hits: readonly HashCommentHit[],
  content: string,
): HashCommentHit[] {
  const firstLine = content.split("\n")[0] ?? "";
  const hasShebang = firstLine.startsWith("#!");
  return hits.filter((hit) => !(hasShebang && hit.line === 1 && hit.commentStart === 0));
}

function findHashCommentInLine(
  line: string,
  state: { inTripleSingle: boolean; inTripleDouble: boolean },
): number | null {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === undefined) {
      continue;
    }
    if (state.inTripleDouble) {
      if (line.startsWith('"""', i) && !escaped) {
        state.inTripleDouble = false;
        i += 2;
      }
      escaped = ch === "\\" && !escaped;
      continue;
    }
    if (state.inTripleSingle) {
      if (line.startsWith("'''", i)) {
        state.inTripleSingle = false;
        i += 2;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === '"' && !escaped) {
        inDouble = false;
      }
      escaped = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (line.startsWith('"""', i)) {
      state.inTripleDouble = true;
      i += 2;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state.inTripleSingle = true;
      i += 2;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "#") {
      const prev = i > 0 ? line[i - 1] : undefined;
      if (i === 0 || prev === " " || prev === "\t") {
        return i;
      }
    }
  }
  return null;
}

function findHashComments(content: string): HashCommentHit[] {
  const lines = content.split("\n");
  const hits: HashCommentHit[] = [];
  const state = { inTripleSingle: false, inTripleDouble: false };
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    const cleanLine = line.endsWith("\r") ? line.slice(0, -1) : line;
    const colIdx = findHashCommentInLine(cleanLine, state);
    if (colIdx !== null) {
      hits.push({ line: idx + 1, col: colIdx + 1, commentStart: colIdx });
    }
  }
  return hits;
}

function stripHashComments(content: string, preserveShebang = false): string {
  const lines = content.split("\n");
  const state = { inTripleSingle: false, inTripleDouble: false };
  const outLines: string[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    if (preserveShebang && idx === 0 && line.startsWith("#!")) {
      outLines.push(line);
      continue;
    }
    const hasCr = line.endsWith("\r");
    const body = hasCr ? line.slice(0, -1) : line;
    const colIdx = findHashCommentInLine(body, state);
    if (colIdx === null) {
      outLines.push(line);
      continue;
    }
    const before = body.slice(0, colIdx).replace(/[ \t]+$/, "");
    if (before === "") {
      continue;
    }
    outLines.push(hasCr ? `${before}\r` : before);
  }
  return outLines.join("\n");
}

function checkAndCleanComments(
  rootDir: string,
  files: readonly string[],
  fixMode: boolean,
): { issues: GateIssue[]; cleanedFiles: number } {
  const issues: GateIssue[] = [];
  let cleanedFiles = 0;

  for (const filePath of files) {
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    const ext = extname(filePath);
    const content = readFileSync(filePath, "utf8");

    if (TS_EXTS.has(ext)) {
      const spans = findTsComments(filePath, content);
      if (spans.length === 0) {
        continue;
      }
      if (fixMode) {
        const stripped = stripTsComments(content, spans);
        if (stripped !== content) {
          writeFileSync(filePath, stripped, "utf8");
          cleanedFiles++;
        }
        const remaining = findTsComments(filePath, stripped);
        for (const rem of remaining) {
          const pos = lineColAt(stripped, rem.pos);
          issues.push({
            file: rel,
            line: pos.line,
            col: pos.col,
            rule: "no-comments",
            message: "comment survived cleanup",
          });
        }
      } else {
        for (const span of spans) {
          const pos = lineColAt(content, span.pos);
          issues.push({
            file: rel,
            line: pos.line,
            col: pos.col,
            rule: "no-comments",
            message: "comments are forbidden in codebase",
          });
        }
      }
      continue;
    }

    if (ext === ".json") {
      try {
        JSON.parse(content);
      } catch {
        issues.push({
          file: rel,
          line: 1,
          col: 1,
          rule: "no-comments",
          message: "invalid JSON or comment present in .json file",
        });
      }
      continue;
    }

    if (HASH_EXTS.has(ext) || isShellOrHookFile(rel, ext)) {
      const rawHits = findHashComments(content);
      const hits = isShellOrHookFile(rel, ext)
        ? filterNonShebangHashHits(rawHits, content)
        : rawHits;
      if (hits.length === 0) {
        continue;
      }
      if (fixMode) {
        const stripped = stripHashComments(content, isShellOrHookFile(rel, ext));
        if (stripped !== content) {
          writeFileSync(filePath, stripped, "utf8");
          cleanedFiles++;
        }
        const remHits = findHashComments(stripped);
        const remFiltered = isShellOrHookFile(rel, ext)
          ? filterNonShebangHashHits(remHits, stripped)
          : remHits;
        for (const rem of remFiltered) {
          issues.push({
            file: rel,
            line: rem.line,
            col: rem.col,
            rule: "no-comments",
            message: "comment survived cleanup",
          });
        }
      } else {
        for (const hit of hits) {
          issues.push({
            file: rel,
            line: hit.line,
            col: hit.col,
            rule: "no-comments",
            message: "comments are forbidden in codebase",
          });
        }
      }
    }
  }

  return { issues, cleanedFiles };
}

function isObjectType(type: ts.Type): type is ts.ObjectType {
  return (type.flags & ts.TypeFlags.Object) !== 0;
}

function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return isObjectType(type) && (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
}

function isUserDeclaredType(type: ts.Type): boolean {
  const symbol = type.getSymbol() ?? type.aliasSymbol;
  if (symbol === undefined) {
    return true;
  }
  const decls = symbol.getDeclarations();
  if (decls === undefined || decls.length === 0) {
    return true;
  }
  return decls.some((decl) => {
    const fileName = decl.getSourceFile().fileName;
    return !fileName.includes("/node_modules/") && !fileName.includes("\\node_modules\\");
  });
}

function containsAnyOrUnknown(
  type: ts.Type,
  checker: ts.TypeChecker,
  anchor: ts.Node,
  seen: Set<ts.Type>,
): "any" | "unknown" | null {
  if (seen.has(type)) {
    return null;
  }
  seen.add(type);

  if ((type.flags & ts.TypeFlags.Any) !== 0) {
    return "any";
  }
  if ((type.flags & ts.TypeFlags.Unknown) !== 0) {
    return "unknown";
  }
  if (type.isUnionOrIntersection()) {
    for (const member of type.types) {
      const hit = containsAnyOrUnknown(member, checker, anchor, seen);
      if (hit !== null) {
        return hit;
      }
    }
  }
  if (type.aliasTypeArguments !== undefined) {
    for (const arg of type.aliasTypeArguments) {
      const hit = containsAnyOrUnknown(arg, checker, anchor, seen);
      if (hit !== null) {
        return hit;
      }
    }
  }
  if (isTypeReference(type)) {
    for (const arg of checker.getTypeArguments(type)) {
      const hit = containsAnyOrUnknown(arg, checker, anchor, seen);
      if (hit !== null) {
        return hit;
      }
    }
  }
  if (isObjectType(type) && isUserDeclaredType(type)) {
    for (const prop of checker.getPropertiesOfType(type)) {
      const propType = checker.getTypeOfSymbolAtLocation(prop, anchor);
      const hit = containsAnyOrUnknown(propType, checker, anchor, seen);
      if (hit !== null) {
        return hit;
      }
    }
    for (const indexInfo of checker.getIndexInfosOfType(type)) {
      const hit = containsAnyOrUnknown(indexInfo.type, checker, anchor, seen);
      if (hit !== null) {
        return hit;
      }
    }
    for (const sig of checker.getSignaturesOfType(type, ts.SignatureKind.Call)) {
      const retHit = containsAnyOrUnknown(
        checker.getReturnTypeOfSignature(sig),
        checker,
        anchor,
        seen,
      );
      if (retHit !== null) {
        return retHit;
      }
      for (const param of sig.getParameters()) {
        const paramType = checker.getTypeOfSymbolAtLocation(param, anchor);
        const paramHit = containsAnyOrUnknown(paramType, checker, anchor, seen);
        if (paramHit !== null) {
          return paramHit;
        }
      }
    }
  }
  return null;
}

function addNodeIssue(
  sf: ts.SourceFile,
  rootDir: string,
  node: ts.Node,
  rule: string,
  message: string,
  issues: GateIssue[],
): void {
  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  issues.push({
    file: relative(rootDir, sf.fileName).replaceAll("\\", "/"),
    line: pos.line + 1,
    col: pos.character + 1,
    rule,
    message,
  });
}

function checkTypeNode(
  sf: ts.SourceFile,
  rootDir: string,
  checker: ts.TypeChecker,
  node: ts.Node,
  context: string,
  issues: GateIssue[],
): void {
  const resolved = checker.getTypeAtLocation(node);
  const found = containsAnyOrUnknown(resolved, checker, node, new Set());
  if (found !== null) {
    addNodeIssue(
      sf,
      rootDir,
      node,
      "no-any-or-unknown",
      `forbidden '${found}' type in ${context}`,
      issues,
    );
  }
}

function checkTypesInSourceFile(
  sf: ts.SourceFile,
  rootDir: string,
  checker: ts.TypeChecker,
  issues: GateIssue[],
): void {
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      addNodeIssue(sf, rootDir, node, "no-any-or-unknown", "explicit 'any' is forbidden", issues);
      return;
    }
    if (node.kind === ts.SyntaxKind.UnknownKeyword) {
      addNodeIssue(
        sf,
        rootDir,
        node,
        "no-any-or-unknown",
        "explicit 'unknown' is forbidden",
        issues,
      );
      return;
    }

    if (ts.isVariableDeclaration(node) && !ts.isCatchClause(node.parent)) {
      checkTypeNode(sf, rootDir, checker, node, "variable declaration", issues);
    } else if (ts.isParameter(node)) {
      checkTypeNode(sf, rootDir, checker, node, "parameter", issues);
    } else if (
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node) ||
      ts.isIndexSignatureDeclaration(node)
    ) {
      checkTypeNode(sf, rootDir, checker, node, "property/index signature", issues);
    } else if (ts.isTypeAliasDeclaration(node)) {
      checkTypeNode(sf, rootDir, checker, node, "type alias", issues);
    } else if (
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      checkTypeNode(sf, rootDir, checker, node, "type assertion target", issues);
      checkTypeNode(sf, rootDir, checker, node.expression, "type assertion source", issues);
    } else if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isCallSignatureDeclaration(node) ||
      ts.isConstructSignatureDeclaration(node) ||
      ts.isGetAccessorDeclaration(node)
    ) {
      const sig = checker.getSignatureFromDeclaration(node);
      if (sig !== undefined) {
        const retType = checker.getReturnTypeOfSignature(sig);
        const found = containsAnyOrUnknown(retType, checker, node, new Set());
        if (found !== null) {
          addNodeIssue(
            sf,
            rootDir,
            node,
            "no-any-or-unknown",
            `forbidden '${found}' return type`,
            issues,
          );
        }
      }
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      checkTypeNode(sf, rootDir, checker, node.expression, "call target", issues);
      if (node.arguments !== undefined) {
        for (const arg of node.arguments) {
          checkTypeNode(sf, rootDir, checker, arg, "call argument", issues);
        }
      }
      if (node.typeArguments !== undefined) {
        for (const typeArg of node.typeArguments) {
          checkTypeNode(sf, rootDir, checker, typeArg, "type argument", issues);
        }
      }
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      checkTypeNode(sf, rootDir, checker, node.expression, "property/element receiver", issues);
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
}

function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
  const parts = rel.split("/");
  const group = parts[0];
  const pkgDir = parts[1];
  if (group === undefined || pkgDir === undefined) {
    return null;
  }
  if (group === "packages") {
    return {
      key: `@dyffr/${pkgDir}`,
      root: resolve(rootDir, "packages", pkgDir),
      isPure: PURE_PACKAGE_DIRS.has(pkgDir),
    };
  }
  if (group === "examples") {
    return {
      key: `examples/${pkgDir}`,
      root: resolve(rootDir, "examples", pkgDir),
      isPure: false,
    };
  }
  return null;
}

function isTypeOnlyPosition(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node.parent;
  while (curr !== undefined) {
    if (ts.isTypeNode(curr)) {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

function isPropertyOrDeclName(ident: ts.Identifier): boolean {
  const parent = ident.parent;
  if (parent === undefined) {
    return false;
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === ident) {
    return true;
  }
  if (ts.isPropertyAssignment(parent) && parent.name === ident) {
    return true;
  }
  if (ts.isPropertySignature(parent) && parent.name === ident) {
    return true;
  }
  if (ts.isPropertyDeclaration(parent) && parent.name === ident) {
    return true;
  }
  if (ts.isMethodSignature(parent) && parent.name === ident) {
    return true;
  }
  if (ts.isMethodDeclaration(parent) && parent.name === ident) {
    return true;
  }
  if (ts.isBindingElement(parent) && parent.propertyName === ident) {
    return true;
  }
  if (ts.getNameOfDeclaration(parent as ts.Declaration) === ident) {
    return true;
  }
  return false;
}

function isInSrcDir(pkgRoot: string, filePath: string): boolean {
  const rel = relative(pkgRoot, filePath).replaceAll("\\", "/");
  return rel === "src" || rel.startsWith("src/");
}

function readWorkspaceDepsFromPackageJson(pkgJsonPath: string): string[] {
  const raw = readFileSync(pkgJsonPath, "utf8");
  const sf = ts.parseJsonText(pkgJsonPath, raw);
  const stmt = sf.statements[0];
  if (stmt === undefined || !ts.isExpressionStatement(stmt)) {
    return [];
  }
  const rootExpr = stmt.expression;
  if (!ts.isObjectLiteralExpression(rootExpr)) {
    return [];
  }
  const deps: string[] = [];
  const sections = new Set(["dependencies", "peerDependencies", "optionalDependencies"]);
  for (const prop of rootExpr.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name)) {
      continue;
    }
    if (!sections.has(prop.name.text) || !ts.isObjectLiteralExpression(prop.initializer)) {
      continue;
    }
    for (const depProp of prop.initializer.properties) {
      if (ts.isPropertyAssignment(depProp) && ts.isStringLiteral(depProp.name)) {
        if (depProp.name.text.startsWith("@dyffr/")) {
          deps.push(depProp.name.text);
        }
      }
    }
  }
  return deps;
}

function validateImportSpecifier(
  sf: ts.SourceFile,
  rootDir: string,
  pkg: PackageContext,
  inSrc: boolean,
  specNode: ts.Node,
  specifier: string,
  issues: GateIssue[],
): void {
  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];

  if (specifier.startsWith(".")) {
    const resolvedTarget = resolve(dirname(sf.fileName), specifier);
    const relFromPkg = relative(pkg.root, resolvedTarget).replaceAll("\\", "/");
    if (relFromPkg.startsWith("..")) {
      addNodeIssue(
        sf,
        rootDir,
        specNode,
        "dag-boundary",
        `cross-package relative import '${specifier}' is forbidden`,
        issues,
      );
    }
    return;
  }

  if (specifier.startsWith("@dyffr/")) {
    if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
      addNodeIssue(
        sf,
        rootDir,
        specNode,
        "dag-boundary",
        `${pkg.key} must not depend on ${specifier}`,
        issues,
      );
    }
    return;
  }

  if (pkg.isPure && inSrc) {
    if (
      specifier.startsWith("node:") ||
      specifier === "bun" ||
      specifier.startsWith("bun:") ||
      FORBIDDEN_NODE_BARE.has(specifier)
    ) {
      addNodeIssue(
        sf,
        rootDir,
        specNode,
        "pure-core-zero-io",
        `forbidden I/O or runtime import '${specifier}' in ${pkg.key}`,
        issues,
      );
    }
  }
}

function checkBoundariesInSourceFile(
  sf: ts.SourceFile,
  rootDir: string,
  checker: ts.TypeChecker,
  issues: GateIssue[],
): void {
  const pkg = resolvePackageContext(rootDir, sf.fileName);
  if (pkg === null) {
    return;
  }
  const inSrc = isInSrcDir(pkg.root, sf.fileName);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      validateImportSpecifier(
        sf,
        rootDir,
        pkg,
        inSrc,
        node.moduleSpecifier,
        node.moduleSpecifier.text,
        issues,
      );
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      validateImportSpecifier(
        sf,
        rootDir,
        pkg,
        inSrc,
        node.moduleSpecifier,
        node.moduleSpecifier.text,
        issues,
      );
    } else if (ts.isCallExpression(node)) {
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynImport || isRequire) {
        const firstArg = node.arguments[0];
        if (firstArg !== undefined && ts.isStringLiteral(firstArg)) {
          validateImportSpecifier(sf, rootDir, pkg, inSrc, firstArg, firstArg.text, issues);
        } else if (pkg.isPure && inSrc) {
          addNodeIssue(
            sf,
            rootDir,
            node,
            "pure-core-zero-io",
            `non-literal dynamic import/require is forbidden in ${pkg.key}`,
            issues,
          );
        }
      }
    } else if (
      pkg.isPure &&
      inSrc &&
      ts.isIdentifier(node) &&
      FORBIDDEN_PURE_GLOBALS.has(node.text) &&
      !isTypeOnlyPosition(node) &&
      !isPropertyOrDeclName(node)
    ) {
      const sym = checker.getSymbolAtLocation(node);
      const decls = sym?.getDeclarations();
      const declaredInPkg =
        decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ??
        false;
      if (!declaredInPkg) {
        addNodeIssue(
          sf,
          rootDir,
          node,
          "pure-core-zero-io",
          `forbidden global '${node.text}' in pure package ${pkg.key}`,
          issues,
        );
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
}

function checkPackageJsonDag(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
  for (const filePath of files) {
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    if (!rel.endsWith("/package.json")) {
      continue;
    }
    const pkg = resolvePackageContext(rootDir, filePath);
    if (pkg === null) {
      continue;
    }
    const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
    if (allowed === undefined) {
      continue;
    }
    for (const dep of readWorkspaceDepsFromPackageJson(filePath)) {
      if (!allowed.includes(dep)) {
        issues.push({
          file: rel,
          line: 1,
          col: 1,
          rule: "dag-boundary",
          message: `${pkg.key} package.json must not declare workspace dependency ${dep}`,
        });
      }
    }
  }
}

function checkBunCanaryRuntime(issues: GateIssue[]): void {
  const bunVer = process.versions.bun;
  if (bunVer === undefined) {
    issues.push({
      file: "package.json",
      line: 1,
      col: 1,
      rule: "bun-canary-required",
      message: "must run under Bun canary (Rust runtime), not Node",
    });
    return;
  }

  const parts = bunVer.split(".");
  const major = Number(parts[0] ?? "0");
  const minor = Number(parts[1] ?? "0");
  if (major < 1 || (major === 1 && minor < 4)) {
    issues.push({
      file: "package.json",
      line: 1,
      col: 1,
      rule: "bun-canary-required",
      message: `Bun ${bunVer} is too old; requires Rust canary (>=1.4.0-canary)`,
    });
  }

  const proc = Bun.spawnSync([process.execPath, "--revision"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const rev = new TextDecoder().decode(proc.stdout).trim();
  if (proc.exitCode !== 0 || !rev.includes("-canary.")) {
    issues.push({
      file: "package.json",
      line: 1,
      col: 1,
      rule: "bun-canary-required",
      message: `regular Bun '${rev || bunVer}' forbidden; run 'bun upgrade --canary'`,
    });
  }
}

function runGate(): number {
  const rootDir = process.cwd();
  const fixComments = process.argv.includes("--fix-comments");
  const allFiles: string[] = [];
  collectFiles(rootDir, rootDir, allFiles);

  const commentResult = checkAndCleanComments(rootDir, allFiles, fixComments);
  const issues: GateIssue[] = [...commentResult.issues];
  checkBunCanaryRuntime(issues);

  if (fixComments) {
    console.log(`comments:clean removed comments from ${commentResult.cleanedFiles} file(s)`);
    if (issues.length > 0) {
      for (const issue of issues) {
        console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
      }
      return 1;
    }
    return 0;
  }

  const tsconfigPath = resolve(rootDir, "tsconfig.base.json");
  const configSf = ts.readJsonConfigFile(tsconfigPath, ts.sys.readFile);
  const parsed = ts.parseJsonSourceFileConfigFileContent(configSf, ts.sys, rootDir);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();

  for (const sf of program.getSourceFiles()) {
    if (sf.fileName.includes("/node_modules/") || sf.fileName.includes("\\node_modules\\")) {
      continue;
    }
    if (sf.fileName.includes("/dist/") || sf.fileName.includes("\\dist\\")) {
      continue;
    }
    checkTypesInSourceFile(sf, rootDir, checker, issues);
    checkBoundariesInSourceFile(sf, rootDir, checker, issues);
  }

  checkPackageJsonDag(rootDir, allFiles, issues);

  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
    }
    console.error(`gate failed with ${issues.length} violation(s)`);
    return 1;
  }

  console.log(
    `gate ok (${parsed.fileNames.length} ts files, ${allFiles.length} repo files checked)`,
  );
  return 0;
}

process.exit(runGate());
