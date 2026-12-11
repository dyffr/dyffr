Run these from repo root. Deletes the 1,500+ LOC of theatrical shims/tag-bingo/minimizer and replaces `qa/` with 4 primitive files (`shim.ts`, `world-seed.ts`, `audit.ts`, `runner.ts`) + `AGENTS.md` + updated `docs/dyffr-qa.architecture.md`.

### 1. Purge the Theater

```bash
rm -rf qa/qa-map
git rm -rf --ignore-unmatch \
  qa/qa-map \
  qa/agent-shim.ts \
  qa/types.ts \
  qa/bin/audit-checks.ts \
  qa/bin/audit-world.ts \
  qa/bin/json-io.ts \
  qa/bin/minimize.ts \
  qa/bin/exec_target \
  qa/bin/exec-target.ts
mkdir -p qa/bin qa/templates
```

---

### 2. Transparent `PATH` Shim (`qa/bin/shim.ts`)
Zero `--mode`/`--qa-tag` flags, zero global `faults/active` clobbering, isolates `stateful-sqlite` cache, preserves PTY when `stdout.isTTY`, logs raw calls to `QA_TRACE_FILE`.

```bash
cat <<'EOF' > qa/bin/shim.ts
import { spawn as nodeSpawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

type InvokeMode = "cli" | "mcp-stdio" | "mcp-http" | "sdk";

function resolveRealBin(cmd: string, worldDir: string): string {
  if (cmd === "shop" || cmd === "stateful-sqlite") return join(worldDir, "bin", cmd);
  if (cmd === "bun") return process.env["QA_REAL_BUN"] ?? "bun";
  if (cmd === "tsc") return process.env["QA_REAL_TSC"] ?? "tsc";
  if (cmd === "curl") return process.env["QA_REAL_CURL"] ?? "curl";
  return cmd;
}

function inferMode(cmd: string, args: readonly string[]): InvokeMode {
  if (cmd === "bun" || cmd === "tsc") return "sdk";
  if (cmd === "curl") return "mcp-http";
  if ((cmd === "shop" || cmd === "stateful-sqlite") && args[0] === "mcp") return "mcp-stdio";
  return "cli";
}

function quotePosix(arg: string): string {
  return `'${arg.replaceAll("'", "'\"'\"'")}'`;
}

function buildArgv(realBin: string, args: readonly string[], isPty: boolean): readonly string[] {
  if (!isPty) return [realBin, ...args];
  if (process.platform === "darwin") return ["script", "-q", "/dev/null", realBin, ...args];
  return ["script", "-q", "-e", "-c", [realBin, ...args].map(quotePosix).join(" "), "/dev/null"];
}

function buildEnv(cmd: string, worldDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env["XDG_CACHE_HOME"] = cmd === "stateful-sqlite" ? join(worldDir, "xdg-cache-sqlite") : join(worldDir, "xdg-cache");
  env["XDG_STATE_HOME"] = join(worldDir, "xdg-state");
  env["DYFFR_QA_WORLD"] = worldDir;
  env["DYFFR_QA_DB"] = join(worldDir, "db");
  env["DYFFR_QA_ENDPOINTS"] = join(worldDir, "endpoints.json");
  env["TZ"] = "UTC";
  return env;
}

function hasProgressFd3(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--progress-fd" && args[i + 1] === "3") return true;
    if (args[i] === "--progress-fd=3") return true;
  }
  return false;
}

async function runFd3(
  argv: readonly string[],
  env: Record<string, string>,
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number; readonly progressOut: string }> {
  return new Promise((resolveDone, rejectDone) => {
    const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd: process.cwd(), env, stdio: ["inherit", "pipe", "pipe", "pipe"] });
    const collect = (s: NodeJS.ReadableStream | NodeJS.WritableStream | null): Promise<string> =>
      s === null
        ? Promise.resolve("")
        : new Promise((res, rej) => {
            const chunks: Buffer[] = [];
            s.on("data", (c: Buffer) => chunks.push(c));
            s.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
            s.on("error", rej);
          });
    const all = Promise.all([collect(child.stdout), collect(child.stderr), collect(child.stdio[3] ?? null)]);
    child.on("error", rejectDone);
    child.on("close", (code) => void all.then(([stdout, stderr, progressOut]) => resolveDone({ stdout, stderr, exitCode: code ?? 1, progressOut })));
  });
}

async function main(): Promise<number> {
  const cmd = process.argv[2] ?? "";
  const args = process.argv.slice(3);
  if (cmd.length === 0) return 2;
  const worldDir = process.env["QA_WORLD_DIR"] ?? "";
  const traceFile = process.env["QA_TRACE_FILE"] ?? "";
  const slot = process.env["QA_SLOT"] ?? "00";
  const isPty = Boolean(process.stdout.isTTY);
  const realBin = resolveRealBin(cmd, worldDir);
  const spawnArgv = buildArgv(realBin, args, isPty);
  const env = buildEnv(cmd, worldDir);
  const tsNs = process.hrtime.bigint().toString();

  let stdout = "";
  let stderr = "";
  let exitCode = 1;
  let progressOut: string | undefined;

  if (!isPty && hasProgressFd3(args)) {
    const res = await runFd3(spawnArgv, env);
    stdout = res.stdout;
    stderr = res.stderr;
    exitCode = res.exitCode;
    progressOut = res.progressOut;
  } else {
    const proc = Bun.spawn([...spawnArgv], { cwd: process.cwd(), env, stdin: "inherit", stdout: "pipe", stderr: "pipe" });
    [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  }

  if (traceFile.length > 0) {
    mkdirSync(dirname(traceFile), { recursive: true });
    const rec = {
      ts_ns: tsNs,
      slot,
      mode: inferMode(cmd, args),
      isatty: isPty,
      fault: env["DYFFR_QA_FAULT"] ?? null,
      argv: [cmd, ...args],
      stdout,
      stderr,
      exit_code: exitCode,
      ...(progressOut !== undefined ? { progress_out: progressOut } : {}),
    };
    appendFileSync(traceFile, `${JSON.stringify(rec)}\n`, "utf8");
  }

  if (stdout.length > 0) process.stdout.write(stdout);
  if (stderr.length > 0) process.stderr.write(stderr);
  return exitCode;
}

if (import.meta.main) {
  process.exit(await main());
}
EOF
```

---

### 3. Clean World Seeder (`qa/bin/world-seed.ts`)
Builds both `shop` & `stateful-sqlite`, packs all 12 `@dyffr/*` tarballs, stops pre-creating `secret.key` so cold `0600` creation is tested, allocates ephemeral HTTP MCP ports, and waits until sockets accept connections.

```bash
cat <<'EOF' > qa/bin/world-seed.ts
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { type AddressInfo, createConnection, createServer } from "node:net";
import { join } from "node:path";
import type { Subprocess } from "bun";

export type WorldPreset = "default" | "cold_20" | "aged_wal" | "corrupt_bin" | "wide_schema_65" | "stateful_sqlite";
export type DaemonProc = Subprocess<"ignore" | "pipe", "pipe", "pipe">;

const PACK_PACKAGES: readonly string[] = [
  "contracts",
  "viewsig",
  "codec",
  "merkle",
  "store",
  "store-redis",
  "store-s3",
  "wal",
  "gate",
  "cli",
  "mcp",
  "sdk",
];

type SeedRow = readonly [string, string, "vip" | "std", string, string, string, string, number, number, number, string, string];

function buildOrders(canary: string): readonly Record<string, unknown>[] {
  const core: readonly SeedRow[] = [
    ["ord-001", "alice", "vip", "NYC", "10001", "leave", "sku-9", 1, 50, 25, canary, "req_a81f"],
    ["ord-002", "bob", "std", "SF", "94102", "gate", "sku-4", 2, 20, 40, "tok_bob_002", "req_c92b"],
    ["ord-003", "carl", "std", "TX", "73301", "dock", "sku-8", 1, 45, 35, "tok_carl_003", "req_d10e"],
    ["ord-004", "dana", "std", "LA", "90001", "desk", "sku-2", 1, 80, 18, "tok_dana_004", "req_f41a"],
  ];
  const rows = [...core];
  for (let i = 1; i <= 16; i++) {
    const n = String(i).padStart(2, "0");
    rows.push([`spam-${n}`, `spammer-${n}`, "std", "ORD", "60601", "bulk", "sku-1", 1, 5, 60, `tok_spam_${n}`, `req_s${n}`]);
  }
  return rows.map(([id, customer, tier, city, zip, note, sku, qty, price, etaMin, cardToken, reqId]) => ({
    id,
    customer,
    tier,
    status: "pending",
    ship: { city, zip, note },
    items: { [sku]: { sku, qty, price } },
    etaMin,
    updatedAt: "2026-01-01T00:00:00.000Z",
    cardToken,
    reqId,
  }));
}

async function execChecked(cmd: readonly string[], cwd: string, env?: Record<string, string>): Promise<void> {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...env })) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const proc = Bun.spawn([...cmd], { cwd, env: cleanEnv, stdout: "pipe", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`world-seed failed (${cmd.join(" ")}): ${stderr}`);
}

function targetEnv(worldDir: string, fault: string | null): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env["XDG_CACHE_HOME"] = join(worldDir, "xdg-cache");
  env["XDG_STATE_HOME"] = join(worldDir, "xdg-state");
  env["DYFFR_QA_WORLD"] = worldDir;
  env["DYFFR_QA_DB"] = join(worldDir, "db");
  env["DYFFR_QA_ENDPOINTS"] = join(worldDir, "endpoints.json");
  env["TZ"] = "UTC";
  if (fault !== null) env["DYFFR_QA_FAULT"] = fault;
  return env;
}

async function seedAgedWal(worldDir: string): Promise<void> {
  const shop = join(worldDir, "bin", "shop");
  const cold = Bun.spawn([shop, "orders"], { cwd: worldDir, env: targetEnv(worldDir, null), stdout: "pipe", stderr: "pipe" });
  if ((await cold.exited) !== 0) throw new Error(`seedAgedWal: cold read failed: ${await new Response(cold.stderr).text()}`);

  const activeFault = join(worldDir, "faults", "active");
  writeFileSync(activeFault, "drop_after_commit", "utf8");
  const writeProc = Bun.spawn([shop, "updateOrder", "--id", "ord-001", "--status", "packed", "--op-id", "op-aged-001"], {
    cwd: worldDir,
    env: targetEnv(worldDir, "drop_after_commit"),
    stdout: "pipe",
    stderr: "pipe",
  });
  const writeCode = await writeProc.exited;
  writeFileSync(activeFault, "", "utf8");
  if (writeCode !== 6) throw new Error(`seedAgedWal: expected exit 6, got ${writeCode}`);

  const agedSec = Math.floor(Date.now() / 1000) - 22;
  const intentsDir = join(worldDir, "xdg-cache", "shop", "dyffr", "intents");
  if (existsSync(intentsDir)) {
    for (const entry of readdirSync(intentsDir, { withFileTypes: true, recursive: true })) {
      if (entry.isFile() && entry.name.endsWith(".bin")) utimesSync(join(entry.parentPath, entry.name), agedSec, agedSec);
    }
  }
}

function corruptBins(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
    const full = join(entry.parentPath, entry.name);
    const bytes = new Uint8Array(readFileSync(full));
    if (bytes.length > 8) {
      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
      writeFileSync(full, bytes, { mode: 0o600 });
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

async function waitPort(port: number, proc: DaemonProc): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`mcp http exited early (${proc.exitCode}): ${await new Response(proc.stderr).text()}`);
    const ok = await new Promise<boolean>((res) => {
      const sock = createConnection({ host: "127.0.0.1", port }, () => {
        sock.destroy();
        res(true);
      });
      sock.on("error", () => {
        sock.destroy();
        res(false);
      });
    });
    if (ok) return;
    await Bun.sleep(40);
  }
  throw new Error(`mcp http port ${port} timed out`);
}

export async function prepareWorld(repoRoot: string, worldDir: string, preset: WorldPreset, canary: string): Promise<void> {
  rmSync(worldDir, { recursive: true, force: true });
  for (const d of ["bin", "npm-pack", "xdg-cache", "xdg-cache-sqlite", "xdg-state", "db", "faults"]) {
    mkdirSync(join(worldDir, d), { recursive: true, mode: 0o700 });
  }
  writeFileSync(join(worldDir, "db", "orders.json"), JSON.stringify(buildOrders(canary), null, 2), "utf8");
  if (preset === "wide_schema_65") {
    const attributes = Array.from({ length: 65 }, (_, i) => `attr_${String(i + 1).padStart(2, "0")}`);
    writeFileSync(join(worldDir, "db", "wide-schema.json"), JSON.stringify({ attributes }, null, 2), "utf8");
  }

  const bunBin = process.execPath;
  if (preset !== "stateful_sqlite") {
    const shopBin = join(worldDir, "bin", "shop");
    await execChecked([bunBin, "build", "--compile", "examples/shop/src/index.ts", "--outfile", shopBin], repoRoot);
    chmodSync(shopBin, 0o555);
  }
  if (preset === "default" || preset === "stateful_sqlite") {
    const sqliteBin = join(worldDir, "bin", "stateful-sqlite");
    await execChecked([bunBin, "build", "--compile", "examples/stateful-sqlite/src/index.ts", "--outfile", sqliteBin], repoRoot);
    chmodSync(sqliteBin, 0o555);
  }

  await execChecked([bunBin, "run", "scripts/build-packages.ts"], repoRoot);
  const overrides: Record<string, string> = {};
  for (const pkg of PACK_PACKAGES) {
    const pkgDir = join(repoRoot, "packages", pkg);
    if (!existsSync(pkgDir)) continue;
    const dest = join(worldDir, "npm-pack", `dyffr-${pkg}.tgz`);
    await execChecked([bunBin, "pm", "pack", "--filename", dest], pkgDir);
    if (existsSync(dest)) {
      chmodSync(dest, 0o444);
      overrides[`@dyffr/${pkg}`] = `file:${dest}`;
    }
  }
  writeFileSync(join(worldDir, "npm-pack", "overrides.json"), JSON.stringify(overrides, null, 2), "utf8");

  if (preset === "aged_wal") await seedAgedWal(worldDir);
  if (preset === "corrupt_bin") {
    await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
    corruptBins(join(worldDir, "xdg-cache"));
  }

  writeFileSync(
    join(worldDir, "endpoints.json"),
    JSON.stringify(
      {
        world_preset: preset,
        canary_secret: canary,
        shop_bin: join(worldDir, "bin", "shop"),
        sqlite_bin: join(worldDir, "bin", "stateful-sqlite"),
        npm_pack: join(worldDir, "npm-pack"),
        http_urls: [] as string[],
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
  if (!existsSync(shopBin)) return [];
  const logPath = join(worldDir, "mcp-trace.jsonl");
  writeFileSync(logPath, "", "utf8");

  const procs: DaemonProc[] = [];
  const urls: string[] = [];
  for (let i = 0; i < 2; i++) {
    const port = await freePort();
    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
      cwd: worldDir,
      env: { ...targetEnv(worldDir, null), DYFFR_QA_LOG: logPath },
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    await waitPort(port, proc);
    urls.push(`http://127.0.0.1:${port}/mcp`);
  }

  const epPath = join(worldDir, "endpoints.json");
  const cur = JSON.parse(readFileSync(epPath, "utf8")) as Record<string, unknown>;
  writeFileSync(epPath, JSON.stringify({ ...cur, http_urls: urls }, null, 2), "utf8");
  return procs;
}
EOF
```

---

### 4. Ground-Truth Backstop Auditor (`qa/bin/audit.ts`)
Only checks un-gameable invariants: canary bytes in binary cache/state/stdio, store permissions, zero-polyfill isolation on `stateful-sqlite`, CLI exit lattice `{0,1,4,5,6}`, cross-agent linearizability across CLI **and** MCP (fixing same-`op-id` retries), and `board/findings/`.

```bash
cat <<'EOF' > qa/bin/audit.ts
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface TraceRecord {
  readonly ts_ns: string;
  readonly slot: string;
  readonly mode: string;
  readonly isatty: boolean;
  readonly fault: string | null;
  readonly argv: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
  readonly exit_code: number;
}

export interface AuditViolation {
  readonly rule: string;
  readonly slot: string;
  readonly ts_ns: string;
  readonly message: string;
}

export interface AuditResult {
  readonly status: "PASS" | "FAIL";
  readonly violations: readonly AuditViolation[];
  readonly findings: readonly string[];
}

const ALLOWED_EXITS: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);

function flagVal(argv: readonly string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === flag) return argv[i + 1] ?? null;
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return null;
}

function casFromToken(token: string): string {
  const noView = token.split("~")[0] ?? "";
  const idx = noView.indexOf(":");
  return idx >= 0 ? noView.slice(idx + 1) : noView;
}

function headCasFromOutput(text: string): string {
  const first = (text.trim().split("\n")[0] ?? "").trim();
  if (first.startsWith("@")) return casFromToken(first.slice(1));
  if (first.startsWith("=:")) return first.slice(2);
  return first;
}

export function loadMergedTrace(sessionDir: string): readonly TraceRecord[] {
  const agentsDir = join(sessionDir, "agents");
  if (!existsSync(agentsDir)) return [];
  const out: TraceRecord[] = [];
  for (const d of readdirSync(agentsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const file = join(agentsDir, d.name, "trace.jsonl");
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim().length === 0) continue;
      try {
        out.push(JSON.parse(line) as TraceRecord);
      } catch {
        /* ignore malformed trailing line */
      }
    }
  }
  return out.toSorted((a, b) => (BigInt(a.ts_ns) < BigInt(b.ts_ns) ? -1 : BigInt(a.ts_ns) > BigInt(b.ts_ns) ? 1 : 0));
}

function scanBinarySecret(dir: string, secretBuf: Buffer, violations: AuditViolation[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    if (readFileSync(full).includes(secretBuf)) {
      violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: `canary leaked in ${full}` });
    }
  }
}

function checkPermissions(worldDir: string, violations: AuditViolation[]): void {
  const check = (p: string, expected: number, label: string): void => {
    if (!existsSync(p)) return;
    const mode = statSync(p).mode & 0o777;
    if (mode !== expected) {
      violations.push({ rule: "permissions", slot: "world", ts_ns: "0", message: `${label} mode 0${mode.toString(8)} != 0${expected.toString(8)}` });
    }
  };
  check(join(worldDir, "xdg-cache"), 0o700, "xdg-cache");
  check(join(worldDir, "xdg-state"), 0o700, "xdg-state");
  check(join(worldDir, "xdg-state", "shop", "secret.key"), 0o600, "secret.key");
  const cacheDir = join(worldDir, "xdg-cache");
  if (existsSync(cacheDir)) {
    for (const e of readdirSync(cacheDir, { withFileTypes: true, recursive: true })) {
      const full = join(e.parentPath, e.name);
      if (e.isDirectory()) check(full, 0o700, `cache dir ${e.name}`);
      else if (e.isFile() && e.name.endsWith(".bin")) check(full, 0o600, `cache bin ${e.name}`);
    }
  }
}

function checkZeroPolyfill(preset: string, worldDir: string, traces: readonly TraceRecord[], violations: AuditViolation[]): void {
  const scanDir = preset === "stateful_sqlite" ? join(worldDir, "xdg-cache") : join(worldDir, "xdg-cache-sqlite");
  if (existsSync(scanDir)) {
    for (const e of readdirSync(scanDir, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && e.name.endsWith(".bin")) {
        violations.push({ rule: "zero-polyfill", slot: "world", ts_ns: "0", message: `.bin artifact under stateful-sqlite: ${e.name}` });
      }
    }
  }
  for (const r of traces) {
    if (r.argv[0] !== "stateful-sqlite" || r.mode !== "cli") continue;
    if (["--until", "--op-id", "--have", "--repair"].some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
      violations.push({ rule: "zero-polyfill", slot: r.slot, ts_ns: r.ts_ns, message: `stateful-sqlite accepted polyfill flag (exit=${r.exit_code})` });
    }
  }
}

function extractMcpCommits(r: TraceRecord): { readonly opId: string | null; readonly ifState: string | null; readonly targetId: string | null; readonly postCas: string }[] {
  if (r.mode !== "mcp-http" || r.exit_code !== 0) return [];
  const dataArg = flagVal(r.argv, "--data") ?? flagVal(r.argv, "-d");
  if (dataArg === null) return [];
  try {
    const req = JSON.parse(dataArg) as { method?: string; params?: { arguments?: Record<string, unknown> } };
    if (req.method !== "tools/call") return [];
    const args = req.params?.arguments ?? {};
    const sync = (args["_sync"] as Record<string, unknown> | undefined) ?? {};
    if (sync["plan"] === true) return [];
    const resObj = JSON.parse(r.stdout.trim()) as { result?: { isError?: boolean; content?: readonly { text?: string }[] } };
    if (resObj.result?.isError === true) return [];
    const text = resObj.result?.content?.[0]?.text ?? "";
    return [
      {
        opId: typeof sync["op_id"] === "string" ? sync["op_id"] : null,
        ifState: typeof sync["if_state"] === "string" ? sync["if_state"] : null,
        targetId: typeof args["id"] === "string" ? args["id"] : null,
        postCas: headCasFromOutput(text),
      },
    ];
  } catch {
    return [];
  }
}

function checkLinearizability(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
  const opResults = new Map<string, string>();
  const casWinners = new Map<string, string>(); // key -> first winning opId (or "__anon__")
  for (const r of traces) {
    const commits: { opId: string | null; ifState: string | null; targetId: string | null; postCas: string; allowRacy?: boolean }[] = [];
    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && r.exit_code === 0 && !r.argv.includes("--plan")) {
      const opId = flagVal(r.argv, "--op-id");
      const ifState = flagVal(r.argv, "--if-state");
      const targetId = flagVal(r.argv, "--id");
      if (opId !== null || ifState !== null) {
        commits.push({ opId, ifState, targetId, postCas: headCasFromOutput(r.stdout), allowRacy: r.argv.includes("--allow-racy-cas") });
      }
    } else {
      for (const mc of extractMcpCommits(r)) commits.push(mc);
    }
    for (const c of commits) {
      if (c.opId !== null) {
        const sig = `${c.targetId ?? ""}:${c.postCas}`;
        const prev = opResults.get(c.opId);
        if (prev !== undefined && prev !== sig) {
          violations.push({ rule: "linearizability-op-id", slot: r.slot, ts_ns: r.ts_ns, message: `op-id ${c.opId} diverged (${prev} vs ${sig})` });
        }
        opResults.set(c.opId, sig);
      }
      if (c.ifState !== null && c.targetId !== null && !c.allowRacy) {
        const casKey = `${c.targetId}:${casFromToken(c.ifState)}`;
        const winner = casWinners.get(casKey);
        const actor = c.opId ?? `__anon_${r.ts_ns}`;
        if (winner !== undefined && (c.opId === null || winner !== actor)) {
          violations.push({ rule: "linearizability-cas", slot: r.slot, ts_ns: r.ts_ns, message: `duplicate CAS commit on ${casKey} (${winner} vs ${actor})` });
        }
        casWinners.set(casKey, winner ?? actor);
      }
    }
  }
}

function listFindings(boardDir: string): readonly string[] {
  const fDir = join(boardDir, "findings");
  if (!existsSync(fDir)) return [];
  return readdirSync(fDir).filter((n) => !n.startsWith("."));
}

export function runAudit(sessionDir: string): AuditResult {
  const traces = loadMergedTrace(sessionDir);
  const worldDir = join(sessionDir, "world");
  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as { world_preset?: string; canary_secret?: string };
  const canary = ep.canary_secret ?? "tok_CANARY_99182";
  const preset = ep.world_preset ?? "default";
  const violations: AuditViolation[] = [];

  for (const r of traces) {
    if (r.stdout.includes(canary) || r.stderr.includes(canary)) {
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
  checkZeroPolyfill(preset, worldDir, traces, violations);
  checkLinearizability(traces, violations);

  const findings = listFindings(join(sessionDir, "board"));
  return { status: violations.length > 0 || findings.length > 0 ? "FAIL" : "PASS", violations, findings };
}

if (import.meta.main) {
  const dir = process.argv[2] ?? "";
  if (dir.length === 0) process.exit(2);
  const res = runAudit(dir);
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  process.exit(res.status === "FAIL" ? 1 : 0);
}
EOF
```

---

### 5. Minimal Agent Prompt (`qa/templates/AGENTS.md`)
Points agents directly at `docs/` as the spec, `world/` as targets, and `board/` for atomic dir coordination.

```bash
cat <<'EOF' > qa/templates/AGENTS.md
# Blackbox QA Agent

You are one of several autonomous blackbox QA agents sharing a live `dyffr` sandbox.

## Boundaries
- **Expectations (Spec):** Read `../../docs/dyffr.architecture.md`, `../../docs/dyffr.demo.md`, and `../../docs/dyffr.project-structure.md`.
- **Targets:**
  - `shop` and `stateful-sqlite` binaries are directly on `PATH` (shimmed transparently — invoke naturally).
  - Endpoints, canary/DB hints, and paths live in `../../world/endpoints.json`.
  - Packed `@dyffr/*` dist tarballs live in `../../world/npm-pack/` (`package.json` overrides are pre-wired in `cwd` for `bun add`).
- **Blackbox Rule:** Never read or probe `packages/*/src/`, `examples/*/src/`, or the parent repo.

## Dir-Based Coordination (`../../board/`)
1. Inspect `../../board/claims/` and `../../board/done/` first so you don't repeat what siblings already took.
2. Claim a spec area atomically via `mkdir ../../board/claims/<topic>` (if `EEXIST`, pick another area).
3. Use `../../board/sync/` (barrier/ready files) when staging multi-agent collisions (OCC races, WAL expiry, `>8` `--until` waiters, HTTP MCP failover).
4. Pass `--fault` behavior per-process with `DYFFR_QA_FAULT=drop_after_commit <cmd>` (for HTTP daemon faults, coordinate via `../../world/faults/active`).
5. When clean, move claim to `../../board/done/<topic>` and drop a brief `notes.txt`.
6. **Bug Found:** Verify a standalone `repro.sh` against clean world state, then create `../../board/findings/<bug-slug>/` containing `bug.md` (doc expectation vs actual output) and `repro.sh`.
EOF
```

---

### 6. Clean Runner (`qa/runner.ts`)

```bash
cat <<'EOF' > qa/runner.ts
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadMergedTrace, runAudit } from "./bin/audit";
import { type DaemonProc, prepareWorld, startMcpHttpReplicas, type WorldPreset } from "./bin/world-seed";

const REPO_ROOT = resolve(import.meta.dir, "..");
const QA_ROOT = resolve(REPO_ROOT, "qa");
const SHIM_TS = join(QA_ROOT, "bin", "shim.ts");
const SHIM_CMDS: readonly string[] = ["shop", "stateful-sqlite", "bun", "tsc", "curl"];

function argVal(argv: readonly string[], flag: string): string | null {
  const i = argv.indexOf(flag);
  return i >= 0 ? (argv[i + 1] ?? null) : null;
}

function toPreset(val: string | null): WorldPreset {
  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite") return val;
  return "default";
}

function copyDirClean(src: string, dest: string, exclude?: string): void {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (exclude !== undefined && e.name === exclude) continue;
    const s = join(src, e.name);
    const d = join(dest, e.name);
    if (e.isDirectory()) copyDirClean(s, d, exclude);
    else if (e.isFile()) copyFileSync(s, d);
  }
}

function setupSessionDocs(sessionDir: string): void {
  const srcDocs = join(REPO_ROOT, "docs");
  const dstDocs = join(sessionDir, "docs");
  mkdirSync(dstDocs, { recursive: true });
  for (const e of readdirSync(srcDocs, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    const dest = join(dstDocs, e.name);
    copyFileSync(join(srcDocs, e.name), dest);
    chmodSync(dest, 0o444);
  }
}

function setupAgent(sessionDir: string, worldDir: string, slot: string): string {
  const agentDir = join(sessionDir, "agents", slot);
  const binDir = join(agentDir, "bin");
  const workDir = join(agentDir, "work");
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  mkdirSync(workDir, { recursive: true, mode: 0o700 });

  for (const cmd of SHIM_CMDS) {
    const p = join(binDir, cmd);
    writeFileSync(p, `#!/usr/bin/env bash\nexec "$QA_REAL_BUN" run "$QA_SHIM_TS" "${cmd}" "$@"\n`, "utf8");
    chmodSync(p, 0o755);
  }

  copyFileSync(join(QA_ROOT, "templates", "AGENTS.md"), join(workDir, "AGENTS.md"));
  chmodSync(join(workDir, "AGENTS.md"), 0o444);

  const overridesPath = join(worldDir, "npm-pack", "overrides.json");
  const overrides = existsSync(overridesPath) ? (JSON.parse(readFileSync(overridesPath, "utf8")) as Record<string, string>) : {};
  writeFileSync(join(workDir, "package.json"), JSON.stringify({ name: `qa-slot-${slot}`, private: true, type: "module", overrides }, null, 2), "utf8");
  return workDir;
}

async function runAgent(agentCmd: string, sessionDir: string, worldDir: string, slot: string): Promise<number> {
  const agentDir = join(sessionDir, "agents", slot);
  const workDir = join(agentDir, "work");
  const proc = Bun.spawn(["bash", "-lc", agentCmd], {
    cwd: workDir,
    env: {
      PATH: `${join(agentDir, "bin")}:/usr/local/bin:/usr/bin:/bin`,
      HOME: workDir,
      TERM: process.env["TERM"] ?? "xterm-256color",
      TZ: "UTC",
      QA_SLOT: slot,
      QA_WORLD_DIR: worldDir,
      QA_BOARD_DIR: join(sessionDir, "board"),
      QA_DOCS_DIR: join(sessionDir, "docs"),
      QA_TRACE_FILE: join(agentDir, "trace.jsonl"),
      QA_SHIM_TS: SHIM_TS,
      QA_REAL_BUN: process.execPath,
      QA_REAL_TSC: resolve(REPO_ROOT, "node_modules", ".bin", "tsc"),
      QA_REAL_CURL: Bun.which("curl") ?? "/usr/bin/curl",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  writeFileSync(join(agentDir, "agent.log"), `${stdout}\n${stderr}`, "utf8");
  return code;
}

function quarantineFailure(sessionDir: string, sid: string): void {
  const outDir = join(QA_ROOT, "artifacts", `failed-${sid}`);
  mkdirSync(outDir, { recursive: true });
  copyDirClean(join(sessionDir, "board"), join(outDir, "board"));
  copyDirClean(join(sessionDir, "world"), join(outDir, "world"), "npm-pack");
  const merged = loadMergedTrace(sessionDir).map((r) => JSON.stringify(r)).join("\n");
  writeFileSync(join(outDir, "merged-trace.jsonl"), `${merged}\n`, "utf8");
}

async function main(): Promise<number> {
  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
  if (agentCmd.length === 0) {
    process.stderr.write("runner: QA_AGENT_CMD env var required\n");
    return 1;
  }
  const argv = process.argv.slice(2);
  const preset = toPreset(argVal(argv, "--preset"));
  const count = Math.max(1, Number(argVal(argv, "--agents") ?? "4"));
  const httpMcp = !argv.includes("--no-http") && preset !== "stateful_sqlite";
  const sid = `${Date.now().toString(36)}-${process.pid}`;
  const sessionDir = `/tmp/qa-sessions/${sid}`;
  const worldDir = join(sessionDir, "world");

  let daemons: readonly DaemonProc[] = [];
  try {
    setupSessionDocs(sessionDir);
    for (const sub of ["claims", "done", "sync", "findings"]) mkdirSync(join(sessionDir, "board", sub), { recursive: true });
    await prepareWorld(REPO_ROOT, worldDir, preset, "tok_CANARY_99182");
    daemons = await startMcpHttpReplicas(worldDir, httpMcp);

    const slots = Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, "0"));
    for (const s of slots) setupAgent(sessionDir, worldDir, s);
    await Promise.all(slots.map((s) => runAgent(agentCmd, sessionDir, worldDir, s)));
  } finally {
    for (const d of daemons) d.kill();
  }

  const audit = runAudit(sessionDir);
  if (audit.status === "FAIL") quarantineFailure(sessionDir, sid);
  else rmSync(sessionDir, { recursive: true, force: true });

  process.stdout.write(`${JSON.stringify({ sid, preset, status: audit.status, violations: audit.violations.length, findings: audit.findings })}\n`);
  return audit.status === "FAIL" ? 1 : 0;
}

process.exit(await main());
EOF
```

---

### 7. Update Spec Doc (`docs/dyffr-qa.architecture.md`)

```bash
cat <<'EOF' > docs/dyffr-qa.architecture.md
# `dyffr` Autonomous Blackbox QA Architecture

**Scope:** Blackbox verification of `dyffr` (`ProtocolVer = 1`) by spawning N autonomous AI agent harnesses (`QA_AGENT_CMD`) reading `docs/` as the expectation contract and coordinating via filesystem primitives.
**Boundary:** Agents test strictly against compiled binaries (`shop`, `stateful-sqlite`) and packed `@dyffr/*` dist tarballs. Zero `packages/*/src/` or `examples/*/src/` visibility.

## Session Layout (`/tmp/qa-sessions/<sid>/`)
* `docs/` — Read-only (`0444`) copy of `docs/*.md` (ground-truth protocol expectation).
* `world/` — Shared seeded target state (`bin/`, `npm-pack/`, `db/`, `xdg-cache/`, `xdg-cache-sqlite/`, `xdg-state/`, `endpoints.json`, `mcp-trace.jsonl`).
* `board/` — Primitive dir-based agent coordination:
  * `claims/` — Atomic `mkdir board/claims/<topic>` claims (`EEXIST` -> pick another area).
  * `sync/` — Barrier/ready files for staging deliberate concurrent races (OCC, WAL expiry, `>8` `--until` waiters, HTTP MCP failover).
  * `done/` — `mv claims/<topic> done/<topic>` + summary notes.
  * `findings/` — Verified failures written by agents: `<bug-slug>/{bug.md,repro.sh}`.
* `agents/0N/` — Per-agent `bin/` (transparent `PATH` shims logging every target/SDK/curl call to `trace.jsonl`) and `work/` (`cwd`, `AGENTS.md`, pre-wired `package.json` overrides).

## Ground-Truth Audit (`qa/bin/audit.ts`)
Merges `agents/*/trace.jsonl` by `ts_ns` and fails the run if any holds:
1. Plaintext canary secret leaked in stdio, `world/xdg-cache*`, `world/xdg-state`, or `mcp-trace.jsonl`.
2. Store/key modes deviate from `0700` (dirs) / `0600` (`*.bin`, `secret.key`).
3. `stateful-sqlite` creates any `.bin` cache artifact or exits `0` on `--until`/`--op-id`/`--have`/`--repair`.
4. Any `shop` / `stateful-sqlite` CLI exit outside `{0, 1, 4, 5, 6}`.
5. Cross-agent linearizability violation (across CLI or MCP `tools/call`) for distinct `op_id`s sharing `(targetKey, if_state CAS)` without `--allow-racy-cas`, or one `op_id` committing two different states.
6. Non-empty `board/findings/`.

Failures quarantine `board/`, `world/` (minus `npm-pack`), and `merged-trace.jsonl` into `qa/artifacts/failed-<sid>/`.
EOF
```

---

### 8. Run It

```bash
# Example with Claude Code / Codex / OpenCode harness:
QA_AGENT_CMD='claude --dangerously-skip-permissions -p "Read AGENTS.md and start QA"' \
  bun run qa/runner.ts

# Or target a specific preset:
QA_AGENT_CMD='codex exec "Read AGENTS.md and start QA"' \
  bun run qa/runner.ts --preset aged_wal --agents 4
```
