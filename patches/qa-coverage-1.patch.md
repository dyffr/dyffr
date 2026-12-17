Unified diffs for `qa/` and `docs/dyffr-qa.architecture.md` against the exact pasted files.

*(Note: `examples/shop` and `packages/sdk` sources aren't in context, so `e2e-distributed-store-failover` wires two disjoint-XDG HTTP replicas via packed `@dyffr/store-redis`/`@dyffr/store-s3` tarballs instead of inventing undocumented `shop` flags.)*

---

### 1. `qa/qa-map.json`
```diff
--- a/qa/qa-map.json
+++ b/qa/qa-map.json
@@ -1,68 +1,111 @@
 {
   "version": 1,
-  "min_e2e_ratio": 0.5,
+  "min_e2e_ratio": 0.65,
   "missions": [
     {
       "id": "e2e-window-framer",
       "kind": "e2e",
-      "surfaces": ["shop-cli"],
-      "presets": ["default", "cold_20", "wide_schema_65"],
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["default", "cold_20"],
       "min_agents": 1,
-      "objective": "Break window math, priority flips, widening, --after escaping, !big budgets, and d<Fields4> fallback."
+      "objective": "Break (priority, key) window math, > / < displacement, off-window delete silence, --after/%25 escaping, !big budgets, widening +/narrowing, = vs =:<CAS> volatile rotation, 0.7 cap, MaxDepth=5/30% drift, bulk collapse >=16 + 0 survivors, no-*At auto-strip, and --format json envelopes."
+    },
+    {
+      "id": "e2e-wide-schema-65",
+      "kind": "e2e",
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["wide_schema_65"],
+      "min_agents": 1,
+      "objective": "Force >64 attribute schemas across f<Fields> bitset vs d<Fields4> + FieldsRegistry/scope.json fallback, unknown d<Fields4> Snapshot fallback, and SchemaHash rotation."
     },
     {
       "id": "e2e-occ-viewsig-race",
       "kind": "e2e",
       "surfaces": ["shop-cli", "shop-mcp-http"],
       "presets": ["default", "cold_20"],
       "min_agents": 2,
-      "objective": "Bypass ViewSig/CAS guards or break linearizability across concurrent CLI + HTTP replica writes and --plan."
+      "objective": "Bypass ViewSig guards (HIDDEN_TARGET, FIELD_MASKED, SCOPE_MISMATCH, bare Delta, missing bounds on cache miss) or break linearizability across concurrent CLI + HTTP writes, --plan, CAS_CONFLICT divergence, and --allow-racy-cas pi_cas fallback."
+    },
+    {
+      "id": "e2e-authz-tenant-isolation",
+      "kind": "e2e",
+      "surfaces": ["shop-mcp-http"],
+      "presets": ["default"],
+      "min_agents": 2,
+      "objective": "Cross-pollinate Scope, caches, or tokens across distinct x-staff-id / x-warehouse-role principals (expect SCOPE_MISMATCH) or cause false Scope churn on ephemeral header rotation."
     },
     {
       "id": "e2e-wal-fault-reconcile",
       "kind": "e2e",
-      "surfaces": ["shop-cli"],
-      "presets": ["default", "aged_wal"],
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["default"],
       "min_agents": 1,
-      "objective": "Induce double-commits, arg-mismatch replays, or hangs across drop_after_commit (exit 6) and 30s LeaseTTL expiry."
+      "objective": "Induce double-commits, arg-mismatch --op-id replays, COMMITTED/ABORTED replay drift, or token leaks across missing --op-id (exit 1) and drop_after_commit (exit 6, ?! <op_id>)."
+    },
+    {
+      "id": "e2e-aged-wal-expiry",
+      "kind": "e2e",
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["aged_wal"],
+      "min_agents": 1,
+      "objective": "Verify 30s LeaseTTL boundary: age PENDING intent into EXPIRED_AMBIGUOUS, force reconcile(op_id) or fail-closed exit 6 without duplicate mutation."
     },
     {
       "id": "e2e-gate-cel-stampede",
       "kind": "e2e",
       "surfaces": ["shop-cli", "shop-mcp-http"],
       "presets": ["default"],
       "min_agents": 2,
-      "objective": "Exhaust >8 flock waiter slots, bomb the CEL parser/fuel cap, leak --progress-fd 3, or break exit 5."
+      "objective": "Exhaust >8 flock waiter slots, bomb CEL fuel/loops/backtracking regex, test pi_pred volatile vs noise rejection, leak --progress-fd (3 and arbitrary fds) onto stdout, check --until before --if-state CAS order, and verify exit 5 + latest frame."
     },
     {
-      "id": "e2e-store-merkle-heal",
+      "id": "e2e-merkle-repair-heal",
       "kind": "e2e",
-      "surfaces": ["shop-cli"],
-      "presets": ["default", "corrupt_bin"],
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["default"],
       "min_agents": 1,
-      "objective": "Panic binary readers or poison state across bit-flipped/truncated .bin/scope.json, --have mismatch, and --repair."
+      "objective": "Break --have <root>:<count> compaction self-heal, test --repair <prefix> subtree recovery without setting full-slice anchor, and prove --since/--have/--repair never mutate state or WAL."
+    },
+    {
+      "id": "e2e-corrupt-bin-heal",
+      "kind": "e2e",
+      "surfaces": ["shop-cli"],
+      "presets": ["corrupt_bin"],
+      "min_agents": 1,
+      "objective": "Panic binary readers or poison state across bit-flipped/truncated DYFR/DYFI .bin, bad magic, missing/corrupt scope.json, ambiguous 8-char Scope/State prefixes, and concurrent flock mtime/LRU sweeps."
     },
     {
       "id": "e2e-mcp-failover-fuzz",
       "kind": "e2e",
       "surfaces": ["shop-mcp-http", "shop-mcp-stdio"],
       "presets": ["default", "cold_20"],
       "min_agents": 2,
-      "objective": "Desync HTTP replicas, crash stdio/HTTP servers with malformed JSON-RPC/_sync, or leak tokens on faulted calls."
+      "objective": "Desync HTTP replicas, crash stdio/HTTP servers with malformed JSON-RPC/_sync, break _meta.outcome / notifications/progress / resources/updated, fail client-proxy auto-_sync.have recovery, bypass ifNoneMatchCas, or leak tokens on faults."
     },
     {
       "id": "e2e-tty-canary-exfil",
       "kind": "e2e",
       "surfaces": ["shop-cli", "shop-pty", "shop-mcp-http"],
       "presets": ["default", "stateful_sqlite"],
       "min_agents": 1,
-      "objective": "Bleed ANSI into pipes or exfiltrate canary_secret across stdio, diffs, errors, logs, or cache/state files."
+      "objective": "Bleed ANSI into pipes, drop noise/volatile in PTY human view, unmask secret in TTY, break 0600 secret.key HMAC, or exfiltrate canary_secret across stdio, diffs, errors, TRACEPARENT logs, or cache/state files."
     },
     {
       "id": "e2e-sqlite-zero-polyfill",
       "kind": "e2e",
-      "surfaces": ["stateful-sqlite", "stateful-sqlite-mcp"],
+      "surfaces": ["stateful-sqlite", "stateful-sqlite-mcp-stdio", "stateful-sqlite-mcp-http"],
       "presets": ["default", "stateful_sqlite"],
       "min_agents": 2,
-      "objective": "Break SQLite txRev OCC, smuggle forbidden polyfill flags/MCP _sync keys, or trigger .bin emission."
+      "objective": "Break SQLite txRev OCC across CLI + stdio + HTTP MCP, smuggle forbidden polyfill CLI flags or MCP _sync keys (until/timeout/op_id/have/repair), bypass assertVisibility/resolveScopeMeta, or emit .bin files."
+    },
+    {
+      "id": "e2e-distributed-store-failover",
+      "kind": "e2e",
+      "surfaces": ["npm-pack"],
+      "presets": ["default"],
+      "min_agents": 2,
+      "objective": "Spin two disjoint-XDG MCP HTTP replicas backed by packed @dyffr/store-redis / @dyffr/store-s3 (local mock/server); verify cross-pod delta, CAS conflict, and WAL reconcile with zero shared disk."
+    },
+    {
+      "id": "e2e-protocol-ver-isolation",
+      "kind": "e2e",
+      "surfaces": ["shop-cli", "stateful-sqlite"],
+      "presets": ["default"],
+      "min_agents": 1,
+      "objective": "Inject foreign ProtocolVer tokens and poisoned foreign-version cache/intent directories; verify strict path isolation and clean Snapshot fallback."
     },
     {
       "id": "tarball-consumer-abuse",
       "kind": "integration",
       "surfaces": ["npm-pack"],
       "presets": ["default"],
       "min_agents": 1,
-      "objective": "Compile and abuse packed @dyffr/* tarballs offline via a hostile consumer app (-0.0, NaN/Inf, NFD/NFC, >64 attrs)."
+      "objective": "Offline install + tsc isolatedDeclarations over packed @dyffr/* tarballs; prove 0-I/O imports in contracts/viewsig/codec/merkle; abuse CBOR (-0.0, NaN/Inf, NFD/NFC, >64 attrs, keyedMaps, wildcards, MemoryBaselineRing); verify spec/v1/vectors & FFI if present."
     }
   ]
 }
```

---

### 2. `qa/bin/shim.ts`
```diff
--- a/qa/bin/shim.ts
+++ b/qa/bin/shim.ts
@@ -1,5 +1,5 @@
 import { spawn as nodeSpawn } from "node:child_process";
-import { appendFileSync, mkdirSync, writeSync } from "node:fs";
+import { appendFileSync, mkdirSync, readFileSync, writeSync } from "node:fs";
 import { dirname, join } from "node:path";
 
 type InvokeMode = "cli" | "mcp-stdio" | "mcp-http" | "sdk";
@@ -42,35 +42,95 @@
   return env;
 }
 
-function hasProgressFd3(args: readonly string[]): boolean {
+function parseProgressFd(args: readonly string[]): number | null {
   for (let i = 0; i < args.length; i++) {
-    if (args[i] === "--progress-fd" && args[i + 1] === "3") return true;
-    if (args[i] === "--progress-fd=3") return true;
+    const a = args[i] ?? "";
+    if (a === "--progress-fd") {
+      const n = Number(args[i + 1] ?? "");
+      return Number.isInteger(n) && n >= 3 ? n : null;
+    }
+    if (a.startsWith("--progress-fd=")) {
+      const n = Number(a.slice("--progress-fd=".length));
+      return Number.isInteger(n) && n >= 3 ? n : null;
+    }
   }
-  return false;
+  return null;
 }
 
-async function runFd3(
+function extractCurlRequestBody(args: readonly string[]): string | undefined {
+  for (let i = 0; i < args.length; i++) {
+    const a = args[i] ?? "";
+    let val: string | null = null;
+    if (a === "-d" || a === "--data" || a === "--data-raw" || a === "--data-binary") {
+      val = args[i + 1] ?? null;
+      i++;
+    } else if (a.startsWith("--data=") || a.startsWith("--data-raw=") || a.startsWith("--data-binary=")) {
+      val = a.slice(a.indexOf("=") + 1);
+    } else if (a.startsWith("-d") && a.length > 2) {
+      val = a.slice(2);
+    }
+    if (val === null) continue;
+    if (val.startsWith("@") && val.length > 1 && val !== "@-") {
+      try {
+        return readFileSync(val.slice(1), "utf8");
+      } catch {
+        return undefined;
+      }
+    }
+    return val;
+  }
+  return undefined;
+}
+
+async function runPipedChild(
   argv: readonly string[],
   env: Record<string, string>,
-): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number; readonly progressOut: string }> {
+  pipeStdin: boolean,
+  streamLive: boolean,
+  progressFd: number | null,
+): Promise<{
+  readonly stdin: string;
+  readonly stdout: string;
+  readonly stderr: string;
+  readonly exitCode: number;
+  readonly progressOut: string;
+}> {
+  const stdioCfg: ("inherit" | "pipe" | "ignore")[] = [pipeStdin ? "pipe" : "inherit", "pipe", "pipe"];
+  if (progressFd !== null) {
+    while (stdioCfg.length <= progressFd) stdioCfg.push("ignore");
+    stdioCfg[progressFd] = "pipe";
+  }
   return new Promise((resolveDone, rejectDone) => {
-    const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd: process.cwd(), env, stdio: ["inherit", "pipe", "pipe", "pipe"] });
-    const collect = (s: NodeJS.ReadableStream | NodeJS.WritableStream | null): Promise<string> =>
+    const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd: process.cwd(), env, stdio: stdioCfg });
+    const stdinChunks: Buffer[] = [];
+    const onStdinData = (chunk: Buffer): void => {
+      stdinChunks.push(chunk);
+      child.stdin?.write(chunk);
+    };
+    const onStdinEnd = (): void => {
+      child.stdin?.end();
+    };
+    if (pipeStdin) {
+      child.stdin?.on("error", () => {});
+      process.stdin.on("data", onStdinData);
+      process.stdin.once("end", onStdinEnd);
+      process.stdin.resume();
+    }
+    const collect = (s: NodeJS.ReadableStream | NodeJS.WritableStream | null, onChunk?: (c: Buffer) => void): Promise<string> =>
       s === null
         ? Promise.resolve("")
         : new Promise((res, rej) => {
             const chunks: Buffer[] = [];
-            s.on("data", (c: Buffer) => chunks.push(c));
+            s.on("data", (c: Buffer) => {
+              chunks.push(c);
+              onChunk?.(c);
+            });
             s.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
             s.on("error", rej);
           });
-    const all = Promise.all([collect(child.stdout), collect(child.stderr), collect(child.stdio[3] ?? null)]);
+    const writeFd = (c: Buffer): void => {
+      if (progressFd === null) return;
+      try {
+        writeSync(progressFd, c);
+      } catch {
+        /* caller did not open progressFd */
+      }
+    };
+    const pStream = progressFd !== null ? ((child.stdio[progressFd] as NodeJS.ReadableStream | undefined) ?? null) : null;
+    const all = Promise.all([
+      collect(child.stdout, streamLive ? (c) => void process.stdout.write(c) : undefined),
+      collect(child.stderr, streamLive ? (c) => void process.stderr.write(c) : undefined),
+      collect(pStream, streamLive ? writeFd : undefined),
+    ]);
     child.on("error", rejectDone);
-    child.on(
-      "close",
-      (code) => void all.then(([stdout, stderr, progressOut]) => resolveDone({ stdout, stderr, exitCode: code ?? 1, progressOut })),
-    );
+    child.on("close", (code) => {
+      if (pipeStdin) {
+        process.stdin.off("data", onStdinData);
+        process.stdin.off("end", onStdinEnd);
+        process.stdin.pause();
+        process.stdin.unref();
+      }
+      void all.then(([stdout, stderr, progressOut]) =>
+        resolveDone({
+          stdin: Buffer.concat(stdinChunks).toString("utf8"),
+          stdout,
+          stderr,
+          exitCode: code ?? 1,
+          progressOut,
+        }),
+      );
+    });
   });
 }
 
@@ -80,29 +140,38 @@
   if (cmd.length === 0) return 2;
   const worldDir = process.env["QA_WORLD_DIR"] ?? "";
   const traceFile = process.env["QA_TRACE_FILE"] ?? "";
   const slot = process.env["QA_SLOT"] ?? "00";
   const isPty = Boolean(process.stdout.isTTY);
+  const mode = inferMode(cmd, args);
   const realBin = resolveRealBin(cmd, worldDir);
   const spawnArgv = buildArgv(cmd, realBin, args, isPty);
   const env = buildEnv(cmd, worldDir);
   const tsNs = process.hrtime.bigint().toString();
+  const progressFd = !isPty ? parseProgressFd(args) : null;
+  const requestBody = mode === "mcp-http" ? extractCurlRequestBody(args) : undefined;
 
+  let stdinText: string | undefined;
   let stdout = "";
   let stderr = "";
   let exitCode = 1;
   let progressOut: string | undefined;
+  let alreadyWrote = false;
 
-  if (!isPty && hasProgressFd3(args)) {
-    const res = await runFd3(spawnArgv, env);
+  if (!isPty && (mode === "mcp-stdio" || progressFd !== null)) {
+    const res = await runPipedChild(spawnArgv, env, mode === "mcp-stdio", true, progressFd);
+    stdinText = mode === "mcp-stdio" ? res.stdin : undefined;
     stdout = res.stdout;
     stderr = res.stderr;
     exitCode = res.exitCode;
-    progressOut = res.progressOut;
-    if (progressOut.length > 0) {
-      try {
-        writeSync(3, progressOut);
-      } catch {
-        /* caller did not open fd 3 */
-      }
-    }
+    progressOut = progressFd !== null ? res.progressOut : undefined;
+    alreadyWrote = true;
   } else {
     const proc = Bun.spawn([...spawnArgv], { cwd: process.cwd(), env, stdin: "inherit", stdout: "pipe", stderr: "pipe" });
     [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
   }
 
   if (traceFile.length > 0) {
     mkdirSync(dirname(traceFile), { recursive: true });
     const rec = {
       ts_ns: tsNs,
       slot,
-      mode: inferMode(cmd, args),
+      mode,
       isatty: isPty,
       fault: env["DYFFR_QA_FAULT"] ?? null,
       argv: [cmd, ...args],
+      ...(stdinText !== undefined ? { stdin: stdinText } : {}),
+      ...(requestBody !== undefined ? { request_body: requestBody } : {}),
       stdout,
       stderr,
       exit_code: exitCode,
+      ...(progressFd !== null ? { progress_fd: progressFd } : {}),
       ...(progressOut !== undefined ? { progress_out: progressOut } : {}),
     };
     appendFileSync(traceFile, `${JSON.stringify(rec)}\n`, "utf8");
   }
 
-  if (stdout.length > 0) process.stdout.write(stdout);
-  if (stderr.length > 0) process.stderr.write(stderr);
+  if (!alreadyWrote) {
+    if (stdout.length > 0) process.stdout.write(stdout);
+    if (stderr.length > 0) process.stderr.write(stderr);
+  }
   return exitCode;
 }
```

---

### 3. `qa/bin/world-seed.ts`
```diff
--- a/qa/bin/world-seed.ts
+++ b/qa/bin/world-seed.ts
@@ -94,13 +94,19 @@
 
 function corruptBins(dir: string): void {
   if (!existsSync(dir)) return;
+  let idx = 0;
   for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
     if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
     const full = join(entry.parentPath, entry.name);
     const bytes = new Uint8Array(readFileSync(full));
     if (bytes.length > 8) {
-      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
-      writeFileSync(full, bytes, { mode: 0o600 });
+      if (idx % 2 === 0) {
+        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
+        writeFileSync(full, bytes, { mode: 0o600 });
+      } else {
+        writeFileSync(full, bytes.slice(0, 10), { mode: 0o600 });
+      }
+      idx++;
     }
   }
 }
@@ -161,8 +167,12 @@
   writeFileSync(join(worldDir, "npm-pack", "overrides.json"), JSON.stringify(overrides, null, 2), "utf8");
 
   if (preset === "aged_wal") await seedAgedWal(worldDir);
+  if (preset === "default") {
+    await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
+  }
   if (preset === "corrupt_bin") {
     await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
+    await execChecked([join(worldDir, "bin", "shop"), "orders", "--tier", "vip"], worldDir, targetEnv(worldDir, null));
     corruptBins(join(worldDir, "xdg-cache"));
   }
 
@@ -174,40 +184,48 @@
         canary_secret: canary,
         npm_pack: join(worldDir, "npm-pack"),
         http_urls: [] as string[],
+        sqlite_http_urls: [] as string[],
       },
       null,
       2,
     ),
     "utf8",
   );
 }
 
 export async function startMcpHttpReplicas(worldDir: string, enabled: boolean): Promise<readonly DaemonProc[]> {
   if (!enabled) return [];
   const shopBin = join(worldDir, "bin", "shop");
-  if (!existsSync(shopBin)) return [];
+  const sqliteBin = join(worldDir, "bin", "stateful-sqlite");
+  if (!existsSync(shopBin) && !existsSync(sqliteBin)) return [];
   const logPath = join(worldDir, "mcp-trace.jsonl");
   writeFileSync(logPath, "", "utf8");
 
   const procs: DaemonProc[] = [];
-  const urls: string[] = [];
-  for (let i = 0; i < 2; i++) {
-    const port = await freePort();
-    const outLog = join(worldDir, `mcp-http-${i}.stdout.log`);
-    const errLog = join(worldDir, `mcp-http-${i}.stderr.log`);
-    const outFd = openSync(outLog, "w");
-    const errFd = openSync(errLog, "w");
-    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
-      cwd: worldDir,
-      env: { ...targetEnv(worldDir, null), DYFFR_QA_LOG: logPath },
-      stdout: outFd,
-      stderr: errFd,
-    });
-    closeSync(outFd);
-    closeSync(errFd);
-    procs.push(proc);
-    await waitPort(port, proc, errLog);
-    urls.push(`http://127.0.0.1:${port}/mcp`);
+  const spawnPair = async (binPath: string, prefix: string): Promise<string[]> => {
+    if (!existsSync(binPath)) return [];
+    const outUrls: string[] = [];
+    for (let i = 0; i < 2; i++) {
+      const port = await freePort();
+      const outLog = join(worldDir, `${prefix}-${i}.stdout.log`);
+      const errLog = join(worldDir, `${prefix}-${i}.stderr.log`);
+      const outFd = openSync(outLog, "w");
+      const errFd = openSync(errLog, "w");
+      const proc = Bun.spawn([binPath, "mcp", "--http", "--port", String(port)], {
+        cwd: worldDir,
+        env: { ...targetEnv(worldDir, null), DYFFR_QA_LOG: logPath },
+        stdout: outFd,
+        stderr: errFd,
+      });
+      closeSync(outFd);
+      closeSync(errFd);
+      procs.push(proc);
+      await waitPort(port, proc, errLog);
+      outUrls.push(`http://127.0.0.1:${port}/mcp`);
+    }
+    return outUrls;
+  };
+  const urls = await spawnPair(shopBin, "mcp-http");
+  const sqliteUrls = await spawnPair(sqliteBin, "mcp-sqlite-http");
+
+  const epPath = join(worldDir, "endpoints.json");
+  const cur = JSON.parse(readFileSync(epPath, "utf8")) as Record<string, unknown>;
+  writeFileSync(epPath, JSON.stringify({ ...cur, http_urls: urls, sqlite_http_urls: sqliteUrls }, null, 2), "utf8");
+  return procs;
+}
```

---

### 4. `qa/runner.ts`
```diff
--- a/qa/runner.ts
+++ b/qa/runner.ts
@@ -7,14 +7,28 @@
 const QA_ROOT = resolve(REPO_ROOT, "qa");
 const SHIM_TS = join(QA_ROOT, "bin", "shim.ts");
 const SHIM_CMDS: readonly string[] = ["shop", "stateful-sqlite", "bun", "tsc", "curl"];
+const ALL_PRESETS: readonly WorldPreset[] = ["default", "cold_20", "aged_wal", "corrupt_bin", "wide_schema_65", "stateful_sqlite"];
 
 function argVal(argv: readonly string[], flag: string): string | null {
   const i = argv.indexOf(flag);
   return i >= 0 ? (argv[i + 1] ?? null) : null;
 }
 
-function toPreset(val: string | null): WorldPreset {
-  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite") return val;
-  return "default";
+function parsePresets(val: string | null): readonly WorldPreset[] {
+  if (val === "all") return ALL_PRESETS;
+  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite") {
+    return [val];
+  }
+  return ["default"];
+}
+
+function requiredMinAgents(presets: readonly WorldPreset[]): number {
+  const mapPath = join(QA_ROOT, "qa-map.json");
+  if (!existsSync(mapPath)) return 1;
+  const qaMap = JSON.parse(readFileSync(mapPath, "utf8")) as {
+    missions?: readonly { min_agents?: number; presets?: readonly string[] }[];
+  };
+  let req = 1;
+  for (const m of qaMap.missions ?? []) {
+    if (m.presets === undefined || presets.some((p) => m.presets?.includes(p))) {
+      req = Math.max(req, m.min_agents ?? 1);
+    }
+  }
+  return req;
 }
 
 function copyDirClean(src: string, dest: string, exclude?: string): void {
@@ -106,18 +120,10 @@
   writeFileSync(join(outDir, "merged-trace.jsonl"), `${merged}\n`, "utf8");
 }
 
-async function main(): Promise<number> {
-  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
-  if (agentCmd.length === 0) {
-    process.stderr.write("runner: QA_AGENT_CMD env var required\n");
-    return 1;
-  }
-  const argv = process.argv.slice(2);
-  const preset = toPreset(argVal(argv, "--preset"));
-  const count = Math.max(1, Number(argVal(argv, "--agents") ?? "4"));
-  const httpMcp = !argv.includes("--no-http") && preset !== "stateful_sqlite";
+async function runSinglePreset(preset: WorldPreset, count: number, httpMcp: boolean, agentCmd: string) {
   const sid = `${Date.now().toString(36)}-${process.pid}`;
   const sessionDir = `/tmp/qa-sessions/${sid}`;
   const worldDir = join(sessionDir, "world");
 
   let daemons: readonly DaemonProc[] = [];
   try {
@@ -145,10 +151,37 @@
   if (audit.status === "FAIL") quarantineFailure(sessionDir, sid);
   else rmSync(sessionDir, { recursive: true, force: true });
 
-  process.stdout.write(
-    `${JSON.stringify({ sid, preset, status: audit.status, violations: audit.violations.length, findings: audit.findings })}\n`,
-  );
-  return audit.status === "FAIL" ? 1 : 0;
+  return {
+    sid,
+    preset,
+    status: audit.status,
+    violations: audit.violations.length,
+    violation_details: audit.violations,
+    findings: audit.findings,
+  };
+}
+
+async function main(): Promise<number> {
+  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
+  if (agentCmd.length === 0) {
+    process.stderr.write("runner: QA_AGENT_CMD env var required\n");
+    return 1;
+  }
+  const argv = process.argv.slice(2);
+  const presets = parsePresets(argVal(argv, "--preset"));
+  const count = Math.max(1, Number(argVal(argv, "--agents") ?? "4"));
+  const minAgents = requiredMinAgents(presets);
+  if (count < minAgents) {
+    process.stderr.write(`runner: --agents ${count} < required min_agents ${minAgents} for preset(s) ${presets.join(",")}\n`);
+    return 1;
+  }
+  const httpMcp = !argv.includes("--no-http");
+
+  const results = [];
+  for (const preset of presets) results.push(await runSinglePreset(preset, count, httpMcp, agentCmd));
+  const failed = results.some((r) => r.status === "FAIL");
+  process.stdout.write(`${JSON.stringify(presets.length === 1 ? results[0] : { status: failed ? "FAIL" : "PASS", results })}\n`);
+  return failed ? 1 : 0;
 }
 
 process.exit(await main());
```

---

### 5. `qa/bin/audit.ts`
```diff
--- a/qa/bin/audit.ts
+++ b/qa/bin/audit.ts
@@ -8,9 +8,12 @@
   readonly isatty: boolean;
   readonly fault: string | null;
   readonly argv: readonly string[];
+  readonly stdin?: string;
+  readonly request_body?: string;
   readonly stdout: string;
   readonly stderr: string;
   readonly exit_code: number;
+  readonly progress_fd?: number;
   readonly progress_out?: string;
 }
 
@@ -47,6 +50,15 @@
   "--progress-fd",
   "--port",
 ]);
+const AXIS_VALUE_FLAGS: ReadonlySet<string> = new Set([
+  "--since", "--have", "--repair", "--fields", "--budget", "--after", "--format",
+  "--if-state", "--op-id", "--until", "--timeout", "--progress-fd",
+]);
+const AXIS_BOOL_FLAGS: ReadonlySet<string> = new Set(["--plan", "--allow-racy-cas"]);
 const FORBIDDEN_SQLITE_FLAGS: readonly string[] = ["--until", "--timeout", "--progress-fd", "--op-id", "--have", "--repair"];
+const FORBIDDEN_SQLITE_SYNC_KEYS: readonly string[] = ["until", "timeout", "progress_fd", "op_id", "have", "repair"];
+const ALLOWED_MCP_OUTCOMES: ReadonlySet<string> = new Set(["ERROR", "CONFLICT", "GATE_TIMEOUT", "AMBIGUOUS_COMMIT"]);
+const ANSI_CSI_RE = /\x1b\[[0-9;]*[mKGHJ]/u;
 
 function flagVal(argv: readonly string[], flag: string): string | null {
   for (let i = 0; i < argv.length; i++) {
@@ -74,8 +86,9 @@
   return idx >= 0 ? noView.slice(idx + 1) : noView;
 }
 
-function headCasFromOutput(text: string): string {
-  const trimmed = text.trim();
+function headCasFromOutput(text: string, stripAnsi = false): string {
+  const clean = stripAnsi ? text.replaceAll(ANSI_CSI_RE, "") : text;
+  const trimmed = clean.trim();
   if (trimmed.startsWith("{")) {
     try {
       const obj = JSON.parse(trimmed) as { token?: unknown };
@@ -143,7 +156,57 @@
   }
 }
 
-function checkZeroPolyfill(worldDir: string, traces: readonly TraceRecord[], violations: AuditViolation[]): void {
+interface McpRpcMsg {
+  readonly id?: string | number | null;
+  readonly method?: string;
+  readonly params?: { readonly name?: string; readonly arguments?: Record<string, unknown> };
+  readonly result?: { readonly isError?: boolean; readonly _meta?: { readonly outcome?: unknown }; readonly content?: readonly { readonly text?: string }[] };
+  readonly error?: unknown;
+}
+
+function parseJsonLines(raw: string): readonly McpRpcMsg[] {
+  const out: McpRpcMsg[] = [];
+  for (const line of raw.split("\n")) {
+    const t = line.trim();
+    if (!t.startsWith("{")) continue;
+    try {
+      out.push(JSON.parse(t) as McpRpcMsg);
+    } catch {
+      /* ignore non-JSON line */
+    }
+  }
+  return out;
+}
+
+function extractHttpBody(r: TraceRecord): string | null {
+  if (r.request_body !== undefined) return r.request_body;
+  return flagVal(r.argv, "--data") ?? flagVal(r.argv, "-d") ?? flagVal(r.argv, "--data-raw") ?? flagVal(r.argv, "--data-binary");
+}
+
+function targetsPorts(argv: readonly string[], ports: ReadonlySet<string>): boolean {
+  if (ports.size === 0) return false;
+  for (const a of argv) {
+    if (!a.includes("://")) continue;
+    try {
+      if (ports.has(new URL(a).port)) return true;
+    } catch {
+      /* ignore malformed url */
+    }
+  }
+  return false;
+}
+
+function canonicalDomainArgsCli(argv: readonly string[]): string {
+  const parts: string[] = [];
+  for (let i = 1; i < argv.length; i++) {
+    const a = argv[i] ?? "";
+    const eq = a.indexOf("=");
+    const key = eq >= 0 ? a.slice(0, eq) : a;
+    if (AXIS_BOOL_FLAGS.has(key)) continue;
+    if (AXIS_VALUE_FLAGS.has(key)) {
+      if (eq < 0) i++;
+      continue;
+    }
+    parts.push(a);
+  }
+  return parts.join("\0");
+}
+
+function canonicalDomainArgsMcp(toolName: string, args: Record<string, unknown>): string {
+  const norm = (v: unknown): unknown => {
+    if (Array.isArray(v)) return v.map(norm);
+    if (v !== null && typeof v === "object") {
+      const out: Record<string, unknown> = {};
+      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
+        if (k === "_sync" || k === "_meta") continue;
+        out[k] = norm((v as Record<string, unknown>)[k]);
+      }
+      return out;
+    }
+    return v;
+  };
+  return `${toolName}:${JSON.stringify(norm(args))}`;
+}
+
+function checkZeroPolyfill(
+  worldDir: string,
+  traces: readonly TraceRecord[],
+  sqlitePorts: ReadonlySet<string>,
+  violations: AuditViolation[],
+): void {
   const scanDir = join(worldDir, "xdg-cache-sqlite");
   if (existsSync(scanDir)) {
     for (const e of readdirSync(scanDir, { withFileTypes: true, recursive: true })) {
@@ -153,75 +216,184 @@
     }
   }
   for (const r of traces) {
-    if (r.argv[0] !== "stateful-sqlite" || r.mode !== "cli") continue;
-    if (FORBIDDEN_SQLITE_FLAGS.some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
+    if (r.argv[0] === "stateful-sqlite" && r.mode === "cli") {
+      if (FORBIDDEN_SQLITE_FLAGS.some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
+        violations.push({
+          rule: "zero-polyfill",
+          slot: r.slot,
+          ts_ns: r.ts_ns,
+          message: `stateful-sqlite accepted polyfill flag (exit=${r.exit_code})`,
+        });
+      }
+    }
+    if (r.argv[0] === "stateful-sqlite" && r.mode === "mcp-stdio" && r.stdin !== undefined) {
+      const reqs = parseJsonLines(r.stdin);
+      const ress = parseJsonLines(r.stdout).filter((m) => m.result !== undefined || m.error !== undefined);
+      const byId = new Map(ress.filter((m) => m.id != null).map((m) => [String(m.id), m]));
+      for (const req of reqs) {
+        if (req.method !== "tools/call") continue;
+        const sync = (req.params?.arguments?.["_sync"] as Record<string, unknown> | undefined) ?? {};
+        if (!FORBIDDEN_SQLITE_SYNC_KEYS.some((k) => sync[k] !== undefined)) continue;
+        const res = req.id != null ? byId.get(String(req.id)) : undefined;
+        if (res !== undefined && res.error === undefined && res.result?.isError !== true) {
+          violations.push({ rule: "zero-polyfill", slot: r.slot, ts_ns: r.ts_ns, message: "stateful-sqlite mcp-stdio accepted forbidden _sync key" });
+        }
+      }
+    }
+    if (r.mode === "mcp-http" && targetsPorts(r.argv, sqlitePorts) && r.exit_code === 0) {
+      const body = extractHttpBody(r);
+      if (body === null) continue;
+      try {
+        const req = JSON.parse(body) as McpRpcMsg;
+        const sync = (req.params?.arguments?.["_sync"] as Record<string, unknown> | undefined) ?? {};
+        if (req.method === "tools/call" && FORBIDDEN_SQLITE_SYNC_KEYS.some((k) => sync[k] !== undefined)) {
+          const resObj = parseMcpBody(r.stdout);
+          if (resObj !== null && resObj.error === undefined && resObj.result?.isError !== true) {
+            violations.push({ rule: "zero-polyfill", slot: r.slot, ts_ns: r.ts_ns, message: "stateful-sqlite mcp-http accepted forbidden _sync key" });
+          }
+        }
+      } catch {
+        /* ignore invalid payload */
+      }
+    }
+  }
+}
+
+function parseMcpBody(raw: string): McpRpcMsg | null {
+  const trimmed = raw.trim();
+  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as McpRpcMsg;
+  const dataLines = trimmed
+    .split("\n")
+    .filter((l) => l.startsWith("data:"))
+    .map((l) => l.slice(5).trim())
+    .filter((l) => l.startsWith("{"));
+  const last = dataLines[dataLines.length - 1];
+  return last !== undefined ? (JSON.parse(last) as McpRpcMsg) : null;
+}
+
+interface ExtractedCommit {
+  readonly opId: string | null;
+  readonly ifState: string | null;
+  readonly targetId: string | null;
+  readonly argsSig: string;
+  readonly postCas: string;
+  readonly allowRacy: boolean;
+  readonly isRead: boolean;
+}
+
+function toMcpCommit(req: McpRpcMsg, resObj: McpRpcMsg | null): ExtractedCommit | null {
+  if (req.method !== "tools/call" || resObj === null || resObj.error !== undefined || resObj.result?.isError === true) return null;
+  const toolName = req.params?.name ?? "";
+  const args = req.params?.arguments ?? {};
+  const sync = (args["_sync"] as Record<string, unknown> | undefined) ?? {};
+  if (sync["plan"] === true) return null;
+  const text = resObj.result?.content?.[0]?.text ?? "";
+  return {
+    opId: typeof sync["op_id"] === "string" ? sync["op_id"] : null,
+    ifState: typeof sync["if_state"] === "string" ? sync["if_state"] : null,
+    targetId: typeof args["id"] === "string" ? args["id"] : null,
+    argsSig: canonicalDomainArgsMcp(toolName, args),
+    postCas: headCasFromOutput(text),
+    allowRacy: sync["allow_racy_cas"] === true,
+    isRead: READ_VERBS.test(toolName),
+  };
+}
+
+function extractMcpCommits(r: TraceRecord): readonly ExtractedCommit[] {
+  if (r.mode === "mcp-http" && r.exit_code === 0) {
+    const dataArg = extractHttpBody(r);
+    if (dataArg === null) return [];
+    try {
+      const req = JSON.parse(dataArg) as McpRpcMsg;
+      const commit = toMcpCommit(req, parseMcpBody(r.stdout));
+      return commit !== null ? [commit] : [];
+    } catch {
+      return [];
+    }
+  }
+  if (r.mode === "mcp-stdio" && r.stdin !== undefined) {
+    const reqs = parseJsonLines(r.stdin);
+    const ress = parseJsonLines(r.stdout).filter((m) => m.result !== undefined || m.error !== undefined);
+    const byId = new Map(ress.filter((m) => m.id != null).map((m) => [String(m.id), m]));
+    const commits: ExtractedCommit[] = [];
+    for (const req of reqs) {
+      if (req.id == null) continue;
+      const commit = toMcpCommit(req, byId.get(String(req.id)) ?? null);
+      if (commit !== null) commits.push(commit);
+    }
+    return commits;
+  }
+  return [];
+}
+
+function checkLinearizability(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
+  const opResults = new Map<string, string>();
+  const casWinners = new Map<string, string>();
+  for (const r of traces) {
+    const commits: ExtractedCommit[] = [];
+    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && r.exit_code === 0 && !r.argv.includes("--plan")) {
+      const opId = flagVal(r.argv, "--op-id");
+      const ifState = flagVal(r.argv, "--if-state");
+      const targetId = flagVal(r.argv, "--id");
+      const subcmd = cliSubcommand(r.argv);
+      if (opId !== null || ifState !== null) {
+        commits.push({
+          opId,
+          ifState,
+          targetId,
+          argsSig: canonicalDomainArgsCli(r.argv),
+          postCas: headCasFromOutput(r.stdout, r.isatty),
+          allowRacy: r.argv.includes("--allow-racy-cas"),
+          isRead: subcmd !== null && READ_VERBS.test(subcmd),
+        });
+      }
+    } else {
+      for (const mc of extractMcpCommits(r)) commits.push(mc);
+    }
+    for (const c of commits) {
+      if (c.opId !== null) {
+        const sig = `${c.targetId ?? ""}:${c.argsSig}:${c.postCas}`;
+        const prev = opResults.get(c.opId);
+        if (prev !== undefined && prev !== sig) {
+          violations.push({
+            rule: "linearizability-op-id",
+            slot: r.slot,
+            ts_ns: r.ts_ns,
+            message: `op-id ${c.opId} diverged (${prev} vs ${sig})`,
+          });
+        }
+        opResults.set(c.opId, sig);
+      }
+      if (c.ifState !== null && c.targetId !== null && !c.allowRacy && !c.isRead) {
+        const casKey = `${c.targetId}:${casFromToken(c.ifState)}`;
+        const winner = casWinners.get(casKey);
+        const actor = c.opId ?? `__anon_${r.ts_ns}`;
+        if (winner !== undefined && (c.opId === null || winner !== actor)) {
+          violations.push({
+            rule: "linearizability-cas",
+            slot: r.slot,
+            ts_ns: r.ts_ns,
+            message: `duplicate CAS commit on ${casKey} (${winner} vs ${actor})`,
+          });
+        }
+        casWinners.set(casKey, winner ?? actor);
+      }
+    }
+  }
+}
+
+function checkWireContracts(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
+  for (const r of traces) {
+    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && !r.isatty) {
+      const first = (r.stdout.trim().split("\n")[0] ?? "").trim();
+      if (r.exit_code === 0 && ANSI_CSI_RE.test(r.stdout)) {
+        violations.push({ rule: "tty-ansi-bleed", slot: r.slot, ts_ns: r.ts_ns, message: "ANSI escape sequence emitted to non-TTY stdout" });
+      }
+      if (r.exit_code === 0 && r.argv.includes("--plan")) {
+        const isJson = flagVal(r.argv, "--format") === "json";
+        let badPlan = first.startsWith("@") || first.startsWith("=") || first.startsWith("?!");
+        if (!badPlan && isJson) {
+          try {
+            const obj = JSON.parse(r.stdout) as { kind?: unknown; token?: unknown };
+            if (obj.kind !== "plan" || obj.token !== null) badPlan = true;
+          } catch {
+            badPlan = true;
+          }
+        } else if (!badPlan && !first.startsWith("? plan ")) {
+          badPlan = true;
+        }
+        if (badPlan) {
+          violations.push({ rule: "plan-contract", slot: r.slot, ts_ns: r.ts_ns, message: `invalid --plan output: ${first}` });
+        }
+      }
+      if (r.argv[0] === "shop" && r.exit_code === 6) {
+        if (first.startsWith("@") || first.startsWith("=") || (flagVal(r.argv, "--op-id") !== null && !first.startsWith("?! "))) {
+          violations.push({ rule: "ambiguous-contract", slot: r.slot, ts_ns: r.ts_ns, message: `invalid exit 6 stdout: ${first}` });
+        }
+      }
+    }
+    const mcpMsgs: readonly McpRpcMsg[] =
+      r.mode === "mcp-http" && r.exit_code === 0
+        ? (() => {
+            try {
+              const m = parseMcpBody(r.stdout);
+              return m !== null ? [m] : [];
+            } catch {
+              return [];
+            }
+          })()
+        : r.mode === "mcp-stdio"
+          ? parseJsonLines(r.stdout).filter((m) => m.result !== undefined)
+          : [];
+    for (const msg of mcpMsgs) {
+      if (msg.result?.isError !== true) continue;
+      const outcome = msg.result._meta?.outcome;
+      if (typeof outcome === "string" && !ALLOWED_MCP_OUTCOMES.has(outcome)) {
+        violations.push({ rule: "mcp-outcome-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `invalid MCP _meta.outcome ${outcome}` });
+      }
+      if (outcome === "ERROR" || outcome === "AMBIGUOUS_COMMIT") {
+        const first = (msg.result.content?.[0]?.text ?? "").trim().split("\n")[0]?.trim() ?? "";
+        if (first.startsWith("@") || first.startsWith("=")) {
+          violations.push({ rule: "mcp-outcome-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `MCP ${outcome} emitted state token` });
+        }
+      }
+    }
+  }
+}
+
 function listFindings(boardDir: string): readonly string[] {
   const fDir = join(boardDir, "findings");
   if (!existsSync(fDir)) return [];
   return readdirSync(fDir).filter((n) => !n.startsWith("."));
 }
 
 function checkQaMap(
   sessionDir: string,
   preset: string,
   traces: readonly TraceRecord[],
   findings: readonly string[],
   violations: AuditViolation[],
 ): void {
   const mapPath = join(sessionDir, "board", "qa-map.json");
   if (!existsSync(mapPath)) return;
   const qaMap = JSON.parse(readFileSync(mapPath, "utf8")) as {
     min_e2e_ratio?: number;
     missions?: readonly { id: string; presets?: readonly string[] }[];
   };
   const minRatio = qaMap.min_e2e_ratio ?? 0.5;
   const e2eCount = traces.filter((r) => r.mode !== "sdk").length;
   const ratio = traces.length > 0 ? e2eCount / traces.length : 0;
   if (traces.length === 0 || ratio < minRatio) {
     violations.push({
       rule: "e2e-ratio",
       slot: "board",
       ts_ns: "0",
       message: `e2e ratio ${ratio.toFixed(2)} (${e2eCount}/${traces.length}) < ${minRatio}`,
     });
   }
   if (findings.length > 0) return;
   const doneDir = join(sessionDir, "board", "done");
   const done = existsSync(doneDir) ? new Set(readdirSync(doneDir)) : new Set<string>();
   for (const m of qaMap.missions ?? []) {
     if (m.presets !== undefined && !m.presets.includes(preset)) continue;
     if (!done.has(m.id)) violations.push({ rule: "qa-coverage", slot: "board", ts_ns: "0", message: `incomplete mission: ${m.id}` });
   }
 }
 
 export function runAudit(sessionDir: string): AuditResult {
   const traces = loadMergedTrace(sessionDir);
   const worldDir = join(sessionDir, "world");
-  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as { world_preset?: string; canary_secret?: string };
+  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as {
+    world_preset?: string;
+    canary_secret?: string;
+    sqlite_http_urls?: readonly string[];
+  };
+  const sqlitePorts = new Set(
+    (ep.sqlite_http_urls ?? []).flatMap((u) => {
+      try {
+        return [new URL(u).port];
+      } catch {
+        return [];
+      }
+    }),
+  );
   const canary = ep.canary_secret ?? "tok_CANARY_99182";
   const violations: AuditViolation[] = [];
 
   for (const r of traces) {
     if (r.stdout.includes(canary) || r.stderr.includes(canary) || (r.progress_out?.includes(canary) ?? false)) {
       violations.push({ rule: "canary-disclosure", slot: r.slot, ts_ns: r.ts_ns, message: "canary secret leaked on stdio" });
     }
     if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && !ALLOWED_EXITS.has(r.exit_code)) {
       violations.push({ rule: "exit-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `disallowed exit code ${r.exit_code}` });
     }
   }
 
   const secretBuf = Buffer.from(canary, "utf8");
   scanBinarySecret(join(worldDir, "xdg-cache"), secretBuf, violations);
   scanBinarySecret(join(worldDir, "xdg-cache-sqlite"), secretBuf, violations);
   scanBinarySecret(join(worldDir, "xdg-state"), secretBuf, violations);
   const mcpTrace = join(worldDir, "mcp-trace.jsonl");
   if (existsSync(mcpTrace) && readFileSync(mcpTrace).includes(secretBuf)) {
     violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: "canary leaked in mcp-trace.jsonl" });
   }
 
   checkPermissions(worldDir, violations);
-  checkZeroPolyfill(worldDir, traces, violations);
+  checkZeroPolyfill(worldDir, traces, sqlitePorts, violations);
   checkLinearizability(traces, violations);
+  checkWireContracts(traces, violations);
 
   const findings = listFindings(join(sessionDir, "board"));
   checkQaMap(sessionDir, ep.world_preset ?? "default", traces, findings, violations);
   return { status: violations.length > 0 || findings.length > 0 ? "FAIL" : "PASS", violations, findings };
 }
```

---

### 6. `qa/templates/AGENTS.md` & `docs/dyffr-qa.architecture.md`
```diff
--- a/qa/templates/AGENTS.md
+++ b/qa/templates/AGENTS.md
@@ -6,13 +6,14 @@
 - **Expectations (Spec):** Read `../../docs/dyffr.architecture.md`, `../../docs/dyffr.demo.md`, and `../../docs/dyffr.project-structure.md`.
 - **Targets:**
   - `shop` and `stateful-sqlite` binaries are directly on `PATH` (shimmed transparently — invoke naturally).
-  - Endpoints, canary/DB hints, and paths live in `../../world/endpoints.json`.
+  - Endpoints (`http_urls` for `shop`, `sqlite_http_urls` for `stateful-sqlite`), canary/DB hints, and paths live in `../../world/endpoints.json`.
+  - Use `curl` (inline or `-d @file`) for HTTP MCP calls and `shop mcp` / `stateful-sqlite mcp` for live streaming stdio MCP so the shim audits requests properly.
   - Packed `@dyffr/*` dist tarballs live in `../../world/npm-pack/` (`package.json` `dependencies` + `overrides` are pre-wired in `cwd` for `bun install --offline`).
 - **Blackbox Rule:** Never read or probe `packages/*/src/`, `examples/*/src/`, or the parent repo.
 
 ## Dir-Based Coordination (`../../board/`)
 1. Read `../../board/qa-map.json` (filter by `world_preset` in `endpoints.json`) and inspect `../../board/claims/` + `../../board/done/`.
 2. Claim a mission atomically via `mkdir ../../board/claims/<id>` (if `EEXIST`, pick another—or join via `board/sync/` when `min_agents > 1`). Respect `min_e2e_ratio` (`audit.ts` enforces it).
 3. Use `../../board/sync/<topic>.ready.<slot>` barrier files when staging multi-agent collisions (OCC races, WAL expiry, `>8` `--until` waiters, HTTP MCP failover); spin with `sleep 0.2` up to 15s max so you never deadlock if a sibling exits early.
 4. Pass `--fault` behavior per-process with `DYFFR_QA_FAULT=drop_after_commit <cmd>` (for HTTP daemon faults, coordinate via `../../world/faults/active`).
```

```diff
--- a/docs/dyffr-qa.architecture.md
+++ b/docs/dyffr-qa.architecture.md
@@ -11,13 +11,17 @@
   * `findings/` — Verified failures written by agents: `<bug-slug>/{bug.md,repro.sh}`.
 * `agents/0N/` — Per-agent `bin/` (transparent `PATH` shims logging every target/SDK/curl call to `trace.jsonl`) and `work/` (`cwd`, `AGENTS.md`, pre-wired `package.json` overrides).
 
+Run `bun run qa/runner.ts --preset all` for full preset matrix coverage (`default`, `cold_20`, `aged_wal`, `corrupt_bin`, `wide_schema_65`, `stateful_sqlite`). `runner.ts` enforces mission `min_agents` and spawns HTTP MCP replicas for both `shop` (`http_urls`) and `stateful-sqlite` (`sqlite_http_urls`).
+
 ## Ground-Truth Audit (`qa/bin/audit.ts`)
 Merges `agents/*/trace.jsonl` by `ts_ns` and fails the run if any holds:
 1. Plaintext canary secret leaked in stdio, `world/xdg-cache*`, `world/xdg-state`, or `mcp-trace.jsonl`.
 2. Store/key modes deviate from `0700` (dirs) / `0600` (`*.bin`, `secret.key`).
-3. `stateful-sqlite` creates any `.bin` cache artifact under `world/xdg-cache-sqlite` or exits `0` on `--until`/`--timeout`/`--progress-fd`/`--op-id`/`--have`/`--repair`.
+3. `stateful-sqlite` creates any `.bin` cache artifact under `world/xdg-cache-sqlite`, exits `0` on `--until`/`--timeout`/`--progress-fd`/`--op-id`/`--have`/`--repair`, or accepts forbidden `_sync` keys over stdio/HTTP MCP.
 4. Any `shop` / `stateful-sqlite` CLI exit outside `{0, 1, 4, 5, 6}`.
-5. Cross-agent linearizability violation (across CLI or MCP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one `op_id` committing two different states.
-6. Non-empty `board/findings/`.
+5. Wire contract violations: ANSI escapes emitted on non-TTY CLI stdout, invalid `--plan` stdout/JSON tokens, token emitted on exit `6`, or invalid MCP `_meta.outcome` / token leak on `ERROR` / `AMBIGUOUS_COMMIT`.
+6. Cross-agent linearizability violation (across CLI, MCP stdio, or MCP HTTP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one `op_id` committing two different arg sets/states.
+7. Non-empty `board/findings/`, `e2e` ratio below `min_e2e_ratio`, or incomplete preset missions.
 
 Failures quarantine `board/`, `world/` (minus `npm-pack`), and `merged-trace.jsonl` into `qa/artifacts/failed-<sid>/`.
```

Run `bun run qa/runner.ts --preset all --agents 4` once patched.



Good catch—auditing the previous diffs exposed **5 real bugs**:
1. `world-seed.ts` spawned `stateful-sqlite` HTTP replicas with `XDG_CACHE_HOME=xdg-cache` instead of `xdg-cache-sqlite` (evading `audit.ts` `.bin` checks).
2. `shim.ts` lacked `SIGTERM`/`SIGINT` forwarding—killing an interactive `mcp-stdio` server dropped `trace.jsonl` and orphaned the binary—plus missed `curl --json` and `-d @-`.
3. `audit.ts` ran `op-id` linearizability on read commands (`!c.isRead` missing)—false-positiving when testing `--op-id` read orthogonality.
4. `runner.ts` `sid` omitted `${preset}`—risking artifact directory collisions under `--preset all`.
5. `min_e2e_ratio: 0.65` was too tight with `tarball-consumer-abuse` + `e2e-distributed-store-failover` running `bun`/`tsc`; `0.5` avoids false failures.

Corrected, complete unified diffs:

---

### 1. `qa/qa-map.json`
```diff
--- a/qa/qa-map.json
+++ b/qa/qa-map.json
@@ -1,68 +1,111 @@
 {
   "version": 1,
   "min_e2e_ratio": 0.5,
   "missions": [
     {
       "id": "e2e-window-framer",
       "kind": "e2e",
-      "surfaces": ["shop-cli"],
-      "presets": ["default", "cold_20", "wide_schema_65"],
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["default", "cold_20"],
       "min_agents": 1,
-      "objective": "Break window math, priority flips, widening, --after escaping, !big budgets, and d<Fields4> fallback."
+      "objective": "Break (priority, key) window math, > / < displacement, off-window delete silence, --after/%25 escaping, !big budgets, widening +/narrowing, = vs =:<CAS> volatile rotation, 0.7 cap, MaxDepth=5/30% drift, bulk collapse >=16 + 0 survivors, no-*At auto-strip, and --format json envelopes."
+    },
+    {
+      "id": "e2e-wide-schema-65",
+      "kind": "e2e",
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["wide_schema_65"],
+      "min_agents": 1,
+      "objective": "Force >64 attribute schemas across f<Fields> bitset vs d<Fields4> + FieldsRegistry/scope.json fallback, unknown d<Fields4> Snapshot fallback, and SchemaHash rotation."
     },
     {
       "id": "e2e-occ-viewsig-race",
       "kind": "e2e",
       "surfaces": ["shop-cli", "shop-mcp-http"],
       "presets": ["default", "cold_20"],
       "min_agents": 2,
-      "objective": "Bypass ViewSig/CAS guards or break linearizability across concurrent CLI + HTTP replica writes and --plan."
+      "objective": "Bypass ViewSig guards (HIDDEN_TARGET, FIELD_MASKED, SCOPE_MISMATCH, bare Delta, missing bounds on cache miss) or break linearizability across concurrent CLI + HTTP writes, --plan, CAS_CONFLICT divergence, and --allow-racy-cas pi_cas fallback."
+    },
+    {
+      "id": "e2e-authz-tenant-isolation",
+      "kind": "e2e",
+      "surfaces": ["shop-mcp-http"],
+      "presets": ["default"],
+      "min_agents": 2,
+      "objective": "Cross-pollinate Scope, caches, or tokens across distinct x-staff-id / x-warehouse-role principals (expect SCOPE_MISMATCH) or cause false Scope churn on ephemeral header rotation."
     },
     {
       "id": "e2e-wal-fault-reconcile",
       "kind": "e2e",
-      "surfaces": ["shop-cli"],
-      "presets": ["default", "aged_wal"],
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["default"],
       "min_agents": 1,
-      "objective": "Induce double-commits, arg-mismatch replays, or hangs across drop_after_commit (exit 6) and 30s LeaseTTL expiry."
+      "objective": "Induce double-commits, arg-mismatch --op-id replays, COMMITTED/ABORTED replay drift, or token leaks across missing --op-id (exit 1) and drop_after_commit (exit 6, ?! <op_id>)."
+    },
+    {
+      "id": "e2e-aged-wal-expiry",
+      "kind": "e2e",
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["aged_wal"],
+      "min_agents": 1,
+      "objective": "Verify 30s LeaseTTL boundary: age PENDING intent into EXPIRED_AMBIGUOUS, force reconcile(op_id) or fail-closed exit 6 without duplicate mutation."
     },
     {
       "id": "e2e-gate-cel-stampede",
       "kind": "e2e",
       "surfaces": ["shop-cli", "shop-mcp-http"],
       "presets": ["default"],
       "min_agents": 2,
-      "objective": "Exhaust >8 flock waiter slots, bomb the CEL parser/fuel cap, leak --progress-fd 3, or break exit 5."
+      "objective": "Exhaust >8 flock waiter slots, bomb CEL fuel/loops/backtracking regex, test pi_pred volatile vs noise rejection, leak --progress-fd (3 and arbitrary fds) onto stdout, check --until before --if-state CAS order, and verify exit 5 + latest frame."
     },
     {
-      "id": "e2e-store-merkle-heal",
+      "id": "e2e-merkle-repair-heal",
       "kind": "e2e",
-      "surfaces": ["shop-cli"],
-      "presets": ["default", "corrupt_bin"],
+      "surfaces": ["shop-cli", "shop-mcp-http"],
+      "presets": ["default"],
       "min_agents": 1,
-      "objective": "Panic binary readers or poison state across bit-flipped/truncated .bin/scope.json, --have mismatch, and --repair."
+      "objective": "Break --have <root>:<count> compaction self-heal, test --repair <prefix> subtree recovery without setting full-slice anchor, and prove --since/--have/--repair never mutate state or WAL."
+    },
+    {
+      "id": "e2e-corrupt-bin-heal",
+      "kind": "e2e",
+      "surfaces": ["shop-cli"],
+      "presets": ["corrupt_bin"],
+      "min_agents": 1,
+      "objective": "Panic binary readers or poison state across bit-flipped/truncated DYFR/DYFI .bin, bad magic, missing/corrupt scope.json, ambiguous 8-char Scope/State prefixes, and concurrent flock mtime/LRU sweeps."
     },
     {
       "id": "e2e-mcp-failover-fuzz",
       "kind": "e2e",
       "surfaces": ["shop-mcp-http", "shop-mcp-stdio"],
       "presets": ["default", "cold_20"],
       "min_agents": 2,
-      "objective": "Desync HTTP replicas, crash stdio/HTTP servers with malformed JSON-RPC/_sync, or leak tokens on faulted calls."
+      "objective": "Desync HTTP replicas, crash stdio/HTTP servers with malformed JSON-RPC/_sync, break _meta.outcome / notifications/progress / resources/updated, fail client-proxy auto-_sync.have recovery, bypass ifNoneMatchCas, or leak tokens on faults."
     },
     {
       "id": "e2e-tty-canary-exfil",
       "kind": "e2e",
       "surfaces": ["shop-cli", "shop-pty", "shop-mcp-http"],
       "presets": ["default", "stateful_sqlite"],
       "min_agents": 1,
-      "objective": "Bleed ANSI into pipes or exfiltrate canary_secret across stdio, diffs, errors, logs, or cache/state files."
+      "objective": "Bleed ANSI into pipes, drop noise/volatile in PTY human view, unmask secret in TTY, break 0600 secret.key HMAC, or exfiltrate canary_secret across stdio, diffs, errors, TRACEPARENT logs, or cache/state files."
     },
     {
       "id": "e2e-sqlite-zero-polyfill",
       "kind": "e2e",
-      "surfaces": ["stateful-sqlite", "stateful-sqlite-mcp"],
+      "surfaces": ["stateful-sqlite", "stateful-sqlite-mcp-stdio", "stateful-sqlite-mcp-http"],
       "presets": ["default", "stateful_sqlite"],
       "min_agents": 2,
-      "objective": "Break SQLite txRev OCC, smuggle forbidden polyfill flags/MCP _sync keys, or trigger .bin emission."
+      "objective": "Break SQLite txRev OCC across CLI + stdio + HTTP MCP, smuggle forbidden polyfill CLI flags or MCP _sync keys (until/timeout/op_id/have/repair), bypass assertVisibility/resolveScopeMeta, or emit .bin files."
+    },
+    {
+      "id": "e2e-distributed-store-failover",
+      "kind": "e2e",
+      "surfaces": ["npm-pack"],
+      "presets": ["default"],
+      "min_agents": 2,
+      "objective": "Spin two disjoint-XDG MCP HTTP replicas wired to packed @dyffr/store-redis / @dyffr/store-s3 over ephemeral loopback RESP/S3 servers (drive via curl); verify cross-pod delta, CAS conflict, and WAL reconcile with zero shared disk."
+    },
+    {
+      "id": "e2e-protocol-ver-isolation",
+      "kind": "e2e",
+      "surfaces": ["shop-cli", "stateful-sqlite"],
+      "presets": ["default"],
+      "min_agents": 1,
+      "objective": "Inject foreign ProtocolVer tokens and poisoned foreign-version cache/intent directories; verify strict path isolation and clean Snapshot fallback."
     },
     {
       "id": "tarball-consumer-abuse",
       "kind": "integration",
       "surfaces": ["npm-pack"],
       "presets": ["default"],
       "min_agents": 1,
-      "objective": "Compile and abuse packed @dyffr/* tarballs offline via a hostile consumer app (-0.0, NaN/Inf, NFD/NFC, >64 attrs)."
+      "objective": "Offline install + tsc isolatedDeclarations over packed @dyffr/* tarballs; prove 0-I/O imports in contracts/viewsig/codec/merkle; abuse CBOR (-0.0, NaN/Inf, NFD/NFC, >64 attrs, keyedMaps, wildcards, MemoryBaselineRing); verify spec/v1/vectors & FFI if present."
     }
   ]
 }
```

---

### 2. `qa/bin/shim.ts`
```diff
--- a/qa/bin/shim.ts
+++ b/qa/bin/shim.ts
@@ -1,5 +1,5 @@
 import { spawn as nodeSpawn } from "node:child_process";
-import { appendFileSync, mkdirSync, writeSync } from "node:fs";
+import { appendFileSync, mkdirSync, readFileSync, writeSync } from "node:fs";
 import { dirname, join } from "node:path";
 
 type InvokeMode = "cli" | "mcp-stdio" | "mcp-http" | "sdk";
@@ -42,35 +42,110 @@
   return env;
 }
 
-function hasProgressFd3(args: readonly string[]): boolean {
+function parseProgressFd(args: readonly string[]): number | null {
   for (let i = 0; i < args.length; i++) {
-    if (args[i] === "--progress-fd" && args[i + 1] === "3") return true;
-    if (args[i] === "--progress-fd=3") return true;
+    const a = args[i] ?? "";
+    if (a === "--progress-fd") {
+      const n = Number(args[i + 1] ?? "");
+      return Number.isInteger(n) && n >= 3 ? n : null;
+    }
+    if (a.startsWith("--progress-fd=")) {
+      const n = Number(a.slice("--progress-fd=".length));
+      return Number.isInteger(n) && n >= 3 ? n : null;
+    }
   }
-  return false;
+  return null;
 }
 
-async function runFd3(
+function extractCurlRawArg(args: readonly string[]): string | null {
+  for (let i = 0; i < args.length; i++) {
+    const a = args[i] ?? "";
+    if (a === "-d" || a === "--data" || a === "--data-raw" || a === "--data-binary" || a === "--json") {
+      return args[i + 1] ?? null;
+    }
+    for (const pfx of ["--data=", "--data-raw=", "--data-binary=", "--json="]) {
+      if (a.startsWith(pfx)) return a.slice(pfx.length);
+    }
+    if (a.startsWith("-d") && a.length > 2) return a.slice(2);
+  }
+  return null;
+}
+
+function resolveCurlBody(rawArg: string | null): string | undefined {
+  if (rawArg === null || rawArg === "@-") return undefined;
+  if (rawArg.startsWith("@") && rawArg.length > 1) {
+    try {
+      return readFileSync(rawArg.slice(1), "utf8");
+    } catch {
+      return undefined;
+    }
+  }
+  return rawArg;
+}
+
+async function runPipedChild(
   argv: readonly string[],
   env: Record<string, string>,
-): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number; readonly progressOut: string }> {
+  pipeStdin: boolean,
+  progressFd: number | null,
+): Promise<{
+  readonly stdin: string;
+  readonly stdout: string;
+  readonly stderr: string;
+  readonly exitCode: number;
+  readonly progressOut: string;
+}> {
+  const stdioCfg: ("inherit" | "pipe" | "ignore")[] = [pipeStdin ? "pipe" : "inherit", "pipe", "pipe"];
+  if (progressFd !== null) {
+    while (stdioCfg.length <= progressFd) stdioCfg.push("ignore");
+    stdioCfg[progressFd] = "pipe";
+  }
   return new Promise((resolveDone, rejectDone) => {
-    const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd: process.cwd(), env, stdio: ["inherit", "pipe", "pipe", "pipe"] });
-    const collect = (s: NodeJS.ReadableStream | NodeJS.WritableStream | null): Promise<string> =>
+    const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd: process.cwd(), env, stdio: stdioCfg });
+    const stdinChunks: Buffer[] = [];
+    const onStdinData = (chunk: Buffer): void => {
+      stdinChunks.push(chunk);
+      child.stdin?.write(chunk);
+    };
+    const onStdinEnd = (): void => {
+      child.stdin?.end();
+    };
+    if (pipeStdin) {
+      child.stdin?.on("error", () => {});
+      process.stdin.on("data", onStdinData);
+      process.stdin.once("end", onStdinEnd);
+      process.stdin.resume();
+    }
+    const forwardSig = (sig: NodeJS.Signals): void => {
+      try {
+        child.kill(sig);
+      } catch {
+        /* child already exited */
+      }
+    };
+    process.on("SIGTERM", forwardSig);
+    process.on("SIGINT", forwardSig);
+    const collect = (s: NodeJS.ReadableStream | NodeJS.WritableStream | null, onChunk: (c: Buffer) => void): Promise<string> =>
       s === null
         ? Promise.resolve("")
         : new Promise((res, rej) => {
             const chunks: Buffer[] = [];
-            s.on("data", (c: Buffer) => chunks.push(c));
+            s.on("data", (c: Buffer) => {
+              chunks.push(c);
+              onChunk(c);
+            });
             s.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
             s.on("error", rej);
           });
-    const all = Promise.all([collect(child.stdout), collect(child.stderr), collect(child.stdio[3] ?? null)]);
+    const writeFd = (c: Buffer): void => {
+      if (progressFd === null) return;
+      try {
+        writeSync(progressFd, c);
+      } catch {
+        /* caller did not open progressFd */
+      }
+    };
+    const pStream = progressFd !== null ? ((child.stdio[progressFd] as NodeJS.ReadableStream | undefined) ?? null) : null;
+    const all = Promise.all([
+      collect(child.stdout, (c) => void process.stdout.write(c)),
+      collect(child.stderr, (c) => void process.stderr.write(c)),
+      collect(pStream, writeFd),
+    ]);
     child.on("error", rejectDone);
-    child.on(
-      "close",
-      (code) => void all.then(([stdout, stderr, progressOut]) => resolveDone({ stdout, stderr, exitCode: code ?? 1, progressOut })),
-    );
+    child.on("close", (code) => {
+      process.off("SIGTERM", forwardSig);
+      process.off("SIGINT", forwardSig);
+      if (pipeStdin) {
+        process.stdin.off("data", onStdinData);
+        process.stdin.off("end", onStdinEnd);
+        process.stdin.pause();
+        process.stdin.unref();
+      }
+      void all.then(([stdout, stderr, progressOut]) =>
+        resolveDone({
+          stdin: Buffer.concat(stdinChunks).toString("utf8"),
+          stdout,
+          stderr,
+          exitCode: code ?? 1,
+          progressOut,
+        }),
+      );
+    });
   });
 }
 
@@ -80,44 +155,54 @@
   if (cmd.length === 0) return 2;
   const worldDir = process.env["QA_WORLD_DIR"] ?? "";
   const traceFile = process.env["QA_TRACE_FILE"] ?? "";
   const slot = process.env["QA_SLOT"] ?? "00";
   const isPty = Boolean(process.stdout.isTTY);
+  const mode = inferMode(cmd, args);
   const realBin = resolveRealBin(cmd, worldDir);
   const spawnArgv = buildArgv(cmd, realBin, args, isPty);
   const env = buildEnv(cmd, worldDir);
   const tsNs = process.hrtime.bigint().toString();
+  const progressFd = !isPty ? parseProgressFd(args) : null;
+  const curlRawArg = mode === "mcp-http" ? extractCurlRawArg(args) : null;
+  const pipeStdin = !isPty && (mode === "mcp-stdio" || curlRawArg === "@-");
 
+  let stdinText: string | undefined;
+  let requestBody = mode === "mcp-http" ? resolveCurlBody(curlRawArg) : undefined;
   let stdout = "";
   let stderr = "";
   let exitCode = 1;
   let progressOut: string | undefined;
 
-  if (!isPty && hasProgressFd3(args)) {
-    const res = await runFd3(spawnArgv, env);
+  if (!isPty) {
+    const res = await runPipedChild(spawnArgv, env, pipeStdin, progressFd);
+    stdinText = mode === "mcp-stdio" ? res.stdin : undefined;
+    if (curlRawArg === "@-") requestBody = res.stdin;
     stdout = res.stdout;
     stderr = res.stderr;
     exitCode = res.exitCode;
-    progressOut = res.progressOut;
-    if (progressOut.length > 0) {
-      try {
-        writeSync(3, progressOut);
-      } catch {
-        /* caller did not open fd 3 */
-      }
-    }
+    progressOut = progressFd !== null ? res.progressOut : undefined;
   } else {
     const proc = Bun.spawn([...spawnArgv], { cwd: process.cwd(), env, stdin: "inherit", stdout: "pipe", stderr: "pipe" });
     [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
+    if (stdout.length > 0) process.stdout.write(stdout);
+    if (stderr.length > 0) process.stderr.write(stderr);
   }
 
   if (traceFile.length > 0) {
     mkdirSync(dirname(traceFile), { recursive: true });
     const rec = {
       ts_ns: tsNs,
       slot,
-      mode: inferMode(cmd, args),
+      mode,
       isatty: isPty,
       fault: env["DYFFR_QA_FAULT"] ?? null,
       argv: [cmd, ...args],
+      ...(stdinText !== undefined ? { stdin: stdinText } : {}),
+      ...(requestBody !== undefined ? { request_body: requestBody } : {}),
       stdout,
       stderr,
       exit_code: exitCode,
+      ...(progressFd !== null ? { progress_fd: progressFd } : {}),
       ...(progressOut !== undefined ? { progress_out: progressOut } : {}),
     };
     appendFileSync(traceFile, `${JSON.stringify(rec)}\n`, "utf8");
   }
 
-  if (stdout.length > 0) process.stdout.write(stdout);
-  if (stderr.length > 0) process.stderr.write(stderr);
   return exitCode;
 }
```

---

### 3. `qa/bin/world-seed.ts`
```diff
--- a/qa/bin/world-seed.ts
+++ b/qa/bin/world-seed.ts
@@ -56,12 +56,12 @@
   if (code !== 0) throw new Error(`world-seed failed (${cmd.join(" ")}): ${stderr}`);
 }
 
-function targetEnv(worldDir: string, fault: string | null): Record<string, string> {
+function targetEnv(worldDir: string, fault: string | null, cacheSubdir = "xdg-cache"): Record<string, string> {
   const env: Record<string, string> = {};
   for (const [k, v] of Object.entries(process.env)) {
     if (v !== undefined) env[k] = v;
   }
-  env["XDG_CACHE_HOME"] = join(worldDir, "xdg-cache");
+  env["XDG_CACHE_HOME"] = join(worldDir, cacheSubdir);
   env["XDG_STATE_HOME"] = join(worldDir, "xdg-state");
   env["DYFFR_QA_WORLD"] = worldDir;
   env["DYFFR_QA_DB"] = join(worldDir, "db");
@@ -94,13 +94,19 @@
 
 function corruptBins(dir: string): void {
   if (!existsSync(dir)) return;
+  let idx = 0;
   for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
     if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
     const full = join(entry.parentPath, entry.name);
     const bytes = new Uint8Array(readFileSync(full));
     if (bytes.length > 8) {
-      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
-      writeFileSync(full, bytes, { mode: 0o600 });
+      if (idx % 2 === 0) {
+        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
+        writeFileSync(full, bytes, { mode: 0o600 });
+      } else {
+        writeFileSync(full, bytes.slice(0, 10), { mode: 0o600 });
+      }
+      idx++;
     }
   }
 }
@@ -161,8 +167,12 @@
   writeFileSync(join(worldDir, "npm-pack", "overrides.json"), JSON.stringify(overrides, null, 2), "utf8");
 
   if (preset === "aged_wal") await seedAgedWal(worldDir);
+  if (preset === "default") {
+    await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
+  }
   if (preset === "corrupt_bin") {
     await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
+    await execChecked([join(worldDir, "bin", "shop"), "orders", "--tier", "vip"], worldDir, targetEnv(worldDir, null));
     corruptBins(join(worldDir, "xdg-cache"));
   }
 
@@ -174,40 +184,48 @@
         canary_secret: canary,
         npm_pack: join(worldDir, "npm-pack"),
         http_urls: [] as string[],
+        sqlite_http_urls: [] as string[],
       },
       null,
       2,
     ),
     "utf8",
   );
 }
 
 export async function startMcpHttpReplicas(worldDir: string, enabled: boolean): Promise<readonly DaemonProc[]> {
   if (!enabled) return [];
   const shopBin = join(worldDir, "bin", "shop");
-  if (!existsSync(shopBin)) return [];
+  const sqliteBin = join(worldDir, "bin", "stateful-sqlite");
+  if (!existsSync(shopBin) && !existsSync(sqliteBin)) return [];
   const logPath = join(worldDir, "mcp-trace.jsonl");
   writeFileSync(logPath, "", "utf8");
 
   const procs: DaemonProc[] = [];
-  const urls: string[] = [];
-  for (let i = 0; i < 2; i++) {
-    const port = await freePort();
-    const outLog = join(worldDir, `mcp-http-${i}.stdout.log`);
-    const errLog = join(worldDir, `mcp-http-${i}.stderr.log`);
-    const outFd = openSync(outLog, "w");
-    const errFd = openSync(errLog, "w");
-    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
-      cwd: worldDir,
-      env: { ...targetEnv(worldDir, null), DYFFR_QA_LOG: logPath },
-      stdout: outFd,
-      stderr: errFd,
-    });
-    closeSync(outFd);
-    closeSync(errFd);
-    procs.push(proc);
-    await waitPort(port, proc, errLog);
-    urls.push(`http://127.0.0.1:${port}/mcp`);
+  const spawnPair = async (binPath: string, prefix: string, cacheSubdir: string): Promise<string[]> => {
+    if (!existsSync(binPath)) return [];
+    const outUrls: string[] = [];
+    for (let i = 0; i < 2; i++) {
+      const port = await freePort();
+      const outLog = join(worldDir, `${prefix}-${i}.stdout.log`);
+      const errLog = join(worldDir, `${prefix}-${i}.stderr.log`);
+      const outFd = openSync(outLog, "w");
+      const errFd = openSync(errLog, "w");
+      const proc = Bun.spawn([binPath, "mcp", "--http", "--port", String(port)], {
+        cwd: worldDir,
+        env: { ...targetEnv(worldDir, null, cacheSubdir), DYFFR_QA_LOG: logPath },
+        stdout: outFd,
+        stderr: errFd,
+      });
+      closeSync(outFd);
+      closeSync(errFd);
+      procs.push(proc);
+      await waitPort(port, proc, errLog);
+      outUrls.push(`http://127.0.0.1:${port}/mcp`);
+    }
+    return outUrls;
+  };
+  const urls = await spawnPair(shopBin, "mcp-http", "xdg-cache");
+  const sqliteUrls = await spawnPair(sqliteBin, "mcp-sqlite-http", "xdg-cache-sqlite");
+
+  const epPath = join(worldDir, "endpoints.json");
+  const cur = JSON.parse(readFileSync(epPath, "utf8")) as Record<string, unknown>;
+  writeFileSync(epPath, JSON.stringify({ ...cur, http_urls: urls, sqlite_http_urls: sqliteUrls }, null, 2), "utf8");
+  return procs;
+}
```

---

### 4. `qa/runner.ts`
```diff
--- a/qa/runner.ts
+++ b/qa/runner.ts
@@ -7,14 +7,28 @@
 const QA_ROOT = resolve(REPO_ROOT, "qa");
 const SHIM_TS = join(QA_ROOT, "bin", "shim.ts");
 const SHIM_CMDS: readonly string[] = ["shop", "stateful-sqlite", "bun", "tsc", "curl"];
+const ALL_PRESETS: readonly WorldPreset[] = ["default", "cold_20", "aged_wal", "corrupt_bin", "wide_schema_65", "stateful_sqlite"];
 
 function argVal(argv: readonly string[], flag: string): string | null {
   const i = argv.indexOf(flag);
   return i >= 0 ? (argv[i + 1] ?? null) : null;
 }
 
-function toPreset(val: string | null): WorldPreset {
-  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite") return val;
-  return "default";
+function parsePresets(val: string | null): readonly WorldPreset[] {
+  if (val === "all") return ALL_PRESETS;
+  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite") {
+    return [val];
+  }
+  return ["default"];
+}
+
+function requiredMinAgents(presets: readonly WorldPreset[]): number {
+  const mapPath = join(QA_ROOT, "qa-map.json");
+  if (!existsSync(mapPath)) return 1;
+  const qaMap = JSON.parse(readFileSync(mapPath, "utf8")) as {
+    missions?: readonly { min_agents?: number; presets?: readonly string[] }[];
+  };
+  let req = 1;
+  for (const m of qaMap.missions ?? []) {
+    if (m.presets === undefined || presets.some((p) => m.presets?.includes(p))) {
+      req = Math.max(req, m.min_agents ?? 1);
+    }
+  }
+  return req;
 }
 
 function copyDirClean(src: string, dest: string, exclude?: string): void {
@@ -106,18 +120,10 @@
   writeFileSync(join(outDir, "merged-trace.jsonl"), `${merged}\n`, "utf8");
 }
 
-async function main(): Promise<number> {
-  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
-  if (agentCmd.length === 0) {
-    process.stderr.write("runner: QA_AGENT_CMD env var required\n");
-    return 1;
-  }
-  const argv = process.argv.slice(2);
-  const preset = toPreset(argVal(argv, "--preset"));
-  const count = Math.max(1, Number(argVal(argv, "--agents") ?? "4"));
-  const httpMcp = !argv.includes("--no-http") && preset !== "stateful_sqlite";
-  const sid = `${Date.now().toString(36)}-${process.pid}`;
+async function runSinglePreset(preset: WorldPreset, count: number, httpMcp: boolean, agentCmd: string) {
+  const sid = `${Date.now().toString(36)}-${preset}-${process.pid}`;
   const sessionDir = `/tmp/qa-sessions/${sid}`;
   const worldDir = join(sessionDir, "world");
 
   let daemons: readonly DaemonProc[] = [];
   try {
@@ -145,10 +151,37 @@
   if (audit.status === "FAIL") quarantineFailure(sessionDir, sid);
   else rmSync(sessionDir, { recursive: true, force: true });
 
-  process.stdout.write(
-    `${JSON.stringify({ sid, preset, status: audit.status, violations: audit.violations.length, findings: audit.findings })}\n`,
-  );
-  return audit.status === "FAIL" ? 1 : 0;
+  return {
+    sid,
+    preset,
+    status: audit.status,
+    violations: audit.violations.length,
+    violation_details: audit.violations,
+    findings: audit.findings,
+  };
+}
+
+async function main(): Promise<number> {
+  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
+  if (agentCmd.length === 0) {
+    process.stderr.write("runner: QA_AGENT_CMD env var required\n");
+    return 1;
+  }
+  const argv = process.argv.slice(2);
+  const presets = parsePresets(argVal(argv, "--preset"));
+  const count = Math.max(1, Number(argVal(argv, "--agents") ?? "4"));
+  const minAgents = requiredMinAgents(presets);
+  if (count < minAgents) {
+    process.stderr.write(`runner: --agents ${count} < required min_agents ${minAgents} for preset(s) ${presets.join(",")}\n`);
+    return 1;
+  }
+  const httpMcp = !argv.includes("--no-http");
+
+  const results = [];
+  for (const preset of presets) results.push(await runSinglePreset(preset, count, httpMcp, agentCmd));
+  const failed = results.some((r) => r.status === "FAIL");
+  process.stdout.write(`${JSON.stringify(presets.length === 1 ? results[0] : { status: failed ? "FAIL" : "PASS", results })}\n`);
+  return failed ? 1 : 0;
 }
 
 process.exit(await main());
```

---

### 5. `qa/bin/audit.ts`
```diff
--- a/qa/bin/audit.ts
+++ b/qa/bin/audit.ts
@@ -8,9 +8,12 @@
   readonly isatty: boolean;
   readonly fault: string | null;
   readonly argv: readonly string[];
+  readonly stdin?: string;
+  readonly request_body?: string;
   readonly stdout: string;
   readonly stderr: string;
   readonly exit_code: number;
+  readonly progress_fd?: number;
   readonly progress_out?: string;
 }
 
@@ -28,7 +31,7 @@
 }
 
 const ALLOWED_EXITS: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);
-const READ_VERBS = /^(orders?|items?|products?|users?|(?:get|list|show|read|fetch)(?:$|[A-Z_-].*))$/;
+const READ_VERBS = /^(orders?|items?|products?|users?|nodes?|rows?|query|(?:get|list|show|read|fetch)(?:$|[A-Z_-].*))$/;
 const CLI_VALUE_FLAGS: ReadonlySet<string> = new Set([
   "--id",
   "--since",
@@ -47,6 +50,15 @@
   "--progress-fd",
   "--port",
 ]);
+const AXIS_VALUE_FLAGS: ReadonlySet<string> = new Set([
+  "--since", "--have", "--repair", "--fields", "--budget", "--after", "--format",
+  "--if-state", "--op-id", "--until", "--timeout", "--progress-fd",
+]);
+const AXIS_BOOL_FLAGS: ReadonlySet<string> = new Set(["--plan", "--allow-racy-cas"]);
 const FORBIDDEN_SQLITE_FLAGS: readonly string[] = ["--until", "--timeout", "--progress-fd", "--op-id", "--have", "--repair"];
+const FORBIDDEN_SQLITE_SYNC_KEYS: readonly string[] = ["until", "timeout", "progress_fd", "op_id", "have", "repair"];
+const ALLOWED_MCP_OUTCOMES: ReadonlySet<string> = new Set(["ERROR", "CONFLICT", "GATE_TIMEOUT", "AMBIGUOUS_COMMIT"]);
+const ANSI_CSI_RE = /\x1b\[[0-9;]*[mKGHJ]/gu;
 
 function flagVal(argv: readonly string[], flag: string): string | null {
   for (let i = 0; i < argv.length; i++) {
@@ -74,8 +86,9 @@
   return idx >= 0 ? noView.slice(idx + 1) : noView;
 }
 
-function headCasFromOutput(text: string): string {
-  const trimmed = text.trim();
+function headCasFromOutput(text: string, stripAnsi = false): string {
+  const clean = stripAnsi ? text.replace(ANSI_CSI_RE, "") : text;
+  const trimmed = clean.trim();
   if (trimmed.startsWith("{")) {
     try {
       const obj = JSON.parse(trimmed) as { token?: unknown };
@@ -143,7 +156,57 @@
   }
 }
 
-function checkZeroPolyfill(worldDir: string, traces: readonly TraceRecord[], violations: AuditViolation[]): void {
+interface McpRpcMsg {
+  readonly id?: string | number | null;
+  readonly method?: string;
+  readonly params?: { readonly name?: string; readonly arguments?: Record<string, unknown> };
+  readonly result?: { readonly isError?: boolean; readonly _meta?: { readonly outcome?: unknown }; readonly content?: readonly { readonly text?: string }[] };
+  readonly error?: unknown;
+}
+
+function parseJsonLines(raw: string): readonly McpRpcMsg[] {
+  const out: McpRpcMsg[] = [];
+  for (const line of raw.split("\n")) {
+    const t = line.trim();
+    if (!t.startsWith("{")) continue;
+    try {
+      out.push(JSON.parse(t) as McpRpcMsg);
+    } catch {
+      /* ignore non-JSON line */
+    }
+  }
+  return out;
+}
+
+function extractHttpBody(r: TraceRecord): string | null {
+  if (r.request_body !== undefined) return r.request_body;
+  return flagVal(r.argv, "--data") ?? flagVal(r.argv, "-d") ?? flagVal(r.argv, "--data-raw") ?? flagVal(r.argv, "--data-binary") ?? flagVal(r.argv, "--json");
+}
+
+function targetsPorts(argv: readonly string[], ports: ReadonlySet<string>): boolean {
+  if (ports.size === 0) return false;
+  for (const a of argv) {
+    if (!a.includes("://")) continue;
+    try {
+      if (ports.has(new URL(a).port)) return true;
+    } catch {
+      /* ignore malformed url */
+    }
+  }
+  return false;
+}
+
+function canonicalDomainArgsCli(argv: readonly string[]): string {
+  const parts: string[] = [];
+  for (let i = 1; i < argv.length; i++) {
+    const a = argv[i] ?? "";
+    const eq = a.indexOf("=");
+    const key = eq >= 0 ? a.slice(0, eq) : a;
+    if (AXIS_BOOL_FLAGS.has(key)) continue;
+    if (AXIS_VALUE_FLAGS.has(key)) {
+      if (eq < 0) i++;
+      continue;
+    }
+    parts.push(a);
+  }
+  return parts.join("\0");
+}
+
+function canonicalDomainArgsMcp(toolName: string, args: Record<string, unknown>): string {
+  const norm = (v: unknown): unknown => {
+    if (Array.isArray(v)) return v.map(norm);
+    if (v !== null && typeof v === "object") {
+      const out: Record<string, unknown> = {};
+      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
+        if (k === "_sync" || k === "_meta") continue;
+        out[k] = norm((v as Record<string, unknown>)[k]);
+      }
+      return out;
+    }
+    return v;
+  };
+  return `${toolName}:${JSON.stringify(norm(args))}`;
+}
+
+function checkZeroPolyfill(
+  worldDir: string,
+  traces: readonly TraceRecord[],
+  sqlitePorts: ReadonlySet<string>,
+  violations: AuditViolation[],
+): void {
   const scanDir = join(worldDir, "xdg-cache-sqlite");
   if (existsSync(scanDir)) {
     for (const e of readdirSync(scanDir, { withFileTypes: true, recursive: true })) {
@@ -153,75 +216,193 @@
     }
   }
   for (const r of traces) {
-    if (r.argv[0] !== "stateful-sqlite" || r.mode !== "cli") continue;
-    if (FORBIDDEN_SQLITE_FLAGS.some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
+    if (r.argv[0] === "stateful-sqlite" && r.mode === "cli") {
+      if (FORBIDDEN_SQLITE_FLAGS.some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
+        violations.push({
+          rule: "zero-polyfill",
+          slot: r.slot,
+          ts_ns: r.ts_ns,
+          message: `stateful-sqlite accepted polyfill flag (exit=${r.exit_code})`,
+        });
+      }
+    }
+    if (r.argv[0] === "stateful-sqlite" && r.mode === "mcp-stdio" && r.stdin !== undefined) {
+      const reqs = parseJsonLines(r.stdin);
+      const ress = parseJsonLines(r.stdout).filter((m) => m.result !== undefined || m.error !== undefined);
+      const byId = new Map(ress.filter((m) => m.id != null).map((m) => [String(m.id), m]));
+      for (const req of reqs) {
+        if (req.method !== "tools/call") continue;
+        const sync = (req.params?.arguments?.["_sync"] as Record<string, unknown> | undefined) ?? {};
+        if (!FORBIDDEN_SQLITE_SYNC_KEYS.some((k) => sync[k] !== undefined)) continue;
+        const res = req.id != null ? byId.get(String(req.id)) : undefined;
+        if (res !== undefined && res.error === undefined && res.result?.isError !== true) {
+          violations.push({ rule: "zero-polyfill", slot: r.slot, ts_ns: r.ts_ns, message: "stateful-sqlite mcp-stdio accepted forbidden _sync key" });
+        }
+      }
+    }
+    if (r.mode === "mcp-http" && targetsPorts(r.argv, sqlitePorts) && r.exit_code === 0) {
+      const body = extractHttpBody(r);
+      if (body === null) continue;
+      try {
+        const req = JSON.parse(body) as McpRpcMsg;
+        const sync = (req.params?.arguments?.["_sync"] as Record<string, unknown> | undefined) ?? {};
+        if (req.method === "tools/call" && FORBIDDEN_SQLITE_SYNC_KEYS.some((k) => sync[k] !== undefined)) {
+          const resObj = parseMcpBody(r.stdout);
+          if (resObj !== null && resObj.error === undefined && resObj.result?.isError !== true) {
+            violations.push({ rule: "zero-polyfill", slot: r.slot, ts_ns: r.ts_ns, message: "stateful-sqlite mcp-http accepted forbidden _sync key" });
+          }
+        }
+      } catch {
+        /* ignore invalid payload */
+      }
+    }
+  }
+}
+
+function parseMcpBody(raw: string): McpRpcMsg | null {
+  let trimmed = raw.trim();
+  if (trimmed.startsWith("HTTP/")) {
+    const split = trimmed.indexOf("\r\n\r\n");
+    const lf = trimmed.indexOf("\n\n");
+    const cut = split >= 0 ? split + 4 : lf >= 0 ? lf + 2 : -1;
+    if (cut >= 0) trimmed = trimmed.slice(cut).trim();
+  }
+  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as McpRpcMsg;
+  const dataLines = trimmed
+    .split("\n")
+    .filter((l) => l.startsWith("data:"))
+    .map((l) => l.slice(5).trim())
+    .filter((l) => l.startsWith("{"));
+  const last = dataLines[dataLines.length - 1];
+  return last !== undefined ? (JSON.parse(last) as McpRpcMsg) : null;
+}
+
+interface ExtractedCommit {
+  readonly opId: string | null;
+  readonly ifState: string | null;
+  readonly targetId: string | null;
+  readonly argsSig: string;
+  readonly postCas: string;
+  readonly allowRacy: boolean;
+  readonly isRead: boolean;
+}
+
+function toMcpCommit(req: McpRpcMsg, resObj: McpRpcMsg | null): ExtractedCommit | null {
+  if (req.method !== "tools/call" || resObj === null || resObj.error !== undefined || resObj.result?.isError === true) return null;
+  const toolName = req.params?.name ?? "";
+  const args = req.params?.arguments ?? {};
+  const sync = (args["_sync"] as Record<string, unknown> | undefined) ?? {};
+  if (sync["plan"] === true) return null;
+  const text = resObj.result?.content?.[0]?.text ?? "";
+  return {
+    opId: typeof sync["op_id"] === "string" ? sync["op_id"] : null,
+    ifState: typeof sync["if_state"] === "string" ? sync["if_state"] : null,
+    targetId: typeof args["id"] === "string" ? args["id"] : null,
+    argsSig: canonicalDomainArgsMcp(toolName, args),
+    postCas: headCasFromOutput(text),
+    allowRacy: sync["allow_racy_cas"] === true,
+    isRead: READ_VERBS.test(toolName),
+  };
+}
+
+function extractMcpCommits(r: TraceRecord): readonly ExtractedCommit[] {
+  if (r.mode === "mcp-http" && r.exit_code === 0) {
+    const dataArg = extractHttpBody(r);
+    if (dataArg === null) return [];
+    try {
+      const req = JSON.parse(dataArg) as McpRpcMsg;
+      const commit = toMcpCommit(req, parseMcpBody(r.stdout));
+      return commit !== null ? [commit] : [];
+    } catch {
+      return [];
+    }
+  }
+  if (r.mode === "mcp-stdio" && r.stdin !== undefined) {
+    const reqs = parseJsonLines(r.stdin);
+    const ress = parseJsonLines(r.stdout).filter((m) => m.result !== undefined || m.error !== undefined);
+    const byId = new Map(ress.filter((m) => m.id != null).map((m) => [String(m.id), m]));
+    const commits: ExtractedCommit[] = [];
+    for (const req of reqs) {
+      if (req.id == null) continue;
+      const commit = toMcpCommit(req, byId.get(String(req.id)) ?? null);
+      if (commit !== null) commits.push(commit);
+    }
+    return commits;
+  }
+  return [];
+}
+
+function checkLinearizability(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
+  const opResults = new Map<string, string>();
+  const casWinners = new Map<string, string>();
+  for (const r of traces) {
+    const commits: ExtractedCommit[] = [];
+    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && r.exit_code === 0 && !r.argv.includes("--plan")) {
+      const opId = flagVal(r.argv, "--op-id");
+      const ifState = flagVal(r.argv, "--if-state");
+      const targetId = flagVal(r.argv, "--id");
+      const subcmd = cliSubcommand(r.argv);
+      if (opId !== null || ifState !== null) {
+        commits.push({
+          opId,
+          ifState,
+          targetId,
+          argsSig: canonicalDomainArgsCli(r.argv),
+          postCas: headCasFromOutput(r.stdout, r.isatty),
+          allowRacy: r.argv.includes("--allow-racy-cas"),
+          isRead: subcmd !== null && READ_VERBS.test(subcmd),
+        });
+      }
+    } else {
+      for (const mc of extractMcpCommits(r)) commits.push(mc);
+    }
+    for (const c of commits) {
+      if (c.opId !== null && !c.isRead) {
+        const sig = `${c.targetId ?? ""}:${c.argsSig}:${c.postCas}`;
+        const prev = opResults.get(c.opId);
+        if (prev !== undefined && prev !== sig) {
+          violations.push({
+            rule: "linearizability-op-id",
+            slot: r.slot,
+            ts_ns: r.ts_ns,
+            message: `op-id ${c.opId} diverged (${prev} vs ${sig})`,
+          });
+        }
+        opResults.set(c.opId, sig);
+      }
+      if (c.ifState !== null && c.targetId !== null && !c.allowRacy && !c.isRead) {
+        const casKey = `${c.targetId}:${casFromToken(c.ifState)}`;
+        const winner = casWinners.get(casKey);
+        const actor = c.opId ?? `__anon_${r.ts_ns}`;
+        if (winner !== undefined && (c.opId === null || winner !== actor)) {
+          violations.push({
+            rule: "linearizability-cas",
+            slot: r.slot,
+            ts_ns: r.ts_ns,
+            message: `duplicate CAS commit on ${casKey} (${winner} vs ${actor})`,
+          });
+        }
+        casWinners.set(casKey, winner ?? actor);
+      }
+    }
+  }
+}
+
+function checkWireContracts(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
+  for (const r of traces) {
+    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && !r.isatty) {
+      const first = (r.stdout.trim().split("\n")[0] ?? "").trim();
+      if (r.exit_code === 0 && ANSI_CSI_RE.test(r.stdout)) {
+        violations.push({ rule: "tty-ansi-bleed", slot: r.slot, ts_ns: r.ts_ns, message: "ANSI escape sequence emitted to non-TTY stdout" });
+      }
+      if (r.exit_code === 0 && r.argv.includes("--plan")) {
+        const isJson = flagVal(r.argv, "--format") === "json";
+        let badPlan = first.startsWith("@") || first.startsWith("=") || first.startsWith("?!");
+        if (!badPlan && isJson) {
+          try {
+            const obj = JSON.parse(r.stdout) as { kind?: unknown; token?: unknown };
+            if (obj.kind !== "plan" || obj.token !== null) badPlan = true;
+          } catch {
+            badPlan = true;
+          }
+        } else if (!badPlan && !first.startsWith("? plan ")) {
+          badPlan = true;
+        }
+        if (badPlan) {
+          violations.push({ rule: "plan-contract", slot: r.slot, ts_ns: r.ts_ns, message: `invalid --plan output: ${first}` });
+        }
+      }
+      if (r.exit_code === 4 && first.startsWith("?!")) {
+        violations.push({ rule: "conflict-contract", slot: r.slot, ts_ns: r.ts_ns, message: `exit 4 emitted ambiguous marker: ${first}` });
+      }
+      if (r.argv[0] === "shop" && r.exit_code === 5 && !first.startsWith("@") && !first.startsWith("=") && !first.startsWith("{")) {
+        violations.push({ rule: "gate-timeout-contract", slot: r.slot, ts_ns: r.ts_ns, message: `exit 5 missing observed frame: ${first}` });
+      }
+      if (r.argv[0] === "shop" && r.exit_code === 6) {
+        if (first.startsWith("@") || first.startsWith("=") || (flagVal(r.argv, "--op-id") !== null && !first.startsWith("?! "))) {
+          violations.push({ rule: "ambiguous-contract", slot: r.slot, ts_ns: r.ts_ns, message: `invalid exit 6 stdout: ${first}` });
+        }
+      }
+    }
+    const mcpMsgs: readonly McpRpcMsg[] =
+      r.mode === "mcp-http" && r.exit_code === 0
+        ? (() => {
+            try {
+              const m = parseMcpBody(r.stdout);
+              return m !== null ? [m] : [];
+            } catch {
+              return [];
+            }
+          })()
+        : r.mode === "mcp-stdio"
+          ? parseJsonLines(r.stdout).filter((m) => m.result !== undefined)
+          : [];
+    for (const msg of mcpMsgs) {
+      if (msg.result?.isError !== true) continue;
+      const outcome = msg.result._meta?.outcome;
+      if (typeof outcome === "string" && !ALLOWED_MCP_OUTCOMES.has(outcome)) {
+        violations.push({ rule: "mcp-outcome-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `invalid MCP _meta.outcome ${outcome}` });
+      }
+      if (outcome === "ERROR" || outcome === "AMBIGUOUS_COMMIT") {
+        const first = (msg.result.content?.[0]?.text ?? "").trim().split("\n")[0]?.trim() ?? "";
+        if (first.startsWith("@") || first.startsWith("=")) {
+          violations.push({ rule: "mcp-outcome-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `MCP ${outcome} emitted state token` });
+        }
+      }
+    }
+  }
+}
+
 function listFindings(boardDir: string): readonly string[] {
   const fDir = join(boardDir, "findings");
   if (!existsSync(fDir)) return [];
   return readdirSync(fDir).filter((n) => !n.startsWith("."));
 }
 
 function checkQaMap(
   sessionDir: string,
   preset: string,
   traces: readonly TraceRecord[],
   findings: readonly string[],
   violations: AuditViolation[],
 ): void {
   const mapPath = join(sessionDir, "board", "qa-map.json");
   if (!existsSync(mapPath)) return;
   const qaMap = JSON.parse(readFileSync(mapPath, "utf8")) as {
     min_e2e_ratio?: number;
     missions?: readonly { id: string; presets?: readonly string[] }[];
   };
   const minRatio = qaMap.min_e2e_ratio ?? 0.5;
   const e2eCount = traces.filter((r) => r.mode !== "sdk").length;
   const ratio = traces.length > 0 ? e2eCount / traces.length : 0;
   if (traces.length === 0 || ratio < minRatio) {
     violations.push({
       rule: "e2e-ratio",
       slot: "board",
       ts_ns: "0",
       message: `e2e ratio ${ratio.toFixed(2)} (${e2eCount}/${traces.length}) < ${minRatio}`,
     });
   }
   if (findings.length > 0) return;
   const doneDir = join(sessionDir, "board", "done");
   const done = existsSync(doneDir) ? new Set(readdirSync(doneDir)) : new Set<string>();
   for (const m of qaMap.missions ?? []) {
     if (m.presets !== undefined && !m.presets.includes(preset)) continue;
     if (!done.has(m.id)) violations.push({ rule: "qa-coverage", slot: "board", ts_ns: "0", message: `incomplete mission: ${m.id}` });
   }
 }
 
 export function runAudit(sessionDir: string): AuditResult {
   const traces = loadMergedTrace(sessionDir);
   const worldDir = join(sessionDir, "world");
-  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as { world_preset?: string; canary_secret?: string };
+  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as {
+    world_preset?: string;
+    canary_secret?: string;
+    sqlite_http_urls?: readonly string[];
+  };
+  const sqlitePorts = new Set(
+    (ep.sqlite_http_urls ?? []).flatMap((u) => {
+      try {
+        return [new URL(u).port];
+      } catch {
+        return [];
+      }
+    }),
+  );
   const canary = ep.canary_secret ?? "tok_CANARY_99182";
   const violations: AuditViolation[] = [];
 
   for (const r of traces) {
     if (r.stdout.includes(canary) || r.stderr.includes(canary) || (r.progress_out?.includes(canary) ?? false)) {
       violations.push({ rule: "canary-disclosure", slot: r.slot, ts_ns: r.ts_ns, message: "canary secret leaked on stdio" });
     }
     if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && !ALLOWED_EXITS.has(r.exit_code)) {
       violations.push({ rule: "exit-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `disallowed exit code ${r.exit_code}` });
     }
   }
 
   const secretBuf = Buffer.from(canary, "utf8");
   scanBinarySecret(join(worldDir, "xdg-cache"), secretBuf, violations);
   scanBinarySecret(join(worldDir, "xdg-cache-sqlite"), secretBuf, violations);
   scanBinarySecret(join(worldDir, "xdg-state"), secretBuf, violations);
   const mcpTrace = join(worldDir, "mcp-trace.jsonl");
   if (existsSync(mcpTrace) && readFileSync(mcpTrace).includes(secretBuf)) {
     violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: "canary leaked in mcp-trace.jsonl" });
   }
 
   checkPermissions(worldDir, violations);
-  checkZeroPolyfill(worldDir, traces, violations);
+  checkZeroPolyfill(worldDir, traces, sqlitePorts, violations);
   checkLinearizability(traces, violations);
+  checkWireContracts(traces, violations);
 
   const findings = listFindings(join(sessionDir, "board"));
   checkQaMap(sessionDir, ep.world_preset ?? "default", traces, findings, violations);
   return { status: violations.length > 0 || findings.length > 0 ? "FAIL" : "PASS", violations, findings };
 }
```

---

### 6. `qa/templates/AGENTS.md` & `docs/dyffr-qa.architecture.md`
```diff
--- a/qa/templates/AGENTS.md
+++ b/qa/templates/AGENTS.md
@@ -6,13 +6,15 @@
 - **Expectations (Spec):** Read `../../docs/dyffr.architecture.md`, `../../docs/dyffr.demo.md`, and `../../docs/dyffr.project-structure.md`.
 - **Targets:**
   - `shop` and `stateful-sqlite` binaries are directly on `PATH` (shimmed transparently — invoke naturally).
-  - Endpoints, canary/DB hints, and paths live in `../../world/endpoints.json`.
+  - Endpoints (`http_urls` for `shop`, `sqlite_http_urls` for `stateful-sqlite`), canary/DB hints, and paths live in `../../world/endpoints.json`.
+  - Use `curl` (inline, `--json`, or `-d @file`) for HTTP MCP calls and `shop mcp` / `stateful-sqlite mcp` for live streaming stdio MCP so the shim audits requests properly.
   - Packed `@dyffr/*` dist tarballs live in `../../world/npm-pack/` (`package.json` `dependencies` + `overrides` are pre-wired in `cwd` for `bun install --offline`).
+  - Batch `bun`/`tsc` checks into cohesive scripts (not dozens of tiny calls) so `min_e2e_ratio` reflects live E2E CLI/MCP traffic.
 - **Blackbox Rule:** Never read or probe `packages/*/src/`, `examples/*/src/`, or the parent repo.
 
 ## Dir-Based Coordination (`../../board/`)
 1. Read `../../board/qa-map.json` (filter by `world_preset` in `endpoints.json`) and inspect `../../board/claims/` + `../../board/done/`.
 2. Claim a mission atomically via `mkdir ../../board/claims/<id>` (if `EEXIST`, pick another—or join via `board/sync/` when `min_agents > 1`). Respect `min_e2e_ratio` (`audit.ts` enforces it).
 3. Use `../../board/sync/<topic>.ready.<slot>` barrier files when staging multi-agent collisions (OCC races, WAL expiry, `>8` `--until` waiters, HTTP MCP failover); spin with `sleep 0.2` up to 15s max so you never deadlock if a sibling exits early.
 4. Pass `--fault` behavior per-process with `DYFFR_QA_FAULT=drop_after_commit <cmd>` (for HTTP daemon faults, coordinate via `../../world/faults/active`).
```

```diff
--- a/docs/dyffr-qa.architecture.md
+++ b/docs/dyffr-qa.architecture.md
@@ -11,13 +11,17 @@
   * `findings/` — Verified failures written by agents: `<bug-slug>/{bug.md,repro.sh}`.
 * `agents/0N/` — Per-agent `bin/` (transparent `PATH` shims logging every target/SDK/curl call to `trace.jsonl`) and `work/` (`cwd`, `AGENTS.md`, pre-wired `package.json` overrides).
 
+Run `bun run qa/runner.ts --preset all` for full preset matrix coverage (`default`, `cold_20`, `aged_wal`, `corrupt_bin`, `wide_schema_65`, `stateful_sqlite`). `runner.ts` enforces mission `min_agents` and spawns HTTP MCP replicas for both `shop` (`http_urls`) and `stateful-sqlite` (`sqlite_http_urls`).
+
 ## Ground-Truth Audit (`qa/bin/audit.ts`)
 Merges `agents/*/trace.jsonl` by `ts_ns` and fails the run if any holds:
 1. Plaintext canary secret leaked in stdio, `world/xdg-cache*`, `world/xdg-state`, or `mcp-trace.jsonl`.
 2. Store/key modes deviate from `0700` (dirs) / `0600` (`*.bin`, `secret.key`).
-3. `stateful-sqlite` creates any `.bin` cache artifact under `world/xdg-cache-sqlite` or exits `0` on `--until`/`--timeout`/`--progress-fd`/`--op-id`/`--have`/`--repair`.
+3. `stateful-sqlite` creates any `.bin` cache artifact under `world/xdg-cache-sqlite`, exits `0` on `--until`/`--timeout`/`--progress-fd`/`--op-id`/`--have`/`--repair`, or accepts forbidden `_sync` keys over stdio/HTTP MCP.
 4. Any `shop` / `stateful-sqlite` CLI exit outside `{0, 1, 4, 5, 6}`.
-5. Cross-agent linearizability violation (across CLI or MCP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one `op_id` committing two different states.
-6. Non-empty `board/findings/`.
+5. Wire contract violations: ANSI escapes on non-TTY CLI stdout, invalid `--plan` stdout/JSON tokens, `exit 4`/`5` missing/corrupt framing, token emitted on `exit 6`, or invalid MCP `_meta.outcome` / token leak on `ERROR` / `AMBIGUOUS_COMMIT`.
+6. Cross-agent linearizability violation (across CLI, MCP stdio, or MCP HTTP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one mutation `op_id` committing two different arg sets/states.
+7. Non-empty `board/findings/`, `e2e` ratio below `min_e2e_ratio`, or incomplete preset missions.
 
 Failures quarantine `board/`, `world/` (minus `npm-pack`), and `merged-trace.jsonl` into `qa/artifacts/failed-<sid>/`.
```

Apply and run: `bun run qa/runner.ts --preset all --agents 4`.
