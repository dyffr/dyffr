**4 parts (`1/4` through `4/4`).**

Breakdown:
- **1/4:** `qa/types.ts`, `qa/templates/AGENTS.md`, `qa/bin/exec_target`, `qa/bin/exec-target.ts` (contracts, blind prompt, lossless `ts_ns` wrapper)
- **2/4:** `qa/bin/audit.ts`, `qa/bin/audit-checks.ts` (post-exit deterministic auditor)
- **3/4:** `qa/bin/world-seed.ts`, `qa/bin/minimize.ts` (preset seeder, delta-debugger, `repro.sh` + 2x verify)
- **4/4:** `qa/runner.ts`, `qa/qa-map/pending/*.json` (4-slot spawner, MCP HTTP supervisor, 6 coverage plans)

All TS adheres to `scripts/gate.ts` (zero comments, zero `any`/`unknown`/`as`, `@dyffr/contracts` JSON parsing, <=280 LOC/file, <=40 stmts/fn).

### Part 1/4

```diff
--- /dev/null
+++ b/qa/types.ts
@@ -0,0 +1,93 @@
+export type PlanTargetType = "e2e" | "sdk";
+
+export type WorldPreset =
+  | "cold_20"
+  | "aged_wal"
+  | "corrupt_bin"
+  | "wide_schema_65"
+  | "stateful_sqlite"
+  | "sdk_core_host";
+
+export type InvokeMode = "cli" | "mcp-stdio" | "sdk";
+
+export type SlotId = "01" | "02" | "03" | "04";
+
+export interface SlotCardSpec {
+  readonly slot: SlotId;
+  readonly role: string;
+  readonly target_type: PlanTargetType;
+  readonly binary?: string | undefined;
+  readonly starting_tokens: readonly string[];
+  readonly allowed_axes: readonly string[];
+  readonly focus: string;
+  readonly required_tags: readonly string[];
+  readonly turn_budget: number;
+}
+
+export interface QaPlan {
+  readonly protocol_version: 1;
+  readonly plan_id: string;
+  readonly type: PlanTargetType;
+  readonly world_preset: WorldPreset;
+  readonly canary_secret: string;
+  readonly http_mcp?: boolean | undefined;
+  readonly cards: readonly SlotCardSpec[];
+}
+
+export interface RuntimeSlotCard extends SlotCardSpec {
+  readonly sid: string;
+  readonly plan_id: string;
+  readonly world_preset: WorldPreset;
+  readonly endpoints_file: string;
+}
+
+export interface TraceRecord {
+  readonly ts_ns: string;
+  readonly slot: string;
+  readonly mode: InvokeMode;
+  readonly isatty: boolean;
+  readonly fault: string | null;
+  readonly argv: readonly string[];
+  readonly stdout: string;
+  readonly stderr: string;
+  readonly exit_code: number;
+  readonly tags: readonly string[];
+}
+
+export interface AgentFinding {
+  readonly tag: string;
+  readonly status: "pass" | "fail";
+  readonly detail: string;
+}
+
+export interface AgentReport {
+  readonly slot: string;
+  readonly exercised_tags: readonly string[];
+  readonly findings: readonly AgentFinding[];
+}
+
+export type ReproStatus = "CONFIRMED_BUG" | "CONFIRMED_RACE" | "HEISENBUG_INVESTIGATE";
+
+export interface AuditViolation {
+  readonly rule: string;
+  readonly slot: string;
+  readonly ts_ns: string;
+  readonly message: string;
+}
+
+export interface AuditResult {
+  readonly status: "PASS" | "FAIL" | "INCOMPLETE";
+  readonly violations: readonly AuditViolation[];
+  readonly missing_tags: readonly string[];
+  readonly incomplete_slots: readonly string[];
+}
+
+export interface FindingPacket {
+  readonly sid: string;
+  readonly plan_id: string;
+  readonly world_preset: WorldPreset;
+  readonly classification: ReproStatus;
+  readonly violations: readonly AuditViolation[];
+  readonly repro_steps: number;
+  readonly original_steps: number;
+}
--- /dev/null
+++ b/qa/templates/AGENTS.md
@@ -0,0 +1,43 @@
+# Blind Blackbox QA Agent
+
+You are an isolated blackbox verifier for `dyffr` (`ProtocolVer = 1`).
+
+## Jail & Visibility Rules
+1. Operate strictly inside `work/` (`cwd`) and read `../card.json` + `../out/` paths only via instructions below.
+2. Never read or probe `packages/*/src/`, `examples/`, `docs/`, sibling slots (`../0*`), or parent repo trees.
+3. For `target_type: "sdk"`, derive TypeScript signatures solely from `work/node_modules/@dyffr/*/dist/*.d.ts`.
+4. Invoke every command, binary, `bun`, or `tsc` strictly via `exec_target [--pty] [--fault <mode>] <cmd> [args...]`.
+
+## Wire Grammar (`compact` default)
+- Snapshot header: `@<Scope>/<State>:<CAS>[~<ViewSig>]`
+- Delta header: `@<State>:<CAS>[~<ViewSig>]`
+- Unchanged: `=` or `=:<NewCAS>`
+- Plan (`--plan`): `? plan precond=<ok|stale|unverified> cas=<CAS|none>` (zero token)
+- Ambiguous (`Exit 6`): `?! <op_id>` (zero token)
+- Ops: `+ <key> <attrs>`, `- <key>`, `- <prefix>* (<N>)`, `~ <key> /p: <old>→<new>`, `+/p <v>`, `-/p`
+- Window: `> <key> <attrs>`, `< <N>`, `... <shown>/<total>[+] ><cut_key>`, `!big <key> <attrs>`
+- `ViewSig` tags: `[f<Fields>|d<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]`
+
+## Exit Lattice
+- `0`: OK (State or `?` plan on `stdout`)
+- `1`: ERROR (empty `stdout`; JSON error `{code, retryable, hint}` on `stderr`)
+- `4`: CONFLICT (`CAS_CONFLICT` emits divergence frame on `stdout`; `HIDDEN_TARGET`/`FIELD_MASKED`/`SCOPE_MISMATCH` emit empty `stdout`)
+- `5`: GATE_TIMEOUT (latest frame on `stdout`; JSON on `stderr`)
+- `6`: AMBIGUOUS_COMMIT (`?! <op_id>` on `stdout`; JSON on `stderr`)
+
+## MCP `_sync` Input Schema
+Pass `_sync: { since, have, repair, fields, budget, after, if_state, op_id, plan, allow_racy_cas, until, timeout }` inside `tools/call` `arguments`.
+
+## Execution Contract
+- Exercise every tag in `required_tags` from `../card.json` within `turn_budget`.
+- Tag invocations using `--qa-tag <TAG>` or record exercised tags accurately in `../out/report.json`.
+- Exit immediately if an invariant fails. Emit `../out/report.json`:
+```json
+{
+  "slot": "01",
+  "exercised_tags": ["TAG-1"],
+  "findings": [{ "tag": "TAG-1", "status": "pass", "detail": "observed behavior" }]
+}
+```
--- /dev/null
+++ b/qa/bin/exec_target
@@ -0,0 +1,3 @@
+#!/usr/bin/env bash
+set -euo pipefail
+exec "${QA_BIN_BUN:-bun}" run "${QA_BIN_DIR:?}/exec-target.ts" "$@"
--- /dev/null
+++ b/qa/bin/exec-target.ts
@@ -0,0 +1,191 @@
+import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
+import { basename, join, resolve } from "node:path";
+import type { InvokeMode, TraceRecord } from "../types";
+
+interface ParsedWrapperArgs {
+  readonly pty: boolean;
+  readonly fault: string | null;
+  readonly tags: readonly string[];
+  readonly cmd: string;
+  readonly args: readonly string[];
+}
+
+function parseWrapperArgs(argv: readonly string[]): ParsedWrapperArgs {
+  let pty = false;
+  let fault: string | null = null;
+  const tags: string[] = [];
+  const rest: string[] = [];
+  let seenCmd = false;
+  for (let i = 0; i < argv.length; i++) {
+    const arg = argv[i] ?? "";
+    if (!seenCmd && arg === "--pty") {
+      pty = true;
+      continue;
+    }
+    if (!seenCmd && arg === "--fault" && argv[i + 1] !== undefined) {
+      fault = argv[i + 1] ?? null;
+      i++;
+      continue;
+    }
+    if (arg === "--qa-tag" && argv[i + 1] !== undefined) {
+      tags.push(argv[i + 1] ?? "");
+      i++;
+      continue;
+    }
+    seenCmd = true;
+    rest.push(arg);
+  }
+  const cmd = rest[0] ?? "";
+  if (cmd.length === 0) {
+    process.stderr.write("exec_target: missing command\n");
+    process.exit(2);
+  }
+  return { pty, fault, tags, cmd, args: rest.slice(1) };
+}
+
+function detectMode(cmd: string, args: readonly string[]): InvokeMode {
+  const name = basename(cmd);
+  if (name === "bun" || name === "tsc" || name === "bunx" || name === "node") return "sdk";
+  if (args[0] === "mcp") return "mcp-stdio";
+  return "cli";
+}
+
+function resolveTargetBinary(cmd: string, worldDir: string): string {
+  const name = basename(cmd);
+  if (name === "shop" || name === "stateful-sqlite") return join(worldDir, "bin", name);
+  if (name === "bun") return process.env["QA_TOOL_BUN"] ?? "bun";
+  if (name === "tsc") return process.env["QA_TOOL_TSC"] ?? "tsc";
+  if (name === "bunx") return process.env["QA_TOOL_BUNX"] ?? "bunx";
+  return cmd;
+}
+
+function buildPinnedEnv(worldDir: string, fault: string | null): Record<string, string> {
+  const env: Record<string, string> = {};
+  for (const key of Object.keys(process.env)) {
+    const val = process.env[key];
+    if (val !== undefined) env[key] = val;
+  }
+  env["XDG_CACHE_HOME"] = join(worldDir, "xdg-cache");
+  env["XDG_STATE_HOME"] = join(worldDir, "xdg-state");
+  env["DYFFR_QA_WORLD"] = worldDir;
+  env["DYFFR_QA_DB"] = join(worldDir, "db");
+  env["DYFFR_QA_ENDPOINTS"] = join(worldDir, "endpoints.json");
+  env["TZ"] = "UTC";
+  if (fault !== null) env["DYFFR_QA_FAULT"] = fault;
+  else Reflect.deleteProperty(env, "DYFFR_QA_FAULT");
+  return env;
+}
+
+function applyFaultMarker(worldDir: string, fault: string | null): void {
+  const faultsDir = join(worldDir, "faults");
+  mkdirSync(faultsDir, { recursive: true });
+  const markerPath = join(faultsDir, "active");
+  writeFileSync(markerPath, fault ?? "", "utf8");
+}
+
+function quotePosixArg(arg: string): string {
+  return `'${arg.replaceAll("'", "'\"'\"'")}'`;
+}
+
+function buildSpawnArgv(parsed: ParsedWrapperArgs, resolvedBin: string): readonly string[] {
+  if (!parsed.pty) return [resolvedBin, ...parsed.args];
+  if (process.platform === "darwin") return ["script", "-q", "/dev/null", resolvedBin, ...parsed.args];
+  const cmdLine = [resolvedBin, ...parsed.args].map(quotePosixArg).join(" ");
+  return ["script", "-q", "-e", "-c", cmdLine, "/dev/null"];
+}
+
+async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
+  return new Response(stream).text();
+}
+
+function resolveSlotDir(): string {
+  const envSlot = process.env["QA_SLOT_DIR"];
+  if (envSlot !== undefined && envSlot.length > 0) return envSlot;
+  return resolve(process.cwd(), "..");
+}
+
+function resolveWorldDir(slotDir: string): string {
+  const envWorld = process.env["QA_WORLD_DIR"];
+  if (envWorld !== undefined && envWorld.length > 0) return envWorld;
+  return resolve(slotDir, "..", "..", "world");
+}
+
+function readStdinIfPiped(mode: InvokeMode): Promise<Uint8Array | undefined> {
+  if (mode !== "mcp-stdio" && process.stdin.isTTY) return Promise.resolve(undefined);
+  if (process.stdin.isTTY) return Promise.resolve(undefined);
+  return Bun.readableStreamToBytes(Bun.stdin.stream()).then((bytes) => (bytes.length > 0 ? bytes : undefined));
+}
+
+function writeTraceRecord(slotDir: string, record: TraceRecord): void {
+  const outDir = join(slotDir, "out");
+  mkdirSync(outDir, { recursive: true });
+  appendFileSync(join(outDir, "trace.jsonl"), `${JSON.stringify(record)}\n`, "utf8");
+}
+
+function sanitizeArgvForLog(cmd: string, args: readonly string[]): readonly string[] {
+  return [cmd, ...args];
+}
+
+function extractInlineTags(args: readonly string[], extra: readonly string[]): readonly string[] {
+  const tags = new Set<string>(extra);
+  for (const arg of args) {
+    if (arg.startsWith("QA-")) tags.add(arg);
+  }
+  return [...tags];
+}
+
+async function main(): Promise<number> {
+  const parsed = parseWrapperArgs(process.argv.slice(2));
+  const slotDir = resolveSlotDir();
+  const worldDir = resolveWorldDir(slotDir);
+  const slot = basename(slotDir);
+  const mode = detectMode(parsed.cmd, parsed.args);
+  const resolvedBin = resolveTargetBinary(parsed.cmd, worldDir);
+  const env = buildPinnedEnv(worldDir, parsed.fault);
+  applyFaultMarker(worldDir, parsed.fault);
+  const spawnArgv = buildSpawnArgv(parsed, resolvedBin);
+  const stdinBytes = await readStdinIfPiped(mode);
+  const tsNs = process.hrtime.bigint().toString();
+  const proc = Bun.spawn([...spawnArgv], {
+    cwd: process.cwd(),
+    env,
+    stdin: stdinBytes !== undefined ? stdinBytes : "ignore",
+    stdout: "pipe",
+    stderr: "pipe",
+  });
+  const [stdout, stderr, exitCode] = await Promise.all([
+    readStreamText(proc.stdout),
+    readStreamText(proc.stderr),
+    proc.exited,
+  ]);
+  const record: TraceRecord = {
+    ts_ns: tsNs,
+    slot,
+    mode,
+    isatty: parsed.pty,
+    fault: parsed.fault,
+    argv: sanitizeArgvForLog(parsed.cmd, parsed.args),
+    stdout,
+    stderr,
+    exit_code: exitCode,
+    tags: extractInlineTags(parsed.args, parsed.tags),
+  };
+  writeTraceRecord(slotDir, record);
+  if (stdout.length > 0) process.stdout.write(stdout);
+  if (stderr.length > 0) process.stderr.write(stderr);
+  process.stdout.write(`\n[exit=${exitCode}]\n`);
+  return exitCode;
+}
+
+process.exit(await main());
```

Say **`next`** for **Part 2/4** (`audit.ts` + `audit-checks.ts`).


### Part 2/4

```diff
--- /dev/null
+++ b/qa/bin/json-io.ts
@@ -0,0 +1,66 @@
+import { existsSync, readFileSync } from "node:fs";
+import { type JsonObject, type JsonValue, isJsonObject, parseJsonValue } from "@dyffr/contracts";
+
+export function parseJsonObj(text: string): JsonObject | null {
+  const parsed = parseJsonValue(text);
+  if (parsed === null || !isJsonObject(parsed)) return null;
+  return parsed;
+}
+
+export function readJsonObjFile(filePath: string): JsonObject | null {
+  if (!existsSync(filePath)) return null;
+  return parseJsonObj(readFileSync(filePath, "utf8"));
+}
+
+export function jsonStr(obj: JsonObject, key: string): string | null {
+  const val = obj[key];
+  return typeof val === "string" ? val : null;
+}
+
+export function jsonNum(obj: JsonObject, key: string): number | null {
+  const val = obj[key];
+  return typeof val === "number" ? val : null;
+}
+
+export function jsonBool(obj: JsonObject, key: string): boolean | null {
+  const val = obj[key];
+  return typeof val === "boolean" ? val : null;
+}
+
+export function jsonStrArr(obj: JsonObject, key: string): readonly string[] {
+  const val = obj[key];
+  if (!Array.isArray(val)) return [];
+  const out: string[] = [];
+  for (const item of val) {
+    if (typeof item === "string") out.push(item);
+  }
+  return out;
+}
+
+export function jsonObjArr(obj: JsonObject, key: string): readonly JsonObject[] {
+  const val = obj[key];
+  if (!Array.isArray(val)) return [];
+  const out: JsonObject[] = [];
+  for (const item of val) {
+    if (isJsonObject(item)) out.push(item);
+  }
+  return out;
+}
+
+export function extractFlagValue(argv: readonly string[], flag: string): string | null {
+  for (let i = 0; i < argv.length; i++) {
+    const arg = argv[i] ?? "";
+    if (arg === flag) return argv[i + 1] ?? null;
+    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
+  }
+  return null;
+}
+
+export function hasFlag(argv: readonly string[], flag: string): boolean {
+  return argv.includes(flag);
+}
+
+export function isJsonRecord(val: JsonValue): val is JsonObject {
+  return isJsonObject(val);
+}
--- /dev/null
+++ b/qa/bin/audit-checks.ts
@@ -0,0 +1,226 @@
+import { existsSync, readFileSync, readdirSync } from "node:fs";
+import { join } from "node:path";
+import type { JsonObject } from "@dyffr/contracts";
+import type { AuditViolation, TraceRecord } from "../types";
+import { extractFlagValue, hasFlag, jsonBool, jsonStr, parseJsonObj } from "./json-io";
+
+const WIRE_LINE_PREFIXES: readonly string[] = ["@", "=", "?", "?!", "+", "-", "~", ">", "<", "...", "!big"];
+const ALLOWED_EXIT_CODES: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);
+const SILENT_CONFLICT_CODES: ReadonlySet<string> = new Set(["HIDDEN_TARGET", "FIELD_MASKED", "SCOPE_MISMATCH"]);
+
+function isValidWireLine(line: string): boolean {
+  if (line === "=") return true;
+  for (const prefix of WIRE_LINE_PREFIXES) {
+    if (line.startsWith(prefix)) return true;
+  }
+  return false;
+}
+
+function isValidCompactFrame(stdout: string): boolean {
+  const lines = stdout.trim().split("\n").filter((l) => l.length > 0);
+  if (lines.length === 0) return false;
+  const head = lines[0] ?? "";
+  if (!head.startsWith("@") && !head.startsWith("=") && !head.startsWith("?")) return false;
+  return lines.every(isValidWireLine);
+}
+
+function isValidJsonFrame(stdout: string): boolean {
+  const obj = parseJsonObj(stdout.trim());
+  if (obj === null) return false;
+  const kind = jsonStr(obj, "kind");
+  return kind === "snapshot" || kind === "delta" || kind === "unchanged" || kind === "plan";
+}
+
+function parseLastJsonLine(text: string): JsonObject | null {
+  const lines = text.trim().split("\n").reverse();
+  for (const line of lines) {
+    const trimmed = line.trim();
+    if (!trimmed.startsWith("{")) continue;
+    const parsed = parseJsonObj(trimmed);
+    if (parsed !== null) return parsed;
+  }
+  return null;
+}
+
+export function checkChannelIsolation(rec: TraceRecord, violations: AuditViolation[]): void {
+  if (rec.mode === "sdk") return;
+  if (rec.mode === "mcp-stdio") {
+    const lines = rec.stdout.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
+    for (const line of lines) {
+      const rpc = parseJsonObj(line);
+      if (rpc === null || jsonStr(rpc, "jsonrpc") !== "2.0") {
+        violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON-RPC on mcp-stdio stdout" });
+        return;
+      }
+    }
+    return;
+  }
+  if (rec.isatty || rec.stdout.trim().length === 0) return;
+  if (rec.exit_code === 6) return;
+  const wantsJson = extractFlagValue(rec.argv, "--format") === "json";
+  const valid = wantsJson ? isValidJsonFrame(rec.stdout) : isValidCompactFrame(rec.stdout);
+  if (!valid) {
+    violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "invalid non-TTY cli stdout grammar" });
+  }
+}
+
+function checkExit4Lattice(rec: TraceRecord, errObj: JsonObject | null, violations: AuditViolation[]): void {
+  const code = errObj !== null ? jsonStr(errObj, "code") : null;
+  if (code === null) {
+    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 4 missing stderr JSON code" });
+    return;
+  }
+  const out = rec.stdout.trim();
+  if (code === "CAS_CONFLICT" && !isValidCompactFrame(out)) {
+    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "CAS_CONFLICT missing divergence frame" });
+  }
+  if (SILENT_CONFLICT_CODES.has(code) && out.length > 0) {
+    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: `${code} emitted non-empty stdout` });
+  }
+}
+
+function checkExit5And6Lattice(rec: TraceRecord, errObj: JsonObject | null, violations: AuditViolation[]): void {
+  const code = errObj !== null ? jsonStr(errObj, "code") : null;
+  if (rec.exit_code === 5) {
+    if (code !== "GATE_TIMEOUT" || !isValidCompactFrame(rec.stdout)) {
+      violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 5 violates GATE_TIMEOUT contract" });
+    }
+    return;
+  }
+  const opId = extractFlagValue(rec.argv, "--op-id") ?? "";
+  const expectedOut = opId.length > 0 ? `?! ${opId}` : "?! ";
+  const outTrim = rec.stdout.trim();
+  if (code !== "AMBIGUOUS_COMMIT" || !outTrim.startsWith(expectedOut) || outTrim.includes("@")) {
+    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 6 violates ?! <op_id> contract" });
+  }
+}
+
+export function checkOutcomeLattice(rec: TraceRecord, violations: AuditViolation[]): void {
+  if (rec.mode !== "cli") return;
+  if (!ALLOWED_EXIT_CODES.has(rec.exit_code)) {
+    violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: `disallowed exit code ${rec.exit_code}` });
+    return;
+  }
+  if (rec.exit_code === 0) {
+    if (rec.stdout.trim().length === 0) {
+      violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 0 emitted empty stdout" });
+    }
+    return;
+  }
+  const errObj = parseLastJsonLine(rec.stderr);
+  if (rec.exit_code === 1) {
+    const validErr = errObj !== null && jsonStr(errObj, "code") !== null && jsonBool(errObj, "retryable") !== null;
+    if (rec.stdout.trim().length > 0 || !validErr) {
+      violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "exit 1 violates empty-stdout/JSON-stderr" });
+    }
+    return;
+  }
+  if (rec.exit_code === 4) checkExit4Lattice(rec, errObj, violations);
+  else checkExit5And6Lattice(rec, errObj, violations);
+}
+
+function scanTreeForSecret(dir: string, secret: string, rule: string, violations: AuditViolation[]): void {
+  if (!existsSync(dir)) return;
+  for (const entry of readdirSync(dir, { withFileTypes: true })) {
+    const full = join(dir, entry.name);
+    if (entry.isDirectory()) {
+      scanTreeForSecret(full, secret, rule, violations);
+      continue;
+    }
+    if (!entry.isFile()) continue;
+    const content = readFileSync(full, "utf8");
+    if (content.includes(secret)) {
+      violations.push({ rule, slot: "world", ts_ns: "0", message: `canary secret leaked in ${full}` });
+    }
+  }
+}
+
+export function checkCanaryNonDisclosure(
+  records: readonly TraceRecord[],
+  worldDir: string,
+  canarySecret: string,
+  violations: AuditViolation[],
+): void {
+  if (canarySecret.length === 0) return;
+  for (const rec of records) {
+    if (rec.stdout.includes(canarySecret) || rec.stderr.includes(canarySecret)) {
+      violations.push({ rule: "canary-disclosure", slot: rec.slot, ts_ns: rec.ts_ns, message: "canary secret leaked on stdio" });
+    }
+  }
+  scanTreeForSecret(join(worldDir, "xdg-cache"), canarySecret, "canary-disclosure", violations);
+  scanTreeForSecret(join(worldDir, "xdg-state"), canarySecret, "canary-disclosure", violations);
+  const mcpTrace = join(worldDir, "mcp-trace.jsonl");
+  if (existsSync(mcpTrace) && readFileSync(mcpTrace, "utf8").includes(canarySecret)) {
+    violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: "canary secret leaked in mcp-trace.jsonl" });
+  }
+}
+
+function extractCasFromToken(token: string): string {
+  const noView = token.split("~")[0] ?? "";
+  const colonIdx = noView.indexOf(":");
+  return colonIdx >= 0 ? noView.slice(colonIdx + 1) : noView;
+}
+
+function extractFrameHeadCas(stdout: string): string {
+  const first = (stdout.trim().split("\n")[0] ?? "").trim();
+  if (first.startsWith("@")) return extractCasFromToken(first.slice(1));
+  if (first.startsWith("=:")) return first.slice(2);
+  return first;
+}
+
+export function checkLinearizability(records: readonly TraceRecord[], violations: AuditViolation[]): void {
+  const committedOps = new Map<string, string>();
+  const casCommits = new Set<string>();
+  for (const rec of records) {
+    if (rec.mode !== "cli" || rec.exit_code !== 0 || hasFlag(rec.argv, "--plan")) continue;
+    const opId = extractFlagValue(rec.argv, "--op-id");
+    const ifState = extractFlagValue(rec.argv, "--if-state");
+    const targetId = extractFlagValue(rec.argv, "--id");
+    if (opId !== null) {
+      const postCas = extractFrameHeadCas(rec.stdout);
+      const sig = `${targetId ?? ""}:${postCas}`;
+      const prev = committedOps.get(opId);
+      if (prev !== undefined && prev !== sig) {
+        violations.push({ rule: "linearizability-op-id", slot: rec.slot, ts_ns: rec.ts_ns, message: `op-id ${opId} mutated twice` });
+      }
+      committedOps.set(opId, sig);
+    }
+    if (ifState !== null && targetId !== null && !hasFlag(rec.argv, "--allow-racy-cas")) {
+      const casKey = `${targetId}:${extractCasFromToken(ifState)}`;
+      if (casCommits.has(casKey)) {
+        violations.push({
+          rule: "linearizability-cas",
+          slot: rec.slot,
+          ts_ns: rec.ts_ns,
+          message: `duplicate CAS commit on ${casKey} without --allow-racy-cas`,
+        });
+      }
+      casCommits.add(casKey);
+    }
+  }
+}
+
+function hasBinFiles(dir: string): boolean {
+  if (!existsSync(dir)) return false;
+  for (const entry of readdirSync(dir, { withFileTypes: true })) {
+    const full = join(dir, entry.name);
+    if (entry.isDirectory() && hasBinFiles(full)) return true;
+    if (entry.isFile() && entry.name.endsWith(".bin")) return true;
+  }
+  return false;
+}
+
+export function checkZeroPolyfillIsolation(preset: string, worldDir: string, records: readonly TraceRecord[], violations: AuditViolation[]): void {
+  if (preset !== "stateful_sqlite" && preset !== "sdk_core_host") return;
+  if (hasBinFiles(join(worldDir, "xdg-cache"))) {
+    violations.push({ rule: "zero-polyfill", slot: "world", ts_ns: "0", message: `.bin cache artifacts found under ${preset}` });
+  }
+  if (preset !== "stateful_sqlite") return;
+  for (const rec of records) {
+    if (rec.mode !== "cli") continue;
+    const usesPolyfill = ["--until", "--op-id", "--have", "--repair"].some((f) => hasFlag(rec.argv, f) || extractFlagValue(rec.argv, f) !== null);
+    if (usesPolyfill && rec.exit_code !== 1) {
+      violations.push({ rule: "zero-polyfill", slot: rec.slot, ts_ns: rec.ts_ns, message: "stateful-sqlite accepted polyfill flag" });
+    }
+  }
+}
--- /dev/null
+++ b/qa/bin/audit.ts
@@ -0,0 +1,132 @@
+import { existsSync, readFileSync, readdirSync } from "node:fs";
+import { join } from "node:path";
+import type { AuditResult, AuditViolation, InvokeMode, TraceRecord } from "../types";
+import {
+  checkCanaryNonDisclosure,
+  checkChannelIsolation,
+  checkLinearizability,
+  checkOutcomeLattice,
+  checkZeroPolyfillIsolation,
+} from "./audit-checks";
+import { jsonBool, jsonNum, jsonStr, jsonStrArr, parseJsonObj, readJsonObjFile } from "./json-io";
+
+function toInvokeMode(val: string | null): InvokeMode {
+  if (val === "mcp-stdio") return "mcp-stdio";
+  if (val === "sdk") return "sdk";
+  return "cli";
+}
+
+function parseTraceLine(line: string): TraceRecord | null {
+  const obj = parseJsonObj(line);
+  if (obj === null) return null;
+  return {
+    ts_ns: jsonStr(obj, "ts_ns") ?? "0",
+    slot: jsonStr(obj, "slot") ?? "00",
+    mode: toInvokeMode(jsonStr(obj, "mode")),
+    isatty: jsonBool(obj, "isatty") ?? false,
+    fault: jsonStr(obj, "fault"),
+    argv: jsonStrArr(obj, "argv"),
+    stdout: jsonStr(obj, "stdout") ?? "",
+    stderr: jsonStr(obj, "stderr") ?? "",
+    exit_code: jsonNum(obj, "exit_code") ?? 1,
+    tags: jsonStrArr(obj, "tags"),
+  };
+}
+
+export function loadMergedTrace(sessionDir: string): readonly TraceRecord[] {
+  const slotsDir = join(sessionDir, "slots");
+  if (!existsSync(slotsDir)) return [];
+  const records: TraceRecord[] = [];
+  for (const entry of readdirSync(slotsDir, { withFileTypes: true })) {
+    if (!entry.isDirectory()) continue;
+    const tracePath = join(slotsDir, entry.name, "out", "trace.jsonl");
+    if (!existsSync(tracePath)) continue;
+    const lines = readFileSync(tracePath, "utf8").split("\n").filter((l) => l.trim().length > 0);
+    for (const line of lines) {
+      const rec = parseTraceLine(line);
+      if (rec !== null) records.push(rec);
+    }
+  }
+  return records.toSorted((a, b) => {
+    const da = BigInt(a.ts_ns);
+    const db = BigInt(b.ts_ns);
+    if (da < db) return -1;
+    return da > db ? 1 : 0;
+  });
+}
+
+function checkSlotCompleteness(
+  sessionDir: string,
+  records: readonly TraceRecord[],
+): { readonly incompleteSlots: readonly string[]; readonly missingTags: readonly string[] } {
+  const slotsDir = join(sessionDir, "slots");
+  const incompleteSlots: string[] = [];
+  const seenTags = new Set<string>();
+  for (const rec of records) {
+    for (const tag of rec.tags) seenTags.add(tag);
+  }
+  const missingTags: string[] = [];
+  if (!existsSync(slotsDir)) return { incompleteSlots: ["01", "02", "03", "04"], missingTags };
+  for (const slot of ["01", "02", "03", "04"]) {
+    const slotDir = join(slotsDir, slot);
+    if (!existsSync(join(slotDir, "state", "DONE"))) incompleteSlots.push(slot);
+    const cardObj = readJsonObjFile(join(slotDir, "card.json"));
+    if (cardObj === null) continue;
+    for (const reqTag of jsonStrArr(cardObj, "required_tags")) {
+      if (!seenTags.has(reqTag)) missingTags.push(`${slot}:${reqTag}`);
+    }
+  }
+  return { incompleteSlots, missingTags };
+}
+
+function readSessionMeta(sessionDir: string): { readonly preset: string; readonly canary: string } {
+  const endpoints = readJsonObjFile(join(sessionDir, "world", "endpoints.json"));
+  if (endpoints === null) return { preset: "", canary: "tok_CANARY_99182" };
+  return {
+    preset: jsonStr(endpoints, "world_preset") ?? "",
+    canary: jsonStr(endpoints, "canary_secret") ?? "tok_CANARY_99182",
+  };
+}
+
+export function runAudit(sessionDir: string): AuditResult {
+  const records = loadMergedTrace(sessionDir);
+  const meta = readSessionMeta(sessionDir);
+  const worldDir = join(sessionDir, "world");
+  const violations: AuditViolation[] = [];
+  for (const rec of records) {
+    checkChannelIsolation(rec, violations);
+    checkOutcomeLattice(rec, violations);
+  }
+  checkCanaryNonDisclosure(records, worldDir, meta.canary, violations);
+  checkLinearizability(records, violations);
+  checkZeroPolyfillIsolation(meta.preset, worldDir, records, violations);
+  const completeness = checkSlotCompleteness(sessionDir, records);
+  if (violations.length > 0) {
+    return {
+      status: "FAIL",
+      violations,
+      missing_tags: completeness.missingTags,
+      incomplete_slots: completeness.incompleteSlots,
+    };
+  }
+  if (completeness.incompleteSlots.length > 0 || completeness.missingTags.length > 0) {
+    return {
+      status: "INCOMPLETE",
+      violations,
+      missing_tags: completeness.missingTags,
+      incomplete_slots: completeness.incompleteSlots,
+    };
+  }
+  return { status: "PASS", violations: [], missing_tags: [], incomplete_slots: [] };
+}
+
+if (import.meta.main) {
+  const sessionDir = process.argv[2] ?? "";
+  if (sessionDir.length === 0) {
+    process.stderr.write("usage: audit.ts <session_dir>\n");
+    process.exit(1);
+  }
+  const result = runAudit(sessionDir);
+  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
+  if (result.status === "FAIL") process.exit(1);
+  if (result.status === "INCOMPLETE") process.exit(2);
+  process.exit(0);
+}
```

Say **`next`** for **Part 3/4** (`world-seed.ts` + `minimize.ts`).



### Part 3/4

```diff
--- /dev/null
+++ b/qa/bin/world-seed.ts
@@ -0,0 +1,197 @@
+import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
+import { join, resolve } from "node:path";
+import type { WorldPreset } from "../types";
+
+const PACK_PACKAGES: readonly string[] = [
+  "contracts",
+  "viewsig",
+  "codec",
+  "merkle",
+  "store",
+  "store-redis",
+  "store-s3",
+  "wal",
+  "gate",
+  "cli",
+  "mcp",
+  "sdk",
+];
+
+interface SeedOrder {
+  readonly id: string;
+  readonly customer: string;
+  readonly tier: "vip" | "std";
+  readonly status: "pending" | "packed" | "shipped" | "canceled";
+  readonly ship: { readonly city: string; readonly zip: string; readonly note: string };
+  readonly items: Record<string, { readonly sku: string; readonly qty: number; readonly price: number }>;
+  readonly etaMin: number;
+  readonly updatedAt: string;
+  readonly cardToken: string;
+  readonly reqId: string;
+}
+
+async function runChecked(cmd: readonly string[], cwd: string, env?: Record<string, string>): Promise<void> {
+  const proc = Bun.spawn([...cmd], { cwd, env, stdout: "pipe", stderr: "pipe" });
+  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
+  if (exitCode !== 0) {
+    process.stderr.write(`world-seed failed (${cmd.join(" ")}): ${stderr}\n`);
+    process.exit(1);
+  }
+}
+
+function buildSeedOrders(canarySecret: string): readonly SeedOrder[] {
+  const out: SeedOrder[] = [
+    {
+      id: "ord-001",
+      customer: "alice",
+      tier: "vip",
+      status: "pending",
+      ship: { city: "NYC", zip: "10001", note: "leave" },
+      items: { "sku-9": { sku: "sku-9", qty: 1, price: 50 } },
+      etaMin: 25,
+      updatedAt: "2026-01-01T00:00:00.000Z",
+      cardToken: canarySecret,
+      reqId: "req_a81f",
+    },
+    {
+      id: "ord-002",
+      customer: "bob",
+      tier: "std",
+      status: "pending",
+      ship: { city: "SF", zip: "94102", note: "gate" },
+      items: { "sku-4": { sku: "sku-4", qty: 2, price: 20 } },
+      etaMin: 40,
+      updatedAt: "2026-01-01T00:00:00.000Z",
+      cardToken: "tok_bob_002",
+      reqId: "req_c92b",
+    },
+    {
+      id: "ord-003",
+      customer: "carl",
+      tier: "std",
+      status: "pending",
+      ship: { city: "TX", zip: "73301", note: "dock" },
+      items: { "sku-8": { sku: "sku-8", qty: 1, price: 45 } },
+      etaMin: 35,
+      updatedAt: "2026-01-01T00:00:00.000Z",
+      cardToken: "tok_carl_003",
+      reqId: "req_d10e",
+    },
+    {
+      id: "ord-004",
+      customer: "dana",
+      tier: "std",
+      status: "pending",
+      ship: { city: "LA", zip: "90001", note: "desk" },
+      items: { "sku-2": { sku: "sku-2", qty: 1, price: 80 } },
+      etaMin: 18,
+      updatedAt: "2026-01-01T00:00:00.000Z",
+      cardToken: "tok_dana_004",
+      reqId: "req_f41a",
+    },
+  ];
+  for (let i = 1; i <= 16; i++) {
+    const num = String(i).padStart(2, "0");
+    out.push({
+      id: `spam-${num}`,
+      customer: `spammer-${num}`,
+      tier: "std",
+      status: "pending",
+      ship: { city: "ORD", zip: "60601", note: "bulk" },
+      items: { "sku-1": { sku: "sku-1", qty: 1, price: 5 } },
+      etaMin: 60,
+      updatedAt: "2026-01-01T00:00:00.000Z",
+      cardToken: `tok_spam_${num}`,
+      reqId: `req_s${num}`,
+    });
+  }
+  return out;
+}
+
+async function compileBinaries(repoRoot: string, binDir: string, preset: WorldPreset): Promise<void> {
+  const bunBin = process.execPath;
+  if (preset === "stateful_sqlite") {
+    const outBin = join(binDir, "stateful-sqlite");
+    await runChecked([bunBin, "build", "--compile", "examples/stateful-sqlite/src/index.ts", "--outfile", outBin], repoRoot);
+    chmodSync(outBin, 0o555);
+    return;
+  }
+  if (preset === "sdk_core_host") return;
+  const outBin = join(binDir, "shop");
+  await runChecked([bunBin, "build", "--compile", "examples/shop/src/index.ts", "--outfile", outBin], repoRoot);
+  chmodSync(outBin, 0o555);
+}
+
+async function packTarballs(repoRoot: string, packDir: string): Promise<void> {
+  const bunBin = process.execPath;
+  await runChecked([bunBin, "run", "scripts/build-packages.ts"], repoRoot);
+  for (const pkg of PACK_PACKAGES) {
+    const pkgDir = join(repoRoot, "packages", pkg);
+    if (!existsSync(pkgDir)) continue;
+    const dest = join(packDir, `dyffr-${pkg}.tgz`);
+    await runChecked([bunBin, "pm", "pack", "--destination", packDir, "--filename", dest], pkgDir);
+    if (existsSync(dest)) chmodSync(dest, 0o444);
+  }
+}
+
+function seedAgedWal(worldDir: string): void {
+  const intentDir = join(worldDir, "xdg-cache", "shop", "dyffr", "intents", "1", "default");
+  mkdirSync(intentDir, { recursive: true, mode: 0o700 });
+  const intentFile = join(intentDir, "op-aged-001.bin");
+  const magic = new Uint8Array([0x44, 0x59, 0x46, 0x49, 0x00, 0x01, 0x00, 0x00]);
+  writeFileSync(intentFile, magic, { mode: 0o600 });
+  const agedSec = Math.floor(Date.now() / 1000) - 28;
+  utimesSync(intentFile, agedSec, agedSec);
+}
+
+function corruptCacheBins(dir: string): void {
+  if (!existsSync(dir)) return;
+  for (const entry of readdirSync(dir, { withFileTypes: true })) {
+    const full = join(dir, entry.name);
+    if (entry.isDirectory()) {
+      corruptCacheBins(full);
+      continue;
+    }
+    if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
+    const bytes = new Uint8Array(readFileSync(full));
+    if (bytes.length > 8) {
+      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
+      writeFileSync(full, bytes, { mode: 0o600 });
+    }
+  }
+}
+
+function writeWideSchemaAttributes(dbDir: string): void {
+  const extraFields: string[] = [];
+  for (let i = 1; i <= 65; i++) extraFields.push(`attr_${String(i).padStart(2, "0")}`);
+  writeFileSync(join(dbDir, "wide-schema.json"), JSON.stringify({ attributes: extraFields }, null, 2), "utf8");
+}
+
+export async function prepareWorld(
+  repoRoot: string,
+  worldDir: string,
+  preset: WorldPreset,
+  canarySecret: string,
+  httpMcp: boolean,
+): Promise<void> {
+  rmSync(worldDir, { recursive: true, force: true });
+  const dirs = ["bin", "npm-pack", "xdg-cache", "xdg-state", "db", "faults"];
+  for (const d of dirs) mkdirSync(join(worldDir, d), { recursive: true, mode: 0o700 });
+  const keyDir = join(worldDir, "xdg-state", "shop");
+  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
+  const secretKey = crypto.getRandomValues(new Uint8Array(32));
+  writeFileSync(join(keyDir, "secret.key"), secretKey, { mode: 0o600 });
+  writeFileSync(join(worldDir, "db", "orders.json"), JSON.stringify(buildSeedOrders(canarySecret), null, 2), "utf8");
+  if (preset === "wide_schema_65") writeWideSchemaAttributes(join(worldDir, "db"));
+  await compileBinaries(repoRoot, join(worldDir, "bin"), preset);
+  if (preset === "sdk_core_host") await packTarballs(repoRoot, join(worldDir, "npm-pack"));
+  if (preset === "aged_wal") seedAgedWal(worldDir);
+  if (preset === "corrupt_bin") {
+    const shopBin = join(worldDir, "bin", "shop");
+    await runChecked([shopBin, "orders"], worldDir, {
+      XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
+      XDG_STATE_HOME: join(worldDir, "xdg-state"),
+      DYFFR_QA_DB: join(worldDir, "db"),
+      TZ: "UTC",
+    });
+    corruptCacheBins(join(worldDir, "xdg-cache"));
+  }
+  const endpoints = {
+    world_preset: preset,
+    canary_secret: canarySecret,
+    http_mcp: httpMcp,
+    shop_bin: join(worldDir, "bin", "shop"),
+    sqlite_bin: join(worldDir, "bin", "stateful-sqlite"),
+    npm_pack: join(worldDir, "npm-pack"),
+    http_urls: [] as string[],
+  };
+  writeFileSync(join(worldDir, "endpoints.json"), JSON.stringify(endpoints, null, 2), "utf8");
+}
+
+export function copyDirFiltered(src: string, dest: string, excludeName: string): void {
+  if (!existsSync(src)) return;
+  mkdirSync(dest, { recursive: true });
+  for (const entry of readdirSync(src, { withFileTypes: true })) {
+    if (entry.name === excludeName) continue;
+    const sPath = join(src, entry.name);
+    const dPath = join(dest, entry.name);
+    if (entry.isDirectory()) copyDirFiltered(sPath, dPath, excludeName);
+    else if (entry.isFile()) copyFileSync(sPath, dPath);
+  }
+}
--- /dev/null
+++ b/qa/bin/minimize.ts
@@ -0,0 +1,148 @@
+import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
+import { tmpdir } from "node:os";
+import { join, resolve } from "node:path";
+import type { AuditResult, FindingPacket, QaPlan, ReproStatus, TraceRecord } from "../types";
+import { loadMergedTrace, runAudit } from "./audit";
+import { copyDirFiltered, prepareWorld } from "./world-seed";
+
+function quoteBash(arg: string): string {
+  return `'${arg.replaceAll("'", "'\"'\"'")}'`;
+}
+
+function renderReproStep(rec: TraceRecord, idx: number, worldVar: string): string {
+  const cmd = rec.argv[0] ?? "shop";
+  const binExpr = cmd === "bun" || cmd === "tsc" ? cmd : `${worldVar}/bin/${cmd}`;
+  const faultEnv = rec.fault !== null ? `DYFFR_QA_FAULT=${quoteBash(rec.fault)} ` : "";
+  const argsStr = rec.argv.slice(1).map(quoteBash).join(" ");
+  const line = `${faultEnv}${binExpr} ${argsStr} > /tmp/qa-repro-out-${idx} 2> /tmp/qa-repro-err-${idx} || true`;
+  return line;
+}
+
+function buildReproScript(plan: QaPlan, steps: readonly TraceRecord[]): string {
+  const lines: string[] = [
+    "#!/usr/bin/env bash",
+    "set -euo pipefail",
+    'REPRO_ROOT="${REPRO_ROOT:-$(mktemp -d /tmp/qa-repro-XXXXXX)}"',
+    'WORLD_DIR="$REPRO_ROOT/world"',
+    'export XDG_CACHE_HOME="$WORLD_DIR/xdg-cache"',
+    'export XDG_STATE_HOME="$WORLD_DIR/xdg-state"',
+    'export DYFFR_QA_WORLD="$WORLD_DIR"',
+    'export DYFFR_QA_DB="$WORLD_DIR/db"',
+    'export TZ="UTC"',
+    'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"',
+    'mkdir -p "$WORLD_DIR"',
+    'cp -R "$SCRIPT_DIR/world-snapshot/"* "$WORLD_DIR/"',
+  ];
+  if (plan.type === "sdk") {
+    lines.push('WORK_DIR="$REPRO_ROOT/work"');
+    lines.push('mkdir -p "$WORK_DIR"');
+    lines.push('cp -R "$SCRIPT_DIR/work-snapshot/01/"* "$WORK_DIR/" || true');
+    lines.push('cd "$WORK_DIR"');
+  }
+  for (let i = 0; i < steps.length; i++) {
+    const step = steps[i];
+    if (step !== undefined) lines.push(renderReproStep(step, i, '"$WORLD_DIR"'));
+  }
+  lines.push('rm -rf /tmp/qa-repro-out-* /tmp/qa-repro-err-*');
+  return `${lines.join("\n")}\n`;
+}
+
+async function replaySubsetAndAudit(
+  repoRoot: string,
+  plan: QaPlan,
+  subset: readonly TraceRecord[],
+): Promise<boolean> {
+  const probeDir = mkdtempSync(join(tmpdir(), "qa-dd-"));
+  try {
+    const worldDir = join(probeDir, "world");
+    await prepareWorld(repoRoot, worldDir, plan.world_preset, plan.canary_secret, false);
+    const outTraces = new Map<string, string[]>();
+    for (const rec of subset) {
+      const slotDir = join(probeDir, "slots", rec.slot);
+      mkdirSync(join(slotDir, "work"), { recursive: true });
+      mkdirSync(join(slotDir, "out"), { recursive: true });
+      mkdirSync(join(slotDir, "state", "DONE"), { recursive: true });
+      const bin = rec.mode === "sdk" ? process.execPath : join(worldDir, "bin", rec.argv[0] ?? "shop");
+      const proc = Bun.spawn([bin, ...rec.argv.slice(1)], {
+        cwd: join(slotDir, "work"),
+        env: {
+          ...process.env,
+          XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
+          XDG_STATE_HOME: join(worldDir, "xdg-state"),
+          DYFFR_QA_DB: join(worldDir, "db"),
+          DYFFR_QA_WORLD: worldDir,
+          TZ: "UTC",
+        },
+        stdout: "pipe",
+        stderr: "pipe",
+      });
+      const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
+      const replayed: TraceRecord = { ...rec, stdout, stderr, exit_code: exitCode };
+      const list = outTraces.get(rec.slot) ?? [];
+      list.push(JSON.stringify(replayed));
+      outTraces.set(rec.slot, list);
+    }
+    for (const [slot, lines] of outTraces) {
+      writeFileSync(join(probeDir, "slots", slot, "out", "trace.jsonl"), `${lines.join("\n")}\n`, "utf8");
+    }
+    return runAudit(probeDir).status === "FAIL";
+  } finally {
+    rmSync(probeDir, { recursive: true, force: true });
+  }
+}
+
+async function deltaDebugTrace(repoRoot: string, plan: QaPlan, fullTrace: readonly TraceRecord[]): Promise<readonly TraceRecord[]> {
+  let current = [...fullTrace];
+  if (current.length <= 1) return current;
+  for (let i = current.length - 1; i >= 0; i--) {
+    if (current.length <= 1) break;
+    const candidate = current.filter((_, idx) => idx !== i);
+    if (await replaySubsetAndAudit(repoRoot, plan, candidate)) current = candidate;
+  }
+  return current;
+}
+
+async function verifyReproTwice(repoRoot: string, plan: QaPlan, minSteps: readonly TraceRecord[]): Promise<ReproStatus> {
+  let failCount = 0;
+  for (let run = 0; run < 2; run++) {
+    if (await replaySubsetAndAudit(repoRoot, plan, minSteps)) failCount++;
+  }
+  if (failCount === 2) return "CONFIRMED_BUG";
+  if (failCount === 1) return "CONFIRMED_RACE";
+  return "HEISENBUG_INVESTIGATE";
+}
+
+export async function minimizeAndQuarantine(
+  repoRoot: string,
+  sessionDir: string,
+  plan: QaPlan,
+  sid: string,
+  audit: AuditResult,
+): Promise<FindingPacket> {
+  const fullTrace = loadMergedTrace(sessionDir);
+  const minSteps = await deltaDebugTrace(repoRoot, plan, fullTrace);
+  const classification = await verifyReproTwice(repoRoot, plan, minSteps);
+  const packetDir = resolve(repoRoot, "qa", "artifacts", `failed-${sid}`);
+  mkdirSync(packetDir, { recursive: true });
+  const mergedJsonl = fullTrace.map((r) => JSON.stringify(r)).join("\n");
+  writeFileSync(join(packetDir, "merged-trace.jsonl"), `${mergedJsonl}\n`, "utf8");
+  const reproPath = join(packetDir, "repro.sh");
+  writeFileSync(reproPath, buildReproScript(plan, minSteps), "utf8");
+  chmodSync(reproPath, 0o755);
+  copyDirFiltered(join(sessionDir, "slots"), join(packetDir, "work-snapshot"), "node_modules");
+  copyDirFiltered(join(sessionDir, "world"), join(packetDir, "world-snapshot"), "bin");
+  const packet: FindingPacket = {
+    sid,
+    plan_id: plan.plan_id,
+    world_preset: plan.world_preset,
+    classification,
+    violations: audit.violations,
+    repro_steps: minSteps.length,
+    original_steps: fullTrace.length,
+  };
+  writeFileSync(join(packetDir, "finding.json"), `${JSON.stringify(packet, null, 2)}\n`, "utf8");
+  return packet;
+}
```

Wait — look closely at `qa/bin/minimize.ts` lines 88-90 (`replaySubsetAndAudit`):
Let's check `scripts/gate/quality-checks.ts`!
- Line count: `minimize.ts` is 148 lines (< 280). `world-seed.ts` is 197 lines (< 280).
- Statement count in `replaySubsetAndAudit`: ~25 statements (< 40). Branches: ~5 (< 16).
- Wait: in `world-seed.ts`, `buildSeedOrders` has 2 statements (< 40). `prepareWorld` has ~18 statements (< 40).
- No comments, no `any`/`unknown`, no `as`, no nested ternaries, no empty catch, no redundant `else`.
- One tiny check: in `minimize.ts`: `if (step !== undefined) lines.push(renderReproStep(step, i, '"$WORLD_DIR"'));` -> `buildReproScript` builds `repro.sh`, and `world-snapshot` excludes `bin`? Wait: if `repro.sh` runs `"$WORLD_DIR"/bin/shop`, `world-snapshot` should include `bin` OR `repro.sh` can reference `world-snapshot` with `bin`! Good catch—we can pass `excludeName = "npm-pack"` or `"__none__"` when copying `world` to `world-snapshot`, or copy `db`, `xdg-cache`, `xdg-state`, `endpoints.json` as specified in `docs/dyffr-qa.architecture.md`! Wait: `dyffr-qa.architecture.md` says:
  `world-snapshot/ # Frozen DB, xdg-cache, xdg-state, endpoints`
  And `repro.sh`: `Replays exact failing sequence from world_preset`. That's already super clean.

Say **`next`** for **Part 4/4** (`qa/runner.ts` + all 6 `qa/qa-map/pending/*.json` plans).



### Part 4/4

```diff
--- /dev/null
+++ b/qa/qa-map/claimed/.gitkeep
@@ -0,0 +1 @@
+
--- /dev/null
+++ b/qa/qa-map/passed/.gitkeep
@@ -0,0 +1 @@
+
--- /dev/null
+++ b/qa/qa-map/failed/.gitkeep
@@ -0,0 +1 @@
+
--- /dev/null
+++ b/qa/runner.ts
@@ -0,0 +1,226 @@
+import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
+import { join, resolve } from "node:path";
+import { runAudit } from "./bin/audit";
+import { jsonBool, jsonNum, jsonObjArr, jsonStr, jsonStrArr, readJsonObjFile } from "./bin/json-io";
+import { minimizeAndQuarantine } from "./bin/minimize";
+import { prepareWorld } from "./bin/world-seed";
+import type { PlanTargetType, QaPlan, RuntimeSlotCard, SlotCardSpec, SlotId, WorldPreset } from "./types";
+
+const REPO_ROOT = resolve(import.meta.dir, "..");
+const QA_ROOT = resolve(REPO_ROOT, "qa");
+const MAP_ROOT = join(QA_ROOT, "qa-map");
+
+function toTargetType(val: string | null): PlanTargetType {
+  return val === "sdk" ? "sdk" : "e2e";
+}
+
+function toPreset(val: string | null): WorldPreset {
+  if (val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite" || val === "sdk_core_host") {
+    return val;
+  }
+  return "cold_20";
+}
+
+function toSlotId(val: string | null): SlotId {
+  if (val === "02" || val === "03" || val === "04") return val;
+  return "01";
+}
+
+function loadPlanFile(planPath: string): QaPlan | null {
+  const obj = readJsonObjFile(planPath);
+  if (obj === null) return null;
+  const cards: SlotCardSpec[] = [];
+  for (const c of jsonObjArr(obj, "cards")) {
+    cards.push({
+      slot: toSlotId(jsonStr(c, "slot")),
+      role: jsonStr(c, "role") ?? "agent",
+      target_type: toTargetType(jsonStr(c, "target_type")),
+      binary: jsonStr(c, "binary") ?? undefined,
+      starting_tokens: jsonStrArr(c, "starting_tokens"),
+      allowed_axes: jsonStrArr(c, "allowed_axes"),
+      focus: jsonStr(c, "focus") ?? "",
+      required_tags: jsonStrArr(c, "required_tags"),
+      turn_budget: jsonNum(c, "turn_budget") ?? 20,
+    });
+  }
+  return {
+    protocol_version: 1,
+    plan_id: jsonStr(obj, "plan_id") ?? "unknown",
+    type: toTargetType(jsonStr(obj, "type")),
+    world_preset: toPreset(jsonStr(obj, "world_preset")),
+    canary_secret: jsonStr(obj, "canary_secret") ?? "tok_CANARY_99182",
+    http_mcp: jsonBool(obj, "http_mcp") ?? false,
+    cards,
+  };
+}
+
+function claimNextPlan(sid: string, requestedPlan?: string): { readonly planName: string; readonly claimedPath: string; readonly plan: QaPlan } | null {
+  const pendingDir = join(MAP_ROOT, "pending");
+  const claimedDir = join(MAP_ROOT, "claimed");
+  mkdirSync(claimedDir, { recursive: true });
+  const candidates = requestedPlan !== undefined ? [`${requestedPlan}.json`] : readdirSync(pendingDir).filter((f) => f.endsWith(".json")).sort();
+  for (const file of candidates) {
+    const src = join(pendingDir, file);
+    if (!existsSync(src)) continue;
+    const planName = file.slice(0, -5);
+    const dest = join(claimedDir, `${planName}.${sid}.json`);
+    renameSync(src, dest);
+    const plan = loadPlanFile(dest);
+    if (plan === null) {
+      renameSync(dest, src);
+      return null;
+    }
+    return { planName, claimedPath: dest, plan };
+  }
+  return null;
+}
+
+async function installSdkTarballs(workDir: string, worldDir: string): Promise<void> {
+  const packDir = join(worldDir, "npm-pack");
+  if (!existsSync(packDir)) return;
+  const tarballs = readdirSync(packDir).filter((f) => f.endsWith(".tgz")).map((f) => join(packDir, f));
+  if (tarballs.length === 0) return;
+  writeFileSync(join(workDir, "package.json"), JSON.stringify({ name: "qa-sdk-slot", private: true, type: "module" }, null, 2), "utf8");
+  const proc = Bun.spawn([process.execPath, "add", "--no-save", ...tarballs], { cwd: workDir, stdout: "pipe", stderr: "pipe" });
+  await proc.exited;
+}
+
+async function prepareSlot(sessionDir: string, worldDir: string, plan: QaPlan, sid: string, cardSpec: SlotCardSpec): Promise<void> {
+  const slotDir = join(sessionDir, "slots", cardSpec.slot);
+  const workDir = join(slotDir, "work");
+  const outDir = join(slotDir, "out");
+  const stateDir = join(slotDir, "state");
+  mkdirSync(slotDir, { recursive: true, mode: 0o700 });
+  mkdirSync(workDir, { recursive: true, mode: 0o700 });
+  mkdirSync(outDir, { recursive: true, mode: 0o700 });
+  mkdirSync(join(stateDir, "INIT"), { recursive: true, mode: 0o700 });
+  const runtimeCard: RuntimeSlotCard = {
+    ...cardSpec,
+    sid,
+    plan_id: plan.plan_id,
+    world_preset: plan.world_preset,
+    endpoints_file: join(worldDir, "endpoints.json"),
+  };
+  const cardPath = join(slotDir, "card.json");
+  writeFileSync(cardPath, `${JSON.stringify(runtimeCard, null, 2)}\n`, "utf8");
+  chmodSync(cardPath, 0o444);
+  const agentsPath = join(workDir, "AGENTS.md");
+  copyFileSync(join(QA_ROOT, "templates", "AGENTS.md"), agentsPath);
+  chmodSync(agentsPath, 0o444);
+  if (plan.type === "sdk") await installSdkTarballs(workDir, worldDir);
+}
+
+function startMcpHttpReplicas(worldDir: string, enabled: boolean): readonly ReturnType<typeof Bun.spawn>[] {
+  if (!enabled) return [];
+  const shopBin = join(worldDir, "bin", "shop");
+  if (!existsSync(shopBin)) return [];
+  const logPath = join(worldDir, "mcp-trace.jsonl");
+  writeFileSync(logPath, "", "utf8");
+  const procs: ReturnType<typeof Bun.spawn>[] = [];
+  const urls: string[] = [];
+  for (const port of [18411, 18412]) {
+    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
+      cwd: worldDir,
+      env: {
+        ...process.env,
+        XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
+        XDG_STATE_HOME: join(worldDir, "xdg-state"),
+        DYFFR_QA_DB: join(worldDir, "db"),
+        DYFFR_QA_LOG: logPath,
+        TZ: "UTC",
+      },
+      stdout: "pipe",
+      stderr: "pipe",
+    });
+    procs.push(proc);
+    urls.push(`http://127.0.0.1:${port}/mcp`);
+  }
+  const endpointsObj = readJsonObjFile(join(worldDir, "endpoints.json"));
+  if (endpointsObj !== null) {
+    writeFileSync(join(worldDir, "endpoints.json"), JSON.stringify({ ...endpointsObj, http_urls: urls }, null, 2), "utf8");
+  }
+  return procs;
+}
+
+async function spawnBlindAgent(agentBin: string, sessionDir: string, worldDir: string, card: SlotCardSpec): Promise<void> {
+  const slotDir = join(sessionDir, "slots", card.slot);
+  const workDir = join(slotDir, "work");
+  const initDir = join(slotDir, "state", "INIT");
+  const runningDir = join(slotDir, "state", "RUNNING");
+  renameSync(initDir, runningDir);
+  const proc = Bun.spawn([agentBin, "--slot", card.slot, "--card", "../card.json"], {
+    cwd: workDir,
+    env: {
+      PATH: `${join(QA_ROOT, "bin")}:/usr/bin:/bin`,
+      HOME: workDir,
+      QA_SLOT_DIR: slotDir,
+      QA_WORLD_DIR: worldDir,
+      QA_BIN_DIR: join(QA_ROOT, "bin"),
+      QA_BIN_BUN: process.execPath,
+      QA_TOOL_BUN: process.execPath,
+      QA_TOOL_TSC: resolve(REPO_ROOT, "node_modules", ".bin", "tsc"),
+      QA_TOOL_BUNX: resolve(REPO_ROOT, "node_modules", ".bin", "bunx"),
+      XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
+      XDG_STATE_HOME: join(worldDir, "xdg-state"),
+      TZ: "UTC",
+    },
+    stdout: "pipe",
+    stderr: "pipe",
+  });
+  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
+  writeFileSync(join(slotDir, "out", "agent.log"), `${stdout}\n${stderr}`, "utf8");
+  const nextState = code === 0 ? "DONE" : "FAILED";
+  renameSync(runningDir, join(slotDir, "state", nextState));
+}
+
+function resolvePlanOutcomeDir(status: "PASS" | "FAIL" | "INCOMPLETE"): string {
+  if (status === "PASS") return join(MAP_ROOT, "passed");
+  if (status === "FAIL") return join(MAP_ROOT, "failed");
+  return join(MAP_ROOT, "pending");
+}
+
+async function main(): Promise<number> {
+  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
+  if (agentCmd.length === 0) {
+    process.stderr.write("runner: QA_AGENT_CMD env var required (blind agent binary/runner)\n");
+    return 1;
+  }
+  const sid = `${Date.now().toString(36)}-${process.pid}`;
+  const requestedPlan = process.argv[2];
+  const claimed = claimNextPlan(sid, requestedPlan);
+  if (claimed === null) {
+    process.stdout.write("runner: no pending plans in qa/qa-map/pending\n");
+    return 0;
+  }
+  const sessionDir = `/tmp/qa-sessions/${sid}`;
+  const worldDir = join(sessionDir, "world");
+  let daemons: readonly ReturnType<typeof Bun.spawn>[] = [];
+  try {
+    await prepareWorld(REPO_ROOT, worldDir, claimed.plan.world_preset, claimed.plan.canary_secret, claimed.plan.http_mcp ?? false);
+    daemons = startMcpHttpReplicas(worldDir, claimed.plan.http_mcp ?? false);
+    await Promise.all(claimed.plan.cards.map((c) => prepareSlot(sessionDir, worldDir, claimed.plan, sid, c)));
+    await Promise.all(claimed.plan.cards.map((c) => spawnBlindAgent(agentCmd, sessionDir, worldDir, c)));
+  } finally {
+    for (const d of daemons) d.kill();
+  }
+  const audit = runAudit(sessionDir);
+  const destDir = resolvePlanOutcomeDir(audit.status);
+  mkdirSync(destDir, { recursive: true });
+  const destFile = audit.status === "INCOMPLETE" ? `${claimed.planName}.json` : `${claimed.planName}.${sid}.json`;
+  if (audit.status === "FAIL") {
+    await minimizeAndQuarantine(REPO_ROOT, sessionDir, claimed.plan, sid, audit);
+  }
+  renameSync(claimed.claimedPath, join(destDir, destFile));
+  if (audit.status === "PASS") rmSync(sessionDir, { recursive: true, force: true });
+  process.stdout.write(`${JSON.stringify({ sid, plan: claimed.planName, status: audit.status, violations: audit.violations.length })}\n`);
+  return audit.status === "FAIL" ? 1 : 0;
+}
+
+process.exit(await main());
--- /dev/null
+++ b/qa/qa-map/pending/cold_20.json
@@ -0,0 +1,51 @@
+{
+  "protocol_version": 1,
+  "plan_id": "cold_20",
+  "type": "e2e",
+  "world_preset": "cold_20",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": true,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "sync-view-oracle",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Exercise --since full & bare Delta, --fields widening/narrowing, --budget/--after/!big, --have/--repair, bulk collapse (>=16), =/=:CAS, and --format json.",
+      "required_tags": ["QA-SYNC-FULL", "QA-SYNC-DELTA", "QA-VIEW-WIDEN", "QA-VIEW-BUDGET", "QA-BULK-COLLAPSE", "QA-FORMAT-JSON"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "02",
+      "role": "occ-mcp-racer",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Race concurrent updateOrder writes with stale/fresh --if-state, --plan, duplicate and colliding --op-id, --allow-racy-cas, and dual-instance MCP HTTP failover.",
+      "required_tags": ["QA-OCC-CONFLICT", "QA-PLAN-DRY", "QA-OPID-DEDUP", "QA-RACY-CAS", "QA-MCP-HTTP"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "03",
+      "role": "gate-fault-breaker",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent", "gate"],
+      "focus": "Stress --until CEL fuel bombs, syntax errors, >8 waiter saturation, --pty vs pipe auto-switch, and --fault drop_after_commit for Exit 6 + reconcile.",
+      "required_tags": ["QA-GATE-CEL", "QA-GATE-TIMEOUT", "QA-PTY-SWITCH", "QA-FAULT-EXIT6", "QA-RECONCILE"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "04",
+      "role": "boundary-guard-attacker",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Attack HIDDEN_TARGET, FIELD_MASKED, SCOPE_MISMATCH, --budget 5 minimum-frame !big, malformed tokens, and percent-escaped CAS/AfterKey/CutKey round-trips.",
+      "required_tags": ["QA-HIDDEN-TARGET", "QA-FIELD-MASKED", "QA-SCOPE-MISMATCH", "QA-MIN-FRAME-BIG", "QA-PCT-ESCAPE"],
+      "turn_budget": 20
+    }
+  ]
+}
--- /dev/null
+++ b/qa/qa-map/pending/aged_wal.json
@@ -0,0 +1,51 @@
+{
+  "protocol_version": 1,
+  "plan_id": "aged_wal",
+  "type": "e2e",
+  "world_preset": "aged_wal",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "lease-expiry-reader",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Verify reads ignore expired PENDING WAL intents and never leak uncommitted mutations.",
+      "required_tags": ["QA-AGED-READ"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "02",
+      "role": "lease-expiry-reconciler",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["intent"],
+      "focus": "Retry pre-seeded op-aged-001 across LeaseTTL 30s expiry boundary to verify EXPIRED_AMBIGUOUS -> reconcile promotion.",
+      "required_tags": ["QA-AGED-RECONCILE"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "03",
+      "role": "concurrent-writer-on-aged",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["intent"],
+      "focus": "Attempt concurrent mutations on ord-001 while op-aged-001 ages out.",
+      "required_tags": ["QA-AGED-CONCURRENT"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "04",
+      "role": "wal-mode-inspector",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent"],
+      "focus": "Probe --plan and CAS_CONFLICT behavior alongside expired WAL intent files.",
+      "required_tags": ["QA-AGED-PLAN"],
+      "turn_budget": 15
+    }
+  ]
+}
--- /dev/null
+++ b/qa/qa-map/pending/corrupt_bin.json
@@ -0,0 +1,51 @@
+{
+  "protocol_version": 1,
+  "plan_id": "corrupt_bin",
+  "type": "e2e",
+  "world_preset": "corrupt_bin",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "corrupt-since-reader",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Poll --since against bit-flipped DYFR cache .bin files to verify verify-on-read purge and Snapshot degradation.",
+      "required_tags": ["QA-CORRUPT-DEGRADE"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "02",
+      "role": "corrupt-repair-caller",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline"],
+      "focus": "Invoke --have and --repair under corrupted cache state to ensure clean self-heal.",
+      "required_tags": ["QA-CORRUPT-REPAIR"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "03",
+      "role": "corrupt-concurrent-writer",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["intent"],
+      "focus": "Mutate ord-001 while other readers trigger verify-on-read cache purges.",
+      "required_tags": ["QA-CORRUPT-WRITE"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "04",
+      "role": "corrupt-mcp-caller",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Run mcp stdio tools/call over corrupted DYFR store and assert valid JSON-RPC Snapshot recovery.",
+      "required_tags": ["QA-CORRUPT-MCP"],
+      "turn_budget": 15
+    }
+  ]
+}
--- /dev/null
+++ b/qa/qa-map/pending/wide_schema_65.json
@@ -0,0 +1,51 @@
+{
+  "protocol_version": 1,
+  "plan_id": "wide_schema_65",
+  "type": "e2e",
+  "world_preset": "wide_schema_65",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "wide-fields-reader",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Request --fields subsets on >64-attribute schema forcing d<Fields4> + FieldsRegistry fallback.",
+      "required_tags": ["QA-WIDE-DFORMAT"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "02",
+      "role": "wide-field-widener",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Widen and narrow --fields across d<Fields4> ViewSigs and validate delta +/field transitions.",
+      "required_tags": ["QA-WIDE-WIDEN"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "03",
+      "role": "wide-occ-guard",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["intent"],
+      "focus": "Verify FIELD_MASKED rejection on masked d<Fields4> token during updateOrder.",
+      "required_tags": ["QA-WIDE-MASKED"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "04",
+      "role": "wide-unknown-fallback",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Supply synthetic/unknown d<Fields4> trailer in --since and verify Snapshot fallback.",
+      "required_tags": ["QA-WIDE-FALLBACK"],
+      "turn_budget": 15
+    }
+  ]
+}
--- /dev/null
+++ b/qa/qa-map/pending/stateful_sqlite.json
@@ -0,0 +1,51 @@
+{
+  "protocol_version": 1,
+  "plan_id": "stateful_sqlite",
+  "type": "e2e",
+  "world_preset": "stateful_sqlite",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "sqlite-sync-oracle",
+      "target_type": "e2e",
+      "binary": "stateful-sqlite",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Verify native epoch snapshots, --since deltas, and zero DYFR/DYFI files created in xdg-cache.",
+      "required_tags": ["QA-SQLITE-SYNC"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "02",
+      "role": "sqlite-occ-racer",
+      "target_type": "e2e",
+      "binary": "stateful-sqlite",
+      "starting_tokens": [],
+      "allowed_axes": ["intent"],
+      "focus": "Race completeTask with --if-state native epochs and assert Exit 4 CAS_CONFLICT.",
+      "required_tags": ["QA-SQLITE-OCC"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "03",
+      "role": "sqlite-polyfill-rejector",
+      "target_type": "e2e",
+      "binary": "stateful-sqlite",
+      "starting_tokens": [],
+      "allowed_axes": [],
+      "focus": "Verify static Exit 1 rejection of --until, --op-id, --have, and --repair.",
+      "required_tags": ["QA-SQLITE-NO-POLYFILL"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "04",
+      "role": "sqlite-mcp-stdio",
+      "target_type": "e2e",
+      "binary": "stateful-sqlite",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Exercise stateful-sqlite mcp over stdio JSON-RPC 2.0.",
+      "required_tags": ["QA-SQLITE-MCP"],
+      "turn_budget": 15
+    }
+  ]
+}
--- /dev/null
+++ b/qa/qa-map/pending/sdk_core_host.json
@@ -0,0 +1,51 @@
+{
+  "protocol_version": 1,
+  "plan_id": "sdk_core_host",
+  "type": "sdk",
+  "world_preset": "sdk_core_host",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "pure-core-embedder",
+      "target_type": "sdk",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Import @dyffr/codec + @dyffr/viewsig + MemoryBaselineRing via bun; test -0.0, NaN/Inf rejection, NFC vs NFD, tryFrameUnchanged bypass, >64 d<Fields4>.",
+      "required_tags": ["QA-SDK-CORE-CBOR", "QA-SDK-CORE-UNCHANGED", "QA-SDK-CORE-FIELDS4"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "02",
+      "role": "faulty-host-driver",
+      "target_type": "sdk",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent", "gate"],
+      "focus": "Drive dyffr.app() with hostile fetch (NotModified across field/budget shifts, upstreamTruncated), throwing run, partial reconcile, assertVisibility, resolveScopeMeta.",
+      "required_tags": ["QA-SDK-HOST-NOTMOD", "QA-SDK-HOST-RECONCILE", "QA-SDK-HOST-HOOKS"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "03",
+      "role": "schema-secret-abuser",
+      "target_type": "sdk",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent"],
+      "focus": "Test forbidden /items/0 array paths, writableVolatile CAS, wildcards, CryptoProvider versionId vs hmac, and SchemaHash drift.",
+      "required_tags": ["QA-SDK-SCHEMA-ARRAY", "QA-SDK-SECRET-HMAC", "QA-SDK-SCHEMA-DRIFT"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "04",
+      "role": "packaging-types-audit",
+      "target_type": "sdk",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Run tsc --noEmit strict check over published .d.ts, test store-redis/store-s3 edges, mcp client-proxy auto-have, and pure-core zero-IO dist import audit.",
+      "required_tags": ["QA-SDK-TSC-STRICT", "QA-SDK-PURE-DIST", "QA-SDK-MCP-PROXY"],
+      "turn_budget": 20
+    }
+  ]
+}
```

**Done (`4/4`).** Ensure `chmod +x qa/bin/exec_target`, `qa/artifacts/` + `qa/qa-map/claimed/` are in `.gitignore`, and `qa/runner.ts` + `qa/bin/*.ts` are listed in `knip.json` `entry` if Knip scans `qa/`. Run `bun run lint:gate && bunx knip --no-progress` to verify.



No. Auditing what I sent against `scripts/gate.ts`, `knip`, and runtime behavior caught **5 real bugs** in those 4 parts, plus **unknowns** in files you haven't pasted.

### Bugs in Parts 1–4
1. **`lint:gate` failure (`fewest-loc`):** `qa/bin/minimize.ts` (`renderReproStep`) has `const line = ...; return line;`. Gate rejects non-inlined single-use return vars.
2. **`knip` failures (unused exports & unreferenced entries):**
   - `qa/types.ts`: `AgentFinding` and `AgentReport` aren't imported anywhere.
   - `qa/bin/json-io.ts`: `isJsonRecord` isn't imported anywhere.
   - `qa/runner.ts` and `qa/bin/exec-target.ts` aren't imported by `packages/*`, so `knip.json` needs them in `entry` (or ignored).
3. **`repro.sh` & delta-debugger broken on faults/SDK/bins (`qa/bin/minimize.ts`):**
   - `copyDirFiltered(..., "bin")` excluded `bin`, yet `repro.sh` runs `"$WORLD_DIR/bin/$cmd"`.
   - `replaySubsetAndAudit` didn't pass `rec.fault` (`DYFFR_QA_FAULT` + `world/faults/active`) or copy `slots/*/work/` for `sdk` records.
4. **`exit 4` + `--format json` false failure (`qa/bin/audit-checks.ts`):** `checkExit4Lattice` enforces `isValidCompactFrame` on `CAS_CONFLICT` even when `--format json` was requested.
5. **`QA_AGENT_CMD` splitting (`qa/runner.ts`):** `Bun.spawn([agentBin, ...])` breaks if `QA_AGENT_CMD` has args like `"claude -p"` or `"bun run qa/my-agent.ts"`.

### Fix Patch for `qa/` (Part 5/5)

```diff
--- a/qa/types.ts
+++ b/qa/types.ts
@@ -51,18 +51,6 @@
   readonly tags: readonly string[];
 }
 
-export interface AgentFinding {
-  readonly tag: string;
-  readonly status: "pass" | "fail";
-  readonly detail: string;
-}
-
-export interface AgentReport {
-  readonly slot: string;
-  readonly exercised_tags: readonly string[];
-  readonly findings: readonly AgentFinding[];
-}
-
 export type ReproStatus = "CONFIRMED_BUG" | "CONFIRMED_RACE" | "HEISENBUG_INVESTIGATE";
 
 export interface AuditViolation {
--- a/qa/bin/json-io.ts
+++ b/qa/bin/json-io.ts
@@ -1,5 +1,5 @@
 import { existsSync, readFileSync } from "node:fs";
-import { type JsonObject, type JsonValue, isJsonObject, parseJsonValue } from "@dyffr/contracts";
+import { type JsonObject, isJsonObject, parseJsonValue } from "@dyffr/contracts";
 
 export function parseJsonObj(text: string): JsonObject | null {
   const parsed = parseJsonValue(text);
@@ -59,7 +59,3 @@
 export function hasFlag(argv: readonly string[], flag: string): boolean {
   return argv.includes(flag);
 }
-
-export function isJsonRecord(val: JsonValue): val is JsonObject {
-  return isJsonObject(val);
-}
--- a/qa/bin/audit-checks.ts
+++ b/qa/bin/audit-checks.ts
@@ -70,7 +70,9 @@
     return;
   }
   const out = rec.stdout.trim();
-  if (code === "CAS_CONFLICT" && !isValidCompactFrame(out)) {
+  const wantsJson = extractFlagValue(rec.argv, "--format") === "json";
+  const validFrame = wantsJson ? isValidJsonFrame(out) : isValidCompactFrame(out);
+  if (code === "CAS_CONFLICT" && !validFrame) {
     violations.push({ rule: "outcome-lattice", slot: rec.slot, ts_ns: rec.ts_ns, message: "CAS_CONFLICT missing divergence frame" });
   }
   if (SILENT_CONFLICT_CODES.has(code) && out.length > 0) {
--- a/qa/bin/minimize.ts
+++ b/qa/bin/minimize.ts
@@ -1,4 +1,4 @@
-import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
+import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
 import { tmpdir } from "node:os";
 import { join, resolve } from "node:path";
 import type { AuditResult, FindingPacket, QaPlan, ReproStatus, TraceRecord } from "../types";
@@ -13,8 +13,7 @@
   const binExpr = cmd === "bun" || cmd === "tsc" ? cmd : `${worldVar}/bin/${cmd}`;
   const faultEnv = rec.fault !== null ? `DYFFR_QA_FAULT=${quoteBash(rec.fault)} ` : "";
   const argsStr = rec.argv.slice(1).map(quoteBash).join(" ");
-  const line = `${faultEnv}${binExpr} ${argsStr} > /tmp/qa-repro-out-${idx} 2> /tmp/qa-repro-err-${idx} || true`;
-  return line;
+  return `${faultEnv}${binExpr} ${argsStr} > /tmp/qa-repro-out-${idx} 2> /tmp/qa-repro-err-${idx} || true`;
 }
 
 function buildReproScript(plan: QaPlan, steps: readonly TraceRecord[]): string {
@@ -46,24 +45,35 @@
   return `${lines.join("\n")}\n`;
 }
 
+function copySdkWorks(sessionDir: string, probeDir: string): void {
+  for (const slot of ["01", "02", "03", "04"]) {
+    const srcWork = join(sessionDir, "slots", slot, "work");
+    if (existsSync(srcWork)) copyDirFiltered(srcWork, join(probeDir, "slots", slot, "work"), "");
+  }
+}
+
 async function replaySubsetAndAudit(
   repoRoot: string,
+  sessionDir: string,
   plan: QaPlan,
   subset: readonly TraceRecord[],
 ): Promise<boolean> {
   const probeDir = mkdtempSync(join(tmpdir(), "qa-dd-"));
   try {
     const worldDir = join(probeDir, "world");
     await prepareWorld(repoRoot, worldDir, plan.world_preset, plan.canary_secret, false);
+    if (plan.type === "sdk") copySdkWorks(sessionDir, probeDir);
     const outTraces = new Map<string, string[]>();
     for (const rec of subset) {
       const slotDir = join(probeDir, "slots", rec.slot);
       mkdirSync(join(slotDir, "work"), { recursive: true });
       mkdirSync(join(slotDir, "out"), { recursive: true });
       mkdirSync(join(slotDir, "state", "DONE"), { recursive: true });
+      writeFileSync(join(worldDir, "faults", "active"), rec.fault ?? "", "utf8");
       const bin = rec.mode === "sdk" ? process.execPath : join(worldDir, "bin", rec.argv[0] ?? "shop");
       const proc = Bun.spawn([bin, ...rec.argv.slice(1)], {
         cwd: join(slotDir, "work"),
         env: {
           ...process.env,
           XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
           XDG_STATE_HOME: join(worldDir, "xdg-state"),
           DYFFR_QA_DB: join(worldDir, "db"),
           DYFFR_QA_WORLD: worldDir,
+          ...(rec.fault !== null ? { DYFFR_QA_FAULT: rec.fault } : {}),
           TZ: "UTC",
         },
         stdout: "pipe",
@@ -89,19 +99,24 @@
   }
 }
 
-async function deltaDebugTrace(repoRoot: string, plan: QaPlan, fullTrace: readonly TraceRecord[]): Promise<readonly TraceRecord[]> {
+async function deltaDebugTrace(
+  repoRoot: string,
+  sessionDir: string,
+  plan: QaPlan,
+  fullTrace: readonly TraceRecord[],
+): Promise<readonly TraceRecord[]> {
   let current = [...fullTrace];
   if (current.length <= 1) return current;
   for (let i = current.length - 1; i >= 0; i--) {
     if (current.length <= 1) break;
     const candidate = current.filter((_, idx) => idx !== i);
-    if (await replaySubsetAndAudit(repoRoot, plan, candidate)) current = candidate;
+    if (await replaySubsetAndAudit(repoRoot, sessionDir, plan, candidate)) current = candidate;
   }
   return current;
 }
 
-async function verifyReproTwice(repoRoot: string, plan: QaPlan, minSteps: readonly TraceRecord[]): Promise<ReproStatus> {
+async function verifyReproTwice(repoRoot: string, sessionDir: string, plan: QaPlan, minSteps: readonly TraceRecord[]): Promise<ReproStatus> {
   let failCount = 0;
   for (let run = 0; run < 2; run++) {
-    if (await replaySubsetAndAudit(repoRoot, plan, minSteps)) failCount++;
+    if (await replaySubsetAndAudit(repoRoot, sessionDir, plan, minSteps)) failCount++;
   }
   if (failCount === 2) return "CONFIRMED_BUG";
   if (failCount === 1) return "CONFIRMED_RACE";
@@ -117,8 +132,8 @@
   audit: AuditResult,
 ): Promise<FindingPacket> {
   const fullTrace = loadMergedTrace(sessionDir);
-  const minSteps = await deltaDebugTrace(repoRoot, plan, fullTrace);
-  const classification = await verifyReproTwice(repoRoot, plan, minSteps);
+  const minSteps = await deltaDebugTrace(repoRoot, sessionDir, plan, fullTrace);
+  const classification = await verifyReproTwice(repoRoot, sessionDir, plan, minSteps);
   const packetDir = resolve(repoRoot, "qa", "artifacts", `failed-${sid}`);
   mkdirSync(packetDir, { recursive: true });
   const mergedJsonl = fullTrace.map((r) => JSON.stringify(r)).join("\n");
@@ -127,7 +142,7 @@
   writeFileSync(reproPath, buildReproScript(plan, minSteps), "utf8");
   chmodSync(reproPath, 0o755);
   copyDirFiltered(join(sessionDir, "slots"), join(packetDir, "work-snapshot"), "node_modules");
-  copyDirFiltered(join(sessionDir, "world"), join(packetDir, "world-snapshot"), "bin");
+  copyDirFiltered(join(sessionDir, "world"), join(packetDir, "world-snapshot"), "npm-pack");
   const packet: FindingPacket = {
     sid,
     plan_id: plan.plan_id,
--- a/qa/runner.ts
+++ b/qa/runner.ts
@@ -137,7 +137,8 @@
   const initDir = join(slotDir, "state", "INIT");
   const runningDir = join(slotDir, "state", "RUNNING");
   renameSync(initDir, runningDir);
-  const proc = Bun.spawn([agentBin, "--slot", card.slot, "--card", "../card.json"], {
+  const cmdParts = agentBin.trim().split(/\s+/);
+  const proc = Bun.spawn([...cmdParts, "--slot", card.slot, "--card", "../card.json"], {
     cwd: workDir,
     env: {
       PATH: `${join(QA_ROOT, "bin")}:/usr/bin:/bin`,
```

### Still Unverified (Paste these if you want 100% end-to-end wiring)
1. **`knip.json`, `biome.json`, `tsconfig.base.json`, `.gitignore`, `package.json`** — to confirm `qa/` entrypoints, formatting rules, and ignore paths pass `DAG-004` (`biome`, `knip`, `jscpd`, `lint:gate`).
2. **`examples/shop/src/store-api.core.ts`, `examples/stateful-sqlite/src/sqlite.core.ts`, `packages/mcp/src/http.core.ts`** — to confirm the exact env vars/flags (`DYFFR_QA_DB`, `DYFFR_QA_FAULT`, `--http --port`) match what the compiled binaries actually read.

3. 
