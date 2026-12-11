import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AuditResult, FindingPacket, QaPlan, ReproStatus, TraceRecord } from "../types";
import { loadMergedTrace, runAudit } from "./audit";
import { buildTargetEnv, resolveTargetBinary } from "./exec-target";
import { type DaemonProc, copyDirFiltered, prepareWorld, startMcpHttpReplicas } from "./world-seed";

function quoteBash(arg: string): string {
  return `'${arg.replaceAll("'", "'\"'\"'")}'`;
}

function resolveBashCmd(cmd: string, worldVar: string): string {
  if (cmd === "shop" || cmd === "stateful-sqlite") return `${worldVar}/bin/${cmd}`;
  if (cmd === "tsc") return '"${QA_TOOL_TSC:-tsc}"';
  if (cmd === "bunx") return '"${QA_TOOL_BUNX:-bunx}"';
  if (cmd === "bun") return '"${QA_TOOL_BUN:-bun}"';
  return quoteBash(cmd);
}

function renderReproStep(rec: TraceRecord, idx: number, worldVar: string): string {
  const cmd = rec.argv[0] ?? "shop";
  const binExpr = resolveBashCmd(cmd, worldVar);
  const envParts: string[] = [];
  if (rec.fault !== null) envParts.push(`DYFFR_QA_FAULT=${quoteBash(rec.fault)}`);
  for (const [k, v] of Object.entries(rec.env ?? {})) envParts.push(`${k}=${quoteBash(v)}`);
  const envPrefix = envParts.length > 0 ? `${envParts.join(" ")} ` : "";
  const argsStr = rec.argv.slice(1).map(quoteBash).join(" ");
  const invoke = `${binExpr} ${argsStr}`;
  const line = rec.isatty ? `run_pty ${invoke}` : `${envPrefix}${invoke}`;
  const envCmd = rec.isatty && envPrefix.length > 0 ? `${envPrefix}${line}` : line;
  return `(cd "$REPRO_ROOT/work/${rec.slot}" && ${envCmd}) > /tmp/qa-repro-out-${idx} 2> /tmp/qa-repro-err-${idx} || true`;
}

function buildReproScript(_plan: QaPlan, steps: readonly TraceRecord[]): string {
  const lines: string[] = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'REPRO_ROOT="${REPRO_ROOT:-$(mktemp -d /tmp/qa-repro-XXXXXX)}"',
    'WORLD_DIR="$REPRO_ROOT/world"',
    'export XDG_CACHE_HOME="$WORLD_DIR/xdg-cache"',
    'export XDG_STATE_HOME="$WORLD_DIR/xdg-state"',
    'export DYFFR_QA_WORLD="$WORLD_DIR"',
    'export DYFFR_QA_DB="$WORLD_DIR/db"',
    'export DYFFR_QA_ENDPOINTS="$WORLD_DIR/endpoints.json"',
    'export TZ="UTC"',
    'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"',
    'mkdir -p "$WORLD_DIR"',
    'cp -R "$SCRIPT_DIR/world-snapshot/"* "$WORLD_DIR/"',
    'run_pty() { if [ "$(uname -s)" = "Darwin" ]; then script -q /dev/null "$@"; else script -q -e -c "$*" /dev/null; fi; }',
    'for s in 01 02 03 04; do mkdir -p "$REPRO_ROOT/work/$s"; [ -d "$SCRIPT_DIR/work-snapshot/$s" ] && cp -R "$SCRIPT_DIR/work-snapshot/$s/"* "$REPRO_ROOT/work/$s/" || true; done',
  ];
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

function buildReplayArgv(rec: TraceRecord, resolvedBin: string): readonly string[] {
  if (!rec.isatty) return [resolvedBin, ...rec.argv.slice(1)];
  if (process.platform === "darwin") return ["script", "-q", "/dev/null", resolvedBin, ...rec.argv.slice(1)];
  const quoted = [resolvedBin, ...rec.argv.slice(1)].map(quoteBash).join(" ");
  return ["script", "-q", "-e", "-c", quoted, "/dev/null"];
}

async function replaySubsetAndAudit(repoRoot: string, sessionDir: string, plan: QaPlan, subset: readonly TraceRecord[]): Promise<boolean> {
  const probeDir = mkdtempSync(join(tmpdir(), "qa-dd-"));
  let daemons: readonly DaemonProc[] = [];
  try {
    const worldDir = join(probeDir, "world");
    const needsHttp = (plan.http_mcp ?? false) && subset.some((r) => r.mode === "mcp-http");
    await prepareWorld(repoRoot, worldDir, plan.world_preset, plan.canary_secret, needsHttp);
    daemons = startMcpHttpReplicas(worldDir, needsHttp);
    if (plan.type === "sdk") copySdkWorks(sessionDir, probeDir);
    const outTraces = new Map<string, string[]>();
    for (const rec of subset) {
      const slotDir = join(probeDir, "slots", rec.slot);
      mkdirSync(join(slotDir, "work"), { recursive: true });
      mkdirSync(join(slotDir, "out"), { recursive: true });
      mkdirSync(join(slotDir, "state", "DONE"), { recursive: true });
      writeFileSync(join(worldDir, "faults", "active"), rec.fault ?? "", "utf8");
      const resolvedBin = resolveTargetBinary(rec.argv[0] ?? "shop", worldDir);
      const spawnArgv = buildReplayArgv(rec, resolvedBin);
      const proc = Bun.spawn([...spawnArgv], {
        cwd: join(slotDir, "work"),
        env: buildTargetEnv(worldDir, rec.fault, rec.env ?? {}),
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
    for (const d of daemons) d.kill();
    rmSync(probeDir, { recursive: true, force: true });
  }
}

async function deltaDebugTrace(
  repoRoot: string,
  sessionDir: string,
  plan: QaPlan,
  fullTrace: readonly TraceRecord[],
): Promise<readonly TraceRecord[]> {
  let current = [...fullTrace];
  if (current.length <= 1) return current;
  for (let i = current.length - 1; i >= 0; i--) {
    if (current.length <= 1) break;
    const candidate = current.filter((_, idx) => idx !== i);
    if (await replaySubsetAndAudit(repoRoot, sessionDir, plan, candidate)) current = candidate;
  }
  return current;
}

async function verifyReproTwice(
  repoRoot: string,
  sessionDir: string,
  plan: QaPlan,
  minSteps: readonly TraceRecord[],
): Promise<ReproStatus> {
  let failCount = 0;
  for (let run = 0; run < 2; run++) {
    if (await replaySubsetAndAudit(repoRoot, sessionDir, plan, minSteps)) failCount++;
  }
  if (failCount === 2) return "CONFIRMED_BUG";
  if (failCount === 1) return "CONFIRMED_RACE";
  return "HEISENBUG_INVESTIGATE";
}

export async function minimizeAndQuarantine(
  repoRoot: string,
  sessionDir: string,
  plan: QaPlan,
  sid: string,
  audit: AuditResult,
): Promise<FindingPacket> {
  const fullTrace = loadMergedTrace(sessionDir);
  const reportOnly = audit.violations.every((v) => v.rule === "agent-report");
  const minSteps = reportOnly ? fullTrace : await deltaDebugTrace(repoRoot, sessionDir, plan, fullTrace);
  const classification = reportOnly ? "CONFIRMED_BUG" : await verifyReproTwice(repoRoot, sessionDir, plan, minSteps);
  const packetDir = resolve(repoRoot, "qa", "artifacts", `failed-${sid}`);
  mkdirSync(packetDir, { recursive: true });
  const mergedJsonl = fullTrace.map((r) => JSON.stringify(r)).join("\n");
  writeFileSync(join(packetDir, "merged-trace.jsonl"), `${mergedJsonl}\n`, "utf8");
  const reproPath = join(packetDir, "repro.sh");
  writeFileSync(reproPath, buildReproScript(plan, minSteps), "utf8");
  chmodSync(reproPath, 0o755);
  for (const slot of ["01", "02", "03", "04"]) {
    const workDir = join(sessionDir, "slots", slot, "work");
    if (existsSync(workDir)) copyDirFiltered(workDir, join(packetDir, "work-snapshot", slot), "node_modules");
  }
  copyDirFiltered(join(sessionDir, "world"), join(packetDir, "world-snapshot"), "npm-pack");
  const packet: FindingPacket = {
    sid,
    plan_id: plan.plan_id,
    world_preset: plan.world_preset,
    classification,
    violations: audit.violations,
    repro_steps: minSteps.length,
    original_steps: fullTrace.length,
  };
  writeFileSync(join(packetDir, "finding.json"), `${JSON.stringify(packet, null, 2)}\n`, "utf8");
  return packet;
}
