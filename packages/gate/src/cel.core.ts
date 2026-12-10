import { type JsonObject, type JsonValue, isJsonArray, isJsonObject, jsonValuesEqual } from "@dyffr/contracts";
import type { CelToken } from "./cel-lex.types";
import { type CelAstNode, GateError } from "./gate.types";

interface ParserState {
  readonly tokens: readonly CelToken[];
  pos: number;
}

function peek(st: ParserState): CelToken {
  return st.tokens[st.pos] ?? { kind: "eof", value: "" };
}

function consume(st: ParserState, expected?: string): CelToken {
  const tok = peek(st);
  if (expected !== undefined && tok.value !== expected) {
    throw new GateError("INVALID_CEL", `Expected "${expected}", got "${tok.value}"`);
  }
  st.pos++;
  return tok;
}

function parseCallOrIdent(st: ParserState, name: string): CelAstNode {
  if (name === "true") return { kind: "literal", value: true };
  if (name === "false") return { kind: "literal", value: false };
  if (name === "null") return { kind: "literal", value: null };
  if (peek(st).value !== "(") return { kind: "ident", name };
  if (name !== "size" && name !== "has") throw new GateError("INVALID_CEL", `Unsupported function "${name}"`);
  consume(st, "(");
  const arg = parseOr(st);
  consume(st, ")");
  return { kind: "call", fn: name, args: [arg] };
}

function parsePrimary(st: ParserState): CelAstNode {
  const tok = consume(st);
  if (tok.kind === "num") return { kind: "literal", value: Number(tok.value) };
  if (tok.kind === "str") return { kind: "literal", value: tok.value };
  if (tok.kind === "ident") return parseCallOrIdent(st, tok.value);
  if (tok.value === "(") {
    const inner = parseOr(st);
    consume(st, ")");
    return inner;
  }
  throw new GateError("INVALID_CEL", `Unexpected token "${tok.value}"`);
}

function parsePostfix(st: ParserState): CelAstNode {
  let node = parsePrimary(st);
  while (peek(st).value === ".") {
    consume(st, ".");
    const prop = consume(st);
    if (prop.kind !== "ident") throw new GateError("INVALID_CEL", `Expected property name after "."`);
    if (peek(st).value === "(" && (prop.value === "all" || prop.value === "exists")) {
      consume(st, "(");
      const iterTok = consume(st);
      if (iterTok.kind !== "ident") throw new GateError("INVALID_CEL", "Expected loop variable identifier");
      consume(st, ",");
      const predicate = parseOr(st);
      consume(st, ")");
      node = { kind: "comprehension", op: prop.value, target: node, iterVar: iterTok.value, predicate };
      continue;
    }
    node = { kind: "member", target: node, property: prop.value };
  }
  return node;
}

function parseUnary(st: ParserState): CelAstNode {
  const tok = peek(st);
  if (tok.value === "!" || tok.value === "-") {
    consume(st);
    return { kind: "unary", op: tok.value, operand: parseUnary(st) };
  }
  return parsePostfix(st);
}

function parseRel(st: ParserState): CelAstNode {
  let left = parseUnary(st);
  const v = peek(st).value;
  if (v === "<" || v === "<=" || v === ">" || v === ">=") {
    consume(st);
    left = { kind: "binary", op: v, left, right: parseUnary(st) };
  }
  return left;
}

function parseEq(st: ParserState): CelAstNode {
  let left = parseRel(st);
  const v = peek(st).value;
  if (v === "==" || v === "!=") {
    consume(st);
    left = { kind: "binary", op: v, left, right: parseRel(st) };
  }
  return left;
}

function parseAnd(st: ParserState): CelAstNode {
  let left = parseEq(st);
  while (peek(st).value === "&&") {
    consume(st);
    left = { kind: "binary", op: "&&", left, right: parseEq(st) };
  }
  return left;
}

function parseOr(st: ParserState): CelAstNode {
  let left = parseAnd(st);
  while (peek(st).value === "||") {
    consume(st);
    left = { kind: "binary", op: "||", left, right: parseAnd(st) };
  }
  return left;
}

export function parseCelSubsetCore(expr: string, tokenize: (e: string) => readonly CelToken[]): CelAstNode {
  const st: ParserState = { tokens: tokenize(expr), pos: 0 };
  const ast = parseOr(st);
  if (peek(st).kind !== "eof") throw new GateError("INVALID_CEL", `Unexpected trailing token "${peek(st).value}"`);
  return ast;
}

function burnFuel(state: { fuel: number }): void {
  state.fuel--;
  if (state.fuel < 0) throw new GateError("FUEL_EXHAUSTED", "CEL evaluation exceeded fuel limit");
}

type OrderedOp = "<" | "<=" | ">" | ">=";

type BinaryOp = "==" | "!=" | OrderedOp | "&&" | "||";

type EvalState = { fuel: number };

function compareNumbers(op: OrderedOp, lv: number, rv: number): boolean {
  if (op === "<") return lv < rv;
  if (op === "<=") return lv <= rv;
  if (op === ">") return lv > rv;
  return lv >= rv;
}

function compareStrings(op: OrderedOp, lv: string, rv: string): boolean {
  if (op === "<") return lv < rv;
  if (op === "<=") return lv <= rv;
  if (op === ">") return lv > rv;
  return lv >= rv;
}

function compareOrdered(op: OrderedOp, lv: JsonValue, rv: JsonValue): boolean {
  if (typeof lv === "number" && typeof rv === "number") return compareNumbers(op, lv, rv);
  if (typeof lv === "string" && typeof rv === "string") return compareStrings(op, lv, rv);
  return false;
}

function isOrderedOp(op: BinaryOp): op is OrderedOp {
  return op === "<" || op === "<=" || op === ">" || op === ">=";
}

function evalBinary(op: BinaryOp, left: CelAstNode, right: CelAstNode, ctx: JsonObject, state: EvalState): JsonValue {
  if (op === "&&") return Boolean(evalNode(left, ctx, state)) && Boolean(evalNode(right, ctx, state));
  if (op === "||") return Boolean(evalNode(left, ctx, state)) || Boolean(evalNode(right, ctx, state));
  const lv = evalNode(left, ctx, state);
  const rv = evalNode(right, ctx, state);
  if (op === "==") return jsonValuesEqual(lv, rv);
  if (op === "!=") return !jsonValuesEqual(lv, rv);
  if (isOrderedOp(op)) return compareOrdered(op, lv, rv);
  return false;
}

function evalCall(fn: "size" | "has", args: readonly CelAstNode[], ctx: JsonObject, state: EvalState): JsonValue {
  const arg = args[0];
  if (arg === undefined) return false;
  if (fn === "has") {
    if (arg.kind !== "member") throw new GateError("INVALID_CEL", "has() requires member expression");
    const target = evalNode(arg.target, ctx, state);
    return isJsonObject(target) && Object.hasOwn(target, arg.property);
  }
  const val = evalNode(arg, ctx, state);
  if (typeof val === "string" || isJsonArray(val)) return val.length;
  if (isJsonObject(val)) return Object.keys(val).length;
  return 0;
}

function collectionItems(collection: JsonValue): readonly JsonValue[] {
  if (isJsonArray(collection)) return collection;
  if (isJsonObject(collection)) return Object.values(collection);
  return [];
}

function evalComprehension(
  op: "exists" | "all",
  target: CelAstNode,
  iterVar: string,
  predicate: CelAstNode,
  ctx: JsonObject,
  state: EvalState,
): boolean {
  const items = collectionItems(evalNode(target, ctx, state));
  for (const item of items) {
    burnFuel(state);
    const childCtx: JsonObject = { ...ctx, [iterVar]: item };
    const matched = Boolean(evalNode(predicate, childCtx, state));
    if (op === "exists" && matched) return true;
    if (op === "all" && !matched) return false;
  }
  return op === "all";
}

function evalMember(node: { readonly target: CelAstNode; readonly property: string }, ctx: JsonObject, state: EvalState): JsonValue {
  const target = evalNode(node.target, ctx, state);
  return isJsonObject(target) ? (target[node.property] ?? null) : null;
}

function evalUnaryOp(op: "!" | "-", val: JsonValue): JsonValue {
  if (op === "!") {
    if (typeof val !== "boolean") throw new GateError("INVALID_CEL", `Unary "!" requires boolean, got ${typeof val}`);
    return !val;
  }
  if (typeof val !== "number") throw new GateError("INVALID_CEL", `Unary "-" requires number, got ${typeof val}`);
  return -val;
}

function evalNode(node: CelAstNode, ctx: JsonObject, state: EvalState): JsonValue {
  burnFuel(state);
  switch (node.kind) {
    case "literal":
      return node.value;
    case "ident":
      return ctx[node.name] ?? null;
    case "member":
      return evalMember(node, ctx, state);
    case "unary":
      return evalUnaryOp(node.op, evalNode(node.operand, ctx, state));
    case "binary":
      return evalBinary(node.op, node.left, node.right, ctx, state);
    case "call":
      return evalCall(node.fn, node.args, ctx, state);
    case "comprehension":
      return evalComprehension(node.op, node.target, node.iterVar, node.predicate, ctx, state);
  }
}

export function evaluateCelSubsetCore(ast: CelAstNode, context: JsonObject, maxFuel = 1000): boolean {
  return Boolean(evalNode(ast, context, { fuel: maxFuel }));
}
