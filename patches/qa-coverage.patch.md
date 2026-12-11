**4 parts total (`1/4`–`4/4`):**
* **1/4:** Core types, JSON helper, shared wrapper/env primitives & isolated SDK installer (`qa/types.ts`, `qa/bin/json-io.ts`, `qa/bin/exec-target.ts`, `qa/runner.ts`)
* **2/4:** World seeding, SDK/multi-slot minimization & agent contract (`qa/bin/world-seed.ts`, `qa/bin/minimize.ts`, `qa/templates/AGENTS.md`)
* **3/4:** Output, channel, MCP, permission, Exit-4 & report auditor (`qa/bin/audit-checks.ts`, `qa/bin/audit.ts`)
* **4/4:** Canonical `qa/qa-map/pending/*.json` suite (delete legacy `cold_20.json` + `sdk_core_host.json`; ship 11 focused E2E/Output/SDK/Chaos plans)

---

### Part 1/4 — Core Types, IO, Wrapper & Runner

```diff
--- a/qa/types.ts
+++ b/qa/types.ts
@@ -1,8 +1,8 @@
 export type PlanTargetType = "e2e" | "sdk";
 
-export type WorldPreset = "cold_20" | "aged_wal" | "corrupt_bin" | "wide_schema_65" | "stateful_sqlite" | "sdk_core_host";
+export type WorldPreset = "cold_20" | "aged_wal" | "corrupt_bin" | "wide_schema_65" | "stateful_sqlite" | "sdk_pack";
 
-export type InvokeMode = "cli" | "mcp-stdio" | "sdk";
+export type InvokeMode = "cli" | "mcp-stdio" | "mcp-http" | "sdk";
 
 export type SlotId = "01" | "02" | "03" | "04";
 
@@ -11,6 +11,7 @@
   readonly role: string;
   readonly target_type: PlanTargetType;
   readonly binary?: string | undefined;
+  readonly install_packages?: readonly string[] | undefined;
   readonly starting_tokens: readonly string[];
   readonly allowed_axes: readonly string[];
   readonly focus: string;
@@ -47,6 +48,8 @@
   readonly stderr: string;
   readonly exit_code: number;
   readonly tags: readonly string[];
+  readonly env?: Readonly<Record<string, string>> | undefined;
+  readonly progress_out?: string | undefined;
 }
 
 export type ReproStatus = "CONFIRMED_BUG" | "CONFIRMED_RACE" | "HEISENBUG_INVESTIGATE";
```

```diff
--- a/qa/bin/json-io.ts
+++ b/qa/bin/json-io.ts
@@ -11,6 +11,11 @@
   return parseJsonObj(readFileSync(filePath, "utf8"));
 }
 
+export function jsonObj(obj: JsonObject, key: string): JsonObject | null {
+  const val = obj[key];
+  return val !== undefined && isJsonObject(val) ? val : null;
+}
+
 export function jsonStr(obj: JsonObject, key: string): string | null {
   const val = obj[key];
   return typeof val === "string" ? val : null;
```

```diff
--- a/qa/bin/exec-target.ts
+++ b/qa/bin/exec-target.ts
@@ -1,19 +1,42 @@
+import { spawn as nodeSpawn } from "node:child_process";
 import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
 import { basename, join, resolve } from "node:path";
 import type { InvokeMode, TraceRecord } from "../types";
+import { extractFlagValue } from "./json-io";
 
 interface ParsedWrapperArgs {
   readonly pty: boolean;
   readonly fault: string | null;
+  readonly mode: InvokeMode | null;
+  readonly env: Readonly<Record<string, string>>;
   readonly tags: readonly string[];
   readonly cmd: string;
   readonly args: readonly string[];
 }
 
+const SAFE_ENV_KEYS: ReadonlySet<string> = new Set(["TRACEPARENT", "TRACESTATE", "NO_COLOR", "FORCE_COLOR", "TERM"]);
+
+function parseInvokeModeFlag(val: string): InvokeMode {
+  if (val === "cli" || val === "mcp-stdio" || val === "mcp-http" || val === "sdk") return val;
+  process.stderr.write(`exec_target: invalid --mode ${val}\n`);
+  process.exit(2);
+}
+
+function parseEnvFlag(pair: string, out: Record<string, string>): void {
+  const eq = pair.indexOf("=");
+  const key = eq > 0 ? pair.slice(0, eq) : "";
+  if (!SAFE_ENV_KEYS.has(key)) {
+    process.stderr.write(`exec_target: disallowed --env key ${key}\n`);
+    process.exit(2);
+  }
+  out[key] = pair.slice(eq + 1);
+}
+
 function parseWrapperArgs(argv: readonly string[]): ParsedWrapperArgs {
   let pty = false;
   let fault: string | null = null;
+  let mode: InvokeMode | null = null;
+  const env: Record<string, string> = {};
   const tags: string[] = [];
   const rest: string[] = [];
   let seenCmd = false;
@@ -28,6 +51,16 @@
       fault = argv[i + 1] ?? null;
       i++;
       continue;
     }
+    if (!seenCmd && arg === "--mode" && argv[i + 1] !== undefined) {
+      mode = parseInvokeModeFlag(argv[i + 1] ?? "");
+      i++;
+      continue;
+    }
+    if (!seenCmd && arg === "--env" && argv[i + 1] !== undefined) {
+      parseEnvFlag(argv[i + 1] ?? "", env);
+      i++;
+      continue;
+    }
     if (arg === "--qa-tag" && argv[i + 1] !== undefined) {
       tags.push(argv[i + 1] ?? "");
       i++;
@@ -41,25 +74,27 @@
     process.stderr.write("exec_target: missing command\n");
     process.exit(2);
   }
-  return { pty, fault, tags, cmd, args: rest.slice(1) };
+  return { pty, fault, mode, env, tags, cmd, args: rest.slice(1) };
 }
 
-function detectMode(cmd: string, args: readonly string[]): InvokeMode {
+function detectMode(cmd: string, args: readonly string[], explicit: InvokeMode | null): InvokeMode {
+  if (explicit !== null) return explicit;
   const name = basename(cmd);
   if (name === "bun" || name === "tsc" || name === "bunx" || name === "node") return "sdk";
+  if (name === "curl" && args.some((a) => a.includes("/mcp") || a.includes("1841"))) return "mcp-http";
   if (args[0] === "mcp") return "mcp-stdio";
   return "cli";
 }
 
-function resolveTargetBinary(cmd: string, worldDir: string): string {
+export function resolveTargetBinary(cmd: string, worldDir: string): string {
   const name = basename(cmd);
   if (name === "shop" || name === "stateful-sqlite") return join(worldDir, "bin", name);
   if (name === "bun") return process.env["QA_TOOL_BUN"] ?? "bun";
   if (name === "tsc") return process.env["QA_TOOL_TSC"] ?? "tsc";
   if (name === "bunx") return process.env["QA_TOOL_BUNX"] ?? "bunx";
   return cmd;
 }
 
-function buildPinnedEnv(worldDir: string, fault: string | null): Record<string, string> {
+export function buildTargetEnv(
+  worldDir: string,
+  fault: string | null,
+  extraEnv: Readonly<Record<string, string>> = {},
+): Record<string, string> {
   const env: Record<string, string> = {};
   for (const key of Object.keys(process.env)) {
     const val = process.env[key];
@@ -71,6 +106,9 @@
   env["DYFFR_QA_DB"] = join(worldDir, "db");
   env["DYFFR_QA_ENDPOINTS"] = join(worldDir, "endpoints.json");
   env["TZ"] = "UTC";
+  for (const [k, v] of Object.entries(extraEnv)) {
+    if (SAFE_ENV_KEYS.has(k)) env[k] = v;
+  }
   if (fault !== null) env["DYFFR_QA_FAULT"] = fault;
   else Reflect.deleteProperty(env, "DYFFR_QA_FAULT");
   return env;
@@ -130,31 +168,72 @@
   return [...tags];
 }
 
+interface ExecOutcome {
+  readonly stdout: string;
+  readonly stderr: string;
+  readonly exitCode: number;
+  readonly progressOut?: string | undefined;
+}
+
+async function spawnWithProgressFd3(
+  spawnArgv: readonly string[],
+  env: Record<string, string>,
+  stdinBytes: Uint8Array | undefined,
+): Promise<ExecOutcome> {
+  return new Promise((resolveDone, rejectDone) => {
+    const child = nodeSpawn(spawnArgv[0] ?? "", spawnArgv.slice(1), {
+      cwd: process.cwd(),
+      env,
+      stdio: [stdinBytes !== undefined ? "pipe" : "ignore", "pipe", "pipe", "pipe"],
+    });
+    const collect = (stream: NodeJS.ReadableStream | null): Promise<string> =>
+      stream === null
+        ? Promise.resolve("")
+        : new Promise((res, rej) => {
+            const chunks: Buffer[] = [];
+            stream.on("data", (c: Buffer) => chunks.push(c));
+            stream.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
+            stream.on("error", rej);
+          });
+    if (stdinBytes !== undefined && child.stdin !== null) {
+      child.stdin.write(stdinBytes);
+      child.stdin.end();
+    }
+    const fd3 = child.stdio[3] ?? null;
+    const streamsP = Promise.all([collect(child.stdout), collect(child.stderr), collect(fd3)]);
+    child.on("error", rejectDone);
+    child.on("close", (code) => {
+      void streamsP.then(([stdout, stderr, progressOut]) =>
+        resolveDone({ stdout, stderr, exitCode: code ?? 1, progressOut }),
+      );
+    });
+  });
+}
+
 async function main(): Promise<number> {
   const parsed = parseWrapperArgs(process.argv.slice(2));
   const slotDir = resolveSlotDir();
   const worldDir = resolveWorldDir(slotDir);
   const slot = basename(slotDir);
-  const mode = detectMode(parsed.cmd, parsed.args);
+  const mode = detectMode(parsed.cmd, parsed.args, parsed.mode);
   const resolvedBin = resolveTargetBinary(parsed.cmd, worldDir);
-  const env = buildPinnedEnv(worldDir, parsed.fault);
+  const env = buildTargetEnv(worldDir, parsed.fault, parsed.env);
   applyFaultMarker(worldDir, parsed.fault);
   const spawnArgv = buildSpawnArgv(parsed, resolvedBin);
   const stdinBytes = await readStdinIfPiped(mode);
   const tsNs = process.hrtime.bigint().toString();
-  const proc = Bun.spawn([...spawnArgv], {
-    cwd: process.cwd(),
-    env,
-    stdin: stdinBytes !== undefined ? stdinBytes : "ignore",
-    stdout: "pipe",
-    stderr: "pipe",
-  });
-  const [stdout, stderr, exitCode] = await Promise.all([readStreamText(proc.stdout), readStreamText(proc.stderr), proc.exited]);
+  const usesFd3 = !parsed.pty && extractFlagValue(parsed.args, "--progress-fd") === "3";
+  let outcome: ExecOutcome;
+  if (usesFd3) {
+    outcome = await spawnWithProgressFd3(spawnArgv, env, stdinBytes);
+  } else {
+    const proc = Bun.spawn([...spawnArgv], {
+      cwd: process.cwd(),
+      env,
+      stdin: stdinBytes !== undefined ? stdinBytes : "ignore",
+      stdout: "pipe",
+      stderr: "pipe",
+    });
+    const [stdout, stderr, exitCode] = await Promise.all([readStreamText(proc.stdout), readStreamText(proc.stderr), proc.exited]);
+    outcome = { stdout, stderr, exitCode };
+  }
   const record: TraceRecord = {
     ts_ns: tsNs,
     slot,
     mode,
     isatty: parsed.pty,
     fault: parsed.fault,
     argv: sanitizeArgvForLog(parsed.cmd, parsed.args),
-    stdout,
-    stderr,
-    exit_code: exitCode,
+    stdout: outcome.stdout,
+    stderr: outcome.stderr,
+    exit_code: outcome.exitCode,
     tags: extractInlineTags(parsed.args, parsed.tags),
+    ...(Object.keys(parsed.env).length > 0 ? { env: parsed.env } : {}),
+    ...(outcome.progressOut !== undefined ? { progress_out: outcome.progressOut } : {}),
   };
   writeTraceRecord(slotDir, record);
-  if (stdout.length > 0) process.stdout.write(stdout);
-  if (stderr.length > 0) process.stderr.write(stderr);
-  process.stdout.write(`\n[exit=${exitCode}]\n`);
-  return exitCode;
+  if (outcome.stdout.length > 0) process.stdout.write(outcome.stdout);
+  if (outcome.stderr.length > 0) process.stderr.write(outcome.stderr);
+  process.stdout.write(`\n[exit=${outcome.exitCode}]\n`);
+  return outcome.exitCode;
 }
 
-process.exit(await main());
+if (import.meta.main) {
+  process.exit(await main());
+}
```

```diff
--- a/qa/runner.ts
+++ b/qa/runner.ts
@@ -16,10 +16,11 @@
 }
 
 function toPreset(val: string | null): WorldPreset {
-  if (val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite" || val === "sdk_core_host") {
+  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite" || val === "sdk_pack") {
     return val;
   }
-  return "cold_20";
+  throw new Error(`runner: invalid world_preset ${String(val)}`);
 }
 
 function toSlotId(val: string | null): SlotId {
@@ -32,11 +33,13 @@
   if (obj === null) return null;
   const cards: SlotCardSpec[] = [];
   for (const c of jsonObjArr(obj, "cards")) {
+    const hasPkgs = c["install_packages"] !== undefined;
     cards.push({
       slot: toSlotId(jsonStr(c, "slot")),
       role: jsonStr(c, "role") ?? "agent",
       target_type: toTargetType(jsonStr(c, "target_type")),
       binary: jsonStr(c, "binary") ?? undefined,
+      ...(hasPkgs ? { install_packages: jsonStrArr(c, "install_packages") } : {}),
       starting_tokens: jsonStrArr(c, "starting_tokens"),
       allowed_axes: jsonStrArr(c, "allowed_axes"),
       focus: jsonStr(c, "focus") ?? "",
@@ -80,15 +83,23 @@
   return null;
 }
 
-async function installSdkTarballs(workDir: string, worldDir: string): Promise<void> {
+async function installSdkTarballs(workDir: string, worldDir: string, installPackages?: readonly string[]): Promise<void> {
   const packDir = join(worldDir, "npm-pack");
   if (!existsSync(packDir)) return;
-  const tarballs = readdirSync(packDir)
-    .filter((f) => f.endsWith(".tgz"))
-    .map((f) => join(packDir, f));
+  const tarballs =
+    installPackages !== undefined
+      ? installPackages.map((pkg) => {
+          const path = join(packDir, `dyffr-${pkg}.tgz`);
+          if (!existsSync(path)) throw new Error(`runner: missing tarball ${path}`);
+          return path;
+        })
+      : readdirSync(packDir)
+          .filter((f) => f.endsWith(".tgz"))
+          .map((f) => join(packDir, f));
   if (tarballs.length === 0) return;
   writeFileSync(join(workDir, "package.json"), JSON.stringify({ name: "qa-sdk-slot", private: true, type: "module" }, null, 2), "utf8");
   const proc = Bun.spawn([process.execPath, "add", "--no-save", ...tarballs], { cwd: workDir, stdout: "pipe", stderr: "pipe" });
-  await proc.exited;
+  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
+  if (exitCode !== 0) throw new Error(`runner: bun add failed (${exitCode}): ${stderr}`);
 }
 
 async function prepareSlot(sessionDir: string, worldDir: string, plan: QaPlan, sid: string, cardSpec: SlotCardSpec): Promise<void> {
@@ -113,7 +124,7 @@
   const agentsPath = join(workDir, "AGENTS.md");
   copyFileSync(join(QA_ROOT, "templates", "AGENTS.md"), agentsPath);
   chmodSync(agentsPath, 0o444);
-  if (plan.type === "sdk") await installSdkTarballs(workDir, worldDir);
+  if (plan.type === "sdk") await installSdkTarballs(workDir, worldDir, cardSpec.install_packages);
 }
```

Say **next** for **Part 2/4** (`world-seed.ts`, `minimize.ts`, `AGENTS.md`).


### Part 2/4 — World Seed, Minimization & Agent Template

*(Includes the 2-line `runner.ts` deduplication so HTTP MCP replica spawning lives solely in `world-seed.ts`.)*

```diff
--- a/qa/bin/world-seed.ts
+++ b/qa/bin/world-seed.ts
@@ -1,6 +1,8 @@
 import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
+import type { Subprocess } from "bun";
 import type { WorldPreset } from "../types";
+import { buildTargetEnv } from "./exec-target";
+import { readJsonObjFile } from "./json-io";
 
 const PACK_PACKAGES: readonly string[] = [
   "contracts",
@@ -30,11 +32,16 @@
   readonly reqId: string;
 }
 
+async function spawnCapture(cmd: readonly string[], cwd: string, env: Record<string, string>): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> {
+  const proc = Bun.spawn([...cmd], { cwd, env, stdout: "pipe", stderr: "pipe" });
+  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
+  return { stdout, stderr, exitCode };
+}
+
 async function runChecked(cmd: readonly string[], cwd: string, env?: Record<string, string>): Promise<void> {
-  const proc = Bun.spawn([...cmd], { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
-  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
-  if (exitCode !== 0) {
-    process.stderr.write(`world-seed failed (${cmd.join(" ")}): ${stderr}\n`);
+  const res = await spawnCapture(cmd, cwd, { ...process.env, ...env });
+  if (res.exitCode !== 0) {
+    process.stderr.write(`world-seed failed (${cmd.join(" ")}): ${res.stderr}\n`);
     process.exit(1);
   }
 }
@@ -84,7 +91,7 @@
     chmodSync(outBin, 0o555);
     return;
   }
-  if (preset === "sdk_core_host") return;
+  if (preset === "sdk_pack") return;
   const outBin = join(binDir, "shop");
   await runChecked([bunBin, "build", "--compile", "examples/shop/src/index.ts", "--outfile", outBin], repoRoot);
   chmodSync(outBin, 0o555);
@@ -102,13 +109,32 @@
   }
 }
 
-function seedAgedWal(worldDir: string): void {
-  const intentDir = join(worldDir, "xdg-cache", "shop", "dyffr", "intents", "1", "default");
-  mkdirSync(intentDir, { recursive: true, mode: 0o700 });
-  const intentFile = join(intentDir, "op-aged-001.bin");
-  const magic = new Uint8Array([0x44, 0x59, 0x46, 0x49, 0x00, 0x01, 0x00, 0x00]);
-  writeFileSync(intentFile, magic, { mode: 0o600 });
-  const agedSec = Math.floor(Date.now() / 1000) - 28;
-  utimesSync(intentFile, agedSec, agedSec);
+async function seedAgedWal(worldDir: string): Promise<void> {
+  const shopBin = join(worldDir, "bin", "shop");
+  const readRes = await spawnCapture([shopBin, "orders"], worldDir, buildTargetEnv(worldDir, null));
+  const head = (readRes.stdout.trim().split("\n")[0] ?? "").trim();
+  if (readRes.exitCode !== 0 || !head.startsWith("@")) {
+    throw new Error(`seedAgedWal: cold read failed (${readRes.exitCode}): ${readRes.stderr}`);
+  }
+  const token = head.slice(1);
+  const faultMarker = join(worldDir, "faults", "active");
+  writeFileSync(faultMarker, "drop_after_commit", "utf8");
+  const writeRes = await spawnCapture(
+    [shopBin, "updateOrder", "--id", "ord-001", "--status", "packed", "--if-state", token, "--op-id", "op-aged-001"],
+    worldDir,
+    buildTargetEnv(worldDir, "drop_after_commit"),
+  );
+  writeFileSync(faultMarker, "", "utf8");
+  if (writeRes.exitCode !== 6) {
+    throw new Error(`seedAgedWal: expected Exit 6 from drop_after_commit, got ${writeRes.exitCode}: ${writeRes.stderr}`);
+  }
+  const intentsRoot = join(worldDir, "xdg-cache", "shop", "dyffr", "intents");
+  const agedSec = Math.floor(Date.now() / 1000) - 22;
+  let agedCount = 0;
+  if (existsSync(intentsRoot)) {
+    for (const entry of readdirSync(intentsRoot, { withFileTypes: true, recursive: true })) {
+      if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
+      utimesSync(join(entry.parentPath, entry.name), agedSec, agedSec);
+      agedCount++;
+    }
+  }
+  if (agedCount === 0) throw new Error("seedAgedWal: no DYFI .bin file created by drop_after_commit");
 }
 
 function corruptCacheBins(dir: string): void {
@@ -144,16 +170,11 @@
   writeFileSync(join(worldDir, "db", "orders.json"), JSON.stringify(buildSeedOrders(canarySecret), null, 2), "utf8");
   if (preset === "wide_schema_65") writeWideSchemaAttributes(join(worldDir, "db"));
   await compileBinaries(repoRoot, join(worldDir, "bin"), preset);
-  if (preset === "sdk_core_host") await packTarballs(repoRoot, join(worldDir, "npm-pack"));
-  if (preset === "aged_wal") seedAgedWal(worldDir);
+  if (preset === "sdk_pack") await packTarballs(repoRoot, join(worldDir, "npm-pack"));
+  if (preset === "aged_wal") await seedAgedWal(worldDir);
   if (preset === "corrupt_bin") {
     const shopBin = join(worldDir, "bin", "shop");
-    await runChecked([shopBin, "orders"], worldDir, {
-      XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
-      XDG_STATE_HOME: join(worldDir, "xdg-state"),
-      DYFFR_QA_DB: join(worldDir, "db"),
-      TZ: "UTC",
-    });
+    await runChecked([shopBin, "orders"], worldDir, buildTargetEnv(worldDir, null));
     corruptCacheBins(join(worldDir, "xdg-cache"));
   }
   const endpoints = {
@@ -177,3 +198,29 @@
     else if (entry.isFile()) copyFileSync(sPath, dPath);
   }
 }
+
+export type DaemonProc = Subprocess<"ignore" | "pipe", "pipe", "pipe">;
+
+export function startMcpHttpReplicas(worldDir: string, enabled: boolean): readonly DaemonProc[] {
+  if (!enabled) return [];
+  const shopBin = join(worldDir, "bin", "shop");
+  if (!existsSync(shopBin)) return [];
+  const logPath = join(worldDir, "mcp-trace.jsonl");
+  writeFileSync(logPath, "", "utf8");
+  const procs: DaemonProc[] = [];
+  const urls: string[] = [];
+  for (const port of [18411, 18412]) {
+    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
+      cwd: worldDir,
+      env: { ...buildTargetEnv(worldDir, null), DYFFR_QA_LOG: logPath },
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
```

```diff
--- a/qa/runner.ts
+++ b/qa/runner.ts
@@ -1,10 +1,9 @@
 import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
 import { join, resolve } from "node:path";
-import type { Subprocess } from "bun";
 import { runAudit } from "./bin/audit";
 import { jsonBool, jsonNum, jsonObjArr, jsonStr, jsonStrArr, readJsonObjFile } from "./bin/json-io";
 import { minimizeAndQuarantine } from "./bin/minimize";
-import { prepareWorld } from "./bin/world-seed";
+import { type DaemonProc, prepareWorld, startMcpHttpReplicas } from "./bin/world-seed";
 import type { PlanTargetType, QaPlan, RuntimeSlotCard, SlotCardSpec, SlotId, WorldPreset } from "./types";
 
 const REPO_ROOT = resolve(import.meta.dir, "..");
@@ -127,37 +126,6 @@
   if (plan.type === "sdk") await installSdkTarballs(workDir, worldDir, cardSpec.install_packages);
 }
 
-type DaemonProc = Subprocess<"ignore" | "pipe", "pipe", "pipe">;
-
-function startMcpHttpReplicas(worldDir: string, enabled: boolean): readonly DaemonProc[] {
-  if (!enabled) return [];
-  const shopBin = join(worldDir, "bin", "shop");
-  if (!existsSync(shopBin)) return [];
-  const logPath = join(worldDir, "mcp-trace.jsonl");
-  writeFileSync(logPath, "", "utf8");
-  const procs: DaemonProc[] = [];
-  const urls: string[] = [];
-  for (const port of [18411, 18412]) {
-    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
-      cwd: worldDir,
-      env: {
-        ...process.env,
-        XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
-        XDG_STATE_HOME: join(worldDir, "xdg-state"),
-        DYFFR_QA_DB: join(worldDir, "db"),
-        DYFFR_QA_LOG: logPath,
-        TZ: "UTC",
-      },
-      stdout: "pipe",
-      stderr: "pipe",
-    });
-    procs.push(proc);
-    urls.push(`http://127.0.0.1:${port}/mcp`);
-  }
-  const endpointsObj = readJsonObjFile(join(worldDir, "endpoints.json"));
-  if (endpointsObj !== null) {
-    writeFileSync(join(worldDir, "endpoints.json"), JSON.stringify({ ...endpointsObj, http_urls: urls }, null, 2), "utf8");
-  }
-  return procs;
-}
-
 async function spawnBlindAgent(agentBin: string, sessionDir: string, worldDir: string, card: SlotCardSpec): Promise<void> {
```

```diff
--- a/qa/bin/minimize.ts
+++ b/qa/bin/minimize.ts
@@ -3,19 +3,33 @@
 import { join, resolve } from "node:path";
 import type { AuditResult, FindingPacket, QaPlan, ReproStatus, TraceRecord } from "../types";
 import { loadMergedTrace, runAudit } from "./audit";
-import { copyDirFiltered, prepareWorld } from "./world-seed";
+import { buildTargetEnv, resolveTargetBinary } from "./exec-target";
+import { type DaemonProc, copyDirFiltered, prepareWorld, startMcpHttpReplicas } from "./world-seed";
 
 function quoteBash(arg: string): string {
   return `'${arg.replaceAll("'", "'\"'\"'")}'`;
 }
 
+function resolveBashCmd(cmd: string, worldVar: string): string {
+  if (cmd === "shop" || cmd === "stateful-sqlite") return `${worldVar}/bin/${cmd}`;
+  if (cmd === "tsc") return '"${QA_TOOL_TSC:-tsc}"';
+  if (cmd === "bunx") return '"${QA_TOOL_BUNX:-bunx}"';
+  if (cmd === "bun") return '"${QA_TOOL_BUN:-bun}"';
+  return quoteBash(cmd);
+}
+
 function renderReproStep(rec: TraceRecord, idx: number, worldVar: string): string {
   const cmd = rec.argv[0] ?? "shop";
-  const binExpr = cmd === "bun" || cmd === "tsc" ? cmd : `${worldVar}/bin/${cmd}`;
-  const faultEnv = rec.fault !== null ? `DYFFR_QA_FAULT=${quoteBash(rec.fault)} ` : "";
+  const binExpr = resolveBashCmd(cmd, worldVar);
+  const envParts: string[] = [];
+  if (rec.fault !== null) envParts.push(`DYFFR_QA_FAULT=${quoteBash(rec.fault)}`);
+  for (const [k, v] of Object.entries(rec.env ?? {})) envParts.push(`${k}=${quoteBash(v)}`);
+  const envPrefix = envParts.length > 0 ? `${envParts.join(" ")} ` : "";
   const argsStr = rec.argv.slice(1).map(quoteBash).join(" ");
-  return `${faultEnv}${binExpr} ${argsStr} > /tmp/qa-repro-out-${idx} 2> /tmp/qa-repro-err-${idx} || true`;
+  const invoke = `${binExpr} ${argsStr}`;
+  const line = rec.isatty ? `run_pty ${invoke}` : `${envPrefix}${invoke}`;
+  const envCmd = rec.isatty && envPrefix.length > 0 ? `${envPrefix}${line}` : line;
+  return `(cd "$REPRO_ROOT/work/${rec.slot}" && ${envCmd}) > /tmp/qa-repro-out-${idx} 2> /tmp/qa-repro-err-${idx} || true`;
 }
 
 function buildReproScript(plan: QaPlan, steps: readonly TraceRecord[]): string {
@@ -26,77 +40,86 @@
     'export XDG_CACHE_HOME="$WORLD_DIR/xdg-cache"',
     'export XDG_STATE_HOME="$WORLD_DIR/xdg-state"',
     'export DYFFR_QA_WORLD="$WORLD_DIR"',
     'export DYFFR_QA_DB="$WORLD_DIR/db"',
+    'export DYFFR_QA_ENDPOINTS="$WORLD_DIR/endpoints.json"',
     'export TZ="UTC"',
     'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"',
     'mkdir -p "$WORLD_DIR"',
     'cp -R "$SCRIPT_DIR/world-snapshot/"* "$WORLD_DIR/"',
+    'run_pty() { if [ "$(uname -s)" = "Darwin" ]; then script -q /dev/null "$@"; else script -q -e -c "$*" /dev/null; fi; }',
+    'for s in 01 02 03 04; do mkdir -p "$REPRO_ROOT/work/$s"; [ -d "$SCRIPT_DIR/work-snapshot/$s" ] && cp -R "$SCRIPT_DIR/work-snapshot/$s/"* "$REPRO_ROOT/work/$s/" || true; done',
   ];
-  if (plan.type === "sdk") {
-    lines.push('WORK_DIR="$REPRO_ROOT/work"');
-    lines.push('mkdir -p "$WORK_DIR"');
-    lines.push('cp -R "$SCRIPT_DIR/work-snapshot/01/"* "$WORK_DIR/" || true');
-    lines.push('cd "$WORK_DIR"');
-  }
   for (let i = 0; i < steps.length; i++) {
     const step = steps[i];
     if (step !== undefined) lines.push(renderReproStep(step, i, '"$WORLD_DIR"'));
   }
   lines.push("rm -rf /tmp/qa-repro-out-* /tmp/qa-repro-err-*");
   return `${lines.join("\n")}\n`;
 }
 
 function copySdkWorks(sessionDir: string, probeDir: string): void {
   for (const slot of ["01", "02", "03", "04"]) {
     const srcWork = join(sessionDir, "slots", slot, "work");
     if (existsSync(srcWork)) copyDirFiltered(srcWork, join(probeDir, "slots", slot, "work"), "");
   }
 }
 
+function buildReplayArgv(rec: TraceRecord, resolvedBin: string): readonly string[] {
+  if (!rec.isatty) return [resolvedBin, ...rec.argv.slice(1)];
+  if (process.platform === "darwin") return ["script", "-q", "/dev/null", resolvedBin, ...rec.argv.slice(1)];
+  const quoted = [resolvedBin, ...rec.argv.slice(1)].map(quoteBash).join(" ");
+  return ["script", "-q", "-e", "-c", quoted, "/dev/null"];
+}
+
 async function replaySubsetAndAudit(repoRoot: string, sessionDir: string, plan: QaPlan, subset: readonly TraceRecord[]): Promise<boolean> {
   const probeDir = mkdtempSync(join(tmpdir(), "qa-dd-"));
+  let daemons: readonly DaemonProc[] = [];
   try {
     const worldDir = join(probeDir, "world");
-    await prepareWorld(repoRoot, worldDir, plan.world_preset, plan.canary_secret, false);
+    const needsHttp = (plan.http_mcp ?? false) && subset.some((r) => r.mode === "mcp-http");
+    await prepareWorld(repoRoot, worldDir, plan.world_preset, plan.canary_secret, needsHttp);
+    daemons = startMcpHttpReplicas(worldDir, needsHttp);
     if (plan.type === "sdk") copySdkWorks(sessionDir, probeDir);
     const outTraces = new Map<string, string[]>();
     for (const rec of subset) {
       const slotDir = join(probeDir, "slots", rec.slot);
       mkdirSync(join(slotDir, "work"), { recursive: true });
       mkdirSync(join(slotDir, "out"), { recursive: true });
       mkdirSync(join(slotDir, "state", "DONE"), { recursive: true });
       writeFileSync(join(worldDir, "faults", "active"), rec.fault ?? "", "utf8");
-      const bin = rec.mode === "sdk" ? process.execPath : join(worldDir, "bin", rec.argv[0] ?? "shop");
-      const proc = Bun.spawn([bin, ...rec.argv.slice(1)], {
+      const resolvedBin = resolveTargetBinary(rec.argv[0] ?? "shop", worldDir);
+      const spawnArgv = buildReplayArgv(rec, resolvedBin);
+      const proc = Bun.spawn([...spawnArgv], {
         cwd: join(slotDir, "work"),
-        env: {
-          ...process.env,
-          XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
-          XDG_STATE_HOME: join(worldDir, "xdg-state"),
-          DYFFR_QA_DB: join(worldDir, "db"),
-          DYFFR_QA_WORLD: worldDir,
-          ...(rec.fault !== null ? { DYFFR_QA_FAULT: rec.fault } : {}),
-          TZ: "UTC",
-        },
+        env: buildTargetEnv(worldDir, rec.fault, rec.env ?? {}),
         stdout: "pipe",
         stderr: "pipe",
       });
       const [stdout, stderr, exitCode] = await Promise.all([
         new Response(proc.stdout).text(),
         new Response(proc.stderr).text(),
         proc.exited,
       ]);
       const replayed: TraceRecord = { ...rec, stdout, stderr, exit_code: exitCode };
       const list = outTraces.get(rec.slot) ?? [];
       list.push(JSON.stringify(replayed));
       outTraces.set(rec.slot, list);
     }
     for (const [slot, lines] of outTraces) {
       writeFileSync(join(probeDir, "slots", slot, "out", "trace.jsonl"), `${lines.join("\n")}\n`, "utf8");
     }
     return runAudit(probeDir).status === "FAIL";
   } finally {
+    for (const d of daemons) d.kill();
     rmSync(probeDir, { recursive: true, force: true });
   }
 }
@@ -128,15 +151,19 @@
   audit: AuditResult,
 ): Promise<FindingPacket> {
   const fullTrace = loadMergedTrace(sessionDir);
-  const minSteps = await deltaDebugTrace(repoRoot, sessionDir, plan, fullTrace);
-  const classification = await verifyReproTwice(repoRoot, sessionDir, plan, minSteps);
+  const reportOnly = audit.violations.every((v) => v.rule === "agent-report");
+  const minSteps = reportOnly ? fullTrace : await deltaDebugTrace(repoRoot, sessionDir, plan, fullTrace);
+  const classification = reportOnly ? "CONFIRMED_BUG" : await verifyReproTwice(repoRoot, sessionDir, plan, minSteps);
   const packetDir = resolve(repoRoot, "qa", "artifacts", `failed-${sid}`);
   mkdirSync(packetDir, { recursive: true });
   const mergedJsonl = fullTrace.map((r) => JSON.stringify(r)).join("\n");
   writeFileSync(join(packetDir, "merged-trace.jsonl"), `${mergedJsonl}\n`, "utf8");
   const reproPath = join(packetDir, "repro.sh");
   writeFileSync(reproPath, buildReproScript(plan, minSteps), "utf8");
   chmodSync(reproPath, 0o755);
-  copyDirFiltered(join(sessionDir, "slots"), join(packetDir, "work-snapshot"), "node_modules");
+  for (const slot of ["01", "02", "03", "04"]) {
+    const workDir = join(sessionDir, "slots", slot, "work");
+    if (existsSync(workDir)) copyDirFiltered(workDir, join(packetDir, "work-snapshot", slot), "node_modules");
+  }
   copyDirFiltered(join(sessionDir, "world"), join(packetDir, "world-snapshot"), "npm-pack");
   const packet: FindingPacket = {
     sid,
```

```diff
--- a/qa/templates/AGENTS.md
+++ b/qa/templates/AGENTS.md
@@ -6,7 +6,7 @@
 1. Operate strictly inside `work/` (`cwd`) and read `../card.json` + `../out/` paths only via instructions below.
 2. Never read or probe `packages/*/src/`, `examples/`, `docs/`, sibling slots (`../0*`), or parent repo trees.
 3. For `target_type: "sdk"`, derive TypeScript signatures solely from `work/node_modules/@dyffr/*/dist/*.d.ts`.
-4. Invoke every command, binary, `bun`, or `tsc` strictly via `exec_target [--pty] [--fault <mode>] <cmd> [args...]`.
+4. Invoke every command, binary, `bun`, `tsc`, or `curl` strictly via `exec_target [--pty] [--fault <mode>] [--mode <cli|mcp-stdio|mcp-http|sdk>] [--env <KEY=VAL>] <cmd> [args...]`.
 
 ## Wire Grammar (`compact` default)
 - Snapshot header: `@<Scope>/<State>:<CAS>[~<ViewSig>]`
@@ -30,11 +30,18 @@
 ## Execution Contract
 - Exercise every tag in `required_tags` from `../card.json` within `turn_budget`.
 - Tag invocations using `--qa-tag <TAG>` or record exercised tags accurately in `../out/report.json`.
+- Explicitly assert output & side-effect contracts in `../out/report.json`:
+  - TTY (`--pty`): ANSI human table, `volatile` + `noise` retained, `secret` masked; `--format compact|json` overrides hold.
+  - Pipe / headless: zero ANSI escapes, zero `noise`, `secret` only as `hmac:...`, `--budget` bound respected (`!big` only on single oversized entity), JSON envelopes contain exact required fields (`token`, `kind`, `entities|ops|precond`, `boundary`).
+  - Rejected writes (`Exit 4`, `--plan`): follow-up read proves zero backend mutation.
+  - MCP (`stdio` / `http`): `_sync` schema injected, `isError`, `_meta.outcome`, `notifications/progress`, and zero token on `1`/`6`.
 - Exit immediately if an invariant fails. Emit `../out/report.json`:
 ```json
 {
   "slot": "01",
+  "status": "pass",
   "exercised_tags": ["TAG-1"],
   "findings": [{ "tag": "TAG-1", "status": "pass", "detail": "observed behavior" }]
 }
 ```
+Set `"status": "fail"` (and finding `"status": "fail"`) on any observed mismatch.
```

Say **next** for **Part 3/4** (`qa/bin/audit-checks.ts`, `qa/bin/audit.ts`).



### Part 3/4 — Audit Verification Engine & Report Inspector

Enforces:
1. Agent `report.json` failure propagation.
2. TTY ANSI table vs pipe compact isolation.
3. Wire grammar token budget ceiling (`!big` rule) & full JSON envelope schema.
4. MCP JSON-RPC outcome contracts (stdio & HTTP) + zero-token rules.
5. POSIX file permissions (`0700` dirs, `0600` `.bin` and `secret.key`).

```diff
--- a/qa/bin/audit-checks.ts
+++ b/qa/bin/audit-checks.ts
@@ -1,4 +1,4 @@
-import { existsSync, readFileSync, readdirSync } from "node:fs";
+import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
 import { join } from "node:path";
-import type { JsonObject } from "@dyffr/contracts";
+import { isJsonObject, type JsonObject } from "@dyffr/contracts";
 import type { AuditViolation, TraceRecord } from "../types";
-import { extractFlagValue, hasFlag, jsonBool, jsonStr, parseJsonObj } from "./json-io";
+import { extractFlagValue, hasFlag, jsonBool, jsonNum, jsonObj, jsonStr, parseJsonObj } from "./json-io";
 
 const WIRE_LINE_PREFIXES: readonly string[] = ["@", "=", "?", "?!", "+", "-", "~", ">", "<", "...", "!big"];
 const ALLOWED_EXIT_CODES: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);
 const SILENT_CONFLICT_CODES: ReadonlySet<string> = new Set(["HIDDEN_TARGET", "FIELD_MASKED", "SCOPE_MISMATCH"]);
+const ANSI_PATTERN = /\x1b\[[0-9;]*[a-zA-Z]/;
+const HEADER_TOKEN_PATTERN = /^@([a-zA-Z0-9_-]+\/)?[a-zA-Z0-9_-]+:[a-zA-Z0-9_%-]+(~[a-zA-Z0-9_%,.-]+)?$/;
 
 function isValidWireLine(line: string): boolean {
-  if (line === "=") return true;
+  if (line === "=" || line.startsWith("=:")) return true;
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
-  if (!head.startsWith("@") && !head.startsWith("=") && !head.startsWith("?")) return false;
+  if (!head.startsWith("@") && !head.startsWith("=") && !head.startsWith("?") && !head.startsWith("?!")) return false;
+  if (head.startsWith("@") && !HEADER_TOKEN_PATTERN.test(head)) return false;
+  if (head.startsWith("=") && head !== "=" && !head.startsWith("=:")) return false;
+  if (head.startsWith("? ") && !head.startsWith("? plan precond=")) return false;
   return lines.every(isValidWireLine);
 }
 
 function isValidJsonFrame(stdout: string): boolean {
   const obj = parseJsonObj(stdout.trim());
   if (obj === null) return false;
   const kind = jsonStr(obj, "kind");
-  return kind === "snapshot" || kind === "delta" || kind === "unchanged" || kind === "plan";
+  if (kind !== "snapshot" && kind !== "delta" && kind !== "unchanged" && kind !== "plan") return false;
+  const token = obj["token"];
+  if (kind === "plan" ? token !== null : typeof token !== "string") return false;
+  if (kind === "snapshot" && (!Array.isArray(obj["entities"]) || !isJsonObject(obj["boundary"]))) return false;
+  if ((kind === "delta" || kind === "plan") && !Array.isArray(obj["ops"])) return false;
+  const boundary = jsonObj(obj, "boundary");
+  if (boundary !== null) {
+    if (jsonNum(boundary, "shown") === null || jsonNum(boundary, "total") === null) return false;
+  }
+  return true;
 }
 
 function parseLastJsonLine(text: string): JsonObject | null {
@@ -34,42 +50,111 @@
   return null;
 }
 
+function checkMcpPayload(rec: TraceRecord, rpc: JsonObject, violations: AuditViolation[]): void {
+  if (jsonStr(rpc, "jsonrpc") !== "2.0") {
+    violations.push({ rule: "mcp-protocol", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON-RPC 2.0 packet" });
+    return;
+  }
+  const res = jsonObj(rpc, "result");
+  if (res === null) return;
+  const isError = jsonBool(res, "isError");
+  const meta = jsonObj(res, "_meta");
+  const outcome = meta !== null ? jsonStr(meta, "outcome") : null;
+  if (isError === true) {
+    if (outcome !== "CONFLICT" && outcome !== "GATE_TIMEOUT" && outcome !== "ERROR" && outcome !== "AMBIGUOUS_COMMIT") {
+      violations.push({ rule: "mcp-protocol", slot: rec.slot, ts_ns: rec.ts_ns, message: `invalid MCP error outcome ${outcome}` });
+    }
+    if ((outcome === "ERROR" || outcome === "AMBIGUOUS_COMMIT") && rec.stdout.includes("@")) {
+      violations.push({ rule: "mcp-protocol", slot: rec.slot, ts_ns: rec.ts_ns, message: "MCP ERROR/AMBIGUOUS leaked state token" });
+    }
+  }
+}
+
+function checkMcpTraffic(rec: TraceRecord, violations: AuditViolation[]): void {
+  if (rec.mode === "mcp-stdio") {
+    const lines = rec.stdout
+      .split("\n")
+      .map((l) => l.trim())
+      .filter((l) => l.length > 0);
+    for (const line of lines) {
+      const rpc = parseJsonObj(line);
+      if (rpc === null) {
+        violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON on mcp-stdio stdout" });
+        return;
+      }
+      checkMcpPayload(rec, rpc, violations);
+    }
+    return;
+  }
+  if (rec.mode === "mcp-http") {
+    const trimmed = rec.stdout.trim();
+    if (trimmed.length === 0) return;
+    const rpc = parseJsonObj(trimmed);
+    if (rpc === null) {
+      violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON response on mcp-http" });
+      return;
+    }
+    checkMcpPayload(rec, rpc, violations);
+  }
+}
+
+function checkCliTokenBudget(rec: TraceRecord, format: string | null, violations: AuditViolation[]): void {
+  if (rec.exit_code !== 0 || format === "json") return;
+  const budgetStr = extractFlagValue(rec.argv, "--budget");
+  if (budgetStr === null) return;
+  const budget = Number(budgetStr);
+  if (Number.isNaN(budget) || budget <= 0) return;
+  const estTokens = Math.ceil(Buffer.byteLength(rec.stdout, "utf8") / 4);
+  if (estTokens > budget && !rec.stdout.includes("!big ")) {
+    violations.push({
+      rule: "channel-isolation",
+      slot: rec.slot,
+      ts_ns: rec.ts_ns,
+      message: `frame size ${estTokens} exceeded --budget ${budget} without !big`,
+    });
+  }
+}
+
+function checkCliPty(rec: TraceRecord, format: string | null, violations: AuditViolation[]): void {
+  const out = rec.stdout.trim();
+  if (out.length === 0) return;
+  if (format === "compact") {
+    if (ANSI_PATTERN.test(rec.stdout) || !isValidCompactFrame(out)) {
+      violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "PTY --format compact contained ANSI or invalid wire" });
+    }
+    return;
+  }
+  if (format === "json") {
+    if (ANSI_PATTERN.test(rec.stdout) || !isValidJsonFrame(out)) {
+      violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "PTY --format json contained ANSI or invalid JSON" });
+    }
+    return;
+  }
+  if (!ANSI_PATTERN.test(rec.stdout) && !out.includes("ID") && !out.includes("STATUS")) {
+    violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "PTY human output missing ANSI table markers" });
+  }
+}
+
 export function checkChannelIsolation(rec: TraceRecord, violations: AuditViolation[]): void {
   if (rec.mode === "sdk") return;
-  if (rec.mode === "mcp-stdio") {
-    const lines = rec.stdout
-      .split("\n")
-      .map((l) => l.trim())
-      .filter((l) => l.length > 0);
-    for (const line of lines) {
-      const rpc = parseJsonObj(line);
-      if (rpc === null || jsonStr(rpc, "jsonrpc") !== "2.0") {
-        violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "non-JSON-RPC on mcp-stdio stdout" });
-        return;
-      }
-    }
-    return;
-  }
-  if (rec.isatty || rec.stdout.trim().length === 0) return;
+  if (rec.mode === "mcp-stdio" || rec.mode === "mcp-http") {
+    checkMcpTraffic(rec, violations);
+    return;
+  }
+  const format = extractFlagValue(rec.argv, "--format");
+  if (rec.isatty) {
+    checkCliPty(rec, format, violations);
+    return;
+  }
+  if (ANSI_PATTERN.test(rec.stdout)) {
+    violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "ANSI escape codes leaked on piped stdout" });
+  }
+  if (rec.stdout.trim().length === 0) return;
   if (rec.exit_code === 6) return;
-  const wantsJson = extractFlagValue(rec.argv, "--format") === "json";
+  const wantsJson = format === "json";
   const valid = wantsJson ? isValidJsonFrame(rec.stdout) : isValidCompactFrame(rec.stdout);
   if (!valid) {
     violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "invalid non-TTY cli stdout grammar" });
   }
+  checkCliTokenBudget(rec, format, violations);
 }
 
 function checkExit4Lattice(rec: TraceRecord, errObj: JsonObject | null, violations: AuditViolation[]): void {
@@ -207,3 +292,30 @@
     }
   }
 }
+
+export function checkFilePermissions(worldDir: string, violations: AuditViolation[]): void {
+  const checkMode = (path: string, expected: number, label: string): void => {
+    if (!existsSync(path)) return;
+    const actual = statSync(path).mode & 0o777;
+    if (actual !== expected) {
+      violations.push({
+        rule: "permissions",
+        slot: "world",
+        ts_ns: "0",
+        message: `${label} permissions 0${actual.toString(8)} != expected 0${expected.toString(8)}`,
+      });
+    }
+  };
+  checkMode(join(worldDir, "xdg-cache"), 0o700, "xdg-cache root");
+  checkMode(join(worldDir, "xdg-state"), 0o700, "xdg-state root");
+  checkMode(join(worldDir, "xdg-state", "shop", "secret.key"), 0o600, "secret.key");
+  const cacheDir = join(worldDir, "xdg-cache");
+  if (existsSync(cacheDir)) {
+    for (const entry of readdirSync(cacheDir, { withFileTypes: true, recursive: true })) {
+      if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
+      checkMode(join(entry.parentPath, entry.name), 0o600, `.bin file ${entry.name}`);
+    }
+  }
+}
```

```diff
--- a/qa/bin/audit.ts
+++ b/qa/bin/audit.ts
@@ -7,6 +7,7 @@
   checkChannelIsolation,
   checkLinearizability,
   checkOutcomeLattice,
+  checkFilePermissions,
   checkZeroPolyfillIsolation,
 } from "./audit-checks";
 import { jsonBool, jsonNum, jsonStr, jsonStrArr, parseJsonObj, readJsonObjFile } from "./json-io";
@@ -14,6 +15,7 @@
 function toInvokeMode(val: string | null): InvokeMode {
   if (val === "mcp-stdio") return "mcp-stdio";
+  if (val === "mcp-http") return "mcp-http";
   if (val === "sdk") return "sdk";
   return "cli";
 }
@@ -58,9 +60,32 @@
   });
 }
 
+function checkAgentReports(sessionDir: string, violations: AuditViolation[]): Set<string> {
+  const slotsDir = join(sessionDir, "slots");
+  const seenTags = new Set<string>();
+  if (!existsSync(slotsDir)) return seenTags;
+  for (const slot of ["01", "02", "03", "04"]) {
+    const reportObj = readJsonObjFile(join(slotsDir, slot, "out", "report.json"));
+    if (reportObj === null) continue;
+    for (const t of jsonStrArr(reportObj, "exercised_tags")) seenTags.add(t);
+    const status = jsonStr(reportObj, "status");
+    if (status === "fail") {
+      violations.push({ rule: "agent-report", slot, ts_ns: "0", message: `agent ${slot} explicitly reported failure` });
+    }
+    for (const f of jsonStrArr(reportObj, "findings")) {
+      const parsed = parseJsonObj(f);
+      if (parsed !== null && jsonStr(parsed, "status") === "fail") {
+        violations.push({ rule: "agent-report", slot, ts_ns: "0", message: `finding failure in slot ${slot}: ${jsonStr(parsed, "detail") ?? "unknown"}` });
+      }
+    }
+  }
+  return seenTags;
+}
+
 function checkSlotCompleteness(
   sessionDir: string,
   records: readonly TraceRecord[],
+  reportedTags: ReadonlySet<string>,
 ): { readonly incompleteSlots: readonly string[]; readonly missingTags: readonly string[] } {
   const slotsDir = join(sessionDir, "slots");
   const incompleteSlots: string[] = [];
@@ -69,6 +94,7 @@
   for (const rec of records) {
     for (const tag of rec.tags) seenTags.add(tag);
   }
+  for (const t of reportedTags) seenTags.add(t);
   const missingTags: string[] = [];
   if (!existsSync(slotsDir)) return { incompleteSlots: ["01", "02", "03", "04"], missingTags };
   for (const slot of ["01", "02", "03", "04"]) {
@@ -99,13 +125,15 @@
   const worldDir = join(sessionDir, "world");
   const violations: AuditViolation[] = [];
   for (const rec of records) {
     checkChannelIsolation(rec, violations);
     checkOutcomeLattice(rec, violations);
   }
   checkCanaryNonDisclosure(records, worldDir, meta.canary, violations);
   checkLinearizability(records, violations);
   checkZeroPolyfillIsolation(meta.preset, worldDir, records, violations);
+  checkFilePermissions(worldDir, violations);
+  const reportedTags = checkAgentReports(sessionDir, violations);
+  const completeness = checkSlotCompleteness(sessionDir, records, reportedTags);
   if (violations.length > 0) {
     return {
       status: "FAIL",
```

Say **next** for **Part 4/4** (The canonical `qa/qa-map/pending/*.json` files covering Landing Copy, E2E, Channels, SDK, and Chaos Red-Team).



First, 2 surgical fixes to Part 3/4 (`audit.ts` had `jsonStrArr` instead of `jsonObjArr` for `findings`, and `checkCliPty` shouldn't demand ANSI tables on `--plan` or non-zero exits):

```diff
--- a/qa/bin/audit.ts
+++ b/qa/bin/audit.ts
@@ -8,7 +8,7 @@
   checkLinearizability,
   checkOutcomeLattice,
   checkFilePermissions,
   checkZeroPolyfillIsolation,
 } from "./audit-checks";
-import { jsonBool, jsonNum, jsonStr, jsonStrArr, parseJsonObj, readJsonObjFile } from "./json-io";
+import { jsonBool, jsonNum, jsonObjArr, jsonStr, jsonStrArr, parseJsonObj, readJsonObjFile } from "./json-io";
@@ -72,11 +72,10 @@
     if (status === "fail") {
       violations.push({ rule: "agent-report", slot, ts_ns: "0", message: `agent ${slot} explicitly reported failure` });
     }
-    for (const f of jsonStrArr(reportObj, "findings")) {
-      const parsed = parseJsonObj(f);
-      if (parsed !== null && jsonStr(parsed, "status") === "fail") {
-        violations.push({ rule: "agent-report", slot, ts_ns: "0", message: `finding failure in slot ${slot}: ${jsonStr(parsed, "detail") ?? "unknown"}` });
+    for (const f of jsonObjArr(reportObj, "findings")) {
+      if (jsonStr(f, "status") === "fail") {
+        violations.push({ rule: "agent-report", slot, ts_ns: "0", message: `finding failure in slot ${slot}: ${jsonStr(f, "detail") ?? jsonStr(f, "tag") ?? "unknown"}` });
       }
     }
   }
```

```diff
--- a/qa/bin/audit-checks.ts
+++ b/qa/bin/audit-checks.ts
@@ -130,7 +130,7 @@
     }
     return;
   }
-  if (!ANSI_PATTERN.test(rec.stdout) && !out.includes("ID") && !out.includes("STATUS")) {
+  if (rec.exit_code === 0 && !hasFlag(rec.argv, "--plan") && !ANSI_PATTERN.test(rec.stdout) && !out.includes("ID") && !out.includes("STATUS")) {
     violations.push({ rule: "channel-isolation", slot: rec.slot, ts_ns: rec.ts_ns, message: "PTY human output missing ANSI table markers" });
   }
 }
```

---

### Part 4/4 — Canonical `qa/qa-map/pending/` Suite (100% Blind, Zero Legacy Aliases)

*Delete broad legacy plans `cold_20.json` and `sdk_core_host.json`; keep existing edge-world plans (`aged_wal.json`, `corrupt_bin.json`, `wide_schema_65.json`, `stateful_sqlite.json`) untouched; add 7 canonical plans with purely neutral protocol/API descriptions.*

```diff
--- a/qa/qa-map/pending/cold_20.json
+++ /dev/null
@@ -1,56 +0,0 @@
-...
--- a/qa/qa-map/pending/sdk_core_host.json
+++ /dev/null
@@ -1,54 +0,0 @@
-...
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/e2e_sync_window.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "e2e_sync_window",
+  "type": "e2e",
+  "world_preset": "cold_20",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "window-slice-oracle",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Test --fields + --budget slicing, > promotion, < N displacement, silent off-window deletions, shown/total updates, +/field widening, and --budget 5 !big minimum-frame output.",
+      "required_tags": ["QA-SYNC-FULL", "QA-WINDOW-SHIFT", "QA-VIEW-WIDEN", "QA-MIN-FRAME-BIG"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "02",
+      "role": "volatile-churn-oracle",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Verify = on idle polls, =:<CAS> with frozen hop under volatile-only churn, requested volatile fields bypassing = only when changed, noise excluded from compact wire, and secret HMAC-only rendering.",
+      "required_tags": ["QA-UNCHANGED-EQ", "QA-VOLATILE-CAS", "QA-VOLATILE-IN-FIELDS", "QA-CLASS-ISOLATION"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "03",
+      "role": "reanchor-collapse-oracle",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Trigger Snapshot re-anchors via hop>=5, >=0.30 entity churn, and >=0.7x delta size cutoff; test bulk tombstone collapse boundary at 15 deletes, 16 deletes with 0 survivors, and 16 deletes with 1 survivor.",
+      "required_tags": ["QA-REANCHOR-DEPTH", "QA-REANCHOR-CHURN", "QA-BULK-BOUNDARY"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "04",
+      "role": "attestation-repair-oracle",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Exercise matching and mismatched --have <root>:<count> forcing Snapshot reset, scoped --repair <prefix> followed by --since, bare delta tokens, and --after cursor pagination.",
+      "required_tags": ["QA-HAVE-HEAL", "QA-REPAIR-SUBTREE", "QA-BARE-DELTA", "QA-AFTER-PAGE"],
+      "turn_budget": 20
+    }
+  ]
+}
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/e2e_output_channels.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "e2e_output_channels",
+  "type": "e2e",
+  "world_preset": "cold_20",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": true,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "tty-human-verifier",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Run --pty without --format and verify ANSI human table retains volatile/noise attributes and masks secrets; verify --pty with --format compact and --format json strips ANSI and emits valid frames.",
+      "required_tags": ["QA-PTY-HUMAN", "QA-PTY-OVERRIDE-COMPACT", "QA-PTY-OVERRIDE-JSON"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "02",
+      "role": "headless-json-verifier",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Verify piped compact omits ANSI and noise, keeps --budget byte/token bounds, and --format json emits exact token/kind/entities/ops/precond/boundary schemas across snapshot, delta, unchanged, and --plan.",
+      "required_tags": ["QA-PIPE-COMPACT", "QA-FORMAT-JSON-FULL", "QA-BUDGET-BOUND"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "03",
+      "role": "stderr-progress-verifier",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent", "gate"],
+      "focus": "Exercise --until with --progress-fd 3, --env TRACEPARENT=00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01, and verify zero log leakage onto stdout plus 0700/0600 store permissions.",
+      "required_tags": ["QA-PROGRESS-FD3", "QA-TRACEPARENT-STDERR", "QA-STORE-PERMS"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "04",
+      "role": "mcp-dual-transport",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent", "gate"],
+      "focus": "Drive shop mcp over stdio (tools/list _sync schema, tools/call lattice 0/1/4/5/6, notifications/progress, zero token on 1/6) and failover across both Streamable HTTP endpoints in endpoints.json.",
+      "required_tags": ["QA-MCP-STDIO-FULL", "QA-MCP-PROGRESS", "QA-MCP-HTTP-FAILOVER"],
+      "turn_budget": 20
+    }
+  ]
+}
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/e2e_guards_faults.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "e2e_guards_faults",
+  "type": "e2e",
+  "world_preset": "cold_20",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "viewsig-guard-attacker",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Attack HIDDEN_TARGET, FIELD_MASKED, SCOPE_MISMATCH, and cache-miss deleted boundary keys; confirm Exit 4 empty stdout and verify via follow-up read that zero backend mutation occurred.",
+      "required_tags": ["QA-HIDDEN-TARGET", "QA-FIELD-MASKED", "QA-SCOPE-MISMATCH", "QA-REJECT-ZERO-MUTATE"],
+      "turn_budget": 18
+    },
+    {
+      "slot": "02",
+      "role": "occ-plan-racer",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Trigger CAS_CONFLICT divergence frames, verify --plan leaves state/cache untouched, test --allow-racy-cas, percent-escaped CAS/cursor keys, and malformed token Exit 1 errors.",
+      "required_tags": ["QA-CAS-CONFLICT", "QA-PLAN-NOOP", "QA-RACY-CAS", "QA-PCT-MALFORMED"],
+      "turn_budget": 18
+    },
+    {
+      "slot": "03",
+      "role": "wal-crash-reconciler",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent", "gate"],
+      "focus": "Inject --fault drop_after_commit on gated and ungated updateOrder calls to force Exit 6 (?! <op_id>, zero token), retry identical --op-id both with and without --until, and collide mismatched args on same --op-id.",
+      "required_tags": ["QA-FAULT-EXIT6", "QA-RECONCILE-PLAIN", "QA-RECONCILE-GATED", "QA-OPID-COLLIDE"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "04",
+      "role": "gate-limiter-breaker",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent", "gate"],
+      "focus": "Stress --until CEL syntax errors, fuel bombs/unsupported regex, GATE_TIMEOUT (Exit 5 + latest frame), and >8 concurrent waiters hitting MaxConcurrentWaiters.",
+      "required_tags": ["QA-CEL-SYNTAX", "QA-CEL-FUEL", "QA-GATE-TIMEOUT", "QA-GATE-SATURATE"],
+      "turn_budget": 20
+    }
+  ]
+}
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/sdk_pure_core.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "sdk_pure_core",
+  "type": "sdk",
+  "world_preset": "sdk_pack",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "codec-cbor-hash",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline"],
+      "focus": "Verify standalone @dyffr/codec + @dyffr/viewsig install works without store/wal/gate/sdk; test CBOR (-0.0, NaN/Inf rejection, NFC vs NFD, int vs float), CryptoProvider hmac/versionId, custom Blake3Hasher, and zero-IO dist import audit.",
+      "required_tags": ["QA-SDK-CORE-STANDALONE", "QA-SDK-CBOR-STRICT", "QA-SDK-CRYPTO-HOOK", "QA-SDK-ZERO-IO"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "02",
+      "role": "codec-frame-diff",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Exercise MemoryBaselineRing eviction and 8/22-char prefix matching, tryFrameUnchanged bypasses, keyedMaps vs unkeyed lists, RFC 6901 +/path and -/path diffs, priorityRanks vs callback priority, slice(), framePlan(), and re-anchor thresholds.",
+      "required_tags": ["QA-SDK-RING-PREFIX", "QA-SDK-UNCHANGED", "QA-SDK-DIFF-RFC6901", "QA-SDK-FRAMER-CAPS"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "03",
+      "role": "viewsig-occ-core",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Stress parseToken() bare delta vs full snapshot, percent-escaping round-trips, formatViewSig() tag omission, f<Fields> inversion vs d<Fields4> fallback, assertVisible() (afterKey, cutKey] bounds, and ViewSigError codes.",
+      "required_tags": ["QA-SDK-VIEWSIG-PARSE", "QA-SDK-VIEWSIG-ESCAPE", "QA-SDK-VIEWSIG-WINDOW", "QA-SDK-FIELDS4"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "04",
+      "role": "merkle-core",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Exercise @dyffr/merkle Radix-16 trie determinism, --have slice attestation mismatch detection, --repair <prefix> subtree slicing, and unknown d<Fields4> fallback to Snapshot.",
+      "required_tags": ["QA-SDK-MERKLE-TRIE", "QA-SDK-MERKLE-HAVE", "QA-SDK-MERKLE-REPAIR"],
+      "turn_budget": 18
+    }
+  ]
+}
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/sdk_host_adapter.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "sdk_host_adapter",
+  "type": "sdk",
+  "world_preset": "sdk_pack",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "schema-policy-abuser",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle", "store", "wal", "gate", "sdk"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent"],
+      "focus": "Abuse dyffr.bind() with forbidden /items/0 paths, keyedMaps, wildcards, writableVolatile, StandardSchema/JSON Schema inputs, and SchemaHash drift across v1 upgrades.",
+      "required_tags": ["QA-SDK-SCHEMA-ARRAY", "QA-SDK-WILDCARD-VOL", "QA-SDK-SCHEMA-DRIFT"],
+      "turn_budget": 18
+    },
+    {
+      "slot": "02",
+      "role": "host-fetch-hooks",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle", "store", "wal", "gate", "sdk"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Drive dyffr.app() with hostile fetch (ifNoneMatchCas NotModified across field/budget shifts, upstreamTruncated), authz rotating token stability vs scope changes, custom fetchBaseline creating zero .bin files, assertVisibility, and resolveScopeMeta.",
+      "required_tags": ["QA-SDK-NOTMOD-SLICE", "QA-SDK-AUTHZ-SCOPE", "QA-SDK-FETCH-BASELINE", "QA-SDK-HOST-HOOKS"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "03",
+      "role": "host-mutate-reconcile",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle", "store", "wal", "gate", "sdk"],
+      "starting_tokens": [],
+      "allowed_axes": ["intent", "gate"],
+      "focus": "Test throwing run(), cas_conflict/rejected/ambiguous outcomes, partial reconcile(opId), requireOpId false vs true, --allow-racy-cas fallback, and custom TransportCapabilities static rejection.",
+      "required_tags": ["QA-SDK-RUN-FAULTS", "QA-SDK-RECONCILE-HOOK", "QA-SDK-CAP-GATING"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "04",
+      "role": "wal-gate-standalone",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "store", "wal", "gate"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent", "gate"],
+      "focus": "Drive @dyffr/store, @dyffr/wal, and @dyffr/gate directly: DYFR/DYFI verify-on-read, O_EXCL concurrency, LeaseTTL EXPIRED_AMBIGUOUS, CEL fuel/regex bounds, and MaxConcurrentWaiters caps.",
+      "required_tags": ["QA-SDK-WAL-STATES", "QA-SDK-GATE-LIMITS", "QA-SDK-STORE-RACE"],
+      "turn_budget": 20
+    }
+  ]
+}
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/sdk_transports_pkg.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "sdk_transports_pkg",
+  "type": "sdk",
+  "world_preset": "sdk_pack",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": false,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "cli-transport-embedder",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle", "store", "wal", "gate", "sdk", "cli"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Invoke serveCli(app) with full and capability-gated TransportApps, verify static axis rejection and exit lattice mapping, and audit @dyffr/cli dist/*.js for zero imports from codec/viewsig/store/wal/gate/sdk.",
+      "required_tags": ["QA-SDK-CLI-SERVE", "QA-SDK-CLI-ZERO-DEPS"],
+      "turn_budget": 18
+    },
+    {
+      "slot": "02",
+      "role": "mcp-server-proxy",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle", "store", "wal", "gate", "sdk", "mcp"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent", "gate"],
+      "focus": "Test serveMcp(app) stdio/HTTP (_sync schema injection, _meta.outcome, progress notifications), drive @dyffr/mcp client-proxy auto-have self-heal across simulated transcript resets, and audit @dyffr/mcp dist/*.js for zero polyfill/core imports.",
+      "required_tags": ["QA-SDK-MCP-SERVE", "QA-SDK-MCP-PROXY", "QA-SDK-MCP-ZERO-DEPS"],
+      "turn_budget": 20
+    },
+    {
+      "slot": "03",
+      "role": "distributed-store-adapters",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "store", "store-redis", "store-s3"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "intent"],
+      "focus": "Exercise @dyffr/store-redis and @dyffr/store-s3 adapters against mock/unreachable endpoints, key namespacing by ProtocolVer/Scope/State, and verify-on-read/error propagation.",
+      "required_tags": ["QA-SDK-REDIS-ADAPTER", "QA-SDK-S3-ADAPTER"],
+      "turn_budget": 15
+    },
+    {
+      "slot": "04",
+      "role": "tsc-isolated-decl-audit",
+      "target_type": "sdk",
+      "install_packages": ["contracts", "viewsig", "codec", "merkle", "store", "wal", "gate", "sdk", "cli", "mcp", "store-redis", "store-s3"],
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Write consumer TypeScript touching all 12 @dyffr/* public entrypoints and pass tsc --noEmit --strict across shipped dist/*.d.ts.",
+      "required_tags": ["QA-SDK-TSC-STRICT"],
+      "turn_budget": 15
+    }
+  ]
+}
```

```diff
--- /dev/null
+++ b/qa/qa-map/pending/chaos_redteam.json
@@ -0,0 +1,56 @@
+{
+  "protocol_version": 1,
+  "plan_id": "chaos_redteam",
+  "type": "e2e",
+  "world_preset": "cold_20",
+  "canary_secret": "tok_CANARY_99182",
+  "http_mcp": true,
+  "cards": [
+    {
+      "slot": "01",
+      "role": "chaos-sync-fuzzer",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view"],
+      "focus": "Unscripted explorer: invent adversarial --since, --after, --fields, --budget, --have, and --repair combinations to break delta reconstruction, token bounds, or view orthogonality.",
+      "required_tags": ["QA-REDTEAM-RUN"],
+      "turn_budget": 25
+    },
+    {
+      "slot": "02",
+      "role": "chaos-race-breaker",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Unscripted explorer: race --if-state and --op-id across CLI, mcp stdio, and both HTTP MCP endpoints to provoke CAS linearizability leaks or cross-scope token poisoning.",
+      "required_tags": ["QA-REDTEAM-RUN"],
+      "turn_budget": 25
+    },
+    {
+      "slot": "03",
+      "role": "chaos-channel-mixer",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent", "gate"],
+      "focus": "Unscripted explorer: mix --pty, --format, --fault drop_after_commit, --until, --progress-fd 3, and TRACEPARENT to trigger channel contamination or secret leakage.",
+      "required_tags": ["QA-REDTEAM-RUN"],
+      "turn_budget": 25
+    },
+    {
+      "slot": "04",
+      "role": "chaos-boundary-prober",
+      "target_type": "e2e",
+      "binary": "shop",
+      "starting_tokens": [],
+      "allowed_axes": ["baseline", "view", "intent"],
+      "focus": "Unscripted explorer: fuzz malformed tokens, escaped special characters, boundary limits, and zero-mutation guards; mark report.json status=fail immediately on any broken invariant.",
+      "required_tags": ["QA-REDTEAM-RUN"],
+      "turn_budget": 25
+    }
+  ]
+}
```

*(Note on `store-redis` / `store-s3` E2E: held out of binary E2E plans until `examples/shop/src/` confirms CLI/env selection for `Store`.)*
