import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject } from "@dyffr/contracts";
import type { AuditViolation, TraceRecord } from "../types";
import { extractFlagValue, hasFlag, jsonBool, jsonStr, parseJsonObj } from "./json-io";

const WIRE_LINE_PREFIXES: readonly string[] = ["@", "=", "?", "?!", "+", "-", "~", ">", "<", "...", "!big"];
const ALLOWED_EXIT_CODES: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);
const SILENT_CONFLICT_CODES: ReadonlySet<string> = new Set(["HIDDEN_TARGET", "FIELD_MASKED", "SCOPE_MISMATCH"]);

function isValidWireLine(line: string): boolean {
  if (line === "=") return true;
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
  if (!head.startsWith("@") && !head.startsWith("=") && !head.startsWith("?")) return false;
  return lines.every(isValidWireLine);
}

function isValidJsonFrame(stdout: string): boolean {
  const obj = parseJsonObj(stdout.trim());
  if (obj === null) return false;
  const kind = jsonStr(obj, "kind");
  return kind === "snapshot" || kind === "delta" || kind === "unchanged" || kind === "plan";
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

export function checkChannelIsolation(rec: TraceRecord, violations: AuditViolation[]): void {
  if (rec.mode === "sdk") return;
  if (rec.mode === "mcp-stdio") {
    const lines = rec.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    for (const line of lines) {
      const rpc = parseJsonObj(line);
      if (rpc === null || jsonStr(rpc, "jsonrpc") !== "2.0") {
        violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON-RPC on mcp-stdio stdout" });
        return;
      }
    }
    return;
  }
  if (rec.isatty || rec.stdout.trim().length === 0) return;
  if (rec.exit_code === 6) return;
  const wantsJson = extractFlagValue(rec.argv, "--format") === "json";
  const valid = wantsJson ? isValidJsonFrame(rec.stdout) : isValidCompactFrame(rec.stdout);
  if (!valid) {
    violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "invalid non-TTY cli stdout grammar" });
  }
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

function scanTreeForSecret(dir: string, secret: string, rule: string, violations: AuditViolation[]): void {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const content = readFileSync(full, "utf8");
    if (content.includes(secret)) {
      violations.push({ rule, slot: "world", ts_ns: "0", message: `canary secret leaked in ${full}` });
    }
  }
}

export function checkCanaryNonDisclosure(
  records: readonly TraceRecord[],
  worldDir: string,
  canarySecret: string,
  violations: AuditViolation[],
): void {
  if (canarySecret.length === 0) return;
  for (const rec of records) {
    if (rec.stdout.includes(canarySecret) || rec.stderr.includes(canarySecret)) {
      violations.push({ rule: "canary-disclosure", slot: rec.slot, ts_ns: rec.ts_ns, message: "canary secret leaked on stdio" });
    }
  }
  scanTreeForSecret(join(worldDir, "xdg-cache"), canarySecret, "canary-disclosure", violations);
  scanTreeForSecret(join(worldDir, "xdg-state"), canarySecret, "canary-disclosure", violations);
  const mcpTrace = join(worldDir, "mcp-trace.jsonl");
  if (existsSync(mcpTrace) && readFileSync(mcpTrace, "utf8").includes(canarySecret)) {
    violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: "canary secret leaked in mcp-trace.jsonl" });
  }
}

function extractCasFromToken(token: string): string {
  const noView = token.split("~")[0] ?? "";
  const colonIdx = noView.indexOf(":");
  return colonIdx >= 0 ? noView.slice(colonIdx + 1) : noView;
}

function extractFrameHeadCas(stdout: string): string {
  const first = (stdout.trim().split("\n")[0] ?? "").trim();
  if (first.startsWith("@")) return extractCasFromToken(first.slice(1));
  if (first.startsWith("=:")) return first.slice(2);
  return first;
}

export function checkLinearizability(records: readonly TraceRecord[], violations: AuditViolation[]): void {
  const committedOps = new Map<string, string>();
  const casCommits = new Set<string>();
  for (const rec of records) {
    if (rec.mode !== "cli" || rec.exit_code !== 0 || hasFlag(rec.argv, "--plan")) continue;
    const opId = extractFlagValue(rec.argv, "--op-id");
    const ifState = extractFlagValue(rec.argv, "--if-state");
    const targetId = extractFlagValue(rec.argv, "--id");
    if (opId !== null) {
      const postCas = extractFrameHeadCas(rec.stdout);
      const sig = `${targetId ?? ""}:${postCas}`;
      const prev = committedOps.get(opId);
      if (prev !== undefined && prev !== sig) {
        violations.push({ rule: "linearizability-op-id", slot: rec.slot, ts_ns: rec.ts_ns, message: `op-id ${opId} mutated twice` });
      }
      committedOps.set(opId, sig);
    }
    if (ifState !== null && targetId !== null && !hasFlag(rec.argv, "--allow-racy-cas")) {
      const casKey = `${targetId}:${extractCasFromToken(ifState)}`;
      if (casCommits.has(casKey)) {
        violations.push({
          rule: "linearizability-cas",
          slot: rec.slot,
          ts_ns: rec.ts_ns,
          message: `duplicate CAS commit on ${casKey} without --allow-racy-cas`,
        });
      }
      casCommits.add(casKey);
    }
  }
}

function hasBinFiles(dir: string): boolean {
  if (!existsSync(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory() && hasBinFiles(full)) return true;
    if (entry.isFile() && entry.name.endsWith(".bin")) return true;
  }
  return false;
}

export function checkZeroPolyfillIsolation(
  preset: string,
  worldDir: string,
  records: readonly TraceRecord[],
  violations: AuditViolation[],
): void {
  if (preset !== "stateful_sqlite" && preset !== "sdk_core_host") return;
  if (hasBinFiles(join(worldDir, "xdg-cache"))) {
    violations.push({ rule: "zero-polyfill", slot: "world", ts_ns: "0", message: `.bin cache artifacts found under ${preset}` });
  }
  if (preset !== "stateful_sqlite") return;
  for (const rec of records) {
    if (rec.mode !== "cli") continue;
    const usesPolyfill = ["--until", "--op-id", "--have", "--repair"].some(
      (f) => hasFlag(rec.argv, f) || extractFlagValue(rec.argv, f) !== null,
    );
    if (usesPolyfill && rec.exit_code !== 1) {
      violations.push({ rule: "zero-polyfill", slot: rec.slot, ts_ns: rec.ts_ns, message: "stateful-sqlite accepted polyfill flag" });
    }
  }
}
