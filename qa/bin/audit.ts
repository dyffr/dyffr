import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AuditResult, AuditViolation, InvokeMode, TraceRecord } from "../types";
import { checkChannelIsolation, checkOutcomeLattice } from "./audit-checks";
import { checkCanaryNonDisclosure, checkFilePermissions, checkLinearizability, checkZeroPolyfillIsolation } from "./audit-world";
import { jsonBool, jsonNum, jsonObjArr, jsonStr, jsonStrArr, parseJsonObj, readJsonObjFile } from "./json-io";

function toInvokeMode(val: string | null): InvokeMode {
  if (val === "mcp-stdio") return "mcp-stdio";
  if (val === "mcp-http") return "mcp-http";
  if (val === "sdk") return "sdk";
  return "cli";
}

function parseTraceLine(line: string): TraceRecord | null {
  const obj = parseJsonObj(line);
  if (obj === null) return null;
  return {
    ts_ns: jsonStr(obj, "ts_ns") ?? "0",
    slot: jsonStr(obj, "slot") ?? "00",
    mode: toInvokeMode(jsonStr(obj, "mode")),
    isatty: jsonBool(obj, "isatty") ?? false,
    fault: jsonStr(obj, "fault"),
    argv: jsonStrArr(obj, "argv"),
    stdout: jsonStr(obj, "stdout") ?? "",
    stderr: jsonStr(obj, "stderr") ?? "",
    exit_code: jsonNum(obj, "exit_code") ?? 1,
    tags: jsonStrArr(obj, "tags"),
  };
}

export function loadMergedTrace(sessionDir: string): readonly TraceRecord[] {
  const slotsDir = join(sessionDir, "slots");
  if (!existsSync(slotsDir)) return [];
  const records: TraceRecord[] = [];
  for (const entry of readdirSync(slotsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const tracePath = join(slotsDir, entry.name, "out", "trace.jsonl");
    if (!existsSync(tracePath)) continue;
    const lines = readFileSync(tracePath, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0);
    for (const line of lines) {
      const rec = parseTraceLine(line);
      if (rec !== null) records.push(rec);
    }
  }
  return records.toSorted((a, b) => {
    const da = BigInt(a.ts_ns);
    const db = BigInt(b.ts_ns);
    if (da < db) return -1;
    return da > db ? 1 : 0;
  });
}

function checkAgentReports(sessionDir: string, violations: AuditViolation[]): Set<string> {
  const slotsDir = join(sessionDir, "slots");
  const seenTags = new Set<string>();
  if (!existsSync(slotsDir)) return seenTags;
  for (const slot of ["01", "02", "03", "04"]) {
    const reportObj = readJsonObjFile(join(slotsDir, slot, "out", "report.json"));
    if (reportObj === null) continue;
    for (const t of jsonStrArr(reportObj, "exercised_tags")) seenTags.add(t);
    const status = jsonStr(reportObj, "status");
    if (status === "fail") {
      violations.push({ rule: "agent-report", slot, ts_ns: "0", message: `agent ${slot} explicitly reported failure` });
    }
    for (const f of jsonObjArr(reportObj, "findings")) {
      if (jsonStr(f, "status") === "fail") {
        violations.push({
          rule: "agent-report",
          slot,
          ts_ns: "0",
          message: `finding failure in slot ${slot}: ${jsonStr(f, "detail") ?? jsonStr(f, "tag") ?? "unknown"}`,
        });
      }
    }
  }
  return seenTags;
}

function checkSlotCompleteness(
  sessionDir: string,
  records: readonly TraceRecord[],
  reportedTags: ReadonlySet<string>,
): { readonly incompleteSlots: readonly string[]; readonly missingTags: readonly string[] } {
  const slotsDir = join(sessionDir, "slots");
  const incompleteSlots: string[] = [];
  const seenTags = new Set<string>();
  for (const rec of records) {
    for (const tag of rec.tags) seenTags.add(tag);
  }
  for (const t of reportedTags) seenTags.add(t);
  const missingTags: string[] = [];
  if (!existsSync(slotsDir)) return { incompleteSlots: ["01", "02", "03", "04"], missingTags };
  for (const slot of ["01", "02", "03", "04"]) {
    const slotDir = join(slotsDir, slot);
    if (!existsSync(join(slotDir, "state", "DONE"))) incompleteSlots.push(slot);
    const cardObj = readJsonObjFile(join(slotDir, "card.json"));
    if (cardObj === null) continue;
    for (const reqTag of jsonStrArr(cardObj, "required_tags")) {
      if (!seenTags.has(reqTag)) missingTags.push(`${slot}:${reqTag}`);
    }
  }
  return { incompleteSlots, missingTags };
}

function readSessionMeta(sessionDir: string): { readonly preset: string; readonly canary: string } {
  const endpoints = readJsonObjFile(join(sessionDir, "world", "endpoints.json"));
  if (endpoints === null) return { preset: "", canary: "tok_CANARY_99182" };
  return {
    preset: jsonStr(endpoints, "world_preset") ?? "",
    canary: jsonStr(endpoints, "canary_secret") ?? "tok_CANARY_99182",
  };
}

export function runAudit(sessionDir: string): AuditResult {
  const records = loadMergedTrace(sessionDir);
  const meta = readSessionMeta(sessionDir);
  const worldDir = join(sessionDir, "world");
  const violations: AuditViolation[] = [];
  for (const rec of records) {
    checkChannelIsolation(rec, violations);
    checkOutcomeLattice(rec, violations);
  }
  checkCanaryNonDisclosure(records, worldDir, meta.canary, violations);
  checkLinearizability(records, violations);
  checkZeroPolyfillIsolation(meta.preset, worldDir, records, violations);
  checkFilePermissions(worldDir, violations);
  const reportedTags = checkAgentReports(sessionDir, violations);
  const completeness = checkSlotCompleteness(sessionDir, records, reportedTags);
  if (violations.length > 0) {
    return {
      status: "FAIL",
      violations,
      missing_tags: completeness.missingTags,
      incomplete_slots: completeness.incompleteSlots,
    };
  }
  if (completeness.incompleteSlots.length > 0 || completeness.missingTags.length > 0) {
    return {
      status: "INCOMPLETE",
      violations,
      missing_tags: completeness.missingTags,
      incomplete_slots: completeness.incompleteSlots,
    };
  }
  return { status: "PASS", violations: [], missing_tags: [], incomplete_slots: [] };
}

if (import.meta.main) {
  const sessionDir = process.argv[2] ?? "";
  if (sessionDir.length === 0) {
    process.stderr.write("usage: audit.ts <session_dir>\n");
    process.exit(1);
  }
  const result = runAudit(sessionDir);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status === "FAIL") process.exit(1);
  if (result.status === "INCOMPLETE") process.exit(2);
  process.exit(0);
}
