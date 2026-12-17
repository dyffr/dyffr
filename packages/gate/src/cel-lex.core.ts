import type { CelToken } from "./cel-lex.types";
import { GateError } from "./gate.types";

const TWO_CHAR_OPS: readonly string[] = ["==", "!=", "<=", ">=", "&&", "||"];
const SINGLE_OPS: readonly string[] = ["<", ">", "!", "-"];
const PUNCT_CHARS: readonly string[] = ["(", ")", ".", ","];

function readStringToken(expr: string, start: number): { readonly token: CelToken; readonly next: number } {
  const quote = expr.charAt(start);
  let out = "";
  let i = start + 1;
  while (i < expr.length) {
    const ch = expr.charAt(i);
    if (ch === "\\") {
      const esc = expr.charAt(i + 1);
      if (esc.length === 0) throw new GateError("INVALID_CEL", "Unterminated escape in CEL string");
      out += esc;
      i += 2;
      continue;
    }
    if (ch === quote) return { token: { kind: "str", value: out }, next: i + 1 };
    out += ch;
    i++;
  }
  throw new GateError("INVALID_CEL", "Unterminated CEL string literal");
}

function readNumberToken(expr: string, start: number): { readonly token: CelToken; readonly next: number } {
  let i = start;
  let seenDot = false;
  while (i < expr.length) {
    const ch = expr.charAt(i);
    if (ch === "." && !seenDot) {
      seenDot = true;
      i++;
      continue;
    }
    if (!/[0-9]/.test(ch)) break;
    i++;
  }
  if (expr.charAt(i - 1) === ".") {
    throw new GateError("INVALID_CEL", `Malformed number literal "${expr.slice(start, i)}"`);
  }
  return { token: { kind: "num", value: expr.slice(start, i) }, next: i };
}

function readIdentToken(expr: string, start: number): { readonly token: CelToken; readonly next: number } {
  let i = start;
  while (i < expr.length && /[A-Za-z0-9_]/.test(expr.charAt(i))) i++;
  return { token: { kind: "ident", value: expr.slice(start, i) }, next: i };
}

function readLiteralToken(expr: string, start: number, ch: string): { readonly token: CelToken; readonly next: number } {
  if (ch === '"' || ch === "'") return readStringToken(expr, start);
  if (/[0-9]/.test(ch)) return readNumberToken(expr, start);
  if (/[A-Za-z_]/.test(ch)) return readIdentToken(expr, start);
  throw new GateError("INVALID_CEL", `Unexpected character "${ch}" in CEL expression`);
}

function scanToken(expr: string, start: number): { readonly token: CelToken | null; readonly next: number } {
  const ch = expr.charAt(start);
  if (/\s/.test(ch)) return { token: null, next: start + 1 };
  const two = expr.slice(start, start + 2);
  if (TWO_CHAR_OPS.includes(two)) return { token: { kind: "op", value: two }, next: start + 2 };
  if (SINGLE_OPS.includes(ch)) return { token: { kind: "op", value: ch }, next: start + 1 };
  if (PUNCT_CHARS.includes(ch)) return { token: { kind: "punct", value: ch }, next: start + 1 };
  const literal = readLiteralToken(expr, start, ch);
  return { token: literal.token, next: literal.next };
}

export function tokenizeCelCore(expr: string): readonly CelToken[] {
  const tokens: CelToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const scanned = scanToken(expr, i);
    if (scanned.token !== null) tokens.push(scanned.token);
    i = scanned.next;
  }
  tokens.push({ kind: "eof", value: "" });
  return tokens;
}
