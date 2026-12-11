import type { JsonObject, JsonValue } from "@dyffr/contracts";
import type { AuditViolation, TraceRecord } from "../types";
import { extractFlagValue, hasFlag, jsonBool, jsonNum, jsonObj, jsonStr, parseJsonObj } from "./json-io";

const WIRE_LINE_PREFIXES: readonly string[] = ["@", "=", "?", "?!", "+", "-", "~", ">", "<", "...", "!big"];
const ALLOWED_EXIT_CODES: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);
const SILENT_CONFLICT_CODES: ReadonlySet<string> = new Set(["HIDDEN_TARGET", "FIELD_MASKED", "SCOPE_MISMATCH"]);
const ANSI_ESCAPE = String.fromCharCode(27);
const HEADER_TOKEN_PATTERN = /^@([a-zA-Z0-9_-]+\/)?[a-zA-Z0-9_-]+:[a-zA-Z0-9_%-]+(~[a-zA-Z0-9_%,.-]+)?$/;

function containsAnsiEscape(text: string): boolean {
  return text.includes(`${ANSI_ESCAPE}[`);
}

function isValidWireLine(line: string): boolean {
  if (line === "=" || line.startsWith("=:")) return true;
  for (const prefix of WIRE_LINE_PREFIXES) {
    if (line.startsWith(prefix)) return true;
  }
  return false;
}

function isValidCompactFrame(stdout: string): boolean {
  const lines = stdout
    .trim()
    .split("\n")
    .filter((l) => l.length > 0);
  if (lines.length === 0) return false;
  const head = lines[0] ?? "";
  if (!head.startsWith("@") && !head.startsWith("=") && !head.startsWith("?") && !head.startsWith("?!")) return false;
  if (head.startsWith("@") && !HEADER_TOKEN_PATTERN.test(head)) return false;
  if (head.startsWith("=") && head !== "=" && !head.startsWith("=:")) return false;
  if (head.startsWith("? ") && !head.startsWith("? plan precond=")) return false;
  return lines.every(isValidWireLine);
}

function hasValidTokenForKind(kind: string, token: JsonValue | undefined): boolean {
  return kind === "plan" ? token === null : typeof token === "string";
}

function hasValidPayloadForKind(kind: string, obj: JsonObject): boolean {
  if (kind === "snapshot") return Array.isArray(obj["entities"]) && jsonObj(obj, "boundary") !== null;
  if (kind === "delta" || kind === "plan") return Array.isArray(obj["ops"]);
  return true;
}

function isValidJsonFrame(stdout: string): boolean {
  const obj = parseJsonObj(stdout.trim());
  if (obj === null) return false;
  const kind = jsonStr(obj, "kind");
  if (kind !== "snapshot" && kind !== "delta" && kind !== "unchanged" && kind !== "plan") return false;
  if (!hasValidTokenForKind(kind, obj["token"])) return false;
  if (!hasValidPayloadForKind(kind, obj)) return false;
  const boundary = jsonObj(obj, "boundary");
  return boundary === null || (jsonNum(boundary, "shown") !== null && jsonNum(boundary, "total") !== null);
}

function parseLastJsonLine(text: string): JsonObject | null {
  const lines = text.trim().split("\n").reverse();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    const parsed = parseJsonObj(trimmed);
    if (parsed !== null) return parsed;
  }
  return null;
}

function checkMcpPayload(rec: TraceRecord, rpc: JsonObject, violations: AuditViolation[]): void {
  if (jsonStr(rpc, "jsonrpc") !== "2.0") {
    violations.push({ rule: "mcp-protocol", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON-RPC 2.0 packet" });
    return;
  }
  const res = jsonObj(rpc, "result");
  if (res === null) return;
  const isError = jsonBool(res, "isError");
  const meta = jsonObj(res, "_meta");
  const outcome = meta !== null ? jsonStr(meta, "outcome") : null;
  if (isError === true) {
    if (outcome !== "CONFLICT" && outcome !== "GATE_TIMEOUT" && outcome !== "ERROR" && outcome !== "AMBIGUOUS_COMMIT") {
      violations.push({ rule: "mcp-protocol", slot: rec.slot, ts_ns: rec.ts_ns, message: `invalid MCP error outcome ${outcome}` });
    }
    if ((outcome === "ERROR" || outcome === "AMBIGUOUS_COMMIT") && rec.stdout.includes("@")) {
      violations.push({ rule: "mcp-protocol", slot: rec.slot, ts_ns: rec.ts_ns, message: "MCP ERROR/AMBIGUOUS leaked state token" });
    }
  }
}

function checkMcpTraffic(rec: TraceRecord, violations: AuditViolation[]): void {
  if (rec.mode === "mcp-stdio") {
    const lines = rec.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    for (const line of lines) {
      const rpc = parseJsonObj(line);
      if (rpc === null) {
        violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON on mcp-stdio stdout" });
        return;
      }
      checkMcpPayload(rec, rpc, violations);
    }
    return;
  }
  if (rec.mode === "mcp-http") {
    const trimmed = rec.stdout.trim();
    if (trimmed.length === 0) return;
    const rpc = parseJsonObj(trimmed);
    if (rpc === null) {
      violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON response on mcp-http" });
      return;
    }
    checkMcpPayload(rec, rpc, violations);
  }
}

function checkCliTokenBudget(rec: TraceRecord, format: string | null, violations: AuditViolation[]): void {
  if (rec.exit_code !== 0 || format === "json") return;
  const budgetStr = extractFlagValue(rec.argv, "--budget");
  if (budgetStr === null) return;
  const budget = Number(budgetStr);
  if (Number.isNaN(budget) || budget <= 0) return;
  const estTokens = Math.ceil(Buffer.byteLength(rec.stdout, "utf8") / 4);
  if (estTokens > budget && !rec.stdout.includes("!big ")) {
    violations.push({
      rule: "channel-isolation",
      slot: rec.slot,
      ts_ns: rec.ts_ns,
      message: `frame size ${estTokens} exceeded --budget ${budget} without !big`,
    });
  }
}

function checkCliPty(rec: TraceRecord, format: string | null, violations: AuditViolation[]): void {
  // PTY capture goes through `script`, which rewrites LF as CRLF. The trailing
  // CR is a wrapper artifact, not target output — normalize before grammar
  // validation. ANSI detection stays on the raw stream (CR is not an escape).
  const stdout = rec.stdout.replaceAll("\r\n", "\n");
  const out = stdout.trim();
  if (out.length === 0) return;
  if (format === "compact") {
    if (containsAnsiEscape(rec.stdout) || !isValidCompactFrame(out)) {
      violations.push({
        rule: "channel-isolation",
        slot: rec.slot,
        ts_ns: rec.ts_ns,
        message: "PTY --format compact contained ANSI or invalid wire",
      });
    }
    return;
  }
  if (format === "json") {
    if (containsAnsiEscape(rec.stdout) || !isValidJsonFrame(out)) {
      violations.push({
        rule: "channel-isolation",
        slot: rec.slot,
        ts_ns: rec.ts_ns,
        message: "PTY --format json contained ANSI or invalid JSON",
      });
    }
    return;
  }
  if (
    rec.exit_code === 0 &&
    !hasFlag(rec.argv, "--plan") &&
    !containsAnsiEscape(rec.stdout) &&
    !out.includes("ID") &&
    !out.includes("STATUS")
  ) {
    violations.push({
      rule: "channel-isolation",
      slot: rec.slot,
      ts_ns: rec.ts_ns,
      message: "PTY human output missing ANSI table markers",
    });
  }
}

export function checkChannelIsolation(rec: TraceRecord, violations: AuditViolation[]): void {
  if (rec.mode === "sdk") return;
  if (rec.mode === "mcp-stdio" || rec.mode === "mcp-http") {
    checkMcpTraffic(rec, violations);
    return;
  }
  const format = extractFlagValue(rec.argv, "--format");
  if (rec.isatty) {
    checkCliPty(rec, format, violations);
    return;
  }
  if (containsAnsiEscape(rec.stdout)) {
    violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "ANSI escape codes leaked on piped stdout" });
  }
  if (rec.stdout.trim().length === 0) return;
  if (rec.exit_code === 6) return;
  const wantsJson = format === "json";
  const valid = wantsJson ? isValidJsonFrame(rec.stdout) : isValidCompactFrame(rec.stdout);
  if (!valid) {
    violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "invalid non-TTY cli stdout grammar" });
  }
  checkCliTokenBudget(rec, format, violations);
}

function checkExit4Lattice(rec: TraceRecord, errObj: JsonObject | null, violations: AuditViolation[]): void {
  const code = errObj !== null ? jsonStr(errObj, "code") : null;
  if (code === null) {
    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 4 missing stderr JSON code" });
    return;
  }
  const out = rec.stdout.trim();
  const wantsJson = extractFlagValue(rec.argv, "--format") === "json";
  const validFrame = wantsJson ? isValidJsonFrame(out) : isValidCompactFrame(out);
  if (code === "CAS_CONFLICT" && !validFrame) {
    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "CAS_CONFLICT missing divergence frame" });
  }
  if (SILENT_CONFLICT_CODES.has(code) && out.length > 0) {
    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: `${code} emitted non-empty stdout` });
  }
}

function checkExit5And6Lattice(rec: TraceRecord, errObj: JsonObject | null, violations: AuditViolation[]): void {
  const code = errObj !== null ? jsonStr(errObj, "code") : null;
  if (rec.exit_code === 5) {
    if (code !== "GATE_TIMEOUT" || !isValidCompactFrame(rec.stdout)) {
      violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 5 violates GATE_TIMEOUT contract" });
    }
    return;
  }
  const opId = extractFlagValue(rec.argv, "--op-id") ?? "";
  const expectedOut = opId.length > 0 ? `?! ${opId}` : "?! ";
  const outTrim = rec.stdout.trim();
  if (code !== "AMBIGUOUS_COMMIT" || !outTrim.startsWith(expectedOut) || outTrim.includes("@")) {
    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 6 violates ?! <op_id> contract" });
  }
}

export function checkOutcomeLattice(rec: TraceRecord, violations: AuditViolation[]): void {
  if (rec.mode !== "cli") return;
  if (!ALLOWED_EXIT_CODES.has(rec.exit_code)) {
    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: `disallowed exit code ${rec.exit_code}` });
    return;
  }
  if (rec.exit_code === 0) {
    if (rec.stdout.trim().length === 0) {
      violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 0 emitted empty stdout" });
    }
    return;
  }
  const errObj = parseLastJsonLine(rec.stderr);
  if (rec.exit_code === 1) {
    const validErr = errObj !== null && jsonStr(errObj, "code") !== null && jsonBool(errObj, "retryable") !== null;
    if (rec.stdout.trim().length > 0 || !validErr) {
      violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 1 violates empty-stdout/JSON-stderr" });
    }
    return;
  }
  if (rec.exit_code === 4) checkExit4Lattice(rec, errObj, violations);
  else checkExit5And6Lattice(rec, errObj, violations);
}
