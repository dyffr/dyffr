import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { InvokeMode, TraceRecord } from "../types";

interface ParsedWrapperArgs {
  readonly pty: boolean;
  readonly fault: string | null;
  readonly tags: readonly string[];
  readonly cmd: string;
  readonly args: readonly string[];
}

function parseWrapperArgs(argv: readonly string[]): ParsedWrapperArgs {
  let pty = false;
  let fault: string | null = null;
  const tags: string[] = [];
  const rest: string[] = [];
  let seenCmd = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!seenCmd && arg === "--pty") {
      pty = true;
      continue;
    }
    if (!seenCmd && arg === "--fault" && argv[i + 1] !== undefined) {
      fault = argv[i + 1] ?? null;
      i++;
      continue;
    }
    if (arg === "--qa-tag" && argv[i + 1] !== undefined) {
      tags.push(argv[i + 1] ?? "");
      i++;
      continue;
    }
    seenCmd = true;
    rest.push(arg);
  }
  const cmd = rest[0] ?? "";
  if (cmd.length === 0) {
    process.stderr.write("exec_target: missing command\n");
    process.exit(2);
  }
  return { pty, fault, tags, cmd, args: rest.slice(1) };
}

function detectMode(cmd: string, args: readonly string[]): InvokeMode {
  const name = basename(cmd);
  if (name === "bun" || name === "tsc" || name === "bunx" || name === "node") return "sdk";
  if (args[0] === "mcp") return "mcp-stdio";
  return "cli";
}

function resolveTargetBinary(cmd: string, worldDir: string): string {
  const name = basename(cmd);
  if (name === "shop" || name === "stateful-sqlite") return join(worldDir, "bin", name);
  if (name === "bun") return process.env["QA_TOOL_BUN"] ?? "bun";
  if (name === "tsc") return process.env["QA_TOOL_TSC"] ?? "tsc";
  if (name === "bunx") return process.env["QA_TOOL_BUNX"] ?? "bunx";
  return cmd;
}

function buildPinnedEnv(worldDir: string, fault: string | null): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of Object.keys(process.env)) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }
  env["XDG_CACHE_HOME"] = join(worldDir, "xdg-cache");
  env["XDG_STATE_HOME"] = join(worldDir, "xdg-state");
  env["DYFFR_QA_WORLD"] = worldDir;
  env["DYFFR_QA_DB"] = join(worldDir, "db");
  env["DYFFR_QA_ENDPOINTS"] = join(worldDir, "endpoints.json");
  env["TZ"] = "UTC";
  if (fault !== null) env["DYFFR_QA_FAULT"] = fault;
  else Reflect.deleteProperty(env, "DYFFR_QA_FAULT");
  return env;
}

function applyFaultMarker(worldDir: string, fault: string | null): void {
  const faultsDir = join(worldDir, "faults");
  mkdirSync(faultsDir, { recursive: true });
  const markerPath = join(faultsDir, "active");
  writeFileSync(markerPath, fault ?? "", "utf8");
}

function quotePosixArg(arg: string): string {
  return `'${arg.replaceAll("'", "'\"'\"'")}'`;
}

function buildSpawnArgv(parsed: ParsedWrapperArgs, resolvedBin: string): readonly string[] {
  if (!parsed.pty) return [resolvedBin, ...parsed.args];
  if (process.platform === "darwin") return ["script", "-q", "/dev/null", resolvedBin, ...parsed.args];
  const cmdLine = [resolvedBin, ...parsed.args].map(quotePosixArg).join(" ");
  return ["script", "-q", "-e", "-c", cmdLine, "/dev/null"];
}

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

function resolveSlotDir(): string {
  const envSlot = process.env["QA_SLOT_DIR"];
  if (envSlot !== undefined && envSlot.length > 0) return envSlot;
  return resolve(process.cwd(), "..");
}

function resolveWorldDir(slotDir: string): string {
  const envWorld = process.env["QA_WORLD_DIR"];
  if (envWorld !== undefined && envWorld.length > 0) return envWorld;
  return resolve(slotDir, "..", "..", "world");
}

function readStdinIfPiped(mode: InvokeMode): Promise<Uint8Array | undefined> {
  if (mode !== "mcp-stdio" && process.stdin.isTTY) return Promise.resolve(undefined);
  if (process.stdin.isTTY) return Promise.resolve(undefined);
  return (async () => {
    const bytes = await Bun.readableStreamToBytes(Bun.stdin.stream());
    return bytes.length > 0 ? bytes : undefined;
  })();
}

function writeTraceRecord(slotDir: string, record: TraceRecord): void {
  const outDir = join(slotDir, "out");
  mkdirSync(outDir, { recursive: true });
  appendFileSync(join(outDir, "trace.jsonl"), `${JSON.stringify(record)}\n`, "utf8");
}

function sanitizeArgvForLog(cmd: string, args: readonly string[]): readonly string[] {
  return [cmd, ...args];
}

function extractInlineTags(args: readonly string[], extra: readonly string[]): readonly string[] {
  const tags = new Set<string>(extra);
  for (const arg of args) {
    if (arg.startsWith("QA-")) tags.add(arg);
  }
  return [...tags];
}

async function main(): Promise<number> {
  const parsed = parseWrapperArgs(process.argv.slice(2));
  const slotDir = resolveSlotDir();
  const worldDir = resolveWorldDir(slotDir);
  const slot = basename(slotDir);
  const mode = detectMode(parsed.cmd, parsed.args);
  const resolvedBin = resolveTargetBinary(parsed.cmd, worldDir);
  const env = buildPinnedEnv(worldDir, parsed.fault);
  applyFaultMarker(worldDir, parsed.fault);
  const spawnArgv = buildSpawnArgv(parsed, resolvedBin);
  const stdinBytes = await readStdinIfPiped(mode);
  const tsNs = process.hrtime.bigint().toString();
  const proc = Bun.spawn([...spawnArgv], {
    cwd: process.cwd(),
    env,
    stdin: stdinBytes !== undefined ? stdinBytes : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([readStreamText(proc.stdout), readStreamText(proc.stderr), proc.exited]);
  const record: TraceRecord = {
    ts_ns: tsNs,
    slot,
    mode,
    isatty: parsed.pty,
    fault: parsed.fault,
    argv: sanitizeArgvForLog(parsed.cmd, parsed.args),
    stdout,
    stderr,
    exit_code: exitCode,
    tags: extractInlineTags(parsed.args, parsed.tags),
  };
  writeTraceRecord(slotDir, record);
  if (stdout.length > 0) process.stdout.write(stdout);
  if (stderr.length > 0) process.stderr.write(stderr);
  process.stdout.write(`\n[exit=${exitCode}]\n`);
  return exitCode;
}

process.exit(await main());
