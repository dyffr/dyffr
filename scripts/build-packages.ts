import { existsSync, readFileSync, readdirSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { type PackageBuildOutcome, type WorkerPayload, buildPackageInto } from "./build-core";
import { loadBaseTsConfig } from "./shared";

const BUILD_ORDER: readonly string[] = [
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

interface PackageManifest {
  name?: string;
  dependencies?: Record<string, string>;
}

function discoverPackageDirs(packagesRoot: string): string[] {
  if (!existsSync(packagesRoot)) return [];
  const entries = readdirSync(packagesRoot, { withFileTypes: true });
  const existing = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pkgDir = join(packagesRoot, entry.name);
    if (existsSync(join(pkgDir, "package.json")) && existsSync(join(pkgDir, "src/index.ts"))) existing.add(entry.name);
  }
  const ordered: string[] = [];
  for (const name of BUILD_ORDER) {
    if (existing.has(name)) {
      ordered.push(join(packagesRoot, name));
      existing.delete(name);
    }
  }
  for (const remaining of [...existing].sort()) ordered.push(join(packagesRoot, remaining));
  return ordered;
}

function buildDependencyWaves(pkgDirs: readonly string[]): string[][] {
  const dirByName = new Map<string, string>();
  for (const pkgDir of pkgDirs) {
    const manifest: PackageManifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    if (manifest.name !== undefined) dirByName.set(manifest.name, pkgDir);
  }
  const levelByDir = new Map<string, number>();
  const resolveLevel = (pkgDir: string): number => {
    const cached = levelByDir.get(pkgDir);
    if (cached !== undefined) return cached;
    levelByDir.set(pkgDir, 0);
    const manifest: PackageManifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    let level = 0;
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      const depDir = dirByName.get(dep);
      if (depDir === undefined) continue;
      level = Math.max(level, resolveLevel(depDir) + 1);
    }
    levelByDir.set(pkgDir, level);
    return level;
  };
  for (const pkgDir of pkgDirs) resolveLevel(pkgDir);
  const waves: string[][] = [];
  for (const pkgDir of pkgDirs) {
    const level = levelByDir.get(pkgDir) ?? 0;
    while (waves.length <= level) waves.push([]);
    waves[level]?.push(pkgDir);
  }
  return waves;
}

function reportFailures(failures: readonly string[], pkgDirs: readonly string[]): number {
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    console.error("build-packages: failed");
    return 1;
  }
  console.log(`build-packages: built ${pkgDirs.length} package(s)`);
  return 0;
}

function runSequential(pkgDirs: readonly string[], baseOptions: ReturnType<typeof loadBaseTsConfig>["options"]): number {
  const failures: string[] = [];
  for (const pkgDir of pkgDirs) {
    const outcome = buildPackageInto(pkgDir, baseOptions);
    if (!outcome.ok) failures.push(outcome.diagnostics.length > 0 ? outcome.diagnostics : `build-packages: build failed on ${pkgDir}`);
  }
  return reportFailures(failures, pkgDirs);
}

function isOutcomeShape(value: Partial<PackageBuildOutcome>): value is PackageBuildOutcome {
  return typeof value.ok === "boolean" && typeof value.diagnostics === "string";
}

function runOnWorker(worker: Worker, rootDir: string, pkgDir: string): Promise<PackageBuildOutcome> {
  return new Promise((resolvePromise) => {
    const onMessage = (value: object): void => {
      worker.off("message", onMessage);
      worker.off("error", onError);
      resolvePromise(isOutcomeShape(value) ? value : { ok: false, diagnostics: `build-packages: malformed worker outcome for ${pkgDir}` });
    };
    const onError = (error: Error): void => {
      worker.off("message", onMessage);
      worker.off("error", onError);
      resolvePromise({ ok: false, diagnostics: `build-packages: worker error on ${pkgDir}: ${error.message}` });
    };
    worker.on("message", onMessage);
    worker.on("error", onError);
    const payload: WorkerPayload = { rootDir, pkgDir };
    worker.postMessage(payload);
  });
}

async function runParallel(pkgDirs: readonly string[], rootDir: string): Promise<number> {
  const waves = buildDependencyWaves(pkgDirs);
  const workerUrl = new URL("./build-worker.ts", import.meta.url);
  const size = Math.max(1, Math.min(cpus().length - 1, waves.length, 4));
  const workers = Array.from({ length: size }, () => new Worker(workerUrl));
  const failures: string[] = [];
  try {
    for (const wave of waves) {
      const chunks: string[][] = Array.from({ length: workers.length }, () => []);
      wave.forEach((pkgDir: string, index: number) => chunks[index % workers.length]?.push(pkgDir));
      const groups = await Promise.all(
        workers.map(async (worker: Worker, index: number) => {
          const failed: string[] = [];
          for (const pkgDir of chunks[index] ?? []) {
            const outcome = await runOnWorker(worker, rootDir, pkgDir);
            if (!outcome.ok) failed.push(outcome.diagnostics);
          }
          return failed;
        }),
      );
      for (const group of groups) failures.push(...group);
    }
  } finally {
    for (const worker of workers) void worker.terminate();
  }
  return reportFailures(failures, pkgDirs);
}

async function main(): Promise<number> {
  const rootDir = process.cwd();
  const pkgDirs = discoverPackageDirs(resolve(rootDir, "packages"));
  if (pkgDirs.length === 0) {
    console.error("build-packages: no workspace packages found under packages/");
    return 1;
  }
  if (cpus().length >= 4) return runParallel(pkgDirs, rootDir);
  const parsed = loadBaseTsConfig(rootDir);
  return runSequential(pkgDirs, parsed.options);
}

process.exit(await main());
