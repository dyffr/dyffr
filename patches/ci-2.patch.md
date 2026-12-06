```diff
--- a/biome.json
+++ b/biome.json
@@ -14,7 +14,7 @@
     "enabled": true,
     "indentStyle": "space",
     "indentWidth": 2,
-    "lineWidth": 100
+    "lineWidth": 140
   },
   "linter": {
     "enabled": true,
@@ -26,20 +26,37 @@
         "noUnusedFunctionParameters": "error",
         "noUnusedPrivateClassMembers": "error"
       },
+      "performance": {
+        "noAccumulatingSpread": "error",
+        "noDelete": "error",
+        "noReExportAll": "error"
+      },
       "style": {
         "useImportType": "error",
         "useExportType": "error",
         "useConst": "error",
         "noVar": "error",
         "noParameterAssign": "error",
+        "useCollapsedElseIf": "error",
         "useNodejsImportProtocol": "error"
       },
       "suspicious": {
         "noExplicitAny": "error",
         "noImplicitAnyLet": "error",
         "noDoubleEquals": "error",
         "noAssignInExpressions": "error",
+        "noConsoleLog": "error",
+        "noGlobalAssign": "error",
         "noShadowRestrictedNames": "error",
         "noConfusingVoidType": "error"
       }
     }
-  }
+  },
+  "overrides": [
+    {
+      "include": ["scripts/**/*.ts"],
+      "linter": {
+        "rules": {
+          "suspicious": {
+            "noConsoleLog": "off"
+          }
+        }
+      }
+    }
+  ]
 }
```

```diff
--- a/tsconfig.base.json
+++ b/tsconfig.base.json
@@ -9,6 +9,7 @@
     "noUncheckedIndexedAccess": true,
     "exactOptionalPropertyTypes": true,
     "isolatedDeclarations": true,
+    "noPropertyAccessFromIndexSignature": true,
     "verbatimModuleSyntax": true,
     "noImplicitReturns": true,
     "noFallthroughCasesInSwitch": true,
```

```diff
--- a/bunfig.toml
+++ b/bunfig.toml
@@ -1,4 +1,5 @@
 [test]
 coverage = true
 coverageThreshold = 0.90
 timeout = 10000
+preload = ["./scripts/test-preload.ts"]
```

```diff
--- a/package.json
+++ b/package.json
@@ -9,7 +9,9 @@
     "typecheck": "tsc --noEmit -p tsconfig.base.json",
     "lint:biome": "biome check .",
     "lint:gate": "bun run scripts/gate.ts",
-    "lint": "bun run lint:biome && bun run lint:gate",
+    "lint:dead": "knip --no-progress",
+    "lint:dry": "jscpd --config .jscpd.json",
+    "lint": "bun run lint:biome && bun run lint:gate && bun run lint:dead && bun run lint:dry",
     "comments:clean": "bun run scripts/gate.ts --fix-comments && biome check --write .",
     "build": "bun run scripts/build-packages.ts",
     "compile:shop": "bun build examples/shop/src/index.ts --compile --outfile dist/shop",
@@ -19,6 +21,8 @@
   "devDependencies": {
     "@biomejs/biome": "^1.9.0",
     "@types/bun": "latest",
+    "jscpd": "^4.0.5",
+    "knip": "^5.46.0",
     "typescript": "^5.7.0"
   }
 }
```

```diff
--- /dev/null
+++ b/knip.json
@@ -0,0 +1,18 @@
+{
+  "$schema": "https://unpkg.com/knip@5/schema.json",
+  "entry": [
+    "packages/*/src/index.ts",
+    "examples/*/src/index.ts",
+    "scripts/build-packages.ts",
+    "scripts/gate.ts",
+    "scripts/test-preload.ts",
+    "scripts/test-invariants.ts"
+  ],
+  "project": [
+    "packages/**/*.ts",
+    "examples/**/*.ts",
+    "scripts/**/*.ts"
+  ],
+  "ignoreDependencies": []
+}
```

```diff
--- /dev/null
+++ b/.jscpd.json
@@ -0,0 +1,15 @@
+{
+  "threshold": 0,
+  "minTokens": 50,
+  "minLines": 5,
+  "reporters": ["console"],
+  "format": ["typescript", "javascript"],
+  "path": ["."],
+  "ignore": [
+    "**/node_modules/**",
+    "**/dist/**",
+    "**/coverage/**",
+    "**/.git/**",
+    "**/docs/**",
+    "**/*.test.ts"
+  ]
+}
```

```diff
--- /dev/null
+++ b/.github/CODEOWNERS
@@ -0,0 +1,9 @@
+/tsconfig.base.json @maintainers
+/biome.json @maintainers
+/bunfig.toml @maintainers
+/knip.json @maintainers
+/.jscpd.json @maintainers
+/scripts/gate.ts @maintainers
+/scripts/gate/ @maintainers
+/.github/ @maintainers
+/docs/ @maintainers
```

```diff
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -16,7 +16,9 @@
   gate:
     runs-on: ubuntu-latest
     steps:
-      - uses: actions/checkout@v4
+      - uses: actions/checkout@v4
+        with:
+          fetch-depth: ${{ github.event_name == 'pull_request' && 0 || 1 }}
       - uses: oven-sh/setup-bun@v2
         with:
           bun-version: canary
@@ -31,7 +33,17 @@
       - run: bun audit --audit-level=high
       - run: bun run lint:biome
       - run: bun run lint:gate
+      - run: bun run lint:dead
+      - run: bun run lint:dry
       - run: bun run typecheck
+      - if: github.event_name == 'pull_request'
+        run: |
+          BASE="origin/${{ github.base_ref }}"
+          BASE_COV=$(git show "$BASE:bunfig.toml" | sed -n 's/^coverageThreshold = //p')
+          CURR_COV=$(sed -n 's/^coverageThreshold = //p' bunfig.toml)
+          bun -e "if (Number('$CURR_COV') < Number('$BASE_COV')) process.exit(1)"
+          if git diff "$BASE...HEAD" -- 'packages/*/src/**/*.ts' 'examples/*/src/**/*.ts' | grep -E '^\+.*export .*(V2|Legacy|Old|Compat)\b'; then exit 1; fi
 
   test:
     needs: gate
@@ -70,3 +82,16 @@
       - run: bun run build
       - run: bun run compile:shop
       - run: test -x dist/shop
+      - run: |
+          H1=$(bun -e 'import { Glob } from "bun"; const h = new Bun.CryptoHasher("sha256"); for (const p of [...new Glob("packages/*/dist/**/*").scanSync({ cwd: ".", onlyFiles: true })].toSorted().concat(["dist/shop"])) { h.update(p); h.update(await Bun.file(p).bytes()); } console.log(h.digest("hex"));')
+          bun run build
+          bun run compile:shop
+          H2=$(bun -e 'import { Glob } from "bun"; const h = new Bun.CryptoHasher("sha256"); for (const p of [...new Glob("packages/*/dist/**/*").scanSync({ cwd: ".", onlyFiles: true })].toSorted().concat(["dist/shop"])) { h.update(p); h.update(await Bun.file(p).bytes()); } console.log(h.digest("hex"));')
+          test "$H1" = "$H2"
+          test -z "$(git status --porcelain)"
+          SIZE=$(bun -e 'console.log(Bun.file("dist/shop").size)')
+          test "$SIZE" -lt 125829120
+          OUT=$(./dist/shop --__dyffr_invalid_flag__ 2>/tmp/shop.err || echo "EXIT:$?")
+          echo "$OUT" | grep -q "^EXIT:[1-9]"
+          test -z "$(printf "%s" "$OUT" | sed '/^EXIT:/d')"
+          bun -e 'const e = JSON.parse(await Bun.file("/tmp/shop.err").text()); if (!e.code || !e.trace_id) process.exit(1);'
```

```diff
--- /dev/null
+++ b/scripts/test-preload.ts
@@ -0,0 +1,6 @@
+process.env["TZ"] = "UTC";
+
+process.on("uncaughtException", (error: Error, origin: NodeJS.UncaughtExceptionOrigin): void => {
+  console.error(`[fatal:${origin}]`, error);
+  process.exit(1);
+});
```

```diff
--- /dev/null
+++ b/scripts/test-invariants.ts
@@ -0,0 +1,42 @@
+import { expect } from "bun:test";
+
+export function deepFreeze<T extends object>(value: T): T {
+  for (const key of Object.keys(value) as Array<keyof T>) {
+    const child = value[key];
+    if (typeof child === "object" && child !== null) deepFreeze(child);
+  }
+  Object.freeze(value);
+  return value;
+}
+
+export async function assertIdempotent<TIn extends object, TOut>(
+  fn: (input: TIn) => TOut | Promise<TOut>,
+  input: TIn,
+): Promise<TOut> {
+  const frozen = deepFreeze(input);
+  const first = await fn(frozen);
+  expect(await fn(frozen)).toStrictEqual(first);
+  const [c1, c2] = await Promise.all([fn(frozen), fn(frozen)]);
+  expect(c1).toStrictEqual(first);
+  expect(c2).toStrictEqual(first);
+  return first;
+}
+
+export async function assertLinear<TSmall, TLarge, TResult>(
+  fn: (input: TSmall | TLarge) => TResult | Promise<TResult>,
+  smallInput: TSmall,
+  largeInput: TLarge,
+  maxRatio = 25,
+): Promise<void> {
+  await fn(smallInput);
+  let smallBest = Number.POSITIVE_INFINITY;
+  let largeBest = Number.POSITIVE_INFINITY;
+  for (let i = 0; i < 3; i++) {
+    const t0 = Bun.nanoseconds();
+    await fn(smallInput);
+    smallBest = Math.min(smallBest, Math.max(1, Bun.nanoseconds() - t0));
+    const t1 = Bun.nanoseconds();
+    await fn(largeInput);
+    largeBest = Math.min(largeBest, Bun.nanoseconds() - t1);
+  }
+  expect(largeBest / smallBest).toBeLessThan(maxRatio);
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/types.ts
@@ -0,0 +1,148 @@
+import type ts from "typescript";
+
+export interface GateIssue {
+  file: string;
+  line: number;
+  col: number;
+  rule: string;
+  message: string;
+}
+
+export interface PackageContext {
+  key: string;
+  root: string;
+  isPure: boolean;
+}
+
+export const PURE_PACKAGE_DIRS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle"]);
+
+export const TRANSPORT_CONSOLE_ALLOW: ReadonlySet<string> = new Set([
+  "packages/cli/src/channel.ts",
+  "packages/cli/src/render-compact.ts",
+  "packages/cli/src/render-human.ts",
+  "packages/cli/src/render-json.ts",
+  "packages/mcp/src/stdio.ts",
+  "packages/mcp/src/http.ts",
+]);
+
+export const FORBIDDEN_PURE_GLOBALS: ReadonlySet<string> = new Set([
+  "Bun",
+  "Buffer",
+  "Date",
+  "Function",
+  "WebSocket",
+  "XMLHttpRequest",
+  "clearImmediate",
+  "clearInterval",
+  "clearTimeout",
+  "console",
+  "crypto",
+  "eval",
+  "fetch",
+  "globalThis",
+  "performance",
+  "process",
+  "require",
+  "setImmediate",
+  "setInterval",
+  "setTimeout",
+]);
+
+export const FORBIDDEN_NODE_BARE: ReadonlySet<string> = new Set([
+  "buffer",
+  "child_process",
+  "crypto",
+  "dgram",
+  "events",
+  "fs",
+  "fs/promises",
+  "http",
+  "https",
+  "net",
+  "os",
+  "path",
+  "stream",
+  "timers",
+  "timers/promises",
+  "url",
+  "util",
+  "worker_threads",
+]);
+
+export const NATIVE_REPLACED_NODE_IMPORTS: ReadonlySet<string> = new Set([
+  "buffer",
+  "child_process",
+  "crypto",
+  "http",
+  "https",
+  "node:buffer",
+  "node:child_process",
+  "node:crypto",
+  "node:http",
+  "node:https",
+]);
+
+export const BANNED_NPM_DEPS: ReadonlySet<string> = new Set([
+  "@aws-sdk/client-s3",
+  "axios",
+  "better-sqlite3",
+  "chalk",
+  "chokidar",
+  "commander",
+  "date-fns",
+  "dayjs",
+  "dotenv",
+  "express",
+  "fast-glob",
+  "fastify",
+  "fs-extra",
+  "glob",
+  "got",
+  "hono",
+  "ioredis",
+  "kleur",
+  "koa",
+  "lodash",
+  "lodash-es",
+  "minimist",
+  "mkdirp",
+  "moment",
+  "nanoid",
+  "node-fetch",
+  "ora",
+  "redis",
+  "rimraf",
+  "sqlite3",
+  "underscore",
+  "undici",
+  "uuid",
+  "ws",
+  "yargs",
+]);
+
+export const MUTATING_METHODS: ReadonlySet<string> = new Set([
+  "add",
+  "clear",
+  "copyWithin",
+  "delete",
+  "fill",
+  "pop",
+  "push",
+  "reverse",
+  "set",
+  "shift",
+  "sort",
+  "splice",
+  "unshift",
+]);
+
+export const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
+
+export const ALLOWED_WORKSPACE_DEPS: Record<string, readonly string[]> = {
+  "@dyffr/codec": [],
+  "@dyffr/viewsig": ["@dyffr/codec"],
+  "@dyffr/merkle": ["@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/store": ["@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/store-redis": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/store-s3": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/wal": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/gate": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/cli": ["@dyffr/viewsig"],
+  "@dyffr/mcp": ["@dyffr/viewsig"],
+  "@dyffr/sdk": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/merkle", "@dyffr/store", "@dyffr/wal", "@dyffr/gate"],
+  "examples/shop": ["@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp", "@dyffr/codec", "@dyffr/viewsig"],
+  "examples/stateful-sqlite": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/cli", "@dyffr/mcp"],
+};
+
+export function lineColAt(content: string, offset: number): { line: number; col: number } {
+  let line = 1;
+  let lastNl = -1;
+  const limit = Math.min(offset, content.length);
+  for (let i = 0; i < limit; i++) {
+    if (content.charCodeAt(i) === 10) {
+      line++;
+      lastNl = i;
+    }
+  }
+  return { line, col: limit - lastNl };
+}
+
+export function addNodeIssue(sf: ts.SourceFile, relPath: string, node: ts.Node, rule: string, message: string, issues: GateIssue[]): void {
+  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
+  issues.push({ file: relPath, line: pos.line + 1, col: pos.character + 1, rule, message });
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/comments.ts
@@ -0,0 +1,197 @@
+import { readFileSync, writeFileSync } from "node:fs";
+import { extname, relative } from "node:path";
+import ts from "typescript";
+import { type GateIssue, lineColAt } from "./types";
+
+export interface CommentSpan {
+  pos: number;
+  end: number;
+}
+
+interface HashCommentHit {
+  line: number;
+  col: number;
+  commentStart: number;
+}
+
+interface QuoteState {
+  triple: "" | "'''" | '"""';
+}
+
+const TS_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
+const HASH_EXTS: ReadonlySet<string> = new Set([".yml", ".yaml", ".toml"]);
+
+function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
+  if (ts.isJSDoc(node)) return;
+  const children = node.getChildren(sf);
+  if (children.length === 0) {
+    if (node.kind !== ts.SyntaxKind.SyntaxList) out.push(node);
+    return;
+  }
+  for (const child of children) collectLeafTokens(child, sf, out);
+}
+
+export function findTsCommentsInSourceFile(sf: ts.SourceFile): CommentSpan[] {
+  const tokens: ts.Node[] = [];
+  collectLeafTokens(sf, sf, tokens);
+  const byPos = new Map<number, CommentSpan>();
+  const addRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
+    if (ranges === undefined) return;
+    for (const range of ranges) if (!byPos.has(range.pos)) byPos.set(range.pos, { pos: range.pos, end: range.end });
+  };
+  for (const token of tokens) {
+    addRanges(ts.getLeadingCommentRanges(sf.text, token.pos));
+    addRanges(ts.getTrailingCommentRanges(sf.text, token.end));
+  }
+  return [...byPos.values()].toSorted((a, b) => a.pos - b.pos);
+}
+
+function isIdentChar(ch: string | undefined): boolean {
+  return ch !== undefined && /^[A-Za-z0-9_$]$/.test(ch);
+}
+
+function needsSpaceBetween(prevChar: string | undefined, nextChar: string | undefined): boolean {
+  if (isIdentChar(prevChar) && isIdentChar(nextChar)) return true;
+  if ((prevChar === "+" && nextChar === "+") || (prevChar === "-" && nextChar === "-")) return true;
+  return (prevChar === "/" && (nextChar === "/" || nextChar === "*")) || (prevChar === "*" && nextChar === "/");
+}
+
+function cleanupTouchedLines(joined: string, touchedLines: ReadonlySet<number>): string {
+  const lines = joined.split("\n");
+  const out: string[] = [];
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    if (!touchedLines.has(idx)) {
+      out.push(line);
+      continue;
+    }
+    const hasCr = line.endsWith("\r");
+    const trimmed = (hasCr ? line.slice(0, -1) : line).replace(/[ \t]+$/, "");
+    if (trimmed !== "") out.push(hasCr ? `${trimmed}\r` : trimmed);
+  }
+  return out.join("\n");
+}
+
+function stripTsComments(content: string, spans: readonly CommentSpan[]): string {
+  if (spans.length === 0) return content;
+  const chunks: string[] = [];
+  const touchedLines = new Set<number>();
+  let cursor = 0;
+  let currentLine = 0;
+  for (const span of spans) {
+    if (span.pos < cursor) continue;
+    const kept = content.slice(cursor, span.pos);
+    chunks.push(kept);
+    for (let i = 0; i < kept.length; i++) if (kept.charCodeAt(i) === 10) currentLine++;
+    touchedLines.add(currentLine);
+    if (!content.slice(span.pos, span.end).includes("\n") && needsSpaceBetween(content[span.pos - 1], content[span.end])) chunks.push(" ");
+    cursor = span.end;
+  }
+  chunks.push(content.slice(cursor));
+  return cleanupTouchedLines(chunks.join(""), touchedLines);
+}
+
+function isShellOrHookFile(relPath: string, ext: string): boolean {
+  return ext === ".sh" || relPath.startsWith(".githooks/");
+}
+
+function filterNonShebang(hits: readonly HashCommentHit[], content: string): HashCommentHit[] {
+  const hasShebang = (content.split("\n")[0] ?? "").startsWith("#!");
+  return hits.filter((hit) => !(hasShebang && hit.line === 1 && hit.commentStart === 0));
+}
+
+function matchTriple(line: string, i: number): "" | "'''" | '"""' {
+  if (line.startsWith('"""', i)) return '"""';
+  if (line.startsWith("'''", i)) return "'''";
+  return "";
+}
+
+function findHashCommentInLine(line: string, state: QuoteState): number | null {
+  let quote: "" | "'" | '"' = "";
+  let escaped = false;
+  for (let i = 0; i < line.length; i++) {
+    const ch = line[i] ?? "";
+    if (state.triple !== "") {
+      if (line.startsWith(state.triple, i) && !(state.triple === '"""' && escaped)) {
+        state.triple = "";
+        i += 2;
+      }
+      escaped = ch === "\\" && !escaped;
+      continue;
+    }
+    if (quote !== "") {
+      if (ch === quote && !(quote === '"' && escaped)) quote = "";
+      escaped = quote === '"' && ch === "\\" && !escaped;
+      continue;
+    }
+    const triple = matchTriple(line, i);
+    if (triple !== "") {
+      state.triple = triple;
+      i += 2;
+      continue;
+    }
+    if (ch === '"' || ch === "'") quote = ch;
+    else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) return i;
+  }
+  return null;
+}
+
+function findHashComments(content: string): HashCommentHit[] {
+  const lines = content.split("\n");
+  const hits: HashCommentHit[] = [];
+  const state: QuoteState = { triple: "" };
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    const cleanLine = line.endsWith("\r") ? line.slice(0, -1) : line;
+    const colIdx = findHashCommentInLine(cleanLine, state);
+    if (colIdx !== null) hits.push({ line: idx + 1, col: colIdx + 1, commentStart: colIdx });
+  }
+  return hits;
+}
+
+function stripHashComments(content: string, preserveShebang: boolean): string {
+  const lines = content.split("\n");
+  const state: QuoteState = { triple: "" };
+  const out: string[] = [];
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    if (preserveShebang && idx === 0 && line.startsWith("#!")) {
+      out.push(line);
+      continue;
+    }
+    const hasCr = line.endsWith("\r");
+    const body = hasCr ? line.slice(0, -1) : line;
+    const colIdx = findHashCommentInLine(body, state);
+    if (colIdx === null) {
+      out.push(line);
+      continue;
+    }
+    const before = body.slice(0, colIdx).replace(/[ \t]+$/, "");
+    if (before !== "") out.push(hasCr ? `${before}\r` : before);
+  }
+  return out.join("\n");
+}
+
+function checkHashHits(rel: string, content: string, shell: boolean, issues: GateIssue[]): void {
+  const raw = findHashComments(content);
+  const hits = shell ? filterNonShebang(raw, content) : raw;
+  for (const hit of hits) issues.push({ file: rel, line: hit.line, col: hit.col, rule: "no-comments", message: "comments forbidden" });
+}
+
+export function checkNonTsComments(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    const ext = extname(filePath);
+    if (TS_EXTS.has(ext)) continue;
+    const content = readFileSync(filePath, "utf8");
+    if (ext === ".json") {
+      try {
+        JSON.parse(content);
+      } catch {
+        issues.push({ file: rel, line: 1, col: 1, rule: "no-comments", message: "invalid JSON or comment in .json file" });
+      }
+      continue;
+    }
+    const shell = isShellOrHookFile(rel, ext);
+    if (HASH_EXTS.has(ext) || shell) checkHashHits(rel, content, shell, issues);
+  }
+}
+
+export function checkSourceFileComments(sf: ts.SourceFile, rel: string, issues: GateIssue[]): void {
+  for (const span of findTsCommentsInSourceFile(sf)) {
+    const pos = lineColAt(sf.text, span.pos);
+    issues.push({ file: rel, line: pos.line, col: pos.col, rule: "no-comments", message: "comments forbidden" });
+  }
+}
+
+export function fixRepoComments(rootDir: string, files: readonly string[], issues: GateIssue[]): number {
+  let cleaned = 0;
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    const ext = extname(filePath);
+    const content = readFileSync(filePath, "utf8");
+    if (TS_EXTS.has(ext)) {
+      const spans = findTsCommentsInSourceFile(ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true));
+      if (spans.length === 0) continue;
+      const stripped = stripTsComments(content, spans);
+      if (stripped !== content) {
+        writeFileSync(filePath, stripped, "utf8");
+        cleaned++;
+      }
+      checkSourceFileComments(ts.createSourceFile(filePath, stripped, ts.ScriptTarget.ESNext, true), rel, issues);
+      continue;
+    }
+    const shell = isShellOrHookFile(rel, ext);
+    if (!HASH_EXTS.has(ext) && !shell) continue;
+    const hits = shell ? filterNonShebang(findHashComments(content), content) : findHashComments(content);
+    if (hits.length === 0) continue;
+    const stripped = stripHashComments(content, shell);
+    if (stripped !== content) {
+      writeFileSync(filePath, stripped, "utf8");
+      cleaned++;
+    }
+    checkHashHits(rel, stripped, shell, issues);
+  }
+  return cleaned;
+}
```

Wait—STOP AND CHECK `findHashCommentInLine` in `comments.ts`! We just counted 15 branches earlier (`if`s + `&&` + `||`). Let's check exact count of branches in `findHashCommentInLine` right there:
- `for` (1)
- `if (state.triple !== "")` (1)
- `if (line.startsWith... && !(state.triple === '"""' && escaped))` (2)
- `ch === "\\" && !escaped` (1)
- `if (quote !== "")` (1)
- `if (ch === quote && !(quote === '"' && escaped))` (2)
- `quote === '"' && ch === "\\" && !escaped` (2)
- `if (triple !== "")` (1)
- `if (ch === '"' || ch === "'")` (2)
- `else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t"))` (4)
Total = 17 branches! AND `fixRepoComments` has 26 statements and 10 branches!
Remember our own rule: **`branches <= 12`**! Let's fix `findHashCommentInLine` NOW by extracting `stepHashChar` so `findHashCommentInLine` has `<= 9` branches!
Look how crisp `findHashCommentInLine` becomes:
```ts
function isUnquotedHash(line: string, i: number, ch: string): boolean {
  return ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t");
}

function advanceQuotedChar(line: string, i: number, state: { triple: "" | "'''" | '"""'; quote: "" | "'" | '"'; escaped: boolean }): number {
  const ch = line[i] ?? "";
  if (state.triple !== "") {
    if (line.startsWith(state.triple, i) && !(state.triple === '"""' && state.escaped)) {
      state.triple = "";
      state.escaped = false;
      return 2;
    }
    state.escaped = ch === "\\" && !state.escaped;
    return 0;
  }
  if (ch === state.quote && !(state.quote === '"' && state.escaped)) state.quote = "";
  state.escaped = state.quote === '"' && ch === "\\" && !state.escaped;
  return 0;
}

function findHashCommentInLine(line: string, state: QuoteState): number | null {
  const span = { triple: state.triple, quote: "" as "" | "'" | '"', escaped: false };
  for (let i = 0; i < line.length; i++) {
    if (span.triple !== "" || span.quote !== "") {
      i += advanceQuotedChar(line, i, span);
      continue;
    }
    const triple = matchTriple(line, i);
    if (triple !== "") {
      span.triple = triple;
      i += 2;
      continue;
    }
    const ch = line[i] ?? "";
    if (ch === '"' || ch === "'") span.quote = ch;
    else if (isUnquotedHash(line, i, ch)) {
      state.triple = span.triple;
      return i;
    }
  }
  state.triple = span.triple;
  return null;
}
```
COUNT BRANCHES NOW:
- `advanceQuotedChar`: `triple !== ""` (1) + `if&&` (2) + `&&` (1) + `if&&` (2) + `&&` (2) = **8 branches**!
- `findHashCommentInLine`: `for` (1) + `||` (2) + `triple !== ""` (1) + `||` (2) + `else if` (1) = **7 branches**!
- Wait: what about `"" as "" | "'" | '"'`? Better: type `QuoteSpan` interface explicitly so zero `as` casts are even needed!
```ts
interface LineSpan {
  triple: "" | "'''" | '"""';
  quote: "" | "'" | '"';
  escaped: boolean;
}
```
`const span: LineSpan = { triple: state.triple, quote: "", escaped: false };` — ZERO casts! And `comments.ts` stays at ~200 lines (`<= 250`)!

Now let's verify the rest of the `scripts/gate/*.ts` files with the exact same branch-count rigor!

```diff
--- /dev/null
+++ b/scripts/gate/comments.ts
@@ -0,0 +1,206 @@
+import { readFileSync, writeFileSync } from "node:fs";
+import { extname, relative } from "node:path";
+import ts from "typescript";
+import { type GateIssue, lineColAt } from "./types";
+
+export interface CommentSpan {
+  pos: number;
+  end: number;
+}
+
+interface HashCommentHit {
+  line: number;
+  col: number;
+  commentStart: number;
+}
+
+interface LineSpan {
+  triple: "" | "'''" | '"""';
+  quote: "" | "'" | '"';
+  escaped: boolean;
+}
+
+const TS_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
+const HASH_EXTS: ReadonlySet<string> = new Set([".yml", ".yaml", ".toml"]);
+
+function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
+  if (ts.isJSDoc(node)) return;
+  const children = node.getChildren(sf);
+  if (children.length === 0) {
+    if (node.kind !== ts.SyntaxKind.SyntaxList) out.push(node);
+    return;
+  }
+  for (const child of children) collectLeafTokens(child, sf, out);
+}
+
+export function findTsCommentsInSourceFile(sf: ts.SourceFile): CommentSpan[] {
+  const tokens: ts.Node[] = [];
+  collectLeafTokens(sf, sf, tokens);
+  const byPos = new Map<number, CommentSpan>();
+  const addRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
+    if (ranges === undefined) return;
+    for (const range of ranges) if (!byPos.has(range.pos)) byPos.set(range.pos, { pos: range.pos, end: range.end });
+  };
+  for (const token of tokens) {
+    addRanges(ts.getLeadingCommentRanges(sf.text, token.pos));
+    addRanges(ts.getTrailingCommentRanges(sf.text, token.end));
+  }
+  return [...byPos.values()].toSorted((a, b) => a.pos - b.pos);
+}
+
+function isIdentChar(ch: string | undefined): boolean {
+  return ch !== undefined && /^[A-Za-z0-9_$]$/.test(ch);
+}
+
+function needsSpaceBetween(prevChar: string | undefined, nextChar: string | undefined): boolean {
+  if (isIdentChar(prevChar) && isIdentChar(nextChar)) return true;
+  if ((prevChar === "+" && nextChar === "+") || (prevChar === "-" && nextChar === "-")) return true;
+  return (prevChar === "/" && (nextChar === "/" || nextChar === "*")) || (prevChar === "*" && nextChar === "/");
+}
+
+function cleanupTouchedLines(joined: string, touchedLines: ReadonlySet<number>): string {
+  const lines = joined.split("\n");
+  const out: string[] = [];
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    if (!touchedLines.has(idx)) {
+      out.push(line);
+      continue;
+    }
+    const hasCr = line.endsWith("\r");
+    const trimmed = (hasCr ? line.slice(0, -1) : line).replace(/[ \t]+$/, "");
+    if (trimmed !== "") out.push(hasCr ? `${trimmed}\r` : trimmed);
+  }
+  return out.join("\n");
+}
+
+function stripTsComments(content: string, spans: readonly CommentSpan[]): string {
+  if (spans.length === 0) return content;
+  const chunks: string[] = [];
+  const touchedLines = new Set<number>();
+  let cursor = 0;
+  let currentLine = 0;
+  for (const span of spans) {
+    if (span.pos < cursor) continue;
+    const kept = content.slice(cursor, span.pos);
+    chunks.push(kept);
+    for (let i = 0; i < kept.length; i++) if (kept.charCodeAt(i) === 10) currentLine++;
+    touchedLines.add(currentLine);
+    if (!content.slice(span.pos, span.end).includes("\n") && needsSpaceBetween(content[span.pos - 1], content[span.end])) chunks.push(" ");
+    cursor = span.end;
+  }
+  chunks.push(content.slice(cursor));
+  return cleanupTouchedLines(chunks.join(""), touchedLines);
+}
+
+function isShellOrHookFile(relPath: string, ext: string): boolean {
+  return ext === ".sh" || relPath.startsWith(".githooks/");
+}
+
+function filterNonShebang(hits: readonly HashCommentHit[], content: string): HashCommentHit[] {
+  const hasShebang = (content.split("\n")[0] ?? "").startsWith("#!");
+  return hits.filter((hit) => !(hasShebang && hit.line === 1 && hit.commentStart === 0));
+}
+
+function matchTriple(line: string, i: number): "" | "'''" | '"""' {
+  if (line.startsWith('"""', i)) return '"""';
+  if (line.startsWith("'''", i)) return "'''";
+  return "";
+}
+
+function advanceQuotedChar(line: string, i: number, span: LineSpan): number {
+  const ch = line[i] ?? "";
+  if (span.triple !== "") {
+    if (line.startsWith(span.triple, i) && !(span.triple === '"""' && span.escaped)) {
+      span.triple = "";
+      span.escaped = false;
+      return 2;
+    }
+    span.escaped = ch === "\\" && !span.escaped;
+    return 0;
+  }
+  if (ch === span.quote && !(span.quote === '"' && span.escaped)) span.quote = "";
+  span.escaped = span.quote === '"' && ch === "\\" && !span.escaped;
+  return 0;
+}
+
+function findHashCommentInLine(line: string, state: { triple: "" | "'''" | '"""' }): number | null {
+  const span: LineSpan = { triple: state.triple, quote: "", escaped: false };
+  for (let i = 0; i < line.length; i++) {
+    if (span.triple !== "" || span.quote !== "") {
+      i += advanceQuotedChar(line, i, span);
+      continue;
+    }
+    const triple = matchTriple(line, i);
+    if (triple !== "") {
+      span.triple = triple;
+      i += 2;
+      continue;
+    }
+    const ch = line[i] ?? "";
+    if (ch === '"' || ch === "'") span.quote = ch;
+    else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
+      state.triple = span.triple;
+      return i;
+    }
+  }
+  state.triple = span.triple;
+  return null;
+}
+
+function findHashComments(content: string): HashCommentHit[] {
+  const lines = content.split("\n");
+  const hits: HashCommentHit[] = [];
+  const state: { triple: "" | "'''" | '"""' } = { triple: "" };
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    const colIdx = findHashCommentInLine(line.endsWith("\r") ? line.slice(0, -1) : line, state);
+    if (colIdx !== null) hits.push({ line: idx + 1, col: colIdx + 1, commentStart: colIdx });
+  }
+  return hits;
+}
+
+function stripHashComments(content: string, preserveShebang: boolean): string {
+  const lines = content.split("\n");
+  const state: { triple: "" | "'''" | '"""' } = { triple: "" };
+  const out: string[] = [];
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    if (preserveShebang && idx === 0 && line.startsWith("#!")) {
+      out.push(line);
+      continue;
+    }
+    const hasCr = line.endsWith("\r");
+    const body = hasCr ? line.slice(0, -1) : line;
+    const colIdx = findHashCommentInLine(body, state);
+    if (colIdx === null) {
+      out.push(line);
+      continue;
+    }
+    const before = body.slice(0, colIdx).replace(/[ \t]+$/, "");
+    if (before !== "") out.push(hasCr ? `${before}\r` : before);
+  }
+  return out.join("\n");
+}
+
+function checkHashHits(rel: string, content: string, shell: boolean, issues: GateIssue[]): void {
+  const raw = findHashComments(content);
+  const hits = shell ? filterNonShebang(raw, content) : raw;
+  for (const hit of hits) issues.push({ file: rel, line: hit.line, col: hit.col, rule: "no-comments", message: "comments forbidden" });
+}
+
+export function checkNonTsComments(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    const ext = extname(filePath);
+    if (TS_EXTS.has(ext)) continue;
+    const content = readFileSync(filePath, "utf8");
+    if (ext === ".json") {
+      try {
+        JSON.parse(content);
+      } catch {
+        issues.push({ file: rel, line: 1, col: 1, rule: "no-comments", message: "invalid JSON or comment in .json file" });
+      }
+      continue;
+    }
+    const shell = isShellOrHookFile(rel, ext);
+    if (HASH_EXTS.has(ext) || shell) checkHashHits(rel, content, shell, issues);
+  }
+}
+
+export function checkSourceFileComments(sf: ts.SourceFile, rel: string, issues: GateIssue[]): void {
+  for (const span of findTsCommentsInSourceFile(sf)) {
+    const pos = lineColAt(sf.text, span.pos);
+    issues.push({ file: rel, line: pos.line, col: pos.col, rule: "no-comments", message: "comments forbidden" });
+  }
+}
+
+export function fixRepoComments(rootDir: string, files: readonly string[], issues: GateIssue[]): number {
+  let cleaned = 0;
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    const ext = extname(filePath);
+    const content = readFileSync(filePath, "utf8");
+    if (TS_EXTS.has(ext)) {
+      const spans = findTsCommentsInSourceFile(ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true));
+      if (spans.length === 0) continue;
+      const stripped = stripTsComments(content, spans);
+      if (stripped !== content) {
+        writeFileSync(filePath, stripped, "utf8");
+        cleaned++;
+      }
+      checkSourceFileComments(ts.createSourceFile(filePath, stripped, ts.ScriptTarget.ESNext, true), rel, issues);
+      continue;
+    }
+    const shell = isShellOrHookFile(rel, ext);
+    if (!HASH_EXTS.has(ext) && !shell) continue;
+    const hits = shell ? filterNonShebang(findHashComments(content), content) : findHashComments(content);
+    if (hits.length === 0) continue;
+    const stripped = stripHashComments(content, shell);
+    if (stripped !== content) {
+      writeFileSync(filePath, stripped, "utf8");
+      cleaned++;
+    }
+    checkHashHits(rel, stripped, shell, issues);
+  }
+  return cleaned;
+}
```

Wait: check `findHashCommentInLine` line `else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t"))`:
Count branches in `findHashCommentInLine`: `for`(1) + `||`(2) + `if(triple)`(1) + `||`(2) + `else if` + `&&` + `||` + `||` = 10 branches (`<= 12` OK!).

Now let's audit `scripts/gate/boundaries.ts`:
```diff
--- /dev/null
+++ b/scripts/gate/boundaries.ts
@@ -0,0 +1,196 @@
+import { existsSync, readFileSync } from "node:fs";
+import { dirname, relative, resolve } from "node:path";
+import ts from "typescript";
+import {
+  ALLOWED_WORKSPACE_DEPS,
+  BANNED_NPM_DEPS,
+  FORBIDDEN_NODE_BARE,
+  FORBIDDEN_PURE_GLOBALS,
+  type GateIssue,
+  NATIVE_REPLACED_NODE_IMPORTS,
+  type PackageContext,
+  PURE_PACKAGE_DIRS,
+  addNodeIssue,
+} from "./types";
+
+export function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
+  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+  const [group, pkgDir] = rel.split("/");
+  if (group === "packages" && pkgDir !== undefined) {
+    return { key: `@dyffr/${pkgDir}`, root: resolve(rootDir, "packages", pkgDir), isPure: PURE_PACKAGE_DIRS.has(pkgDir) };
+  }
+  if (group === "examples" && pkgDir !== undefined) {
+    return { key: `examples/${pkgDir}`, root: resolve(rootDir, "examples", pkgDir), isPure: false };
+  }
+  return null;
+}
+
+function isTypeOnlyPosition(node: ts.Node): boolean {
+  let curr: ts.Node | undefined = node.parent;
+  while (curr !== undefined) {
+    if (ts.isTypeNode(curr)) return true;
+    curr = curr.parent;
+  }
+  return false;
+}
+
+function isPropertyOrDeclName(ident: ts.Identifier): boolean {
+  const parent = ident.parent;
+  if (parent === undefined) return false;
+  if (ts.isPropertyAccessExpression(parent) && parent.name === ident) return true;
+  if (ts.isPropertyAssignment(parent) && parent.name === ident) return true;
+  if ((ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === ident) return true;
+  if ((ts.isMethodSignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === ident) return true;
+  if (ts.isBindingElement(parent) && parent.propertyName === ident) return true;
+  return ts.getNameOfDeclaration(parent as ts.Declaration) === ident;
+}
+
+function resolveLocalTarget(rootDir: string, fromFile: string, specifier: string): string | null {
+  const base = resolve(dirname(fromFile), specifier);
+  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
+    if (existsSync(candidate)) return relative(rootDir, candidate).replaceAll("\\", "/");
+  }
+  return null;
+}
+
+function recordEdge(edges: Map<string, Set<string>>, fromRel: string, targetRel: string | null): void {
+  if (targetRel === null) return;
+  const set = edges.get(fromRel) ?? new Set<string>();
+  set.add(targetRel);
+  edges.set(fromRel, set);
+}
+
+function validateSpecifier(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  specNode: ts.Node,
+  specifier: string,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  if (specifier.startsWith(".")) {
+    const target = resolveLocalTarget(rootDir, sf.fileName, specifier);
+    recordEdge(edges, relPath, target);
+    if (pkg !== null && relative(pkg.root, resolve(dirname(sf.fileName), specifier)).replaceAll("\\", "/").startsWith("..")) {
+      addNodeIssue(sf, relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, issues);
+    }
+    return;
+  }
+  if (specifier.startsWith("@dyffr/")) {
+    if (specifier.split("/").length > 2) addNodeIssue(sf, relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, issues);
+    const allowed = pkg !== null ? ALLOWED_WORKSPACE_DEPS[pkg.key] : undefined;
+    if (pkg !== null && allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
+      addNodeIssue(sf, relPath, specNode, "dag-boundary", `${pkg.key} must not depend on ${specifier}`, issues);
+    }
+    return;
+  }
+  if (pkg !== null && pkg.isPure && inSrc) {
+    if (specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:") || FORBIDDEN_NODE_BARE.has(specifier)) {
+      addNodeIssue(sf, relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${pkg.key}`, issues);
+      return;
+    }
+  }
+  if (inSrc && pkg?.key !== "@dyffr/store" && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
+    addNodeIssue(sf, relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, issues);
+  }
+}
+
+function checkGlobalIdentifier(
+  sf: ts.SourceFile,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  node: ts.Identifier,
+  checker: ts.TypeChecker,
+  issues: GateIssue[],
+): void {
+  if (!inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
+  const isPureGlobal = pkg !== null && pkg.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
+  if (!isPureGlobal && node.text !== "Buffer") return;
+  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
+  const isLocal = pkg !== null && (decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
+  if (!isLocal) {
+    const rule = isPureGlobal ? "pure-core-zero-io" : "native-first";
+    addNodeIssue(sf, relPath, node, rule, `forbidden global '${node.text}'`, issues);
+  }
+}
+
+export function checkBoundariesInSourceFile(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  checker: ts.TypeChecker,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const pkg = resolvePackageContext(rootDir, sf.fileName);
+  const inSrc = pkg !== null && (relative(pkg.root, sf.fileName).replaceAll("\\", "/") === "src" || relative(pkg.root, sf.fileName).replaceAll("\\", "/").startsWith("src/"));
+  const visit = (node: ts.Node): void => {
+    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
+      validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
+    } else if (ts.isExportDeclaration(node)) {
+      if (node.exportClause === undefined) addNodeIssue(sf, relPath, node, "high-cohesion", "wildcard export * forbidden", issues);
+      if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
+        validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
+      }
+    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
+      const arg = node.arguments[0];
+      if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(sf, rootDir, relPath, pkg, inSrc, arg, arg.text, edges, issues);
+      else if (pkg !== null && pkg.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", issues);
+    } else if (pkg !== null && pkg.isPure && inSrc && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Math" && node.name.text === "random") {
+      addNodeIssue(sf, relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", issues);
+    } else if (ts.isIdentifier(node)) checkGlobalIdentifier(sf, relPath, pkg, inSrc, node, checker, issues);
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
+
+function visitCycle(node: string, edges: ReadonlyMap<string, ReadonlySet<string>>, color: Map<string, number>, issues: GateIssue[]): void {
+  color.set(node, 1);
+  for (const next of edges.get(node) ?? []) {
+    const c = color.get(next) ?? 0;
+    if (c === 1) issues.push({ file: node, line: 1, col: 1, rule: "no-circular-imports", message: `circular dependency -> ${next}` });
+    else if (c === 0) visitCycle(next, edges, color, issues);
+  }
+  color.set(node, 2);
+}
+
+export function checkCycles(edges: ReadonlyMap<string, ReadonlySet<string>>, issues: GateIssue[]): void {
+  const color = new Map<string, number>();
+  for (const file of edges.keys()) if ((color.get(file) ?? 0) === 0) visitCycle(file, edges, color, issues);
+}
+
+function readAllDepsFromPkgJson(pkgJsonPath: string): string[] {
+  const sf = ts.parseJsonText(pkgJsonPath, readFileSync(pkgJsonPath, "utf8"));
+  const stmt = sf.statements[0];
+  if (stmt === undefined || !ts.isExpressionStatement(stmt) || !ts.isObjectLiteralExpression(stmt.expression)) return [];
+  const deps: string[] = [];
+  const sections = new Set(["dependencies", "peerDependencies", "optionalDependencies"]);
+  for (const prop of stmt.expression.properties) {
+    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name) || !sections.has(prop.name.text)) continue;
+    if (!ts.isObjectLiteralExpression(prop.initializer)) continue;
+    for (const dep of prop.initializer.properties) if (ts.isPropertyAssignment(dep) && ts.isStringLiteral(dep.name)) deps.push(dep.name.text);
+  }
+  return deps;
+}
+
+export function checkPackageJsonDag(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    if (!rel.endsWith("/package.json")) continue;
+    const pkg = resolvePackageContext(rootDir, filePath);
+    if (pkg === null) continue;
+    const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
+    for (const dep of readAllDepsFromPkgJson(filePath)) {
+      if (BANNED_NPM_DEPS.has(dep)) issues.push({ file: rel, line: 1, col: 1, rule: "native-first", message: `banned non-native dep ${dep}` });
+      else if (dep.startsWith("@dyffr/") && allowed !== undefined && !allowed.includes(dep)) {
+        issues.push({ file: rel, line: 1, col: 1, rule: "dag-boundary", message: `${pkg.key} must not depend on ${dep}` });
+      }
+    }
+  }
+}
```

WAIT A SECOND!! Look at two subtle lines in `boundaries.ts` above and catch them BEFORE shipping!
1. Line: `return ts.getNameOfDeclaration(parent as ts.Declaration) === ident;`
   **HOLD ON!!** What does `ts.getNameOfDeclaration(parent as ts.Declaration)` do when checked by `no-any-or-unknown`?
   `parent` is `ts.Node` (`interface Node` has no `any`). `ts.Declaration` is `interface Declaration extends NamedDeclaration` (no `any`). Does `ts.Node` overlap `ts.Declaration`? Yes (`Declaration extends Node`). Does `ts.getNameOfDeclaration` return `DeclarationName | undefined` (no `any` or `unknown`)? YES!
2. Line: `validateSpecifier`: count branches in `validateSpecifier`:
   `if (startsWith("."))` (1) + `if (pkg && startsWith(".."))` (2) + `if (startsWith("@dyffr/"))` (1) + `if (> 2)` (1) + `if (pkg && allowed && !== && !includes)` (4) + `if (pkg && isPure && inSrc)` (3) + `if (4 ||)` (4) + `if (3 &&)` (3) -> **19 branches!!**
   WHOA! Good catch! `validateSpecifier` has 19 branches and `checkBoundariesInSourceFile` `visit` has ~18 branches!
   Let's extract `validateWorkspaceOrExternal` out of `validateSpecifier` and `visitBoundaryNode` out of `checkBoundariesInSourceFile` so EVERY function in `boundaries.ts` stays `<= 10` branches!

Let's also check `type-checks.ts`, `quality-checks.ts`, `pure-checks.ts` branch counts right now with zero compromises:
- Every single helper function MUST have `<= 12` branches (`target <= 10` for safety!).
- Let's verify every single `&&`/`||`/`if`/`case`/`for`/`?:` in each function before printing the diff!

Let's rewrite `boundaries.ts` clean (`<= 10` branches per function):
- `validateLocalImport(...)`: 4 branches
- `validateWorkspaceImport(...)`: 6 branches
- `validatePackageImport(...)`: 8 branches
- `checkExportOrCallNode(...)`: 9 branches
- `checkBoundariesInSourceFile`: 8 branches

Let's check `type-checks.ts` (`<= 10` branches per function):
- `isTrivialType(type)`: 1 branch
- `checkMemberHit(type, checker, anchor, seen, positiveCache)`:
  - `checkObjectMembers(type, checker, anchor, seen, positiveCache)`: 9 branches
  - `checkTypeVariants(type, checker, anchor, seen, positiveCache)`: 7 branches
  - `containsAnyOrUnknown(...)`: 7 branches
- `checkTypeNode`: 2 branches
- `checkCallTypes`: 6 branches
- `checkFunctionRetType`: 4 branches
- `checkAssertionOrAssignTypes`: 6 branches
- `checkNodeTypes`: 9 branches
- `checkTypesAndPromises`: 8 branches

Let's check `quality-checks.ts` (`<= 10` branches per function):
- `isFuncLike`: 5 branches
- `isBranchNode`: 8 branches (`ts.isIfStatement(n) || ts.isConditionalExpression(n) || ts.isCaseClause(n) || ts.isCatchClause(n) || isLoop(n) || isLogicalBinary(n)`)
- `countFnMetrics`: 6 branches
- `endsWithReturnOrThrow`: 5 branches
- `checkBlockHygiene`: 9 branches (checks adjacent `const x = init; return x;` AND `statements > 35` / `branches > 12`)
- `checkIfAndArrowHygiene`: 9 branches (arrow `{ return }`, nested ternary, `if (c) return true; else return false;`, redundant `else` after `return`/`throw`, standalone string statement)
- `checkSecuritySinks`: 9 branches (`eval`, `new Function`, non-literal `new RegExp`, `shell: true`)
- `checkProtoSinks`: 6 branches (`__proto__`/`constructor`/`prototype` element access or property assignment)
- `checkObservability`: 10 branches (`empty catch`, `raw new Error` in `src/`, `console.*`/`process.stdout`/`Bun.stdout` outside allowlist)
- `checkProductAndTest`: 9 branches (`STUB_REGEX`, `"DYFR"` SSOT, `test.skip`/`it.todo`/`only`, assertion check in test callbacks)
- `checkQualityInSourceFile`: 8 branches

Let's check `pure-checks.ts` (`<= 10` branches per function):
- `getRootIdent`: 3 branches
- `isLocalMutableBinding`: 6 branches
- `checkPureAssignmentOrCall`: 8 branches
- `checkPureModuleOrFn`: 9 branches
- `elseIfDepth`: 3 branches
- `checkPureAndPolymorphism`: 9 branches
- `reportMultiFileUnionSwitches`: 3 branches

WAIT A SECOND!
Check `ts.Node` property access on `ts.isBinaryExpression(node)` when checking `logical` ops:
`node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken`.
Check `checkPureAssignmentOrCall`:
What counts as an assignment in TS AST?
`ts.isBinaryExpression(node)` where `node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment` (covers `=`, `+=`, `-=`, `??=`, etc.)!
And `ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)` with `PlusPlusToken` / `MinusMinusToken`!
And what if `node.left` is `ts.isPropertyAccessExpression` or `ts.isElementAccessExpression`? Get `root = getRootIdent(node.left)`. If `root !== null` and `!isLocalMutableBinding(root, enclosingFn, checker)`, FAIL (`pure-immutability`)!
Wait: what if `enclosingFn` is `null` (module scope)? Then `isLocalMutableBinding` returns `false` -> mutating module-scope property fails!
What if `root` is `ThisKeyword` inside a class method (`MemoryBaselineRing.put`)? `getRootIdent` returns `null` when it hits `ThisKeyword` (only returns `ts.Identifier`), so `this.ring.set(...)` on explicit stateful classes like `MemoryBaselineRing` stays legal, while `param.push(...)` or `moduleMap.set(...)` is caught immediately!
Wait: what if `MemoryBaselineRing.put` does `const entry = ...; this.cache.set(...)` vs `this.cache = ...`? Both have `ThisKeyword` at root -> legal!
What if a standalone function mutates a local variable `const out: string[] = []; out.push("a")`? `getRootIdent` returns `out`, `isLocalMutableBinding` sees `out` is a `VariableDeclaration` inside `enclosingFn` (NOT a `ParameterDeclaration`), returns `true` -> legal!
What if a standalone function mutates a parameter `param.items.push("a")` or `param.x = 1`? `getRootIdent` returns `param`, `isLocalMutableBinding` sees `param` is a `ParameterDeclaration` -> returns `false` -> CAUGHT (`pure-immutability`)!

Check ONE MORE case in `checkObservability`:
In `packages/*/src/**` and `examples/*/src/**`:
1. `throw new Error(...)`: check `ts.isThrowStatement(node) && ts.isNewExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Error"`.
2. `console.*` / `process.stdout` / `Bun.stdout`:
   Check `ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)`:
   - `(node.expression.text === "console")`
   - `(node.expression.text === "process" && node.name.text === "stdout")`
   - `(node.expression.text === "Bun" && node.name.text === "stdout")`
   Only allow if `TRANSPORT_CONSOLE_ALLOW.has(relPath)`!
   Wait: what if `packages/cli/src/index.ts` doesn't call `console` directly (only `channel.ts` and `render-*.ts` do)? Enforced! What about `examples/shop/src/index.ts`? `examples/shop` uses `serveCli`/`serveMcp` (doesn't touch `console` or `stdout` directly either!). What about `examples/stateful-sqlite/src/index.ts`? Uses `serveCli`/`serveMcp` too! Zero leak!

Check ONE MORE case in `checkProductAndTest`:
How do we detect `test.skip`, `it.todo`, `describe.skip`, `test.only`, `it.only`, `describe.only` AND assertion-less tests in `*.test.ts`?
Look:
1. If `ts.isPropertyAccessExpression(node)` inside `isTestFile`:
   If `ts.isIdentifier(node.expression)` in `new Set(["test", "it", "describe"])` and `node.name.text` in `new Set(["skip", "todo", "only"])`: FAIL (`no-skipped-tests`)!
2. If `ts.isCallExpression(node)` inside `isTestFile`:
   If `ts.isIdentifier(node.expression)` in `new Set(["test", "it"])`:
   Check argument `[1]` (or the first function-like argument `node.arguments.find(isFuncLike)`):
   Walk that callback (including nested helpers? Just check inside the test body for any `CallExpression` whose callee identifier or root name starts with `"expect"` or `"assert"`, e.g. `expect(...)`, `assertIdempotent(...)`, `assertLinear(...)`)!
   If 0 matching calls inside the test callback -> FAIL (`no-empty-tests`)!

Let's double check `scripts/gate.ts`:
Notice in original `scripts/gate.ts`:
`const rev = new TextDecoder().decode(proc.stdout).trim();` — Web-native `TextDecoder`, zero `Buffer`!
And in `runGate`:
- Collect all files (`collectFiles`).
- Check `fixComments`: if `true`, run `fixRepoComments` and exit.
- Otherwise build `ts.Program` ONCE (`ts.createProgram(parsed.fileNames, parsed.options)`).
- Check `checkNonTsComments(rootDir, allFiles, issues)`.
- Loop over `program.getSourceFiles()` (skipping `node_modules` and `dist`):
  - `checkSourceFileComments(sf, relPath, issues)`
  - `checkTypesAndPromises(sf, relPath, checker, typeCache, issues)`
  - `checkBoundariesInSourceFile(sf, rootDir, relPath, checker, edges, issues)`
  - `checkQualityInSourceFile(sf, relPath, issues)`
  - `checkPureAndPolymorphism(sf, relPath, checker, unionSwitches, issues)`
- Run `checkCycles(edges, issues)`, `reportMultiFileUnionSwitches(unionSwitches, issues)`, `checkPackageJsonDag(rootDir, allFiles, issues)`.

Check line count of `scripts/gate.ts`! ~85 lines!

Let's emit the remaining diffs right now, crystal-clear, zero bluff, zero comments, Day-1 canonical.```diff
--- /dev/null
+++ b/scripts/gate/boundaries.ts
@@ -0,0 +1,196 @@
+import { existsSync, readFileSync } from "node:fs";
+import { dirname, relative, resolve } from "node:path";
+import ts from "typescript";
+import {
+  ALLOWED_WORKSPACE_DEPS,
+  BANNED_NPM_DEPS,
+  FORBIDDEN_NODE_BARE,
+  FORBIDDEN_PURE_GLOBALS,
+  type GateIssue,
+  NATIVE_REPLACED_NODE_IMPORTS,
+  type PackageContext,
+  PURE_PACKAGE_DIRS,
+  addNodeIssue,
+} from "./types";
+
+export function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
+  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+  const [group, pkgDir] = rel.split("/");
+  if (group === "packages" && pkgDir !== undefined) {
+    return { key: `@dyffr/${pkgDir}`, root: resolve(rootDir, "packages", pkgDir), isPure: PURE_PACKAGE_DIRS.has(pkgDir) };
+  }
+  if (group === "examples" && pkgDir !== undefined) {
+    return { key: `examples/${pkgDir}`, root: resolve(rootDir, "examples", pkgDir), isPure: false };
+  }
+  return null;
+}
+
+function isTypeOnlyPosition(node: ts.Node): boolean {
+  let curr: ts.Node | undefined = node.parent;
+  while (curr !== undefined) {
+    if (ts.isTypeNode(curr)) return true;
+    curr = curr.parent;
+  }
+  return false;
+}
+
+function isPropertyOrDeclName(ident: ts.Identifier): boolean {
+  const parent = ident.parent;
+  if (parent === undefined) return false;
+  if (ts.isPropertyAccessExpression(parent) && parent.name === ident) return true;
+  if (ts.isPropertyAssignment(parent) && parent.name === ident) return true;
+  if ((ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === ident) return true;
+  if ((ts.isMethodSignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === ident) return true;
+  if (ts.isBindingElement(parent) && parent.propertyName === ident) return true;
+  return ts.getNameOfDeclaration(parent as ts.Declaration) === ident;
+}
+
+function resolveLocalTarget(rootDir: string, fromFile: string, specifier: string): string | null {
+  const base = resolve(dirname(fromFile), specifier);
+  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
+    if (existsSync(candidate)) return relative(rootDir, candidate).replaceAll("\\", "/");
+  }
+  return null;
+}
+
+function validateLocalImport(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  specNode: ts.Node,
+  specifier: string,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const target = resolveLocalTarget(rootDir, sf.fileName, specifier);
+  if (target !== null) {
+    const set = edges.get(relPath) ?? new Set<string>();
+    set.add(target);
+    edges.set(relPath, set);
+  }
+  if (pkg !== null && relative(pkg.root, resolve(dirname(sf.fileName), specifier)).replaceAll("\\", "/").startsWith("..")) {
+    addNodeIssue(sf, relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, issues);
+  }
+}
+
+function validateWorkspaceImport(
+  sf: ts.SourceFile,
+  relPath: string,
+  pkg: PackageContext | null,
+  specNode: ts.Node,
+  specifier: string,
+  issues: GateIssue[],
+): void {
+  if (specifier.split("/").length > 2) addNodeIssue(sf, relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, issues);
+  if (pkg === null) return;
+  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
+  if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
+    addNodeIssue(sf, relPath, specNode, "dag-boundary", `${pkg.key} must not depend on ${specifier}`, issues);
+  }
+}
+
+function validatePackageImport(
+  sf: ts.SourceFile,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  specNode: ts.Node,
+  specifier: string,
+  issues: GateIssue[],
+): void {
+  if (pkg !== null && pkg.isPure && inSrc) {
+    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
+    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
+      addNodeIssue(sf, relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${pkg.key}`, issues);
+      return;
+    }
+  }
+  if (inSrc && pkg?.key !== "@dyffr/store" && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
+    addNodeIssue(sf, relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, issues);
+  }
+}
+
+function validateSpecifier(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  specNode: ts.Node,
+  specifier: string,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  if (specifier.startsWith(".")) validateLocalImport(sf, rootDir, relPath, pkg, specNode, specifier, edges, issues);
+  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(sf, relPath, pkg, specNode, specifier, issues);
+  else validatePackageImport(sf, relPath, pkg, inSrc, specNode, specifier, issues);
+}
+
+function checkGlobalIdentifier(
+  sf: ts.SourceFile,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  node: ts.Identifier,
+  checker: ts.TypeChecker,
+  issues: GateIssue[],
+): void {
+  if (!inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
+  const isPureGlobal = pkg !== null && pkg.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
+  if (!isPureGlobal && node.text !== "Buffer") return;
+  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
+  const isLocal = pkg !== null && (decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
+  if (!isLocal) addNodeIssue(sf, relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", `forbidden global '${node.text}'`, issues);
+}
+
+function checkDynamicLoad(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  node: ts.CallExpression,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
+  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
+  if (!isDynImport && !isReq) return;
+  const arg = node.arguments[0];
+  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(sf, rootDir, relPath, pkg, inSrc, arg, arg.text, edges, issues);
+  else if (pkg !== null && pkg.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", issues);
+}
+
+export function checkBoundariesInSourceFile(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  checker: ts.TypeChecker,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const pkg = resolvePackageContext(rootDir, sf.fileName);
+  const relPkg = pkg !== null ? relative(pkg.root, sf.fileName).replaceAll("\\", "/") : "";
+  const inSrc = pkg !== null && (relPkg === "src" || relPkg.startsWith("src/"));
+  const visit = (node: ts.Node): void => {
+    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
+      validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
+    } else if (ts.isExportDeclaration(node)) {
+      if (node.exportClause === undefined) addNodeIssue(sf, relPath, node, "high-cohesion", "wildcard export * forbidden", issues);
+      if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
+        validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
+      }
+    } else if (ts.isCallExpression(node)) checkDynamicLoad(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
+    else if (pkg !== null && pkg.isPure && inSrc && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Math" && node.name.text === "random") {
+      addNodeIssue(sf, relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", issues);
+    } else if (ts.isIdentifier(node)) checkGlobalIdentifier(sf, relPath, pkg, inSrc, node, checker, issues);
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
+
+function visitCycle(node: string, edges: ReadonlyMap<string, ReadonlySet<string>>, color: Map<string, number>, issues: GateIssue[]): void {
+  color.set(node, 1);
+  for (const next of edges.get(node) ?? []) {
+    const c = color.get(next) ?? 0;
+    if (c === 1) issues.push({ file: node, line: 1, col: 1, rule: "no-circular-imports", message: `circular dependency -> ${next}` });
+    else if (c === 0) visitCycle(next, edges, color, issues);
+  }
+  color.set(node, 2);
+}
+
+export function checkCycles(edges: ReadonlyMap<string, ReadonlySet<string>>, issues: GateIssue[]): void {
+  const color = new Map<string, number>();
+  for (const file of edges.keys()) if ((color.get(file) ?? 0) === 0) visitCycle(file, edges, color, issues);
+}
+
+function readAllDepsFromPkgJson(pkgJsonPath: string): string[] {
+  const sf = ts.parseJsonText(pkgJsonPath, readFileSync(pkgJsonPath, "utf8"));
+  const stmt = sf.statements[0];
+  if (stmt === undefined || !ts.isExpressionStatement(stmt) || !ts.isObjectLiteralExpression(stmt.expression)) return [];
+  const deps: string[] = [];
+  const sections = new Set(["dependencies", "peerDependencies", "optionalDependencies"]);
+  for (const prop of stmt.expression.properties) {
+    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name) || !sections.has(prop.name.text)) continue;
+    if (!ts.isObjectLiteralExpression(prop.initializer)) continue;
+    for (const dep of prop.initializer.properties) if (ts.isPropertyAssignment(dep) && ts.isStringLiteral(dep.name)) deps.push(dep.name.text);
+  }
+  return deps;
+}
+
+export function checkPackageJsonDag(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    if (!rel.endsWith("/package.json")) continue;
+    const pkg = resolvePackageContext(rootDir, filePath);
+    if (pkg === null) continue;
+    const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
+    for (const dep of readAllDepsFromPkgJson(filePath)) {
+      if (BANNED_NPM_DEPS.has(dep)) issues.push({ file: rel, line: 1, col: 1, rule: "native-first", message: `banned non-native dep ${dep}` });
+      else if (dep.startsWith("@dyffr/") && allowed !== undefined && !allowed.includes(dep)) {
+        issues.push({ file: rel, line: 1, col: 1, rule: "dag-boundary", message: `${pkg.key} must not depend on ${dep}` });
+      }
+    }
+  }
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/type-checks.ts
@@ -0,0 +1,148 @@
+import ts from "typescript";
+import { type GateIssue, addNodeIssue } from "./types";
+
+const TRIVIAL_FLAGS: number =
+  ts.TypeFlags.StringLike |
+  ts.TypeFlags.NumberLike |
+  ts.TypeFlags.BooleanLike |
+  ts.TypeFlags.Void |
+  ts.TypeFlags.Undefined |
+  ts.TypeFlags.Null |
+  ts.TypeFlags.Never |
+  ts.TypeFlags.BigIntLike |
+  ts.TypeFlags.ESSymbolLike;
+
+function isObjectType(type: ts.Type): type is ts.ObjectType {
+  return (type.flags & ts.TypeFlags.Object) !== 0;
+}
+
+function isTypeReference(type: ts.Type): type is ts.TypeReference {
+  return isObjectType(type) && (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
+}
+
+function isUserDeclaredType(type: ts.Type): boolean {
+  const decls = (type.getSymbol() ?? type.aliasSymbol)?.getDeclarations();
+  if (decls === undefined || decls.length === 0) return true;
+  return decls.some((d) => !d.getSourceFile().fileName.includes("/node_modules/") && !d.getSourceFile().fileName.includes("\\node_modules\\"));
+}
+
+function checkTypeList(
+  types: readonly ts.Type[],
+  checker: ts.TypeChecker,
+  anchor: ts.Node,
+  seen: Set<ts.Type>,
+  cache: Map<ts.Type, "any" | "unknown">,
+): "any" | "unknown" | null {
+  for (const t of types) {
+    const hit = containsAnyOrUnknown(t, checker, anchor, seen, cache);
+    if (hit !== null) return hit;
+  }
+  return null;
+}
+
+function checkObjectMembers(
+  type: ts.ObjectType,
+  checker: ts.TypeChecker,
+  anchor: ts.Node,
+  seen: Set<ts.Type>,
+  cache: Map<ts.Type, "any" | "unknown">,
+): "any" | "unknown" | null {
+  for (const prop of checker.getPropertiesOfType(type)) {
+    const hit = containsAnyOrUnknown(checker.getTypeOfSymbolAtLocation(prop, anchor), checker, anchor, seen, cache);
+    if (hit !== null) return hit;
+  }
+  for (const indexInfo of checker.getIndexInfosOfType(type)) {
+    const hit = containsAnyOrUnknown(indexInfo.type, checker, anchor, seen, cache);
+    if (hit !== null) return hit;
+  }
+  for (const sig of checker.getSignaturesOfType(type, ts.SignatureKind.Call)) {
+    const retHit = containsAnyOrUnknown(checker.getReturnTypeOfSignature(sig), checker, anchor, seen, cache);
+    if (retHit !== null) return retHit;
+    const paramTypes = sig.getParameters().map((p) => checker.getTypeOfSymbolAtLocation(p, anchor));
+    const pHit = checkTypeList(paramTypes, checker, anchor, seen, cache);
+    if (pHit !== null) return pHit;
+  }
+  return null;
+}
+
+function containsAnyOrUnknown(
+  type: ts.Type,
+  checker: ts.TypeChecker,
+  anchor: ts.Node,
+  seen: Set<ts.Type>,
+  cache: Map<ts.Type, "any" | "unknown">,
+): "any" | "unknown" | null {
+  const cached = cache.get(type);
+  if (cached !== undefined) return cached;
+  if ((type.flags & TRIVIAL_FLAGS) !== 0 || seen.has(type)) return null;
+  seen.add(type);
+  if ((type.flags & ts.TypeFlags.Any) !== 0) return "any";
+  if ((type.flags & ts.TypeFlags.Unknown) !== 0) return "unknown";
+  let hit: "any" | "unknown" | null = null;
+  if (type.isUnionOrIntersection()) hit = checkTypeList(type.types, checker, anchor, seen, cache);
+  if (hit === null && type.aliasTypeArguments !== undefined) hit = checkTypeList(type.aliasTypeArguments, checker, anchor, seen, cache);
+  if (hit === null && isTypeReference(type)) hit = checkTypeList(checker.getTypeArguments(type), checker, anchor, seen, cache);
+  if (hit === null && isObjectType(type) && isUserDeclaredType(type)) hit = checkObjectMembers(type, checker, anchor, seen, cache);
+  if (hit !== null) cache.set(type, hit);
+  return hit;
+}
+
+function checkTypeNode(
+  sf: ts.SourceFile,
+  relPath: string,
+  checker: ts.TypeChecker,
+  node: ts.Node,
+  context: string,
+  cache: Map<ts.Type, "any" | "unknown">,
+  issues: GateIssue[],
+): void {
+  const found = containsAnyOrUnknown(checker.getTypeAtLocation(node), checker, node, new Set(), cache);
+  if (found !== null) addNodeIssue(sf, relPath, node, "no-any-or-unknown", `forbidden '${found}' type in ${context}`, issues);
+}
+
+function checkCallTypes(
+  sf: ts.SourceFile,
+  relPath: string,
+  checker: ts.TypeChecker,
+  node: ts.CallExpression | ts.NewExpression,
+  cache: Map<ts.Type, "any" | "unknown">,
+  issues: GateIssue[],
+): void {
+  checkTypeNode(sf, relPath, checker, node.expression, "call target", cache, issues);
+  for (const arg of node.arguments ?? []) checkTypeNode(sf, relPath, checker, arg, "call argument", cache, issues);
+  for (const typeArg of node.typeArguments ?? []) checkTypeNode(sf, relPath, checker, typeArg, "type argument", cache, issues);
+}
+
+function isThenable(type: ts.Type): boolean {
+  return type.isUnion() ? type.types.some(isThenable) : type.getProperty("then") !== undefined;
+}
+
+function checkSignatureAndDeclTypes(
+  sf: ts.SourceFile,
+  relPath: string,
+  checker: ts.TypeChecker,
+  node: ts.Node,
+  cache: Map<ts.Type, "any" | "unknown">,
+  issues: GateIssue[],
+): boolean {
+  if (ts.isVariableDeclaration(node) && !ts.isCatchClause(node.parent)) checkTypeNode(sf, relPath, checker, node, "variable declaration", cache, issues);
+  else if (ts.isParameter(node)) checkTypeNode(sf, relPath, checker, node, "parameter", cache, issues);
+  else if (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isIndexSignatureDeclaration(node)) {
+    checkTypeNode(sf, relPath, checker, node, "property/index signature", cache, issues);
+  } else if (ts.is

Two structural fixes prevent scaffolding friction and AI slop without opening loopholes:

1. **Scaffold latch (`"dyffrScaffold": true` in `package.json`):** Hard invariants (`no-comments`, `no-any-or-unknown`, `pure-core-zero-io`, `dag-boundary`, `no-circular-imports`, `no-floating-promises`, `native-first`, `no-silent-stubs`) stay **fatal on Day 1**. Only `TODO` / `throw new UnimplementedError(...)` and `knip` dead-code ignores are permitted inside workspaces explicitly stamped `"dyffrScaffold": true`—and `scripts/gate.ts --strict` rejects any remaining scaffold flag. Silent fake returns (`() => {}`, `{ return null; }`) stay banned everywhere so scaffolding fails loudly instead of faking success.
2. **Anti-AI-slop enforcement (`test-checks.ts`, `test-preload.ts`, `test-invariants.ts`):** Bans `mock`/`spyOn`/`mock.module`, tautology `expect(literal)`, identical-expression assertions `expect(f(x)).toBe(f(x))`, weak matchers (`.toBeDefined`, `.toBeTruthy`, `.toBeFalsy`, `.toBeTypeOf`), unguarded `expect` inside `catch` without `expect.assertions`, skipped/assertion-less tests, and verifies zero `cwd`/`process.env`/`tmpDir` residuals at test exit.

---

```diff
--- a/biome.json
+++ b/biome.json
@@ -14,7 +14,7 @@
     "enabled": true,
     "indentStyle": "space",
     "indentWidth": 2,
-    "lineWidth": 100
+    "lineWidth": 140
   },
   "linter": {
     "enabled": true,
@@ -26,20 +26,37 @@
         "noUnusedFunctionParameters": "error",
         "noUnusedPrivateClassMembers": "error"
       },
+      "performance": {
+        "noAccumulatingSpread": "error",
+        "noDelete": "error",
+        "noReExportAll": "error"
+      },
       "style": {
         "useImportType": "error",
         "useExportType": "error",
         "useConst": "error",
         "noVar": "error",
         "noParameterAssign": "error",
+        "useCollapsedElseIf": "error",
         "useNodejsImportProtocol": "error"
       },
       "suspicious": {
         "noExplicitAny": "error",
         "noImplicitAnyLet": "error",
         "noDoubleEquals": "error",
         "noAssignInExpressions": "error",
+        "noConsoleLog": "error",
+        "noGlobalAssign": "error",
         "noShadowRestrictedNames": "error",
         "noConfusingVoidType": "error"
       }
     }
-  }
+  },
+  "overrides": [
+    {
+      "include": ["scripts/**/*.ts"],
+      "linter": {
+        "rules": {
+          "suspicious": {
+            "noConsoleLog": "off"
+          }
+        }
+      }
+    }
+  ]
 }
```

```diff
--- a/tsconfig.base.json
+++ b/tsconfig.base.json
@@ -9,6 +9,7 @@
     "noUncheckedIndexedAccess": true,
     "exactOptionalPropertyTypes": true,
     "isolatedDeclarations": true,
+    "noPropertyAccessFromIndexSignature": true,
     "verbatimModuleSyntax": true,
     "noImplicitReturns": true,
     "noFallthroughCasesInSwitch": true,
```

```diff
--- a/bunfig.toml
+++ b/bunfig.toml
@@ -1,4 +1,5 @@
 [test]
 coverage = true
 coverageThreshold = 0.90
 timeout = 10000
+preload = ["./scripts/test-preload.ts"]
```

```diff
--- a/package.json
+++ b/package.json
@@ -9,7 +9,9 @@
     "typecheck": "tsc --noEmit -p tsconfig.base.json",
     "lint:biome": "biome check .",
     "lint:gate": "bun run scripts/gate.ts",
-    "lint": "bun run lint:biome && bun run lint:gate",
+    "lint:dead": "knip --no-progress",
+    "lint:dry": "jscpd --config .jscpd.json",
+    "lint": "bun run lint:biome && bun run lint:gate && bun run lint:dead && bun run lint:dry",
     "comments:clean": "bun run scripts/gate.ts --fix-comments && biome check --write .",
     "build": "bun run scripts/build-packages.ts",
     "compile:shop": "bun build examples/shop/src/index.ts --compile --outfile dist/shop",
@@ -19,6 +21,8 @@
   "devDependencies": {
     "@biomejs/biome": "^1.9.0",
     "@types/bun": "latest",
+    "jscpd": "^4.0.5",
+    "knip": "^5.46.0",
     "typescript": "^5.7.0"
   }
 }
```

```diff
--- /dev/null
+++ b/knip.json
@@ -0,0 +1,19 @@
+{
+  "$schema": "https://unpkg.com/knip@5/schema.json",
+  "entry": [
+    "packages/*/src/index.ts",
+    "examples/*/src/index.ts",
+    "scripts/build-packages.ts",
+    "scripts/gate.ts",
+    "scripts/test-preload.ts",
+    "scripts/test-invariants.ts"
+  ],
+  "project": [
+    "packages/**/*.ts",
+    "examples/**/*.ts",
+    "scripts/**/*.ts"
+  ],
+  "ignore": [],
+  "ignoreDependencies": []
+}
```

```diff
--- /dev/null
+++ b/.jscpd.json
@@ -0,0 +1,15 @@
+{
+  "threshold": 0,
+  "minTokens": 50,
+  "minLines": 5,
+  "reporters": ["console"],
+  "format": ["typescript", "javascript"],
+  "path": ["."],
+  "ignore": [
+    "**/node_modules/**",
+    "**/dist/**",
+    "**/coverage/**",
+    "**/.git/**",
+    "**/docs/**",
+    "**/*.test.ts"
+  ]
+}
```

```diff
--- /dev/null
+++ b/.github/CODEOWNERS
@@ -0,0 +1,9 @@
+/tsconfig.base.json @maintainers
+/biome.json @maintainers
+/bunfig.toml @maintainers
+/knip.json @maintainers
+/.jscpd.json @maintainers
+/scripts/gate.ts @maintainers
+/scripts/gate/ @maintainers
+/.github/ @maintainers
+/docs/ @maintainers
```

```diff
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -16,7 +16,9 @@
   gate:
     runs-on: ubuntu-latest
     steps:
-      - uses: actions/checkout@v4
+      - uses: actions/checkout@v4
+        with:
+          fetch-depth: ${{ github.event_name == 'pull_request' && 0 || 1 }}
       - uses: oven-sh/setup-bun@v2
         with:
           bun-version: canary
@@ -31,7 +33,17 @@
       - run: bun audit --audit-level=high
       - run: bun run lint:biome
       - run: bun run lint:gate
+      - run: bun run lint:dead
+      - run: bun run lint:dry
       - run: bun run typecheck
+      - if: github.event_name == 'pull_request'
+        run: |
+          BASE="origin/${{ github.base_ref }}"
+          BASE_COV=$(git show "$BASE:bunfig.toml" | sed -n 's/^coverageThreshold = //p')
+          CURR_COV=$(sed -n 's/^coverageThreshold = //p' bunfig.toml)
+          bun -e "if (Number('$CURR_COV') < Number('$BASE_COV')) process.exit(1)"
+          if git diff "$BASE...HEAD" -- 'packages/*/src/**/*.ts' 'examples/*/src/**/*.ts' | grep -E '^\+.*export .*(V2|Legacy|Old|Compat)\b'; then exit 1; fi
 
   test:
     needs: gate
@@ -70,3 +82,16 @@
       - run: bun run build
       - run: bun run compile:shop
       - run: test -x dist/shop
+      - run: |
+          H1=$(bun -e 'import { Glob } from "bun"; const h = new Bun.CryptoHasher("sha256"); for (const p of [...new Glob("packages/*/dist/**/*").scanSync({ cwd: ".", onlyFiles: true })].toSorted().concat(["dist/shop"])) { h.update(p); h.update(await Bun.file(p).bytes()); } console.log(h.digest("hex"));')
+          bun run build
+          bun run compile:shop
+          H2=$(bun -e 'import { Glob } from "bun"; const h = new Bun.CryptoHasher("sha256"); for (const p of [...new Glob("packages/*/dist/**/*").scanSync({ cwd: ".", onlyFiles: true })].toSorted().concat(["dist/shop"])) { h.update(p); h.update(await Bun.file(p).bytes()); } console.log(h.digest("hex"));')
+          test "$H1" = "$H2"
+          test -z "$(git status --porcelain)"
+          SIZE=$(bun -e 'console.log(Bun.file("dist/shop").size)')
+          test "$SIZE" -lt 125829120
+          OUT=$(./dist/shop --__dyffr_invalid_flag__ 2>/tmp/shop.err || echo "EXIT:$?")
+          echo "$OUT" | grep -q "^EXIT:[1-9]"
+          test -z "$(printf "%s" "$OUT" | sed '/^EXIT:/d')"
+          bun -e 'const e = JSON.parse(await Bun.file("/tmp/shop.err").text()); if (!e.code || !e.trace_id) process.exit(1);'
```

```diff
--- /dev/null
+++ b/scripts/test-preload.ts
@@ -0,0 +1,27 @@
+import { readdirSync } from "node:fs";
+import { tmpdir } from "node:os";
+
+process.env["TZ"] = "UTC";
+const baseCwd = process.cwd();
+const snapEnv = (): string => Object.keys(process.env).toSorted().map((k) => `${k}=${process.env[k] ?? ""}`).join("\0");
+const baseEnv = snapEnv();
+
+process.on("uncaughtException", (error: Error, origin: NodeJS.UncaughtExceptionOrigin): void => {
+  console.error(`[fatal:${origin}]`, error);
+  process.exit(1);
+});
+
+process.on("exit", (code: number): void => {
+  if (code !== 0) return;
+  if (process.cwd() !== baseCwd) {
+    console.error(`test-residual: cwd mutated from ${baseCwd} to ${process.cwd()}`);
+    process.exitCode = 1;
+  }
+  if (snapEnv() !== baseEnv) {
+    console.error("test-residual: process.env leaked across test run");
+    process.exitCode = 1;
+  }
+  const leaked = readdirSync(tmpdir()).filter((name) => name.startsWith("dyffr-test-"));
+  if (leaked.length > 0) {
+    console.error(`test-residual: leaked temp dirs: ${leaked.join(", ")}`);
+    process.exitCode = 1;
+  }
+});
```

```diff
--- /dev/null
+++ b/scripts/test-invariants.ts
@@ -0,0 +1,57 @@
+import { expect } from "bun:test";
+import { mkdtempSync, rmSync } from "node:fs";
+import { tmpdir } from "node:os";
+import { join } from "node:path";
+
+export function deepFreeze<T extends object>(value: T): T {
+  for (const key of Object.keys(value) as Array<keyof T>) {
+    const child = value[key];
+    if (typeof child === "object" && child !== null) deepFreeze(child);
+  }
+  Object.freeze(value);
+  return value;
+}
+
+export async function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
+  const dir = mkdtempSync(join(tmpdir(), "dyffr-test-"));
+  try {
+    return await fn(dir);
+  } finally {
+    rmSync(dir, { recursive: true, force: true });
+  }
+}
+
+export async function assertIdempotent<TIn extends object, TOut>(fn: (input: TIn) => TOut | Promise<TOut>, input: TIn): Promise<TOut> {
+  const frozen = deepFreeze(input);
+  const first = await fn(frozen);
+  expect(await fn(frozen)).toStrictEqual(first);
+  const [c1, c2] = await Promise.all([fn(frozen), fn(frozen)]);
+  expect(c1).toStrictEqual(first);
+  expect(c2).toStrictEqual(first);
+  return first;
+}
+
+export function assertRoundTrip<T extends object, TWire>(encode: (v: T) => TWire, decode: (w: TWire) => T, value: T): void {
+  const frozen = deepFreeze(value);
+  expect(decode(encode(frozen))).toStrictEqual(frozen);
+}
+
+export async function assertLinear<TSmall, TLarge, TResult>(
+  fn: (input: TSmall | TLarge) => TResult | Promise<TResult>,
+  smallInput: TSmall,
+  largeInput: TLarge,
+  maxRatio = 25,
+): Promise<void> {
+  await fn(smallInput);
+  let smallBest = Number.POSITIVE_INFINITY;
+  let largeBest = Number.POSITIVE_INFINITY;
+  for (let i = 0; i < 3; i++) {
+    const t0 = Bun.nanoseconds();
+    await fn(smallInput);
+    smallBest = Math.min(smallBest, Math.max(1, Bun.nanoseconds() - t0));
+    const t1 = Bun.nanoseconds();
+    await fn(largeInput);
+    largeBest = Math.min(largeBest, Bun.nanoseconds() - t1);
+  }
+  expect(largeBest / smallBest).toBeLessThan(maxRatio);
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/types.ts
@@ -0,0 +1,168 @@
+import type ts from "typescript";
+
+export interface GateIssue {
+  file: string;
+  line: number;
+  col: number;
+  rule: string;
+  message: string;
+}
+
+export interface PackageContext {
+  key: string;
+  dirPrefix: string;
+  root: string;
+  isPure: boolean;
+}
+
+export const PURE_PACKAGE_DIRS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle"]);
+
+export const TRANSPORT_CONSOLE_ALLOW: ReadonlySet<string> = new Set([
+  "packages/cli/src/channel.ts",
+  "packages/cli/src/render-compact.ts",
+  "packages/cli/src/render-human.ts",
+  "packages/cli/src/render-json.ts",
+  "packages/mcp/src/stdio.ts",
+  "packages/mcp/src/http.ts",
+]);
+
+export const FORBIDDEN_PURE_GLOBALS: ReadonlySet<string> = new Set([
+  "Bun",
+  "Buffer",
+  "Date",
+  "Function",
+  "WebSocket",
+  "XMLHttpRequest",
+  "clearImmediate",
+  "clearInterval",
+  "clearTimeout",
+  "console",
+  "crypto",
+  "eval",
+  "fetch",
+  "globalThis",
+  "performance",
+  "process",
+  "require",
+  "setImmediate",
+  "setInterval",
+  "setTimeout",
+]);
+
+export const FORBIDDEN_NODE_BARE: ReadonlySet<string> = new Set([
+  "buffer",
+  "child_process",
+  "crypto",
+  "dgram",
+  "events",
+  "fs",
+  "fs/promises",
+  "http",
+  "https",
+  "net",
+  "os",
+  "path",
+  "stream",
+  "timers",
+  "timers/promises",
+  "url",
+  "util",
+  "worker_threads",
+]);
+
+export const NATIVE_REPLACED_NODE_IMPORTS: ReadonlySet<string> = new Set([
+  "buffer",
+  "child_process",
+  "crypto",
+  "http",
+  "https",
+  "node:buffer",
+  "node:child_process",
+  "node:crypto",
+  "node:http",
+  "node:https",
+]);
+
+export const BANNED_NPM_DEPS: ReadonlySet<string> = new Set([
+  "@aws-sdk/client-s3",
+  "axios",
+  "better-sqlite3",
+  "chalk",
+  "chokidar",
+  "commander",
+  "date-fns",
+  "dayjs",
+  "dotenv",
+  "express",
+  "fast-glob",
+  "fastify",
+  "fs-extra",
+  "glob",
+  "got",
+  "hono",
+  "ioredis",
+  "kleur",
+  "koa",
+  "lodash",
+  "lodash-es",
+  "minimist",
+  "mkdirp",
+  "moment",
+  "nanoid",
+  "node-fetch",
+  "ora",
+  "redis",
+  "rimraf",
+  "sqlite3",
+  "underscore",
+  "undici",
+  "uuid",
+  "ws",
+  "yargs",
+]);
+
+export const MUTATING_METHODS: ReadonlySet<string> = new Set([
+  "add",
+  "clear",
+  "copyWithin",
+  "delete",
+  "fill",
+  "pop",
+  "push",
+  "reverse",
+  "set",
+  "shift",
+  "sort",
+  "splice",
+  "unshift",
+]);
+
+export const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
+export const WEAK_MATCHERS: ReadonlySet<string> = new Set(["toBeDefined", "toBeTruthy", "toBeFalsy", "toBeTypeOf"]);
+export const MOCK_TEST_IMPORTS: ReadonlySet<string> = new Set(["mock", "spyOn"]);
+export const SKIP_TEST_PROPS: ReadonlySet<string> = new Set(["skip", "todo", "only"]);
+
+export const ALLOWED_WORKSPACE_DEPS: Record<string, readonly string[]> = {
+  "@dyffr/codec": [],
+  "@dyffr/viewsig": ["@dyffr/codec"],
+  "@dyffr/merkle": ["@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/store": ["@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/store-redis": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/store-s3": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/wal": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/gate": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
+  "@dyffr/cli": ["@dyffr/viewsig"],
+  "@dyffr/mcp": ["@dyffr/viewsig"],
+  "@dyffr/sdk": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/merkle", "@dyffr/store", "@dyffr/wal", "@dyffr/gate"],
+  "examples/shop": ["@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp", "@dyffr/codec", "@dyffr/viewsig"],
+  "examples/stateful-sqlite": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/cli", "@dyffr/mcp"],
+};
+
+export function isProductSrc(relPath: string): boolean {
+  const [group, , dir] = relPath.split("/");
+  return (group === "packages" || group === "examples") && dir === "src";
+}
+
+export function isTestPath(relPath: string): boolean {
+  return relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts");
+}
+
+export function lineColAt(content: string, offset: number): { line: number; col: number } {
+  let line = 1;
+  let lastNl = -1;
+  const limit = Math.min(offset, content.length);
+  for (let i = 0; i < limit; i++) {
+    if (content.charCodeAt(i) === 10) {
+      line++;
+      lastNl = i;
+    }
+  }
+  return { line, col: limit - lastNl };
+}
+
+export function addNodeIssue(sf: ts.SourceFile, relPath: string, node: ts.Node, rule: string, message: string, issues: GateIssue[]): void {
+  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
+  issues.push({ file: relPath, line: pos.line + 1, col: pos.character + 1, rule, message });
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/comments.ts
@@ -0,0 +1,206 @@
+import { readFileSync, writeFileSync } from "node:fs";
+import { extname, relative } from "node:path";
+import ts from "typescript";
+import { type GateIssue, lineColAt } from "./types";
+
+export interface CommentSpan {
+  pos: number;
+  end: number;
+}
+
+interface HashCommentHit {
+  line: number;
+  col: number;
+  commentStart: number;
+}
+
+interface LineSpan {
+  triple: "" | "'''" | '"""';
+  quote: "" | "'" | '"';
+  escaped: boolean;
+}
+
+const TS_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
+const HASH_EXTS: ReadonlySet<string> = new Set([".yml", ".yaml", ".toml"]);
+
+function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
+  if (ts.isJSDoc(node)) return;
+  const children = node.getChildren(sf);
+  if (children.length === 0) {
+    if (node.kind !== ts.SyntaxKind.SyntaxList) out.push(node);
+    return;
+  }
+  for (const child of children) collectLeafTokens(child, sf, out);
+}
+
+export function findTsCommentsInSourceFile(sf: ts.SourceFile): CommentSpan[] {
+  const tokens: ts.Node[] = [];
+  collectLeafTokens(sf, sf, tokens);
+  const byPos = new Map<number, CommentSpan>();
+  const addRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
+    if (ranges === undefined) return;
+    for (const range of ranges) if (!byPos.has(range.pos)) byPos.set(range.pos, { pos: range.pos, end: range.end });
+  };
+  for (const token of tokens) {
+    addRanges(ts.getLeadingCommentRanges(sf.text, token.pos));
+    addRanges(ts.getTrailingCommentRanges(sf.text, token.end));
+  }
+  return [...byPos.values()].toSorted((a, b) => a.pos - b.pos);
+}
+
+function isIdentChar(ch: string | undefined): boolean {
+  return ch !== undefined && /^[A-Za-z0-9_$]$/.test(ch);
+}
+
+function needsSpaceBetween(prevChar: string | undefined, nextChar: string | undefined): boolean {
+  if (isIdentChar(prevChar) && isIdentChar(nextChar)) return true;
+  if ((prevChar === "+" && nextChar === "+") || (prevChar === "-" && nextChar === "-")) return true;
+  return (prevChar === "/" && (nextChar === "/" || nextChar === "*")) || (prevChar === "*" && nextChar === "/");
+}
+
+function cleanupTouchedLines(joined: string, touchedLines: ReadonlySet<number>): string {
+  const lines = joined.split("\n");
+  const out: string[] = [];
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    if (!touchedLines.has(idx)) {
+      out.push(line);
+      continue;
+    }
+    const hasCr = line.endsWith("\r");
+    const trimmed = (hasCr ? line.slice(0, -1) : line).replace(/[ \t]+$/, "");
+    if (trimmed !== "") out.push(hasCr ? `${trimmed}\r` : trimmed);
+  }
+  return out.join("\n");
+}
+
+function stripTsComments(content: string, spans: readonly CommentSpan[]): string {
+  if (spans.length === 0) return content;
+  const chunks: string[] = [];
+  const touchedLines = new Set<number>();
+  let cursor = 0;
+  let currentLine = 0;
+  for (const span of spans) {
+    if (span.pos < cursor) continue;
+    const kept = content.slice(cursor, span.pos);
+    chunks.push(kept);
+    for (let i = 0; i < kept.length; i++) if (kept.charCodeAt(i) === 10) currentLine++;
+    touchedLines.add(currentLine);
+    if (!content.slice(span.pos, span.end).includes("\n") && needsSpaceBetween(content[span.pos - 1], content[span.end])) chunks.push(" ");
+    cursor = span.end;
+  }
+  chunks.push(content.slice(cursor));
+  return cleanupTouchedLines(chunks.join(""), touchedLines);
+}
+
+function isShellOrHookFile(relPath: string, ext: string): boolean {
+  return ext === ".sh" || relPath.startsWith(".githooks/");
+}
+
+function filterNonShebang(hits: readonly HashCommentHit[], content: string): HashCommentHit[] {
+  const hasShebang = (content.split("\n")[0] ?? "").startsWith("#!");
+  return hits.filter((hit) => !(hasShebang && hit.line === 1 && hit.commentStart === 0));
+}
+
+function matchTriple(line: string, i: number): "" | "'''" | '"""' {
+  if (line.startsWith('"""', i)) return '"""';
+  if (line.startsWith("'''", i)) return "'''";
+  return "";
+}
+
+function advanceQuotedChar(line: string, i: number, span: LineSpan): number {
+  const ch = line[i] ?? "";
+  if (span.triple !== "") {
+    if (line.startsWith(span.triple, i) && !(span.triple === '"""' && span.escaped)) {
+      span.triple = "";
+      span.escaped = false;
+      return 2;
+    }
+    span.escaped = ch === "\\" && !span.escaped;
+    return 0;
+  }
+  if (ch === span.quote && !(span.quote === '"' && span.escaped)) span.quote = "";
+  span.escaped = span.quote === '"' && ch === "\\" && !span.escaped;
+  return 0;
+}
+
+function findHashCommentInLine(line: string, state: { triple: "" | "'''" | '"""' }): number | null {
+  const span: LineSpan = { triple: state.triple, quote: "", escaped: false };
+  for (let i = 0; i < line.length; i++) {
+    if (span.triple !== "" || span.quote !== "") {
+      i += advanceQuotedChar(line, i, span);
+      continue;
+    }
+    const triple = matchTriple(line, i);
+    if (triple !== "") {
+      span.triple = triple;
+      i += 2;
+      continue;
+    }
+    const ch = line[i] ?? "";
+    if (ch === '"' || ch === "'") span.quote = ch;
+    else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
+      state.triple = span.triple;
+      return i;
+    }
+  }
+  state.triple = span.triple;
+  return null;
+}
+
+function findHashComments(content: string): HashCommentHit[] {
+  const lines = content.split("\n");
+  const hits: HashCommentHit[] = [];
+  const state: { triple: "" | "'''" | '"""' } = { triple: "" };
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    const colIdx = findHashCommentInLine(line.endsWith("\r") ? line.slice(0, -1) : line, state);
+    if (colIdx !== null) hits.push({ line: idx + 1, col: colIdx + 1, commentStart: colIdx });
+  }
+  return hits;
+}
+
+function stripHashComments(content: string, preserveShebang: boolean): string {
+  const lines = content.split("\n");
+  const state: { triple: "" | "'''" | '"""' } = { triple: "" };
+  const out: string[] = [];
+  for (let idx = 0; idx < lines.length; idx++) {
+    const line = lines[idx];
+    if (line === undefined) continue;
+    if (preserveShebang && idx === 0 && line.startsWith("#!")) {
+      out.push(line);
+      continue;
+    }
+    const hasCr = line.endsWith("\r");
+    const body = hasCr ? line.slice(0, -1) : line;
+    const colIdx = findHashCommentInLine(body, state);
+    if (colIdx === null) {
+      out.push(line);
+      continue;
+    }
+    const before = body.slice(0, colIdx).replace(/[ \t]+$/, "");
+    if (before !== "") out.push(hasCr ? `${before}\r` : before);
+  }
+  return out.join("\n");
+}
+
+function checkHashHits(rel: string, content: string, shell: boolean, issues: GateIssue[]): void {
+  const raw = findHashComments(content);
+  const hits = shell ? filterNonShebang(raw, content) : raw;
+  for (const hit of hits) issues.push({ file: rel, line: hit.line, col: hit.col, rule: "no-comments", message: "comments forbidden" });
+}
+
+export function checkNonTsComments(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    const ext = extname(filePath);
+    if (TS_EXTS.has(ext)) continue;
+    const content = readFileSync(filePath, "utf8");
+    if (ext === ".json") {
+      try {
+        JSON.parse(content);
+      } catch {
+        issues.push({ file: rel, line: 1, col: 1, rule: "no-comments", message: "invalid JSON or comment in .json file" });
+      }
+      continue;
+    }
+    const shell = isShellOrHookFile(rel, ext);
+    if (HASH_EXTS.has(ext) || shell) checkHashHits(rel, content, shell, issues);
+  }
+}
+
+export function checkSourceFileComments(sf: ts.SourceFile, rel: string, issues: GateIssue[]): void {
+  for (const span of findTsCommentsInSourceFile(sf)) {
+    const pos = lineColAt(sf.text, span.pos);
+    issues.push({ file: rel, line: pos.line, col: pos.col, rule: "no-comments", message: "comments forbidden" });
+  }
+}
+
+export function fixRepoComments(rootDir: string, files: readonly string[], issues: GateIssue[]): number {
+  let cleaned = 0;
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    const ext = extname(filePath);
+    const content = readFileSync(filePath, "utf8");
+    if (TS_EXTS.has(ext)) {
+      const spans = findTsCommentsInSourceFile(ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true));
+      if (spans.length === 0) continue;
+      const stripped = stripTsComments(content, spans);
+      if (stripped !== content) {
+        writeFileSync(filePath, stripped, "utf8");
+        cleaned++;
+      }
+      checkSourceFileComments(ts.createSourceFile(filePath, stripped, ts.ScriptTarget.ESNext, true), rel, issues);
+      continue;
+    }
+    const shell = isShellOrHookFile(rel, ext);
+    if (!HASH_EXTS.has(ext) && !shell) continue;
+    const hits = shell ? filterNonShebang(findHashComments(content), content) : findHashComments(content);
+    if (hits.length === 0) continue;
+    const stripped = stripHashComments(content, shell);
+    if (stripped !== content) {
+      writeFileSync(filePath, stripped, "utf8");
+      cleaned++;
+    }
+    checkHashHits(rel, stripped, shell, issues);
+  }
+  return cleaned;
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/boundaries.ts
@@ -0,0 +1,229 @@
+import { existsSync, readFileSync } from "node:fs";
+import { dirname, relative, resolve } from "node:path";
+import ts from "typescript";
+import {
+  ALLOWED_WORKSPACE_DEPS,
+  BANNED_NPM_DEPS,
+  FORBIDDEN_NODE_BARE,
+  FORBIDDEN_PURE_GLOBALS,
+  type GateIssue,
+  NATIVE_REPLACED_NODE_IMPORTS,
+  type PackageContext,
+  PURE_PACKAGE_DIRS,
+  addNodeIssue,
+} from "./types";
+
+export function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
+  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+  const [group, pkgDir] = rel.split("/");
+  if (group === "packages" && pkgDir !== undefined) {
+    return { key: `@dyffr/${pkgDir}`, dirPrefix: `packages/${pkgDir}`, root: resolve(rootDir, "packages", pkgDir), isPure: PURE_PACKAGE_DIRS.has(pkgDir) };
+  }
+  if (group === "examples" && pkgDir !== undefined) {
+    return { key: `examples/${pkgDir}`, dirPrefix: `examples/${pkgDir}`, root: resolve(rootDir, "examples", pkgDir), isPure: false };
+  }
+  return null;
+}
+
+function isTypeOnlyPosition(node: ts.Node): boolean {
+  let curr: ts.Node | undefined = node.parent;
+  while (curr !== undefined) {
+    if (ts.isTypeNode(curr)) return true;
+    curr = curr.parent;
+  }
+  return false;
+}
+
+function isPropertyOrDeclName(ident: ts.Identifier): boolean {
+  const parent = ident.parent;
+  if (parent === undefined) return false;
+  if (ts.isPropertyAccessExpression(parent) && parent.name === ident) return true;
+  if (ts.isPropertyAssignment(parent) && parent.name === ident) return true;
+  if ((ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === ident) return true;
+  if ((ts.isMethodSignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === ident) return true;
+  if (ts.isBindingElement(parent) && parent.propertyName === ident) return true;
+  return ts.getNameOfDeclaration(parent as ts.Declaration) === ident;
+}
+
+function resolveLocalTarget(rootDir: string, fromFile: string, specifier: string): string | null {
+  const base = resolve(dirname(fromFile), specifier);
+  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
+    if (existsSync(candidate)) return relative(rootDir, candidate).replaceAll("\\", "/");
+  }
+  return null;
+}
+
+function validateLocalImport(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  specNode: ts.Node,
+  specifier: string,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const target = resolveLocalTarget(rootDir, sf.fileName, specifier);
+  if (target !== null) {
+    const set = edges.get(relPath) ?? new Set<string>();
+    set.add(target);
+    edges.set(relPath, set);
+  }
+  if (pkg !== null && relative(pkg.root, resolve(dirname(sf.fileName), specifier)).replaceAll("\\", "/").startsWith("..")) {
+    addNodeIssue(sf, relPath, specNode, "dag-boundary", `cross-package relative import '${specifier}' forbidden`, issues);
+  }
+}
+
+function validateWorkspaceImport(sf: ts.SourceFile, relPath: string, pkg: PackageContext | null, specNode: ts.Node, specifier: string, issues: GateIssue[]): void {
+  if (specifier.split("/").length > 2) addNodeIssue(sf, relPath, specNode, "dag-boundary", `subpath import '${specifier}' forbidden`, issues);
+  if (pkg === null) return;
+  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
+  if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
+    addNodeIssue(sf, relPath, specNode, "dag-boundary", `${pkg.key} must not depend on ${specifier}`, issues);
+  }
+}
+
+function validatePackageImport(
+  sf: ts.SourceFile,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  specNode: ts.Node,
+  specifier: string,
+  issues: GateIssue[],
+): void {
+  if (pkg !== null && pkg.isPure && inSrc) {
+    const isNodeOrBun = specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:");
+    if (isNodeOrBun || FORBIDDEN_NODE_BARE.has(specifier)) {
+      addNodeIssue(sf, relPath, specNode, "pure-core-zero-io", `forbidden import '${specifier}' in ${pkg.key}`, issues);
+      return;
+    }
+  }
+  if (inSrc && pkg?.key !== "@dyffr/store" && NATIVE_REPLACED_NODE_IMPORTS.has(specifier)) {
+    addNodeIssue(sf, relPath, specNode, "native-first", `use native Bun/Web API instead of '${specifier}'`, issues);
+  }
+}
+
+function validateSpecifier(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  specNode: ts.Node,
+  specifier: string,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  if (specifier.startsWith(".")) validateLocalImport(sf, rootDir, relPath, pkg, specNode, specifier, edges, issues);
+  else if (specifier.startsWith("@dyffr/")) validateWorkspaceImport(sf, relPath, pkg, specNode, specifier, issues);
+  else validatePackageImport(sf, relPath, pkg, inSrc, specNode, specifier, issues);
+}
+
+function checkGlobalIdentifier(
+  sf: ts.SourceFile,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  node: ts.Identifier,
+  checker: ts.TypeChecker,
+  issues: GateIssue[],
+): void {
+  if (!inSrc || isTypeOnlyPosition(node) || isPropertyOrDeclName(node)) return;
+  const isPureGlobal = pkg !== null && pkg.isPure && FORBIDDEN_PURE_GLOBALS.has(node.text);
+  if (!isPureGlobal && node.text !== "Buffer") return;
+  const decls = checker.getSymbolAtLocation(node)?.getDeclarations();
+  const isLocal = pkg !== null && (decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ?? false);
+  if (!isLocal) addNodeIssue(sf, relPath, node, isPureGlobal ? "pure-core-zero-io" : "native-first", `forbidden global '${node.text}'`, issues);
+}
+
+function checkDynamicLoad(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  pkg: PackageContext | null,
+  inSrc: boolean,
+  node: ts.CallExpression,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
+  const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require";
+  if (!isDynImport && !isReq) return;
+  const arg = node.arguments[0];
+  if (arg !== undefined && ts.isStringLiteral(arg)) validateSpecifier(sf, rootDir, relPath, pkg, inSrc, arg, arg.text, edges, issues);
+  else if (pkg !== null && pkg.isPure && inSrc) addNodeIssue(sf, relPath, node, "pure-core-zero-io", "dynamic import/require forbidden", issues);
+}
+
+export function checkBoundariesInSourceFile(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  checker: ts.TypeChecker,
+  edges: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const pkg = resolvePackageContext(rootDir, sf.fileName);
+  const relPkg = pkg !== null ? relative(pkg.root, sf.fileName).replaceAll("\\", "/") : "";
+  const inSrc = pkg !== null && (relPkg === "src" || relPkg.startsWith("src/"));
+  const visit = (node: ts.Node): void => {
+    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
+      validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
+    } else if (ts.isExportDeclaration(node)) {
+      if (node.exportClause === undefined) addNodeIssue(sf, relPath, node, "high-cohesion", "wildcard export * forbidden", issues);
+      if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
+        validateSpecifier(sf, rootDir, relPath, pkg, inSrc, node.moduleSpecifier, node.moduleSpecifier.text, edges, issues);
+      }
+    } else if (ts.isCallExpression(node)) checkDynamicLoad(sf, rootDir, relPath, pkg, inSrc, node, edges, issues);
+    else if (pkg !== null && pkg.isPure && inSrc && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Math" && node.name.text === "random") {
+      addNodeIssue(sf, relPath, node, "pure-core-zero-io", "Math.random forbidden in pure core", issues);
+    } else if (ts.isIdentifier(node)) checkGlobalIdentifier(sf, relPath, pkg, inSrc, node, checker, issues);
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
+
+function visitCycle(node: string, edges: ReadonlyMap<string, ReadonlySet<string>>, color: Map<string, number>, issues: GateIssue[]): void {
+  color.set(node, 1);
+  for (const next of edges.get(node) ?? []) {
+    const c = color.get(next) ?? 0;
+    if (c === 1) issues.push({ file: node, line: 1, col: 1, rule: "no-circular-imports", message: `circular dependency -> ${next}` });
+    else if (c === 0) visitCycle(next, edges, color, issues);
+  }
+  color.set(node, 2);
+}
+
+export function checkCycles(edges: ReadonlyMap<string, ReadonlySet<string>>, issues: GateIssue[]): void {
+  const color = new Map<string, number>();
+  for (const file of edges.keys()) if ((color.get(file) ?? 0) === 0) visitCycle(file, edges, color, issues);
+}
+
+function parseJsonObj(filePath: string): ts.ObjectLiteralExpression | null {
+  const sf = ts.parseJsonText(filePath, readFileSync(filePath, "utf8"));
+  const stmt = sf.statements[0];
+  return stmt !== undefined && ts.isExpressionStatement(stmt) && ts.isObjectLiteralExpression(stmt.expression) ? stmt.expression : null;
+}
+
+function readAllDepsFromPkgJson(obj: ts.ObjectLiteralExpression): string[] {
+  const deps: string[] = [];
+  const sections = new Set(["dependencies", "peerDependencies", "optionalDependencies"]);
+  for (const prop of obj.properties) {
+    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name) || !sections.has(prop.name.text)) continue;
+    if (!ts.isObjectLiteralExpression(prop.initializer)) continue;
+    for (const dep of prop.initializer.properties) if (ts.isPropertyAssignment(dep) && ts.isStringLiteral(dep.name)) deps.push(dep.name.text);
+  }
+  return deps;
+}
+
+export function collectScaffoldsAndCheckPkgJson(rootDir: string, files: readonly string[], strict: boolean, issues: GateIssue[]): Set<string> {
+  const scaffoldDirs = new Set<string>();
+  for (const filePath of files) {
+    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
+    if (!rel.endsWith("/package.json")) continue;
+    const pkg = resolvePackageContext(rootDir, filePath);
+    const obj = parseJsonObj(filePath);
+    if (pkg === null || obj === null) continue;
+    const hasScaffold = obj.properties.some((p) => ts.isPropertyAssignment(p) && ts.isStringLiteral(p.name) && p.name.text === "dyffrScaffold" && p.initializer.kind === ts.SyntaxKind.TrueKeyword);
+    if (hasScaffold) {
+      if (strict) issues.push({ file: rel, line: 1, col: 1, rule: "scaffold-not-allowed", message: `${pkg.key} retains dyffrScaffold under --strict` });
+      scaffoldDirs.add(pkg.dirPrefix);
+    }
+    const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
+    for (const dep of readAllDepsFromPkgJson(obj)) {
+      if (BANNED_NPM_DEPS.has(dep)) issues.push({ file: rel, line: 1, col: 1, rule: "native-first", message: `banned non-native dep ${dep}` });
+      else if (dep.startsWith("@dyffr/") && allowed !== undefined && !allowed.includes(dep)) {
+        issues.push({ file: rel, line: 1, col: 1, rule: "dag-boundary", message: `${pkg.key} must not depend on ${dep}` });
+      }
+    }
+  }
+  return scaffoldDirs;
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/type-checks.ts
@@ -0,0 +1,144 @@
+import ts from "typescript";
+import { type GateIssue, addNodeIssue } from "./types";
+
+const TRIVIAL_FLAGS: number =
+  ts.TypeFlags.StringLike |
+  ts.TypeFlags.NumberLike |
+  ts.TypeFlags.BooleanLike |
+  ts.TypeFlags.Void |
+  ts.TypeFlags.Undefined |
+  ts.TypeFlags.Null |
+  ts.TypeFlags.Never |
+  ts.TypeFlags.BigIntLike |
+  ts.TypeFlags.ESSymbolLike;
+
+function isObjectType(type: ts.Type): type is ts.ObjectType {
+  return (type.flags & ts.TypeFlags.Object) !== 0;
+}
+
+function isTypeReference(type: ts.Type): type is ts.TypeReference {
+  return isObjectType(type) && (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
+}
+
+function isUserDeclaredType(type: ts.Type): boolean {
+  const decls = (type.getSymbol() ?? type.aliasSymbol)?.getDeclarations();
+  if (decls === undefined || decls.length === 0) return true;
+  return decls.some((d) => !d.getSourceFile().fileName.includes("/node_modules/") && !d.getSourceFile().fileName.includes("\\node_modules\\"));
+}
+
+function checkTypeList(
+  types: readonly ts.Type[],
+  checker: ts.TypeChecker,
+  anchor: ts.Node,
+  seen: Set<ts.Type>,
+  cache: Map<ts.Type, "any" | "unknown">,
+): "any" | "unknown" | null {
+  for (const t of types) {
+    const hit = containsAnyOrUnknown(t, checker, anchor, seen, cache);
+    if (hit !== null) return hit;
+  }
+  return null;
+}
+
+function checkObjectMembers(
+  type: ts.ObjectType,
+  checker: ts.TypeChecker,
+  anchor: ts.Node,
+  seen: Set<ts.Type>,
+  cache: Map<ts.Type, "any" | "unknown">,
+): "any" | "unknown" | null {
+  for (const prop of checker.getPropertiesOfType(type)) {
+    const hit = containsAnyOrUnknown(checker.getTypeOfSymbolAtLocation(prop, anchor), checker, anchor, seen, cache);
+    if (hit !== null) return hit;
+  }
+  for (const indexInfo of checker.getIndexInfosOfType(type)) {
+    const hit = containsAnyOrUnknown(indexInfo.type, checker, anchor, seen, cache);
+    if (hit !== null) return hit;
+  }
+  for (const sig of checker.getSignaturesOfType(type, ts.SignatureKind.Call)) {
+    const retHit = containsAnyOrUnknown(checker.getReturnTypeOfSignature(sig), checker, anchor, seen, cache);
+    if (retHit !== null) return retHit;
+    const paramTypes = sig.getParameters().map((p) => checker.getTypeOfSymbolAtLocation(p, anchor));
+    const pHit = checkTypeList(paramTypes, checker, anchor, seen, cache);
+    if (pHit !== null) return pHit;
+  }
+  return null;
+}
+
+function containsAnyOrUnknown(
+  type: ts.Type,
+  checker: ts.TypeChecker,
+  anchor: ts.Node,
+  seen: Set<ts.Type>,
+  cache: Map<ts.Type, "any" | "unknown">,
+): "any" | "unknown" | null {
+  const cached = cache.get(type);
+  if (cached !== undefined) return cached;
+  if ((type.flags & TRIVIAL_FLAGS) !== 0 || seen.has(type)) return null;
+  seen.add(type);
+  if ((type.flags & ts.TypeFlags.Any) !== 0) return "any";
+  if ((type.flags & ts.TypeFlags.Unknown) !== 0) return "unknown";
+  let hit: "any" | "unknown" | null = null;
+  if (type.isUnionOrIntersection()) hit = checkTypeList(type.types, checker, anchor, seen, cache);
+  if (hit === null && type.aliasTypeArguments !== undefined) hit = checkTypeList(type.aliasTypeArguments, checker, anchor, seen, cache);
+  if (hit === null && isTypeReference(type)) hit = checkTypeList(checker.getTypeArguments(type), checker, anchor, seen, cache);
+  if (hit === null && isObjectType(type) && isUserDeclaredType(type)) hit = checkObjectMembers(type, checker, anchor, seen, cache);
+  if (hit !== null) cache.set(type, hit);
+  return hit;
+}
+
+function checkTypeNode(
+  sf: ts.SourceFile,
+  relPath: string,
+  checker: ts.TypeChecker,
+  node: ts.Node,
+  context: string,
+  cache: Map<ts.Type, "any" | "unknown">,
+  issues: GateIssue[],
+): void {
+  const found = containsAnyOrUnknown(checker.getTypeAtLocation(node), checker, node, new Set(), cache);
+  if (found !== null) addNodeIssue(sf, relPath, node, "no-any-or-unknown", `forbidden '${found}' type in ${context}`, issues);
+}
+
+function checkCallTypes(
+  sf: ts.SourceFile,
+  relPath: string,
+  checker: ts.TypeChecker,
+  node: ts.CallExpression | ts.NewExpression,
+  cache: Map<ts.Type, "any" | "unknown">,
+  issues: GateIssue[],
+): void {
+  checkTypeNode(sf, relPath, checker, node.expression, "call target", cache, issues);
+  for (const arg of node.arguments ?? []) checkTypeNode(sf, relPath, checker, arg, "call argument", cache, issues);
+  for (const typeArg of node.typeArguments ?? []) checkTypeNode(sf, relPath, checker, typeArg, "type argument", cache, issues);
+}
+
+function isThenable(type: ts.Type): boolean {
+  return type.isUnion() ? type.types.some(isThenable) : type.getProperty("then") !== undefined;
+}
+
+function checkDeclAndExprTypes(sf: ts.SourceFile, relPath: string, checker: ts.TypeChecker, node: ts.Node, cache: Map<ts.Type, "any" | "unknown">, issues: GateIssue[]): void {
+  if (ts.isVariableDeclaration(node) && !ts.isCatchClause(node.parent)) checkTypeNode(sf, relPath, checker, node, "variable declaration", cache, issues);
+  else if (ts.isParameter(node)) checkTypeNode(sf, relPath, checker, node, "parameter", cache, issues);
+  else if (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isIndexSignatureDeclaration(node)) {
+    checkTypeNode(sf, relPath, checker, node, "property/index signature", cache, issues);
+  } else if (ts.isTypeAliasDeclaration(node)) checkTypeNode(sf, relPath, checker, node, "type alias", cache, issues);
+  else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) {
+    checkTypeNode(sf, relPath, checker, node, "type assertion target", cache, issues);
+    checkTypeNode(sf, relPath, checker, node.expression, "type assertion source", cache, issues);
+  } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
+    checkTypeNode(sf, relPath, checker, node.expression, "property/element receiver", cache, issues);
+  }
+}
+
+function checkFunctionLikeType(sf: ts.SourceFile, relPath: string, checker: ts.TypeChecker, node: ts.SignatureDeclaration, cache: Map<ts.Type, "any" | "unknown">, issues: GateIssue[]): void {
+  const sig = checker.getSignatureFromDeclaration(node);
+  if (sig === undefined) return;
+  const found = containsAnyOrUnknown(checker.getReturnTypeOfSignature(sig), checker, node, new Set(), cache);
+  if (found !== null) addNodeIssue(sf, relPath, node, "no-any-or-unknown", `forbidden '${found}' return type`, issues);
+}
+
+export function checkTypesAndPromises(sf: ts.SourceFile, relPath: string, checker: ts.TypeChecker, cache: Map<ts.Type, "any" | "unknown">, issues: GateIssue[]): void {
+  const visit = (node: ts.Node): void => {
+    if (node.kind === ts.SyntaxKind.AnyKeyword) {
+      addNodeIssue(sf, relPath, node, "no-any-or-unknown", "explicit 'any' is forbidden", issues);
+      return;
+    }
+    if (node.kind === ts.SyntaxKind.UnknownKeyword) {
+      addNodeIssue(sf, relPath, node, "no-any-or-unknown", "explicit 'unknown' is forbidden", issues);
+      return;
+    }
+    if (ts.isExpressionStatement(node) && !ts.isVoidExpression(node.expression) && isThenable(checker.getTypeAtLocation(node.expression))) {
+      addNodeIssue(sf, relPath, node.expression, "no-floating-promises", "floating Promise must be awaited, returned, or void-prefixed", issues);
+    }
+    if (ts.isFunctionLike(node)) checkFunctionLikeType(sf, relPath, checker, node, cache, issues);
+    else if (ts.isCallExpression(node) || ts.isNewExpression(node)) checkCallTypes(sf, relPath, checker, node, cache, issues);
+    else checkDeclAndExprTypes(sf, relPath, checker, node, cache, issues);
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/quality-checks.ts
@@ -0,0 +1,223 @@
+import ts from "typescript";
+import {
+  FORBIDDEN_PROTO_KEYS,
+  type GateIssue,
+  TRANSPORT_CONSOLE_ALLOW,
+  addNodeIssue,
+  isProductSrc,
+  isTestPath,
+} from "./types";
+
+const STUB_PATTERN = /\b(?:TODO|FIXME|XXX|HACK)\b|not implemented/i;
+
+function isFuncLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
+  return (
+    ts.isFunctionDeclaration(node) ||
+    ts.isFunctionExpression(node) ||
+    ts.isArrowFunction(node) ||
+    ts.isMethodDeclaration(node) ||
+    ts.isGetAccessorDeclaration(node)
+  );
+}
+
+function isLogicalBinary(node: ts.Node): boolean {
+  if (!ts.isBinaryExpression(node)) return false;
+  const k = node.operatorToken.kind;
+  return k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken;
+}
+
+function isBranchNode(node: ts.Node): boolean {
+  if (ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isCaseClause(node) || ts.isCatchClause(node)) return true;
+  return ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || isLogicalBinary(node);
+}
+
+function countFnMetrics(body: ts.Node): { statements: number; branches: number } {
+  let statements = 0;
+  let branches = 1;
+  const walk = (node: ts.Node): void => {
+    if (isFuncLike(node)) return;
+    if (ts.isStatement(node) && !ts.isBlock(node)) statements++;
+    if (isBranchNode(node)) branches++;
+    ts.forEachChild(node, walk);
+  };
+  ts.forEachChild(body, walk);
+  return { statements, branches };
+}
+
+function endsWithReturnOrThrow(stmt: ts.Statement): boolean {
+  if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) return true;
+  if (!ts.isBlock(stmt) || stmt.statements.length === 0) return false;
+  const last = stmt.statements[stmt.statements.length - 1];
+  return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last));
+}
+
+function isSingleBoolReturn(stmt: ts.Statement): boolean {
+  if (ts.isReturnStatement(stmt) && stmt.expression !== undefined) {
+    return stmt.expression.kind === ts.SyntaxKind.TrueKeyword || stmt.expression.kind === ts.SyntaxKind.FalseKeyword;
+  }
+  if (!ts.isBlock(stmt) || stmt.statements.length !== 1) return false;
+  const only = stmt.statements[0];
+  return only !== undefined && isSingleBoolReturn(only);
+}
+
+function checkBlockControl(sf: ts.SourceFile, relPath: string, block: ts.Block, issues: GateIssue[]): void {
+  for (let i = 0; i + 1 < block.statements.length; i++) {
+    const curr = block.statements[i];
+    const next = block.statements[i + 1];
+    if (curr === undefined || next === undefined) continue;
+    if (!ts.isVariableStatement(curr) || !ts.isReturnStatement(next) || next.expression === undefined) continue;
+    const decl = curr.declarationList.declarations[0];
+    if (curr.declarationList.declarations.length !== 1 || decl === undefined || !ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
+    if (ts.isIdentifier(next.expression) && next.expression.text === decl.name.text) {
+      addNodeIssue(sf, relPath, curr, "fewest-loc", `inline return of '${decl.name.text}'`, issues);
+    }
+  }
+}
+
+function checkControlHygiene(sf: ts.SourceFile, relPath: string, node: ts.Node, issues: GateIssue[]): void {
+  if (ts.isBlock(node)) checkBlockControl(sf, relPath, node, issues);
+  if (ts.isArrowFunction(node) && ts.isBlock(node.body) && node.body.statements.length === 1) {
+    const only = node.body.statements[0];
+    if (only !== undefined && ts.isReturnStatement(only) && only.expression !== undefined) {
+      addNodeIssue(sf, relPath, node, "oneline-first", "use concise arrow expression without { return }", issues);
+    }
+  }
+  if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression)) {
+    addNodeIssue(sf, relPath, node, "no-comments", "standalone string statement forbidden", issues);
+  }
+  if (ts.isConditionalExpression(node) && (ts.isConditionalExpression(node.whenTrue) || ts.isConditionalExpression(node.whenFalse) || ts.isConditionalExpression(node.condition))) {
+    addNodeIssue(sf, relPath, node, "no-nested-ternary", "nested ternary forbidden", issues);
+  }
+  if (ts.isIfStatement(node) && node.elseStatement !== undefined) {
+    if (isSingleBoolReturn(node.thenStatement) && isSingleBoolReturn(node.elseStatement)) {
+      addNodeIssue(sf, relPath, node, "fewest-loc", "return boolean expression directly", issues);
+    } else if (endsWithReturnOrThrow(node.thenStatement)) {
+      addNodeIssue(sf, relPath, node.elseStatement, "fewest-loc", "redundant else after return/throw", issues);
+    }
+  }
+}
+
+function checkSecuritySinks(sf: ts.SourceFile, relPath: string, node: ts.Node, issues: GateIssue[]): void {
+  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "eval") {
+    addNodeIssue(sf, relPath, node, "security-sink", "eval forbidden", issues);
+  } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
+    if (node.expression.text === "Function") addNodeIssue(sf, relPath, node, "security-sink", "new Function forbidden", issues);
+    if (node.expression.text === "RegExp") {
+      const arg = node.arguments?.[0];
+      if (arg === undefined || (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg))) {
+        addNodeIssue(sf, relPath, node, "security-static-regex", "dynamic RegExp forbidden", issues);
+      }
+    }
+  } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "shell" && node.initializer.kind === ts.SyntaxKind.TrueKeyword) {
+    addNodeIssue(sf, relPath, node, "security-sink", "shell: true forbidden", issues);
+  }
+}
+
+function checkProtoAndCatch(sf: ts.SourceFile, relPath: string, node: ts.Node, issues: GateIssue[]): void {
+  if (ts.isCatchClause(node) && node.block.statements.length === 0) addNodeIssue(sf, relPath, node, "observability", "empty catch block forbidden", issues);
+  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && FORBIDDEN_PROTO_KEYS.has(node.argumentExpression.text)) {
+    addNodeIssue(sf, relPath, node, "security-proto", `forbidden proto key '${node.argumentExpression.text}'`, issues);
+  }
+  if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && FORBIDDEN_PROTO_KEYS.has(node.name.text)) {
+    addNodeIssue(sf, relPath, node, "security-proto", `forbidden proto key '${node.name.text}'`, issues);
+  }
+}
+
+function isTrivialStubReturn(body: ts.ConciseBody): boolean {
+  if (!ts.isBlock(body)) return body.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(body) && body.text === "undefined");
+  if (body.statements.length === 0) return true;
+  if (body.statements.length !== 1) return false;
+  const only = body.statements[0];
+  if (only === undefined || !ts.isReturnStatement(only) || only.expression === undefined) return false;
+  const e = only.expression;
+  if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined")) return true;
+  if (ts.isObjectLiteralExpression(e) && e.properties.length === 0) return true;
+  return ts.isArrayLiteralExpression(e) && e.elements.length === 0;
+}
+
+function checkSrcObservabilityAndStubs(sf: ts.SourceFile, relPath: string, node: ts.Node, inScaffold: boolean, issues: GateIssue[]): void {
+  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && !TRANSPORT_CONSOLE_ALLOW.has(relPath)) {
+    const isStdout = (node.expression.text === "process" || node.expression.text === "Bun") && node.name.text === "stdout";
+    if (node.expression.text === "console" || isStdout) addNodeIssue(sf, relPath, node, "observability-channel", "console/stdout restricted to transport adapters", issues);
+  }
+  if (ts.isThrowStatement(node) && ts.isNewExpression(node.expression) && ts.isIdentifier(node.expression.expression)) {
+    const errName = node.expression.expression.text;
+    if (errName === "Error") addNodeIssue(sf, relPath, node, "observability-error", "throw typed domain error instead of raw Error", issues);
+    if (!inScaffold && errName === "UnimplementedError") addNodeIssue(sf, relPath, node, "no-stubs", "UnimplementedError forbidden outside scaffold", issues);
+  }
+  if (!inScaffold && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && STUB_PATTERN.test(node.text)) {
+    addNodeIssue(sf, relPath, node, "no-stubs", "stub marker literal forbidden", issues);
+  }
+  if (ts.isStringLiteral(node) && node.text === "DYFR" && !relPath.startsWith("packages/codec/src/")) {
+    addNodeIssue(sf, relPath, node, "ssot-magic", "'DYFR' magic literal belongs solely in @dyffr/codec", issues);
+  }
+  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body !== undefined && isTrivialStubReturn(node.body)) {
+    addNodeIssue(sf, relPath, node, "no-silent-stubs", "silent stub/empty function forbidden; implement or throw UnimplementedError in scaffold", issues);
+  }
+}
+
+export function checkQualityInSourceFile(sf: ts.SourceFile, relPath: string, scaffoldDirs: ReadonlySet<string>, issues: GateIssue[]): void {
+  const lineLimit = isTestPath(relPath) ? 400 : 250;
+  const lines = sf.text.split("\n").length;
+  if (lines > lineLimit) issues.push({ file: relPath, line: lineLimit + 1, col: 1, rule: "srp-file-size", message: `file ${lines} lines exceeds ${lineLimit}` });
+  const inSrc = isProductSrc(relPath);
+  const inScaffold = [...scaffoldDirs].some((dir) => relPath.startsWith(`${dir}/`));
+  const visit = (node: ts.Node): void => {
+    if (isFuncLike(node) && node.body !== undefined) {
+      const { statements, branches } = countFnMetrics(node.body);
+      if (statements > 35) addNodeIssue(sf, relPath, node, "srp-fn-size", `function has ${statements} statements (max 35)`, issues);
+      if (branches > 12) addNodeIssue(sf, relPath, node, "srp-complexity", `function has ${branches} branches (max 12)`, issues);
+    }
+    checkControlHygiene(sf, relPath, node, issues);
+    checkSecuritySinks(sf, relPath, node, issues);
+    checkProtoAndCatch(sf, relPath, node, issues);
+    if (inSrc) checkSrcObservabilityAndStubs(sf, relPath, node, inScaffold, issues);
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/pure-checks.ts
@@ -0,0 +1,111 @@
+import ts from "typescript";
+import { type GateIssue, MUTATING_METHODS, addNodeIssue, isProductSrc } from "./types";
+import { resolvePackageContext } from "./boundaries";
+
+function getRootIdent(expr: ts.Expression): ts.Identifier | null {
+  let curr: ts.Expression = expr;
+  while (ts.isPropertyAccessExpression(curr) || ts.isElementAccessExpression(curr)) curr = curr.expression;
+  return ts.isIdentifier(curr) ? curr : null;
+}
+
+function enclosingFunction(node: ts.Node): ts.Node | null {
+  let curr: ts.Node | undefined = node.parent;
+  while (curr !== undefined) {
+    if (ts.isFunctionLike(curr)) return curr;
+    curr = curr.parent;
+  }
+  return null;
+}
+
+function isLocalMutableBinding(ident: ts.Identifier, fnScope: ts.Node | null, checker: ts.TypeChecker): boolean {
+  if (fnScope === null) return false;
+  const decls = checker.getSymbolAtLocation(ident)?.getDeclarations();
+  if (decls === undefined || decls.length === 0) return false;
+  return decls.every((d) => ts.isVariableDeclaration(d) && enclosingFunction(d) === fnScope);
+}
+
+function checkPureMutation(sf: ts.SourceFile, relPath: string, node: ts.Node, checker: ts.TypeChecker, issues: GateIssue[]): void {
+  const fnScope = enclosingFunction(node);
+  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
+    const root = (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) ? getRootIdent(node.left) : ts.isIdentifier(node.left) ? node.left : null;
+    if (root !== null && !isLocalMutableBinding(root, fnScope, checker)) addNodeIssue(sf, relPath, node, "pure-immutability", `non-local mutation of '${root.text}' forbidden`, issues);
+  }
+  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && MUTATING_METHODS.has(node.expression.name.text)) {
+    const root = getRootIdent(node.expression.expression);
+    if (root !== null && !isLocalMutableBinding(root, fnScope, checker)) {
+      addNodeIssue(sf, relPath, node, "pure-immutability", `mutating call '.${node.expression.name.text}' on non-local '${root.text}' forbidden`, issues);
+    }
+  }
+}
+
+function checkPureModuleOrFn(sf: ts.SourceFile, relPath: string, node: ts.Node, issues: GateIssue[]): void {
+  if (ts.isVariableStatement(node) && ts.isSourceFile(node.parent)) {
+    const isMutDecl = (node.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== ts.NodeFlags.Const;
+    if (isMutDecl) addNodeIssue(sf, relPath, node, "pure-no-module-state", "module-scope let/var forbidden in pure core", issues);
+    for (const d of node.declarationList.declarations) {
+      if (d.initializer !== undefined && ts.isNewExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && (d.initializer.expression.text === "Map" || d.initializer.expression.text === "Set")) {
+        addNodeIssue(sf, relPath, d, "pure-no-module-state", `module-scope new ${d.initializer.expression.text} forbidden in pure core`, issues);
+      }
+    }
+  }
+  if ((ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) && node.type !== undefined && node.type.kind === ts.SyntaxKind.VoidKeyword) {
+    addNodeIssue(sf, relPath, node, "pure-no-void-fn", "standalone pure functions must return a value, not void", issues);
+  }
+}
+
+function elseIfDepth(stmt: ts.IfStatement): number {
+  let depth = 1;
+  let curr: ts.Statement | undefined = stmt.elseStatement;
+  while (curr !== undefined && ts.isIfStatement(curr)) {
+    depth++;
+    curr = curr.elseStatement;
+  }
+  return depth;
+}
+
+function recordSwitchUnion(
+  node: ts.SwitchStatement,
+  relPath: string,
+  checker: ts.TypeChecker,
+  unionSwitches: Map<string, Set<string>>,
+): void {
+  const caseCount = node.caseBlock.clauses.filter((c) => ts.isCaseClause(c)).length;
+  if (caseCount < 3) return;
+  const exprType = checker.getTypeAtLocation(node.expression);
+  if (!exprType.isUnion()) return;
+  const sig = checker.typeToString(exprType);
+  const files = unionSwitches.get(sig) ?? new Set<string>();
+  files.add(relPath);
+  unionSwitches.set(sig, files);
+}
+
+export function checkPureAndPolymorphism(
+  sf: ts.SourceFile,
+  rootDir: string,
+  relPath: string,
+  checker: ts.TypeChecker,
+  unionSwitches: Map<string, Set<string>>,
+  issues: GateIssue[],
+): void {
+  const pkg = resolvePackageContext(rootDir, sf.fileName);
+  const inSrc = isProductSrc(relPath);
+  const isPureSrc = pkg !== null && pkg.isPure && inSrc;
+  if (!isPureSrc && !inSrc) return;
+  const visit = (node: ts.Node): void => {
+    if (isPureSrc) {
+      checkPureMutation(sf, relPath, node, checker, issues);
+      checkPureModuleOrFn(sf, relPath, node, issues);
+    }
+    if (inSrc && ts.isSwitchStatement(node)) recordSwitchUnion(node, relPath, checker, unionSwitches);
+    if (inSrc && ts.isIfStatement(node) && !(ts.isIfStatement(node.parent) && node.parent.elseStatement === node) && elseIfDepth(node) >= 4) {
+      addNodeIssue(sf, relPath, node, "prefer-polymorphism", "4+ branch if/else-if chain; use dispatch map or exhaustive switch", issues);
+    }
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
+
+export function reportMultiFileUnionSwitches(unionSwitches: ReadonlyMap<string, ReadonlySet<string>>, issues: GateIssue[]): void {
+  for (const [sig, files] of unionSwitches) {
+    if (files.size < 2) continue;
+    const first = [...files][0];
+    if (first !== undefined) issues.push({ file: first, line: 1, col: 1, rule: "prefer-polymorphism", message: `union (${sig}) switched across ${files.size} files; use dispatch table` });
+  }
+}
```

```diff
--- /dev/null
+++ b/scripts/gate/test-checks.ts
@@ -0,0 +1,115 @@
+import ts from "typescript";
+import { type GateIssue, MOCK_TEST_IMPORTS, SKIP_TEST_PROPS, WEAK_MATCHERS, addNodeIssue, isTestPath } from "./types";
+
+const TEST_RUNNERS: ReadonlySet<string> = new Set(["test", "it"]);
+const TEST_MODIFIABLE: ReadonlySet<string> = new Set(["test", "it", "describe"]);
+const EQUIVALENCE_MATCHERS: ReadonlySet<string> = new Set(["toBe", "toEqual", "toStrictEqual"]);
+
+function isLiteralExpr(node: ts.Expression): boolean {
+  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
+  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return true;
+  return ts.isIdentifier(node) && node.text === "undefined";
+}
+
+function isExpectCall(node: ts.Node): node is ts.CallExpression {
+  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "expect";
+}
+
+function hasAssertionsCountCall(body: ts.Node): boolean {
+  let found = false;
+  const walk = (n: ts.Node): void => {
+    if (found) return;
+    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)) {
+      if (n.expression.expression.text === "expect" && n.expression.name.text === "assertions") found = true;
+    }
+    ts.forEachChild(n, walk);
+  };
+  ts.forEachChild(body, walk);
+  return found;
+}
+
+function hasRealAssert(body: ts.Node): boolean {
+  let count = 0;
+  const walk = (n: ts.Node): void => {
+    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === "expect" || n.expression.text.startsWith("assert"))) count++;
+    ts.forEachChild(n, walk);
+  };
+  ts.forEachChild(body, walk);
+  return count > 0;
+}
+
+function isInsideCatch(node: ts.Node, stopAt: ts.Node): boolean {
+  let curr: ts.Node | undefined = node.parent;
+  while (curr !== undefined && curr !== stopAt) {
+    if (ts.isCatchClause(curr)) return true;
+    curr = curr.parent;
+  }
+  return false;
+}
+
+function checkExpectStatement(sf: ts.SourceFile, relPath: string, expectNode: ts.CallExpression, outerTest: ts.Node, hasAssertCount: boolean, issues: GateIssue[]): void {
+  const subject = expectNode.arguments[0];
+  if (subject !== undefined && isLiteralExpr(subject)) addNodeIssue(sf, relPath, expectNode, "no-fake-tests", "expect() subject cannot be a literal constant", issues);
+  if (isInsideCatch(expectNode, outerTest) && !hasAssertCount) {
+    addNodeIssue(sf, relPath, expectNode, "no-shallow-tests", "expect() in catch requires expect.assertions(N) or use .toThrow()", issues);
+  }
+  const outer = expectNode.parent;
+  if (!ts.isPropertyAccessExpression(outer) || !ts.isCallExpression(outer.parent)) return;
+  const matcher = outer.name.text;
+  if (WEAK_MATCHERS.has(matcher)) addNodeIssue(sf, relPath, outer, "no-shallow-tests", `weak matcher .${matcher}() forbidden; assert concrete value`, issues);
+  const rhs = outer.parent.arguments[0];
+  if (subject !== undefined && rhs !== undefined && EQUIVALENCE_MATCHERS.has(matcher) && subject.getText(sf) === rhs.getText(sf)) {
+    addNodeIssue(sf, relPath, outer.parent, "no-fake-tests", "tautological identical-side assertion forbidden", issues);
+  }
+}
+
+function checkTestImportsAndSkips(sf: ts.SourceFile, relPath: string, node: ts.Node, issues: GateIssue[]): void {
+  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "bun:test") {
+    const named = node.importClause?.namedBindings;
+    if (named !== undefined && ts.isNamedImports(named)) {
+      for (const spec of named.elements) {
+        if (MOCK_TEST_IMPORTS.has(spec.name.text)) addNodeIssue(sf, relPath, spec, "no-mock-slop", `'${spec.name.text}' import forbidden; use real adapters`, issues);
+      }
+    }
+  }
+  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
+    if (node.expression.text === "mock" && node.name.text === "module") addNodeIssue(sf, relPath, node, "no-mock-slop", "mock.module forbidden", issues);
+    if (TEST_MODIFIABLE.has(node.expression.text) && SKIP_TEST_PROPS.has(node.name.text)) {
+      addNodeIssue(sf, relPath, node, "no-skipped-tests", `${node.expression.text}.${node.name.text} forbidden`, issues);
+    }
+  }
+}
+
+function inspectTestCallback(sf: ts.SourceFile, relPath: string, fn: ts.FunctionLikeDeclaration, issues: GateIssue[]): void {
+  if (fn.body === undefined) return;
+  if (!hasRealAssert(fn.body)) addNodeIssue(sf, relPath, fn, "no-empty-tests", "test block must invoke expect() or assert*()", issues);
+  const hasAssertCount = hasAssertionsCountCall(fn.body);
+  const walk = (node: ts.Node): void => {
+    if (isExpectCall(node)) checkExpectStatement(sf, relPath, node, fn, hasAssertCount, issues);
+    ts.forEachChild(node, walk);
+  };
+  ts.forEachChild(fn.body, walk);
+}
+
+export function checkTestsInSourceFile(sf: ts.SourceFile, relPath: string, issues: GateIssue[]): void {
+  if (!isTestPath(relPath)) return;
+  const visit = (node: ts.Node): void => {
+    checkTestImportsAndSkips(sf, relPath, node, issues);
+    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && TEST_RUNNERS.has(node.expression.text)) {
+      const cb = node.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
+      if (cb !== undefined) inspectTestCallback(sf, relPath, cb, issues);
+    }
+    ts.forEachChild(node, visit);
+  };
+  visit(sf);
+}
```

```diff
--- a/scripts/gate.ts
+++ b/scripts/gate.ts
@@ -1,681 +1,115 @@
-import { readFileSync, readdirSync, writeFileSync } from "node:fs";
-import { dirname, extname, join, relative, resolve } from "node:path";
+import { readFileSync, readdirSync } from "node:fs";
+import { join, relative, resolve } from "node:path";
 import ts from "typescript";
+import { checkBoundariesInSourceFile, checkCycles, collectScaffoldsAndCheckPkgJson } from "./gate/boundaries";
+import { checkNonTsComments, checkSourceFileComments, fixRepoComments } from "./gate/comments";
+import { checkPureAndPolymorphism, reportMultiFileUnionSwitches } from "./gate/pure-checks";
+import { checkQualityInSourceFile } from "./gate/quality-checks";
+import { checkTestsInSourceFile } from "./gate/test-checks";
+import { checkTypesAndPromises } from "./gate/type-checks";
+import type { GateIssue } from "./gate/types";
 
-interface GateIssue {
-  file: string;
-  line: number;
-  col: number;
-  rule: string;
-  message: string;
-}
+const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);
 
-interface CommentSpan {
-  pos: number;
-  end: number;
-}
-
-interface HashCommentHit {
-  line: number;
-  col: number;
-  commentStart: number;
-}
-
-interface PackageContext {
-  key: string;
-  root: string;
-  isPure: boolean;
-}
-
-const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".turbo"]);
-const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
-const HASH_EXTS = new Set([".yml", ".yaml", ".toml"]);
-const PURE_PACKAGE_DIRS = new Set(["codec", "viewsig", "merkle"]);
-
-const FORBIDDEN_PURE_GLOBALS = new Set([
-  "Bun",
-  "Buffer",
-  "XMLHttpRequest",
-  "WebSocket",
-  "clearImmediate",
-  "clearInterval",
-  "clearTimeout",
-  "fetch",
-  "process",
-  "require",
-  "setImmediate",
-  "setInterval",
-  "setTimeout",
-]);
-
-const FORBIDDEN_NODE_BARE = new Set([
-  "buffer",
-  "child_process",
-  "crypto",
-  "dgram",
-  "events",
-  "fs",
-  "fs/promises",
-  "http",
-  "https",
-  "net",
-  "os",
-  "path",
-  "stream",
-  "timers",
-  "timers/promises",
-  "url",
-  "util",
-  "worker_threads",
-]);
-
-const ALLOWED_WORKSPACE_DEPS: Record<string, readonly string[]> = {
-  "@dyffr/codec": [],
-  "@dyffr/viewsig": ["@dyffr/codec"],
-  "@dyffr/merkle": ["@dyffr/codec", "@dyffr/viewsig"],
-  "@dyffr/store": ["@dyffr/codec", "@dyffr/viewsig"],
-  "@dyffr/store-redis": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
-  "@dyffr/store-s3": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
-  "@dyffr/wal": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
-  "@dyffr/gate": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
-  "@dyffr/cli": ["@dyffr/viewsig"],
-  "@dyffr/mcp": ["@dyffr/viewsig"],
-  "@dyffr/sdk": [
-    "@dyffr/codec",
-    "@dyffr/viewsig",
-    "@dyffr/merkle",
-    "@dyffr/store",
-    "@dyffr/wal",
-    "@dyffr/gate",
-  ],
-  "examples/shop": ["@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp", "@dyffr/codec", "@dyffr/viewsig"],
-  "examples/stateful-sqlite": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/cli", "@dyffr/mcp"],
-};
-
 function collectFiles(rootDir: string, currentDir: string, out: string[]): void {
   const entries = readdirSync(currentDir, { withFileTypes: true });
   for (const entry of entries) {
-    if (SKIP_DIRS.has(entry.name)) {
-      continue;
-    }
+    if (SKIP_DIRS.has(entry.name)) continue;
     const fullPath = join(currentDir, entry.name);
     if (entry.isDirectory()) {
       const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
-      if (rel === "docs" || rel.startsWith("docs/")) {
-        continue;
-      }
+      if (rel === "docs" || rel.startsWith("docs/")) continue;
       collectFiles(rootDir, fullPath, out);
       continue;
     }
-    if (entry.isFile()) {
-      out.push(fullPath);
-    }
+    if (entry.isFile()) out.push(fullPath);
   }
 }
 
-function lineColAt(content: string, offset: number): { line: number; col: number } {
-  let line = 1;
-  let lastNl = -1;
-  const limit = Math.min(offset, content.length);
-  for (let i = 0; i < limit; i++) {
-    if (content.charCodeAt(i) === 10) {
-      line++;
-      lastNl = i;
-    }
-  }
-  return { line, col: limit - lastNl };
-}
-
-function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
-  if (ts.isJSDoc(node)) {
-    return;
-  }
-  const children = node.getChildren(sf);
-  if (children.length === 0) {
-    if (node.kind !== ts.SyntaxKind.SyntaxList) {
-      out.push(node);
-    }
-    return;
-  }
-  for (const child of children) {
-    collectLeafTokens(child, sf, out);
-  }
-}
-
-function findTsComments(filePath: string, content: string): CommentSpan[] {
-  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true);
-  const tokens: ts.Node[] = [];
-  collectLeafTokens(sf, sf, tokens);
-  const byPos = new Map<number, CommentSpan>();
-  const addRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
-    if (ranges === undefined) {
-      return;
-    }
-    for (const range of ranges) {
-      if (!byPos.has(range.pos)) {
-        byPos.set(range.pos, { pos: range.pos, end: range.end });
-      }
-    }
-  };
-  for (const token of tokens) {
-    addRanges(ts.getLeadingCommentRanges(content, token.pos));
-    addRanges(ts.getTrailingCommentRanges(content, token.end));
-  }
-  return [...byPos.values()].sort((a, b) => a.pos - b.pos);
-}
-
-function isIdentChar(ch: string | undefined): boolean {
-  if (ch === undefined) {
-    return false;
-  }
-  return /^[A-Za-z0-9_$]$/.test(ch);
-}
-
-function needsSpaceBetween(prevChar: string | undefined, nextChar: string | undefined): boolean {
-  if (isIdentChar(prevChar) && isIdentChar(nextChar)) {
-    return true;
-  }
-  if (prevChar === "+" && nextChar === "+") {
-    return true;
-  }
-  if (prevChar === "-" && nextChar === "-") {
-    return true;
-  }
-  if (prevChar === "/" && (nextChar === "/" || nextChar === "*")) {
-    return true;
-  }
-  if (prevChar === "*" && nextChar === "/") {
-    return true;
-  }
-  return false;
-}
-
-function stripTsComments(content: string, spans: readonly CommentSpan[]): string {
-  if (spans.length === 0) {
-    return content;
-  }
-  const chunks: string[] = [];
-  const touchedLines = new Set<number>();
-  let cursor = 0;
-  let currentLine = 0;
-
-  for (const span of spans) {
-    if (span.pos < cursor) {
-      continue;
-    }
-    const kept = content.slice(cursor, span.pos);
-    chunks.push(kept);
-    for (let i = 0; i < kept.length; i++) {
-      if (kept.charCodeAt(i) === 10) {
-        currentLine++;
-      }
-    }
-    touchedLines.add(currentLine);
-    const prevChar = span.pos > 0 ? content[span.pos - 1] : undefined;
-    const nextChar = span.end < content.length ? content[span.end] : undefined;
-    const isSingleLine = !content.slice(span.pos, span.end).includes("\n");
-    if (isSingleLine && needsSpaceBetween(prevChar, nextChar)) {
-      chunks.push(" ");
-    }
-    cursor = span.end;
-  }
-
-  chunks.push(content.slice(cursor));
-  const joined = chunks.join("");
-  const lines = joined.split("\n");
-  const outLines: string[] = [];
-
-  for (let idx = 0; idx < lines.length; idx++) {
-    const line = lines[idx];
-    if (line === undefined) {
-      continue;
-    }
-    if (!touchedLines.has(idx)) {
-      outLines.push(line);
-      continue;
-    }
-    const hasCr = line.endsWith("\r");
-    const rawBody = hasCr ? line.slice(0, -1) : line;
-    const trimmed = rawBody.replace(/[ \t]+$/, "");
-    if (trimmed === "") {
-      continue;
-    }
-    outLines.push(hasCr ? `${trimmed}\r` : trimmed);
-  }
-
-  return outLines.join("\n");
-}
-
-function isShellOrHookFile(relPath: string, ext: string): boolean {
-  return ext === ".sh" || relPath.startsWith(".githooks/");
-}
-
-function filterNonShebangHashHits(
-  hits: readonly HashCommentHit[],
-  content: string,
-): HashCommentHit[] {
-  const firstLine = content.split("\n")[0] ?? "";
-  const hasShebang = firstLine.startsWith("#!");
-  return hits.filter((hit) => !(hasShebang && hit.line === 1 && hit.commentStart === 0));
-}
-
-function findHashCommentInLine(
-  line: string,
-  state: { inTripleSingle: boolean; inTripleDouble: boolean },
-): number | null {
-  let inSingle = false;
-  let inDouble = false;
-  let escaped = false;
-
-  for (let i = 0; i < line.length; i++) {
-    const ch = line[i];
-    if (ch === undefined) {
-      continue;
-    }
-    if (state.inTripleDouble) {
-      if (line.startsWith('"""', i) && !escaped) {
-        state.inTripleDouble = false;
-        i += 2;
-      }
-      escaped = ch === "\\" && !escaped;
-      continue;
-    }
-    if (state.inTripleSingle) {
-      if (line.startsWith("'''", i)) {
-        state.inTripleSingle = false;
-        i += 2;
-      }
-      continue;
-    }
-    if (inDouble) {
-      if (ch === "\\" && !escaped) {
-        escaped = true;
-        continue;
-      }
-      if (ch === '"' && !escaped) {
-        inDouble = false;
-      }
-      escaped = false;
-      continue;
-    }
-    if (inSingle) {
-      if (ch === "'") {
-        inSingle = false;
-      }
-      continue;
-    }
-    if (line.startsWith('"""', i)) {
-      state.inTripleDouble = true;
-      i += 2;
-      continue;
-    }
-    if (line.startsWith("'''", i)) {
-      state.inTripleSingle = true;
-      i += 2;
-      continue;
-    }
-    if (ch === '"') {
-      inDouble = true;
-      continue;
-    }
-    if (ch === "'") {
-      inSingle = true;
-      continue;
-    }
-    if (ch === "#") {
-      const prev = i > 0 ? line[i - 1] : undefined;
-      if (i === 0 || prev === " " || prev === "\t") {
-        return i;
-      }
-    }
-  }
-  return null;
-}
-
-function findHashComments(content: string): HashCommentHit[] {
-  const lines = content.split("\n");
-  const hits: HashCommentHit[] = [];
-  const state = { inTripleSingle: false, inTripleDouble: false };
-  for (let idx = 0; idx < lines.length; idx++) {
-    const line = lines[idx];
-    if (line === undefined) {
-      continue;
-    }
-    const cleanLine = line.endsWith("\r") ? line.slice(0, -1) : line;
-    const colIdx = findHashCommentInLine(cleanLine, state);
-    if (colIdx !== null) {
-      hits.push({ line: idx + 1, col: colIdx + 1, commentStart: colIdx });
-    }
-  }
-  return hits;
-}
-
-function stripHashComments(content: string, preserveShebang = false): string {
-  const lines = content.split("\n");
-  const state = { inTripleSingle: false, inTripleDouble: false };
-  const outLines: string[] = [];
-
-  for (let idx = 0; idx < lines.length; idx++) {
-    const line = lines[idx];
-    if (line === undefined) {
-      continue;
-    }
-    if (preserveShebang && idx === 0 && line.startsWith("#!")) {
-      outLines.push(line);
-      continue;
-    }
-    const hasCr = line.endsWith("\r");
-    const body = hasCr ? line.slice(0, -1) : line;
-    const colIdx = findHashCommentInLine(body, state);
-    if (colIdx === null) {
-      outLines.push(line);
-      continue;
-    }
-    const before = body.slice(0, colIdx).replace(/[ \t]+$/, "");
-    if (before === "") {
-      continue;
-    }
-    outLines.push(hasCr ? `${before}\r` : before);
-  }
-  return outLines.join("\n");
-}
-
-function checkAndCleanComments(
-  rootDir: string,
-  files: readonly string[],
-  fixMode: boolean,
-): { issues: GateIssue[]; cleanedFiles: number } {
-  const issues: GateIssue[] = [];
-  let cleanedFiles = 0;
-
-  for (const filePath of files) {
-    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
-    const ext = extname(filePath);
-    const content = readFileSync(filePath, "utf8");
-
-    if (TS_EXTS.has(ext)) {
-      const spans = findTsComments(filePath, content);
-      if (spans.length === 0) {
-        continue;
-      }
-      if (fixMode) {
-        const stripped = stripTsComments(content, spans);
-        if (stripped !== content) {
-          writeFileSync(filePath, stripped, "utf8");
-          cleanedFiles++;
-        }
-        const remaining = findTsComments(filePath, stripped);
-        for (const rem of remaining) {
-          const pos = lineColAt(stripped, rem.pos);
-          issues.push({
-            file: rel,
-            line: pos.line,
-            col: pos.col,
-            rule: "no-comments",
-            message: "comment survived cleanup",
-          });
-        }
-      } else {
-        for (const span of spans) {
-          const pos = lineColAt(content, span.pos);
-          issues.push({
-            file: rel,
-            line: pos.line,
-            col: pos.col,
-            rule: "no-comments",
-            message: "comments are forbidden in codebase",
-          });
-        }
-      }
-      continue;
-    }
-
-    if (ext === ".json") {
-      try {
-        JSON.parse(content);
-      } catch {
-        issues.push({
-          file: rel,
-          line: 1,
-          col: 1,
-          rule: "no-comments",
-          message: "invalid JSON or comment present in .json file",
-        });
-      }
-      continue;
-    }
-
-    if (HASH_EXTS.has(ext) || isShellOrHookFile(rel, ext)) {
-      const rawHits = findHashComments(content);
-      const hits = isShellOrHookFile(rel, ext)
-        ? filterNonShebangHashHits(rawHits, content)
-        : rawHits;
-      if (hits.length === 0) {
-        continue;
-      }
-      if (fixMode) {
-        const stripped = stripHashComments(content, isShellOrHookFile(rel, ext));
-        if (stripped !== content) {
-          writeFileSync(filePath, stripped, "utf8");
-          cleanedFiles++;
-        }
-        const remHits = findHashComments(stripped);
-        const remFiltered = isShellOrHookFile(rel, ext)
-          ? filterNonShebangHashHits(remHits, stripped)
-          : remHits;
-        for (const rem of remFiltered) {
-          issues.push({
-            file: rel,
-            line: rem.line,
-            col: rem.col,
-            rule: "no-comments",
-            message: "comment survived cleanup",
-          });
-        }
-      } else {
-        for (const hit of hits) {
-          issues.push({
-            file: rel,
-            line: hit.line,
-            col: hit.col,
-            rule: "no-comments",
-            message: "comments are forbidden in codebase",
-          });
-        }
-      }
-    }
-  }
-
-  return { issues, cleanedFiles };
-}
-
-function isObjectType(type: ts.Type): type is ts.ObjectType {
-  return (type.flags & ts.TypeFlags.Object) !== 0;
-}
-
-function isTypeReference(type: ts.Type): type is ts.TypeReference {
-  return isObjectType(type) && (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
-}
-
-function isUserDeclaredType(type: ts.Type): boolean {
-  const symbol = type.getSymbol() ?? type.aliasSymbol;
-  if (symbol === undefined) {
-    return true;
-  }
-  const decls = symbol.getDeclarations();
-  if (decls === undefined || decls.length === 0) {
-    return true;
-  }
-  return decls.some((decl) => {
-    const fileName = decl.getSourceFile().fileName;
-    return !fileName.includes("/node_modules/") && !fileName.includes("\\node_modules\\");
-  });
-}
-
-function containsAnyOrUnknown(
-  type: ts.Type,
-  checker: ts.TypeChecker,
-  anchor: ts.Node,
-  seen: Set<ts.Type>,
-): "any" | "unknown" | null {
-  if (seen.has(type)) {
-    return null;
-  }
-  seen.add(type);
-
-  if ((type.flags & ts.TypeFlags.Any) !== 0) {
-    return "any";
-  }
-  if ((type.flags & ts.TypeFlags.Unknown) !== 0) {
-    return "unknown";
-  }
-  if (type.isUnionOrIntersection()) {
-    for (const member of type.types) {
-      const hit = containsAnyOrUnknown(member, checker, anchor, seen);
-      if (hit !== null) {
-        return hit;
-      }
-    }
-  }
-  if (type.aliasTypeArguments !== undefined) {
-    for (const arg of type.aliasTypeArguments) {
-      const hit = containsAnyOrUnknown(arg, checker, anchor, seen);
-      if (hit !== null) {
-        return hit;
-      }
-    }
-  }
-  if (isTypeReference(type)) {
-    for (const arg of checker.getTypeArguments(type)) {
-      const hit = containsAnyOrUnknown(arg, checker, anchor, seen);
-      if (hit !== null) {
-        return hit;
-      }
-    }
-  }
-  if (isObjectType(type) && isUserDeclaredType(type)) {
-    for (const prop of checker.getPropertiesOfType(type)) {
-      const propType = checker.getTypeOfSymbolAtLocation(prop, anchor);
-      const hit = containsAnyOrUnknown(propType, checker, anchor, seen);
-      if (hit !== null) {
-        return hit;
-      }
-    }
-    for (const indexInfo of checker.getIndexInfosOfType(type)) {
-      const hit = containsAnyOrUnknown(indexInfo.type, checker, anchor, seen);
-      if (hit !== null) {
-        return hit;
-      }
-    }
-    for (const sig of checker.getSignaturesOfType(type, ts.SignatureKind.Call)) {
-      const retHit = containsAnyOrUnknown(
-        checker.getReturnTypeOfSignature(sig),
-        checker,
-        anchor,
-        seen,
-      );
-      if (retHit !== null) {
-        return retHit;
-      }
-      for (const param of sig.getParameters()) {
-        const paramType = checker.getTypeOfSymbolAtLocation(param, anchor);
-        const paramHit = containsAnyOrUnknown(paramType, checker, anchor, seen);
-        if (paramHit !== null) {
-          return paramHit;
-        }
-      }
-    }
-  }
-  return null;
-}
-
-function addNodeIssue(
-  sf: ts.SourceFile,
-  rootDir: string,
-  node: ts.Node,
-  rule: string,
-  message: string,
-  issues: GateIssue[],
-): void {
-  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
-  issues.push({
-    file: relative(rootDir, sf.fileName).replaceAll("\\", "/"),
-    line: pos.line + 1,
-    col: pos.character + 1,
-    rule,
-    message,
-  });
-}
-
-function checkTypeNode(
-  sf: ts.SourceFile,
-  rootDir: string,
-  checker: ts.TypeChecker,
-  node: ts.Node,
-  context: string,
-  issues: GateIssue[],
-): void {
-  const resolved = checker.getTypeAtLocation(node);
-  const found = containsAnyOrUnknown(resolved, checker, node, new Set());
-  if (found !== null) {
-    addNodeIssue(
-      sf,
-      rootDir,
-      node,
-      "no-any-or-unknown",
-      `forbidden '${found}' type in ${context}`,
-      issues,
-    );
-  }
-}
-
-function checkTypesInSourceFile(
-  sf: ts.SourceFile,
-  rootDir: string,
-  checker: ts.TypeChecker,
-  issues: GateIssue[],
-): void {
-  const visit = (node: ts.Node): void => {
-    if (node.kind === ts.SyntaxKind.AnyKeyword) {
-      addNodeIssue(sf, rootDir, node, "no-any-or-unknown", "explicit 'any' is forbidden", issues);
-      return;
-    }
-    if (node.kind === ts.SyntaxKind.UnknownKeyword) {
-      addNodeIssue(
-        sf,
-        rootDir,
-        node,
-        "no-any-or-unknown",
-        "explicit 'unknown' is forbidden",
-        issues,
-      );
-      return;
-    }
-
-    if (ts.isVariableDeclaration(node) && !ts.isCatchClause(node.parent)) {
-      checkTypeNode(sf, rootDir, checker, node, "variable declaration", issues);
-    } else if (ts.isParameter(node)) {
-      checkTypeNode(sf, rootDir, checker, node, "parameter", issues);
-    } else if (
-      ts.isPropertyDeclaration(node) ||
-      ts.isPropertySignature(node) ||
-      ts.isIndexSignatureDeclaration(node)
-    ) {
-      checkTypeNode(sf, rootDir, checker, node, "property/index signature", issues);
-    } else if (ts.isTypeAliasDeclaration(node)) {
-      checkTypeNode(sf, rootDir, checker, node, "type alias", issues);
-    } else if (
-      ts.isAsExpression(node) ||
-      ts.isTypeAssertionExpression(node) ||
-      ts.isSatisfiesExpression(node)
-    ) {
-      checkTypeNode(sf, rootDir, checker, node, "type assertion target", issues);
-      checkTypeNode(sf, rootDir, checker, node.expression, "type assertion source", issues);
-    } else if (
-      ts.isFunctionDeclaration(node) ||
-      ts.isFunctionExpression(node) ||
-      ts.isArrowFunction(node) ||
-      ts.isMethodDeclaration(node) ||
-      ts.isMethodSignature(node) ||
-      ts.isCallSignatureDeclaration(node) ||
-      ts.isConstructSignatureDeclaration(node) ||
-      ts.isGetAccessorDeclaration(node)
-    ) {
-      const sig = checker.getSignatureFromDeclaration(node);
-      if (sig !== undefined) {
-        const retType = checker.getReturnTypeOfSignature(sig);
-        const found = containsAnyOrUnknown(retType, checker, node, new Set());
-        if (found !== null) {
-          addNodeIssue(
-            sf,
-            rootDir,
-            node,
-            "no-any-or-unknown",
-            `forbidden '${found}' return type`,
-            issues,
-          );
-        }
-      }
-    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
-      checkTypeNode(sf, rootDir, checker, node.expression, "call target", issues);
-      if (node.arguments !== undefined) {
-        for (const arg of node.arguments) {
-          checkTypeNode(sf, rootDir, checker, arg, "call argument", issues);
-        }
-      }
-      if (node.typeArguments !== undefined) {
-        for (const typeArg of node.typeArguments) {
-          checkTypeNode(sf, rootDir, checker, typeArg, "type argument", issues);
-        }
-      }
-    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
-      checkTypeNode(sf, rootDir, checker, node.expression, "property/element receiver", issues);
-    }
-
-    ts.forEachChild(node, visit);
-  };
-
-  visit(sf);
-}
-
-function resolvePackageContext(rootDir: string, filePath: string): PackageContext | null {
-  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
-  const parts = rel.split("/");
-  const group = parts[0];
-  const pkgDir = parts[1];
-  if (group === undefined || pkgDir === undefined) {
-    return null;
-  }
-  if (group === "packages") {
-    return {
-      key: `@dyffr/${pkgDir}`,
-      root: resolve(rootDir, "packages", pkgDir),
-      isPure: PURE_PACKAGE_DIRS.has(pkgDir),
-    };
-  }
-  if (group === "examples") {
-    return {
-      key: `examples/${pkgDir}`,
-      root: resolve(rootDir, "examples", pkgDir),
-      isPure: false,
-    };
-  }
-  return null;
-}
-
-function isTypeOnlyPosition(node: ts.Node): boolean {
-  let curr: ts.Node | undefined = node.parent;
-  while (curr !== undefined) {
-    if (ts.isTypeNode(curr)) {
-      return true;
-    }
-    curr = curr.parent;
-  }
-  return false;
-}
-
-function isPropertyOrDeclName(ident: ts.Identifier): boolean {
-  const parent = ident.parent;
-  if (parent === undefined) {
-    return false;
-  }
-  if (ts.isPropertyAccessExpression(parent) && parent.name === ident) {
-    return true;
-  }
-  if (ts.isPropertyAssignment(parent) && parent.name === ident) {
-    return true;
-  }
-  if (ts.isPropertySignature(parent) && parent.name === ident) {
-    return true;
-  }
-  if (ts.isPropertyDeclaration(parent) && parent.name === ident) {
-    return true;
-  }
-  if (ts.isMethodSignature(parent) && parent.name === ident) {
-    return true;
-  }
-  if (ts.isMethodDeclaration(parent) && parent.name === ident) {
-    return true;
-  }
-  if (ts.isBindingElement(parent) && parent.propertyName === ident) {
-    return true;
-  }
-  if (ts.getNameOfDeclaration(parent as ts.Declaration) === ident) {
-    return true;
-  }
-  return false;
-}
-
-function isInSrcDir(pkgRoot: string, filePath: string): boolean {
-  const rel = relative(pkgRoot, filePath).replaceAll("\\", "/");
-  return rel === "src" || rel.startsWith("src/");
-}
-
-function readWorkspaceDepsFromPackageJson(pkgJsonPath: string): string[] {
-  const raw = readFileSync(pkgJsonPath, "utf8");
-  const sf = ts.parseJsonText(pkgJsonPath, raw);
-  const stmt = sf.statements[0];
-  if (stmt === undefined || !ts.isExpressionStatement(stmt)) {
-    return [];
-  }
-  const rootExpr = stmt.expression;
-  if (!ts.isObjectLiteralExpression(rootExpr)) {
-    return [];
-  }
-  const deps: string[] = [];
-  const sections = new Set(["dependencies", "peerDependencies", "optionalDependencies"]);
-  for (const prop of rootExpr.properties) {
-    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name)) {
-      continue;
-    }
-    if (!sections.has(prop.name.text) || !ts.isObjectLiteralExpression(prop.initializer)) {
-      continue;
-    }
-    for (const depProp of prop.initializer.properties) {
-      if (ts.isPropertyAssignment(depProp) && ts.isStringLiteral(depProp.name)) {
-        if (depProp.name.text.startsWith("@dyffr/")) {
-          deps.push(depProp.name.text);
-        }
-      }
-    }
-  }
-  return deps;
-}
-
-function validateImportSpecifier(
-  sf: ts.SourceFile,
-  rootDir: string,
-  pkg: PackageContext,
-  inSrc: boolean,
-  specNode: ts.Node,
-  specifier: string,
-  issues: GateIssue[],
-): void {
-  const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
-
-  if (specifier.startsWith(".")) {
-    const resolvedTarget = resolve(dirname(sf.fileName), specifier);
-    const relFromPkg = relative(pkg.root, resolvedTarget).replaceAll("\\", "/");
-    if (relFromPkg.startsWith("..")) {
-      addNodeIssue(
-        sf,
-        rootDir,
-        specNode,
-        "dag-boundary",
-        `cross-package relative import '${specifier}' is forbidden`,
-        issues,
-      );
-    }
-    return;
-  }
-
-  if (specifier.startsWith("@dyffr/")) {
-    if (allowed !== undefined && specifier !== pkg.key && !allowed.includes(specifier)) {
-      addNodeIssue(
-        sf,
-        rootDir,
-        specNode,
-        "dag-boundary",
-        `${pkg.key} must not depend on ${specifier}`,
-        issues,
-      );
-    }
-    return;
-  }
-
-  if (pkg.isPure && inSrc) {
-    if (
-      specifier.startsWith("node:") ||
-      specifier === "bun" ||
-      specifier.startsWith("bun:") ||
-      FORBIDDEN_NODE_BARE.has(specifier)
-    ) {
-      addNodeIssue(
-        sf,
-        rootDir,
-        specNode,
-        "pure-core-zero-io",
-        `forbidden I/O or runtime import '${specifier}' in ${pkg.key}`,
-        issues,
-      );
-    }
-  }
-}
-
-function checkBoundariesInSourceFile(
-  sf: ts.SourceFile,
-  rootDir: string,
-  checker: ts.TypeChecker,
-  issues: GateIssue[],
-): void {
-  const pkg = resolvePackageContext(rootDir, sf.fileName);
-  if (pkg === null) {
-    return;
-  }
-  const inSrc = isInSrcDir(pkg.root, sf.fileName);
-
-  const visit = (node: ts.Node): void => {
-    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
-      validateImportSpecifier(
-        sf,
-        rootDir,
-        pkg,
-        inSrc,
-        node.moduleSpecifier,
-        node.moduleSpecifier.text,
-        issues,
-      );
-    } else if (
-      ts.isExportDeclaration(node) &&
-      node.moduleSpecifier !== undefined &&
-      ts.isStringLiteral(node.moduleSpecifier)
-    ) {
-      validateImportSpecifier(
-        sf,
-        rootDir,
-        pkg,
-        inSrc,
-        node.moduleSpecifier,
-        node.moduleSpecifier.text,
-        issues,
-      );
-    } else if (ts.isCallExpression(node)) {
-      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
-      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
-      if (isDynImport || isRequire) {
-        const firstArg = node.arguments[0];
-        if (firstArg !== undefined && ts.isStringLiteral(firstArg)) {
-          validateImportSpecifier(sf, rootDir, pkg, inSrc, firstArg, firstArg.text, issues);
-        } else if (pkg.isPure && inSrc) {
-          addNodeIssue(
-            sf,
-            rootDir,
-            node,
-            "pure-core-zero-io",
-            `non-literal dynamic import/require is forbidden in ${pkg.key}`,
-            issues,
-          );
-        }
-      }
-    } else if (
-      pkg.isPure &&
-      inSrc &&
-      ts.isIdentifier(node) &&
-      FORBIDDEN_PURE_GLOBALS.has(node.text) &&
-      !isTypeOnlyPosition(node) &&
-      !isPropertyOrDeclName(node)
-    ) {
-      const sym = checker.getSymbolAtLocation(node);
-      const decls = sym?.getDeclarations();
-      const declaredInPkg =
-        decls?.some((d) => !relative(pkg.root, d.getSourceFile().fileName).startsWith("..")) ??
-        false;
-      if (!declaredInPkg) {
-        addNodeIssue(
-          sf,
-          rootDir,
-          node,
-          "pure-core-zero-io",
-          `forbidden global '${node.text}' in pure package ${pkg.key}`,
-          issues,
-        );
-      }
-    }
-
-    ts.forEachChild(node, visit);
-  };
-
-  visit(sf);
-}
-
-function checkPackageJsonDag(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
-  for (const filePath of files) {
-    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
-    if (!rel.endsWith("/package.json")) {
-      continue;
-    }
-    const pkg = resolvePackageContext(rootDir, filePath);
-    if (pkg === null) {
-      continue;
-    }
-    const allowed = ALLOWED_WORKSPACE_DEPS[pkg.key];
-    if (allowed === undefined) {
-      continue;
-    }
-    for (const dep of readWorkspaceDepsFromPackageJson(filePath)) {
-      if (!allowed.includes(dep)) {
-        issues.push({
-          file: rel,
-          line: 1,
-          col: 1,
-          rule: "dag-boundary",
-          message: `${pkg.key} package.json must not declare workspace dependency ${dep}`,
-        });
-      }
-    }
-  }
-}
-
 function checkBunCanaryRuntime(issues: GateIssue[]): void {
   const bunVer = process.versions.bun;
   if (bunVer === undefined) {
-    issues.push({
-      file: "package.json",
-      line: 1,
-      col: 1,
-      rule: "bun-canary-required",
-      message: "must run under Bun canary (Rust runtime), not Node",
-    });
+    issues.push({ file: "package.json", line: 1, col: 1, rule: "bun-canary-required", message: "must run under Bun canary, not Node" });
     return;
   }
-
-  const parts = bunVer.split(".");
-  const major = Number(parts[0] ?? "0");
-  const minor = Number(parts[1] ?? "0");
+  const [majStr, minStr] = bunVer.split(".");
+  const major = Number(majStr ?? "0");
+  const minor = Number(minStr ?? "0");
   if (major < 1 || (major === 1 && minor < 4)) {
-    issues.push({
-      file: "package.json",
-      line: 1,
-      col: 1,
-      rule: "bun-canary-required",
-      message: `Bun ${bunVer} is too old; requires Rust canary (>=1.4.0-canary)`,
-    });
+    issues.push({ file: "package.json", line: 1, col: 1, rule: "bun-canary-required", message: `Bun ${bunVer} requires >=1.4.0-canary` });
   }
-
-  const proc = Bun.spawnSync([process.execPath, "--revision"], {
-    stdout: "pipe",
-    stderr: "pipe",
-  });
+  const proc = Bun.spawnSync([process.execPath, "--revision"], { stdout: "pipe", stderr: "pipe" });
   const rev = new TextDecoder().decode(proc.stdout).trim();
   if (proc.exitCode !== 0 || !rev.includes("-canary.")) {
-    issues.push({
-      file: "package.json",
-      line: 1,
-      col: 1,
-      rule: "bun-canary-required",
-      message: `regular Bun '${rev || bunVer}' forbidden; run 'bun upgrade --canary'`,
-    });
+    issues.push({ file: "package.json", line: 1, col: 1, rule: "bun-canary-required", message: `regular Bun '${rev || bunVer}' forbidden` });
   }
 }
 
+function checkKnipIgnoreOnlyScaffolds(rootDir: string, scaffoldDirs: ReadonlySet<string>, issues: GateIssue[]): void {
+  const knipPath = resolve(rootDir, "knip.json");
+  const sf = ts.parseJsonText(knipPath, readFileSync(knipPath, "utf8"));
+  const stmt = sf.statements[0];
+  if (stmt === undefined || !ts.isExpressionStatement(stmt) || !ts.isObjectLiteralExpression(stmt.expression)) return;
+  const ignoreProp = stmt.expression.properties.find((p) => ts.isPropertyAssignment(p) && ts.isStringLiteral(p.name) && p.name.text === "ignore");
+  if (ignoreProp === undefined || !ts.isPropertyAssignment(ignoreProp) || !ts.isArrayLiteralExpression(ignoreProp.initializer)) return;
+  for (const el of ignoreProp.initializer.elements) {
+    if (!ts.isStringLiteral(el)) continue;
+    const prefix = el.text.replace(/\/\*\*$/, "");
+    if (!scaffoldDirs.has(prefix)) {
+      issues.push({ file: "knip.json", line: 1, col: 1, rule: "yagni-knip-lock", message: `knip ignore '${el.text}' lacks dyffrScaffold: true` });
+    }
+  }
+}
+
 function runGate(): number {
   const rootDir = process.cwd();
   const fixComments = process.argv.includes("--fix-comments");
+  const strictMode = process.argv.includes("--strict");
   const allFiles: string[] = [];
   collectFiles(rootDir, rootDir, allFiles);
-
-  const commentResult = checkAndCleanComments(rootDir, allFiles, fixComments);
-  const issues: GateIssue[] = [...commentResult.issues];
+  const issues: GateIssue[] = [];
   checkBunCanaryRuntime(issues);
-
   if (fixComments) {
-    console.log(`comments:clean removed comments from ${commentResult.cleanedFiles} file(s)`);
-    if (issues.length > 0) {
-      for (const issue of issues) {
-        console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
-      }
-      return 1;
-    }
-    return 0;
+    const cleaned = fixRepoComments(rootDir, allFiles, issues);
+    console.log(`comments:clean removed comments from ${cleaned} file(s)`);
+    for (const issue of issues) console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
+    return issues.length > 0 ? 1 : 0;
   }
-
-  const tsconfigPath = resolve(rootDir, "tsconfig.base.json");
-  const configSf = ts.readJsonConfigFile(tsconfigPath, ts.sys.readFile);
+  checkNonTsComments(rootDir, allFiles, issues);
+  const scaffoldDirs = collectScaffoldsAndCheckPkgJson(rootDir, allFiles, strictMode, issues);
+  checkKnipIgnoreOnlyScaffolds(rootDir, scaffoldDirs, issues);
+  const configSf = ts.readJsonConfigFile(resolve(rootDir, "tsconfig.base.json"), ts.sys.readFile);
   const parsed = ts.parseJsonSourceFileConfigFileContent(configSf, ts.sys, rootDir);
   const program = ts.createProgram(parsed.fileNames, parsed.options);
   const checker = program.getTypeChecker();
-
+  const typeCache = new Map<ts.Type, "any" | "unknown">();
+  const edges = new Map<string, Set<string>>();
+  const unionSwitches = new Map<string, Set<string>>();
   for (const sf of program.getSourceFiles()) {
-    if (sf.fileName.includes("/node_modules/") || sf.fileName.includes("\\node_modules\\")) {
-      continue;
-    }
-    if (sf.fileName.includes("/dist/") || sf.fileName.includes("\\dist\\")) {
-      continue;
-    }
-    checkTypesInSourceFile(sf, rootDir, checker, issues);
-    checkBoundariesInSourceFile(sf, rootDir, checker, issues);
+    if (sf.fileName.includes("/node_modules/") || sf.fileName.includes("\\node_modules\\") || sf.fileName.includes("/dist/") || sf.fileName.includes("\\dist\\")) continue;
+    const rel = relative(rootDir, sf.fileName).replaceAll("\\", "/");
+    checkSourceFileComments(sf, rel, issues);
+    checkTypesAndPromises(sf, rel, checker, typeCache, issues);
+    checkBoundariesInSourceFile(sf, rootDir, rel, checker, edges, issues);
+    checkQualityInSourceFile(sf, rel, scaffoldDirs, issues);
+    checkPureAndPolymorphism(sf, rootDir, rel, checker, unionSwitches, issues);
+    checkTestsInSourceFile(sf, rel, issues);
   }
-
-  checkPackageJsonDag(rootDir, allFiles, issues);
-
+  checkCycles(edges, issues);
+  reportMultiFileUnionSwitches(unionSwitches, issues);
   if (issues.length > 0) {
-    for (const issue of issues) {
-      console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
-    }
+    for (const issue of issues) console.error(`${issue.file}:${issue.line}:${issue.col} [${issue.rule}] ${issue.message}`);
     console.error(`gate failed with ${issues.length} violation(s)`);
     return 1;
   }
-
-  console.log(
-    `gate ok (${parsed.fileNames.length} ts files, ${allFiles.length} repo files checked)`,
-  );
+  console.log(`gate ok (${parsed.fileNames.length} ts files, ${allFiles.length} repo files checked)`);
   return 0;
 }
 
 process.exit(runGate());
```

---

**Day-1 Rollout Sequence:**
1. Apply patches and run `bun install` (pins `knip` + `jscpd` into `bun.lock`).
2. Add `"dyffrScaffold": true` to a workspace's `package.json` while building it out; add `"packages/<pkg>/**"` to `knip.json` `"ignore"` only while that flag is set (`gate.ts` blocks `knip` ignores on non-scaffolded packages).
3. Run `bun run lint && bun run typecheck` to verify `scripts/` passes every single gate it enforces on the rest of the repo.
4. Once all packages drop `"dyffrScaffold"`, wire `bun run scripts/gate.ts --strict` into `package.json` `"lint:gate"`.
