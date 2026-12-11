import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runAudit } from "./bin/audit";
import { jsonBool, jsonNum, jsonObjArr, jsonStr, jsonStrArr, readJsonObjFile } from "./bin/json-io";
import { minimizeAndQuarantine } from "./bin/minimize";
import { type DaemonProc, prepareWorld, startMcpHttpReplicas } from "./bin/world-seed";
import type { PlanTargetType, QaPlan, RuntimeSlotCard, SlotCardSpec, SlotId, WorldPreset } from "./types";

const REPO_ROOT = resolve(import.meta.dir, "..");
const QA_ROOT = resolve(REPO_ROOT, "qa");
const MAP_ROOT = join(QA_ROOT, "qa-map");

function toTargetType(val: string | null): PlanTargetType {
  return val === "sdk" ? "sdk" : "e2e";
}

function toPreset(val: string | null): WorldPreset {
  if (
    val === "cold_20" ||
    val === "aged_wal" ||
    val === "corrupt_bin" ||
    val === "wide_schema_65" ||
    val === "stateful_sqlite" ||
    val === "sdk_pack"
  ) {
    return val;
  }
  throw new Error(`runner: invalid world_preset ${String(val)}`);
}

function toSlotId(val: string | null): SlotId {
  if (val === "02" || val === "03" || val === "04") return val;
  return "01";
}

function loadPlanFile(planPath: string): QaPlan | null {
  const obj = readJsonObjFile(planPath);
  if (obj === null) return null;
  const cards: SlotCardSpec[] = [];
  for (const c of jsonObjArr(obj, "cards")) {
    const hasPkgs = c["install_packages"] !== undefined;
    cards.push({
      slot: toSlotId(jsonStr(c, "slot")),
      role: jsonStr(c, "role") ?? "agent",
      target_type: toTargetType(jsonStr(c, "target_type")),
      binary: jsonStr(c, "binary") ?? undefined,
      ...(hasPkgs ? { install_packages: jsonStrArr(c, "install_packages") } : {}),
      starting_tokens: jsonStrArr(c, "starting_tokens"),
      allowed_axes: jsonStrArr(c, "allowed_axes"),
      focus: jsonStr(c, "focus") ?? "",
      required_tags: jsonStrArr(c, "required_tags"),
      turn_budget: jsonNum(c, "turn_budget") ?? 20,
    });
  }
  return {
    protocol_version: 1,
    plan_id: jsonStr(obj, "plan_id") ?? "unknown",
    type: toTargetType(jsonStr(obj, "type")),
    world_preset: toPreset(jsonStr(obj, "world_preset")),
    canary_secret: jsonStr(obj, "canary_secret") ?? "tok_CANARY_99182",
    http_mcp: jsonBool(obj, "http_mcp") ?? false,
    cards,
  };
}

function claimNextPlan(
  sid: string,
  requestedPlan?: string,
): { readonly planName: string; readonly claimedPath: string; readonly plan: QaPlan } | null {
  const pendingDir = join(MAP_ROOT, "pending");
  const claimedDir = join(MAP_ROOT, "claimed");
  mkdirSync(claimedDir, { recursive: true });
  const candidates =
    requestedPlan !== undefined
      ? [`${requestedPlan}.json`]
      : readdirSync(pendingDir)
          .filter((f) => f.endsWith(".json"))
          .sort();
  for (const file of candidates) {
    const src = join(pendingDir, file);
    if (!existsSync(src)) continue;
    const planName = file.slice(0, -5);
    const dest = join(claimedDir, `${planName}.${sid}.json`);
    renameSync(src, dest);
    const plan = loadPlanFile(dest);
    if (plan === null) {
      renameSync(dest, src);
      return null;
    }
    return { planName, claimedPath: dest, plan };
  }
  return null;
}

async function installSdkTarballs(workDir: string, worldDir: string, installPackages?: readonly string[]): Promise<void> {
  const packDir = join(worldDir, "npm-pack");
  if (!existsSync(packDir)) return;
  const tarballs =
    installPackages !== undefined
      ? installPackages.map((pkg) => {
          const path = join(packDir, `dyffr-${pkg}.tgz`);
          if (!existsSync(path)) throw new Error(`runner: missing tarball ${path}`);
          return path;
        })
      : readdirSync(packDir)
          .filter((f) => f.endsWith(".tgz"))
          .map((f) => join(packDir, f));
  if (tarballs.length === 0) return;
  // Tarball deps on sibling @dyffr/* packages resolve against the registry (404),
  // so pin every packed tarball via file: overrides before installing.
  const overrides: Record<string, string> = {};
  for (const f of readdirSync(packDir)) {
    const match = /^dyffr-(.+)\.tgz$/.exec(f);
    if (match !== null) overrides[`@dyffr/${match[1]}`] = `file:${join(packDir, f)}`;
  }
  const pkgJson: Record<string, unknown> = { name: "qa-sdk-slot", private: true, type: "module" };
  if (Object.keys(overrides).length > 0) pkgJson["overrides"] = overrides;
  writeFileSync(join(workDir, "package.json"), JSON.stringify(pkgJson, null, 2), "utf8");
  const proc = Bun.spawn([process.execPath, "add", "--no-save", ...tarballs], { cwd: workDir, stdout: "pipe", stderr: "pipe" });
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (exitCode !== 0) throw new Error(`runner: bun add failed (${exitCode}): ${stderr}`);
}

async function prepareSlot(sessionDir: string, worldDir: string, plan: QaPlan, sid: string, cardSpec: SlotCardSpec): Promise<void> {
  const slotDir = join(sessionDir, "slots", cardSpec.slot);
  const workDir = join(slotDir, "work");
  const outDir = join(slotDir, "out");
  const stateDir = join(slotDir, "state");
  mkdirSync(slotDir, { recursive: true, mode: 0o700 });
  mkdirSync(workDir, { recursive: true, mode: 0o700 });
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(stateDir, "INIT"), { recursive: true, mode: 0o700 });
  const runtimeCard: RuntimeSlotCard = {
    ...cardSpec,
    sid,
    plan_id: plan.plan_id,
    world_preset: plan.world_preset,
    endpoints_file: join(worldDir, "endpoints.json"),
  };
  const cardPath = join(slotDir, "card.json");
  writeFileSync(cardPath, `${JSON.stringify(runtimeCard, null, 2)}\n`, "utf8");
  chmodSync(cardPath, 0o444);
  const agentsPath = join(workDir, "AGENTS.md");
  copyFileSync(join(QA_ROOT, "templates", "AGENTS.md"), agentsPath);
  chmodSync(agentsPath, 0o444);
  if (plan.type === "sdk") await installSdkTarballs(workDir, worldDir, cardSpec.install_packages);
}

async function spawnBlindAgent(agentBin: string, sessionDir: string, worldDir: string, card: SlotCardSpec): Promise<void> {
  const slotDir = join(sessionDir, "slots", card.slot);
  const workDir = join(slotDir, "work");
  const initDir = join(slotDir, "state", "INIT");
  const runningDir = join(slotDir, "state", "RUNNING");
  renameSync(initDir, runningDir);
  const cmdParts = agentBin.trim().split(/\s+/);
  const proc = Bun.spawn([...cmdParts, "--slot", card.slot, "--card", "../card.json"], {
    cwd: workDir,
    env: {
      PATH: `${join(QA_ROOT, "bin")}:/usr/bin:/bin`,
      HOME: workDir,
      QA_SLOT_DIR: slotDir,
      QA_WORLD_DIR: worldDir,
      QA_BIN_DIR: join(QA_ROOT, "bin"),
      QA_BIN_BUN: process.execPath,
      QA_TOOL_BUN: process.execPath,
      QA_TOOL_TSC: resolve(REPO_ROOT, "node_modules", ".bin", "tsc"),
      QA_TOOL_BUNX: resolve(REPO_ROOT, "node_modules", ".bin", "bunx"),
      XDG_CACHE_HOME: join(worldDir, "xdg-cache"),
      XDG_STATE_HOME: join(worldDir, "xdg-state"),
      TZ: "UTC",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  writeFileSync(join(slotDir, "out", "agent.log"), `${stdout}\n${stderr}`, "utf8");
  const nextState = code === 0 ? "DONE" : "FAILED";
  renameSync(runningDir, join(slotDir, "state", nextState));
}

function resolvePlanOutcomeDir(status: "PASS" | "FAIL" | "INCOMPLETE"): string {
  if (status === "PASS") return join(MAP_ROOT, "passed");
  if (status === "FAIL") return join(MAP_ROOT, "failed");
  return join(MAP_ROOT, "pending");
}

async function main(): Promise<number> {
  const agentCmd = process.env["QA_AGENT_CMD"] ?? "";
  if (agentCmd.length === 0) {
    process.stderr.write("runner: QA_AGENT_CMD env var required (blind agent binary/runner)\n");
    return 1;
  }
  const sid = `${Date.now().toString(36)}-${process.pid}`;
  const requestedPlan = process.argv[2];
  const claimed = claimNextPlan(sid, requestedPlan);
  if (claimed === null) {
    process.stdout.write("runner: no pending plans in qa/qa-map/pending\n");
    return 0;
  }
  const sessionDir = `/tmp/qa-sessions/${sid}`;
  const worldDir = join(sessionDir, "world");
  let daemons: readonly DaemonProc[] = [];
  try {
    await prepareWorld(REPO_ROOT, worldDir, claimed.plan.world_preset, claimed.plan.canary_secret, claimed.plan.http_mcp ?? false);
    daemons = startMcpHttpReplicas(worldDir, claimed.plan.http_mcp ?? false);
    await Promise.all(claimed.plan.cards.map((c) => prepareSlot(sessionDir, worldDir, claimed.plan, sid, c)));
    await Promise.all(claimed.plan.cards.map((c) => spawnBlindAgent(agentCmd, sessionDir, worldDir, c)));
  } finally {
    for (const d of daemons) d.kill();
  }
  const audit = runAudit(sessionDir);
  const destDir = resolvePlanOutcomeDir(audit.status);
  mkdirSync(destDir, { recursive: true });
  const destFile = audit.status === "INCOMPLETE" ? `${claimed.planName}.json` : `${claimed.planName}.${sid}.json`;
  if (audit.status === "FAIL") {
    await minimizeAndQuarantine(REPO_ROOT, sessionDir, claimed.plan, sid, audit);
  }
  renameSync(claimed.claimedPath, join(destDir, destFile));
  if (audit.status === "PASS") rmSync(sessionDir, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ sid, plan: claimed.planName, status: audit.status, violations: audit.violations.length })}\n`);
  return audit.status === "FAIL" ? 1 : 0;
}

process.exit(await main());
