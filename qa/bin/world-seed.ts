import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type { WorldPreset } from "../types";
import { buildTargetEnv } from "./exec-target";
import { readJsonObjFile } from "./json-io";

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

interface SeedOrder {
  readonly id: string;
  readonly customer: string;
  readonly tier: "vip" | "std";
  readonly status: "pending" | "packed" | "shipped" | "canceled";
  readonly ship: { readonly city: string; readonly zip: string; readonly note: string };
  readonly items: Record<string, { readonly sku: string; readonly qty: number; readonly price: number }>;
  readonly etaMin: number;
  readonly updatedAt: string;
  readonly cardToken: string;
  readonly reqId: string;
}

async function spawnCapture(
  cmd: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> {
  const cleanEnv: Record<string, string> = {};
  for (const [key, val] of Object.entries(env)) {
    if (val !== undefined) cleanEnv[key] = val;
  }
  const proc = Bun.spawn([...cmd], { cwd, env: cleanEnv, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, exitCode };
}

async function runChecked(cmd: readonly string[], cwd: string, env?: Record<string, string>): Promise<void> {
  const res = await spawnCapture(cmd, cwd, { ...process.env, ...env });
  if (res.exitCode !== 0) {
    process.stderr.write(`world-seed failed (${cmd.join(" ")}): ${res.stderr}\n`);
    process.exit(1);
  }
}

type SeedCoreRow = readonly [string, string, "vip" | "std", string, string, string, string, number, number, number, string, string];

function toSeedOrder(row: SeedCoreRow): SeedOrder {
  const [id, customer, tier, city, zip, note, sku, qty, price, etaMin, cardToken, reqId] = row;
  const stamp = "2026-01-01T00:00:00.000Z";
  return {
    id,
    customer,
    tier,
    status: "pending",
    ship: { city, zip, note },
    items: { [sku]: { sku, qty, price } },
    etaMin,
    updatedAt: stamp,
    cardToken,
    reqId,
  };
}

function buildSeedOrders(canarySecret: string): readonly SeedOrder[] {
  const core: readonly SeedCoreRow[] = [
    ["ord-001", "alice", "vip", "NYC", "10001", "leave", "sku-9", 1, 50, 25, canarySecret, "req_a81f"],
    ["ord-002", "bob", "std", "SF", "94102", "gate", "sku-4", 2, 20, 40, "tok_bob_002", "req_c92b"],
    ["ord-003", "carl", "std", "TX", "73301", "dock", "sku-8", 1, 45, 35, "tok_carl_003", "req_d10e"],
    ["ord-004", "dana", "std", "LA", "90001", "desk", "sku-2", 1, 80, 18, "tok_dana_004", "req_f41a"],
  ];
  const out: SeedOrder[] = core.map(toSeedOrder);
  for (let i = 1; i <= 16; i++) {
    const num = String(i).padStart(2, "0");
    out.push(
      toSeedOrder([`spam-${num}`, `spammer-${num}`, "std", "ORD", "60601", "bulk", "sku-1", 1, 5, 60, `tok_spam_${num}`, `req_s${num}`]),
    );
  }
  return out;
}

async function compileBinaries(repoRoot: string, binDir: string, preset: WorldPreset): Promise<void> {
  const bunBin = process.execPath;
  if (preset === "stateful_sqlite") {
    const outBin = join(binDir, "stateful-sqlite");
    await runChecked([bunBin, "build", "--compile", "examples/stateful-sqlite/src/index.ts", "--outfile", outBin], repoRoot);
    chmodSync(outBin, 0o555);
    return;
  }
  if (preset === "sdk_pack") return;
  const outBin = join(binDir, "shop");
  await runChecked([bunBin, "build", "--compile", "examples/shop/src/index.ts", "--outfile", outBin], repoRoot);
  chmodSync(outBin, 0o555);
}

async function packTarballs(repoRoot: string, packDir: string): Promise<void> {
  const bunBin = process.execPath;
  await runChecked([bunBin, "run", "scripts/build-packages.ts"], repoRoot);
  for (const pkg of PACK_PACKAGES) {
    const pkgDir = join(repoRoot, "packages", pkg);
    if (!existsSync(pkgDir)) continue;
    const dest = join(packDir, `dyffr-${pkg}.tgz`);
    await runChecked([bunBin, "pm", "pack", "--filename", dest], pkgDir);
    if (existsSync(dest)) chmodSync(dest, 0o444);
  }
}

async function seedAgedWal(worldDir: string): Promise<void> {
  const shopBin = join(worldDir, "bin", "shop");
  const readRes = await spawnCapture([shopBin, "orders"], worldDir, buildTargetEnv(worldDir, null));
  const head = (readRes.stdout.trim().split("\n")[0] ?? "").trim();
  if (readRes.exitCode !== 0 || !head.startsWith("@")) {
    throw new Error(`seedAgedWal: cold read failed (${readRes.exitCode}): ${readRes.stderr}`);
  }
  const faultMarker = join(worldDir, "faults", "active");
  writeFileSync(faultMarker, "drop_after_commit", "utf8");
  // No --if-state: the aged intent must be reconcilable by a bare op-id retry
  // (expectedCas null matches the retry's null; a pinned CAS would make the
  // retry OP_ID_CONFLICT by design, which is not what this plan probes).
  const writeRes = await spawnCapture(
    [shopBin, "updateOrder", "--id", "ord-001", "--status", "packed", "--op-id", "op-aged-001"],
    worldDir,
    buildTargetEnv(worldDir, "drop_after_commit"),
  );
  writeFileSync(faultMarker, "", "utf8");
  if (writeRes.exitCode !== 6) {
    throw new Error(`seedAgedWal: expected Exit 6 from drop_after_commit, got ${writeRes.exitCode}: ${writeRes.stderr}`);
  }
  const intentsRoot = join(worldDir, "xdg-cache", "shop", "dyffr", "intents");
  const agedSec = Math.floor(Date.now() / 1000) - 22;
  let agedCount = 0;
  if (existsSync(intentsRoot)) {
    for (const entry of readdirSync(intentsRoot, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
      utimesSync(join(entry.parentPath, entry.name), agedSec, agedSec);
      agedCount++;
    }
  }
  if (agedCount === 0) throw new Error("seedAgedWal: no DYFI .bin file created by drop_after_commit");
}

function corruptCacheBins(dir: string): void {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
    const full = join(entry.parentPath, entry.name);
    const bytes = new Uint8Array(readFileSync(full));
    if (bytes.length > 8) {
      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
      writeFileSync(full, bytes, { mode: 0o600 });
    }
  }
}

function writeWideSchemaAttributes(dbDir: string): void {
  const extraFields: string[] = [];
  for (let i = 1; i <= 65; i++) extraFields.push(`attr_${String(i).padStart(2, "0")}`);
  writeFileSync(join(dbDir, "wide-schema.json"), JSON.stringify({ attributes: extraFields }, null, 2), "utf8");
}

export async function prepareWorld(
  repoRoot: string,
  worldDir: string,
  preset: WorldPreset,
  canarySecret: string,
  httpMcp: boolean,
): Promise<void> {
  rmSync(worldDir, { recursive: true, force: true });
  const dirs = ["bin", "npm-pack", "xdg-cache", "xdg-state", "db", "faults"];
  for (const d of dirs) mkdirSync(join(worldDir, d), { recursive: true, mode: 0o700 });
  const keyDir = join(worldDir, "xdg-state", "shop");
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const secretKey = crypto.getRandomValues(new Uint8Array(32));
  writeFileSync(join(keyDir, "secret.key"), secretKey, { mode: 0o600 });
  writeFileSync(join(worldDir, "db", "orders.json"), JSON.stringify(buildSeedOrders(canarySecret), null, 2), "utf8");
  if (preset === "wide_schema_65") writeWideSchemaAttributes(join(worldDir, "db"));
  await compileBinaries(repoRoot, join(worldDir, "bin"), preset);
  if (preset === "sdk_pack") await packTarballs(repoRoot, join(worldDir, "npm-pack"));
  if (preset === "aged_wal") await seedAgedWal(worldDir);
  if (preset === "corrupt_bin") {
    const shopBin = join(worldDir, "bin", "shop");
    await runChecked([shopBin, "orders"], worldDir, buildTargetEnv(worldDir, null));
    corruptCacheBins(join(worldDir, "xdg-cache"));
  }
  const endpoints = {
    world_preset: preset,
    canary_secret: canarySecret,
    http_mcp: httpMcp,
    shop_bin: join(worldDir, "bin", "shop"),
    sqlite_bin: join(worldDir, "bin", "stateful-sqlite"),
    npm_pack: join(worldDir, "npm-pack"),
    http_urls: new Array<string>(),
  };
  writeFileSync(join(worldDir, "endpoints.json"), JSON.stringify(endpoints, null, 2), "utf8");
}

export function copyDirFiltered(src: string, dest: string, excludeName: string): void {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.name === excludeName) continue;
    const sPath = join(src, entry.name);
    const dPath = join(dest, entry.name);
    if (entry.isDirectory()) copyDirFiltered(sPath, dPath, excludeName);
    else if (entry.isFile()) copyFileSync(sPath, dPath);
  }
}

export type DaemonProc = Subprocess<"ignore" | "pipe", "pipe", "pipe">;

export function startMcpHttpReplicas(worldDir: string, enabled: boolean): readonly DaemonProc[] {
  if (!enabled) return [];
  const shopBin = join(worldDir, "bin", "shop");
  if (!existsSync(shopBin)) return [];
  const logPath = join(worldDir, "mcp-trace.jsonl");
  writeFileSync(logPath, "", "utf8");
  const procs: DaemonProc[] = [];
  const urls: string[] = [];
  for (const port of [18411, 18412]) {
    const proc = Bun.spawn([shopBin, "mcp", "--http", "--port", String(port)], {
      cwd: worldDir,
      env: { ...buildTargetEnv(worldDir, null), DYFFR_QA_LOG: logPath },
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    urls.push(`http://127.0.0.1:${port}/mcp`);
  }
  const endpointsObj = readJsonObjFile(join(worldDir, "endpoints.json"));
  if (endpointsObj !== null) {
    writeFileSync(join(worldDir, "endpoints.json"), JSON.stringify({ ...endpointsObj, http_urls: urls }, null, 2), "utf8");
  }
  return procs;
}
