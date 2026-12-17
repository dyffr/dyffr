import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadMergedTrace, runAudit } from "./bin/audit";
import { type DaemonProc, type WorldPreset, prepareWorld, startMcpHttpReplicas } from "./bin/world-seed";

const REPO_ROOT = resolve(import.meta.dir, "..");
const QA_ROOT = resolve(REPO_ROOT, "qa");
const SHIM_TS = join(QA_ROOT, "bin", "shim.ts");
const SHIM_CMDS: readonly string[] = ["shop", "stateful-sqlite", "bun", "tsc", "curl"];
const ALL_PRESETS: readonly WorldPreset[] = ["default", "cold_20", "aged_wal", "corrupt_bin", "wide_schema_65", "stateful_sqlite"];

function argVal(argv: readonly string[], flag: string): string | null {
  const i = argv.indexOf(flag);
  return i >= 0 ? (argv[i + 1] ?? null) : null;
}

function parsePresets(val: string | null): readonly WorldPreset[] {
  if (val === "all") return ALL_PRESETS;
  if (val === "cold_20" || val === "aged_wal" || val === "corrupt_bin" || val === "wide_schema_65" || val === "stateful_sqlite") {
    return [val];
  }
  return ["default"];
}

function requiredMinAgents(presets: readonly WorldPreset[]): number {
  const mapPath = join(QA_ROOT, "qa-map.json");
  if (!existsSync(mapPath)) return 1;
  const qaMap = JSON.parse(readFileSync(mapPath, "utf8")) as {
    missions?: readonly { min_agents?: number; presets?: readonly string[] }[];
  };
  let req = 1;
  for (const m of qaMap.missions ?? []) {
    if (m.presets === undefined || presets.some((p) => m.presets?.includes(p))) {
      req = Math.max(req, m.min_agents ?? 1);
    }
  }
  return req;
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
  writeFileSync(
    join(workDir, "package.json"),
    JSON.stringify({ name: `qa-slot-${slot}`, private: true, type: "module", dependencies: overrides, overrides }, null, 2),
    "utf8",
  );
  return workDir;
}

async function runAgent(agentCmd: string, sessionDir: string, worldDir: string, slot: string): Promise<number> {
  const agentDir = join(sessionDir, "agents", slot);
  const workDir = join(agentDir, "work");
  const timeoutMs = Math.max(1000, Number(process.env["QA_AGENT_TIMEOUT_MS"] ?? "600000"));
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
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  let stdout = "";
  let stderr = "";
  let code = 1;
  try {
    [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  } finally {
    clearTimeout(timer);
  }
  writeFileSync(
    join(agentDir, "agent.log"),
    `${stdout}\n${stderr}${timedOut ? `\n[runner: timed out after ${timeoutMs}ms]\n` : ""}`,
    "utf8",
  );
  return code;
}

function quarantineFailure(sessionDir: string, sid: string): void {
  const outDir = join(QA_ROOT, "artifacts", `failed-${sid}`);
  mkdirSync(outDir, { recursive: true });
  copyDirClean(join(sessionDir, "board"), join(outDir, "board"));
  copyDirClean(join(sessionDir, "world"), join(outDir, "world"), "npm-pack");
  const merged = loadMergedTrace(sessionDir)
    .map((r) => JSON.stringify(r))
    .join("\n");
  writeFileSync(join(outDir, "merged-trace.jsonl"), `${merged}\n`, "utf8");
}

async function runSinglePreset(preset: WorldPreset, count: number, httpMcp: boolean, agentCmd: string) {
  const sid = `${Date.now().toString(36)}-${preset}-${process.pid}`;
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

  return {
    sid,
    preset,
    status: audit.status,
    violations: audit.violations.length,
    violation_details: audit.violations,
    findings: audit.findings,
  };
}

async function main(): Promise<number> {
  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
  if (agentCmd.length === 0) {
    process.stderr.write("runner: QA_AGENT_CMD env var required\n");
    return 1;
  }
  const argv = process.argv.slice(2);
  const presets = parsePresets(argVal(argv, "--preset"));
  const count = Math.max(1, Number(argVal(argv, "--agents") ?? "4"));
  const minAgents = requiredMinAgents(presets);
  if (count < minAgents) {
    process.stderr.write(`runner: --agents ${count} < required min_agents ${minAgents} for preset(s) ${presets.join(",")}\n`);
    return 1;
  }
  const httpMcp = !argv.includes("--no-http");

  const results = [];
  for (const preset of presets) results.push(await runSinglePreset(preset, count, httpMcp, agentCmd));
  const failed = results.some((r) => r.status === "FAIL");
  process.stdout.write(`${JSON.stringify(presets.length === 1 ? results[0] : { status: failed ? "FAIL" : "PASS", results })}\n`);
  return failed ? 1 : 0;
}

process.exit(await main());
