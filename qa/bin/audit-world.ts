import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AuditViolation, TraceRecord } from "../types";
import { extractFlagValue, hasFlag } from "./json-io";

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

export function checkFilePermissions(worldDir: string, violations: AuditViolation[]): void {
  const checkMode = (path: string, expected: number, label: string): void => {
    if (!existsSync(path)) return;
    const actual = statSync(path).mode & 0o777;
    if (actual !== expected) {
      violations.push({
        rule: "permissions",
        slot: "world",
        ts_ns: "0",
        message: `${label} permissions 0${actual.toString(8)} != expected 0${expected.toString(8)}`,
      });
    }
  };
  checkMode(join(worldDir, "xdg-cache"), 0o700, "xdg-cache root");
  checkMode(join(worldDir, "xdg-state"), 0o700, "xdg-state root");
  checkMode(join(worldDir, "xdg-state", "shop", "secret.key"), 0o600, "secret.key");
  const cacheDir = join(worldDir, "xdg-cache");
  if (existsSync(cacheDir)) {
    for (const entry of readdirSync(cacheDir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
      checkMode(join(entry.parentPath, entry.name), 0o600, `.bin file ${entry.name}`);
    }
  }
}
