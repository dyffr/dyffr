import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createConnection, createServer } from "node:net";
import { join } from "node:path";
import type { Subprocess } from "bun";

export type WorldPreset = "default" | "cold_20" | "aged_wal" | "corrupt_bin" | "wide_schema_65" | "stateful_sqlite";
export type DaemonProc = Subprocess<"ignore" | "pipe", number | "pipe", number | "pipe">;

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

function targetEnv(worldDir: string, fault: string | null, cacheSubdir = "xdg-cache"): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env["XDG_CACHE_HOME"] = join(worldDir, cacheSubdir);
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
  let idx = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
    const full = join(entry.parentPath, entry.name);
    const bytes = new Uint8Array(readFileSync(full));
    if (bytes.length > 8) {
      if (idx % 2 === 0) {
        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
        writeFileSync(full, bytes, { mode: 0o600 });
      } else {
        writeFileSync(full, bytes.slice(0, 10), { mode: 0o600 });
      }
      idx++;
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

async function waitPort(port: number, proc: DaemonProc, errLogPath: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      const errText = existsSync(errLogPath) ? readFileSync(errLogPath, "utf8") : "";
      throw new Error(`mcp http exited early (${proc.exitCode}): ${errText}`);
    }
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
  if (preset === "default") {
    await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
  }
  if (preset === "corrupt_bin") {
    await execChecked([join(worldDir, "bin", "shop"), "orders"], worldDir, targetEnv(worldDir, null));
    await execChecked([join(worldDir, "bin", "shop"), "orders", "--tier", "vip"], worldDir, targetEnv(worldDir, null));
    corruptBins(join(worldDir, "xdg-cache"));
  }

  writeFileSync(
    join(worldDir, "endpoints.json"),
    JSON.stringify(
      {
        world_preset: preset,
        canary_secret: canary,
        npm_pack: join(worldDir, "npm-pack"),
        http_urls: [] as string[],
        sqlite_http_urls: [] as string[],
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
  const sqliteBin = join(worldDir, "bin", "stateful-sqlite");
  if (!existsSync(shopBin) && !existsSync(sqliteBin)) return [];
  const logPath = join(worldDir, "mcp-trace.jsonl");
  writeFileSync(logPath, "", "utf8");

  const procs: DaemonProc[] = [];
  const spawnPair = async (binPath: string, prefix: string, cacheSubdir: string): Promise<string[]> => {
    if (!existsSync(binPath)) return [];
    const outUrls: string[] = [];
    for (let i = 0; i < 2; i++) {
      const port = await freePort();
      const outLog = join(worldDir, `${prefix}-${i}.stdout.log`);
      const errLog = join(worldDir, `${prefix}-${i}.stderr.log`);
      const outFd = openSync(outLog, "w");
      const errFd = openSync(errLog, "w");
      const proc = Bun.spawn([binPath, "mcp", "--http", "--port", String(port)], {
        cwd: worldDir,
        env: { ...targetEnv(worldDir, null, cacheSubdir), DYFFR_QA_LOG: logPath },
        stdout: outFd,
        stderr: errFd,
      });
      closeSync(outFd);
      closeSync(errFd);
      procs.push(proc);
      await waitPort(port, proc, errLog);
      outUrls.push(`http://127.0.0.1:${port}/mcp`);
    }
    return outUrls;
  };
  const urls = await spawnPair(shopBin, "mcp-http", "xdg-cache");
  const sqliteUrls = await spawnPair(sqliteBin, "mcp-sqlite-http", "xdg-cache-sqlite");

  const epPath = join(worldDir, "endpoints.json");
  const cur = JSON.parse(readFileSync(epPath, "utf8")) as Record<string, unknown>;
  writeFileSync(epPath, JSON.stringify({ ...cur, http_urls: urls, sqlite_http_urls: sqliteUrls }, null, 2), "utf8");
  return procs;
}
