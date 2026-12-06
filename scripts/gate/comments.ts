import { readFileSync, writeFileSync } from "node:fs";
import { extname, relative } from "node:path";
import ts from "typescript";
import { type GateIssue, lineColAt } from "./types";

interface CommentSpan {
  pos: number;
  end: number;
}
interface HashCommentHit {
  line: number;
  col: number;
  commentStart: number;
}

interface LineSpan {
  triple: "" | "'''" | '"""';
  quote: "" | "'" | '"';
  escaped: boolean;
}

const TS_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const HASH_EXTS: ReadonlySet<string> = new Set([".yml", ".yaml", ".toml"]);

function collectLeafTokens(node: ts.Node, sf: ts.SourceFile, out: ts.Node[]): void {
  if (ts.isJSDoc(node)) return;
  const children = node.getChildren(sf);
  if (children.length === 0) {
    if (node.kind !== ts.SyntaxKind.SyntaxList) out.push(node);
    return;
  }
  for (const child of children) collectLeafTokens(child, sf, out);
}

function findTsCommentsInSourceFile(sf: ts.SourceFile): CommentSpan[] {
  const tokens: ts.Node[] = [];
  collectLeafTokens(sf, sf, tokens);
  const byPos = new Map<number, CommentSpan>();
  const addRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
    if (ranges === undefined) return;
    for (const range of ranges) if (!byPos.has(range.pos)) byPos.set(range.pos, { pos: range.pos, end: range.end });
  };
  for (const token of tokens) {
    addRanges(ts.getLeadingCommentRanges(sf.text, token.pos));
    addRanges(ts.getTrailingCommentRanges(sf.text, token.end));
  }
  return [...byPos.values()].toSorted((a, b) => a.pos - b.pos);
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_$]$/.test(ch);
}

function needsSpaceBetween(prevChar: string | undefined, nextChar: string | undefined): boolean {
  if (isIdentChar(prevChar) && isIdentChar(nextChar)) return true;
  if ((prevChar === "+" && nextChar === "+") || (prevChar === "-" && nextChar === "-")) return true;
  return (prevChar === "/" && (nextChar === "/" || nextChar === "*")) || (prevChar === "*" && nextChar === "/");
}

function cleanupTouchedLines(joined: string, touchedLines: ReadonlySet<number>): string {
  const lines = joined.split("\n");
  const out: string[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) continue;
    if (!touchedLines.has(idx)) {
      out.push(line);
      continue;
    }
    const hasCr = line.endsWith("\r");
    const trimmed = (hasCr ? line.slice(0, -1) : line).replace(/[ \t]+$/, "");
    if (trimmed !== "") out.push(hasCr ? `${trimmed}\r` : trimmed);
  }
  return out.join("\n");
}

function stripTsComments(content: string, spans: readonly CommentSpan[]): string {
  if (spans.length === 0) return content;
  const chunks: string[] = [];
  const touchedLines = new Set<number>();
  let cursor = 0;
  let currentLine = 0;
  for (const span of spans) {
    if (span.pos < cursor) continue;
    const kept = content.slice(cursor, span.pos);
    chunks.push(kept);
    for (let i = 0; i < kept.length; i++) if (kept.charCodeAt(i) === 10) currentLine++;
    touchedLines.add(currentLine);
    if (!content.slice(span.pos, span.end).includes("\n") && needsSpaceBetween(content[span.pos - 1], content[span.end])) chunks.push(" ");
    cursor = span.end;
  }
  chunks.push(content.slice(cursor));
  return cleanupTouchedLines(chunks.join(""), touchedLines);
}

function isShellOrHookFile(relPath: string, ext: string): boolean {
  return ext === ".sh" || relPath.startsWith(".githooks/");
}

function filterNonShebang(hits: readonly HashCommentHit[], content: string): HashCommentHit[] {
  const hasShebang = (content.split("\n")[0] ?? "").startsWith("#!");
  return hits.filter((hit) => !(hasShebang && hit.line === 1 && hit.commentStart === 0));
}

function matchTriple(line: string, i: number): "" | "'''" | '"""' {
  if (line.startsWith('"""', i)) return '"""';
  if (line.startsWith("'''", i)) return "'''";
  return "";
}

function advanceQuotedChar(line: string, i: number, span: LineSpan): number {
  const ch = line[i] ?? "";
  if (span.triple !== "") {
    if (line.startsWith(span.triple, i) && !(span.triple === '"""' && span.escaped)) {
      span.triple = "";
      span.escaped = false;
      return 2;
    }
    span.escaped = ch === "\\" && !span.escaped;
    return 0;
  }
  if (ch === span.quote && !(span.quote === '"' && span.escaped)) span.quote = "";
  span.escaped = span.quote === '"' && ch === "\\" && !span.escaped;
  return 0;
}

function findHashCommentInLine(line: string, state: { triple: "" | "'''" | '"""' }): number | null {
  const span: LineSpan = { triple: state.triple, quote: "", escaped: false };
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
    else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      state.triple = span.triple;
      return i;
    }
  }
  state.triple = span.triple;
  return null;
}

function findHashComments(content: string): HashCommentHit[] {
  const lines = content.split("\n");
  const hits: HashCommentHit[] = [];
  const state: { triple: "" | "'''" | '"""' } = { triple: "" };
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) continue;
    const colIdx = findHashCommentInLine(line.endsWith("\r") ? line.slice(0, -1) : line, state);
    if (colIdx !== null) hits.push({ line: idx + 1, col: colIdx + 1, commentStart: colIdx });
  }
  return hits;
}

function stripHashComments(content: string, preserveShebang: boolean): string {
  const lines = content.split("\n");
  const state: { triple: "" | "'''" | '"""' } = { triple: "" };
  const out: string[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) continue;
    if (preserveShebang && idx === 0 && line.startsWith("#!")) {
      out.push(line);
      continue;
    }
    const hasCr = line.endsWith("\r");
    const body = hasCr ? line.slice(0, -1) : line;
    const colIdx = findHashCommentInLine(body, state);
    if (colIdx === null) {
      out.push(line);
      continue;
    }
    const before = body.slice(0, colIdx).replace(/[ \t]+$/, "");
    if (before !== "") out.push(hasCr ? `${before}\r` : before);
  }
  return out.join("\n");
}

function checkHashHits(rel: string, content: string, shell: boolean, issues: GateIssue[]): void {
  const raw = findHashComments(content);
  const hits = shell ? filterNonShebang(raw, content) : raw;
  for (const hit of hits) issues.push({ file: rel, line: hit.line, col: hit.col, rule: "no-comments", message: "comments forbidden" });
}

export function checkNonTsComments(rootDir: string, files: readonly string[], issues: GateIssue[]): void {
  for (const filePath of files) {
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    const ext = extname(filePath);
    if (TS_EXTS.has(ext)) continue;
    const content = readFileSync(filePath, "utf8");
    if (ext === ".json") {
      try {
        JSON.parse(content);
      } catch {
        issues.push({ file: rel, line: 1, col: 1, rule: "no-comments", message: "invalid JSON or comment in .json file" });
      }
      continue;
    }
    const shell = isShellOrHookFile(rel, ext);
    if (HASH_EXTS.has(ext) || shell) checkHashHits(rel, content, shell, issues);
  }
}

export function checkSourceFileComments(sf: ts.SourceFile, rel: string, issues: GateIssue[]): void {
  for (const span of findTsCommentsInSourceFile(sf)) {
    const pos = lineColAt(sf.text, span.pos);
    issues.push({ file: rel, line: pos.line, col: pos.col, rule: "no-comments", message: "comments forbidden" });
  }
}

export function fixRepoComments(rootDir: string, files: readonly string[], issues: GateIssue[]): number {
  let cleaned = 0;
  for (const filePath of files) {
    const rel = relative(rootDir, filePath).replaceAll("\\", "/");
    const ext = extname(filePath);
    const content = readFileSync(filePath, "utf8");
    if (TS_EXTS.has(ext)) {
      const spans = findTsCommentsInSourceFile(ts.createSourceFile(filePath, content, ts.ScriptTarget.ESNext, true));
      if (spans.length === 0) continue;
      const stripped = stripTsComments(content, spans);
      if (stripped !== content) {
        writeFileSync(filePath, stripped, "utf8");
        cleaned++;
      }
      checkSourceFileComments(ts.createSourceFile(filePath, stripped, ts.ScriptTarget.ESNext, true), rel, issues);
      continue;
    }
    const shell = isShellOrHookFile(rel, ext);
    if (!HASH_EXTS.has(ext) && !shell) continue;
    const hits = shell ? filterNonShebang(findHashComments(content), content) : findHashComments(content);
    if (hits.length === 0) continue;
    const stripped = stripHashComments(content, shell);
    if (stripped !== content) {
      writeFileSync(filePath, stripped, "utf8");
      cleaned++;
    }
    checkHashHits(rel, stripped, shell, issues);
  }
  return cleaned;
}
