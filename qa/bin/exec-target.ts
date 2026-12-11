import { spawn as nodeSpawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { InvokeMode, TraceRecord } from "../types";
import { extractFlagValue } from "./json-io";

interface ParsedWrapperArgs {
  readonly pty: boolean;
  readonly fault: string | null;
  readonly mode: InvokeMode | null;
  readonly env: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly cmd: string;
  readonly args: readonly string[];
}

const SAFE_ENV_KEYS: ReadonlySet<string> = new Set(["TRACEPARENT", "TRACESTATE", "NO_COLOR", "FORCE_COLOR", "TERM"]);

function parseInvokeModeFlag(val: string): InvokeMode {
  if (val === "cli" || val === "mcp-stdio" || val === "mcp-http" || val === "sdk") return val;
  process.stderr.write(`exec_target: invalid --mode ${val}\n`);
  process.exit(2);
}

function parseEnvFlag(pair: string, out: Record<string, string>): void {
  const eq = pair.indexOf("=");
  const key = eq > 0 ? pair.slice(0, eq) : "";
  if (!SAFE_ENV_KEYS.has(key)) {
    process.stderr.write(`exec_target: disallowed --env key ${key}\n`);
    process.exit(2);
  }
  out[key] = pair.slice(eq + 1);
}

interface WrapperFlags {
  pty: boolean;
  fault: string | null;
  mode: InvokeMode | null;
  env: Record<string, string>;
}

function consumeWrapperFlag(argv: readonly string[], i: number, arg: string, flags: WrapperFlags): number | null {
  if (arg === "--pty") {
    flags.pty = true;
    return i;
  }
  if (arg === "--fault" && argv[i + 1] !== undefined) {
    flags.fault = argv[i + 1] ?? null;
    return i + 1;
  }
  if (arg === "--mode" && argv[i + 1] !== undefined) {
    flags.mode = parseInvokeModeFlag(argv[i + 1] ?? "");
    return i + 1;
  }
  if (arg === "--env" && argv[i + 1] !== undefined) {
    parseEnvFlag(argv[i + 1] ?? "", flags.env);
    return i + 1;
  }
  return null;
}

function parseWrapperArgs(argv: readonly string[]): ParsedWrapperArgs {
  const flags: WrapperFlags = { pty: false, fault: null, mode: null, env: {} };
  const tags: string[] = [];
  const rest: string[] = [];
  let seenCmd = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!seenCmd) {
      const next = consumeWrapperFlag(argv, i, arg, flags);
      if (next !== null) {
        i = next;
        continue;
      }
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
  return { pty: flags.pty, fault: flags.fault, mode: flags.mode, env: flags.env, tags, cmd, args: rest.slice(1) };
}

function detectMode(cmd: string, args: readonly string[], explicit: InvokeMode | null): InvokeMode {
  if (explicit !== null) return explicit;
  const name = basename(cmd);
  if (name === "bun" || name === "tsc" || name === "bunx" || name === "node") return "sdk";
  if (name === "curl" && args.some((a) => a.includes("/mcp") || a.includes("1841"))) return "mcp-http";
  if (args[0] === "mcp") return "mcp-stdio";
  return "cli";
}

export function resolveTargetBinary(cmd: string, worldDir: string): string {
  const name = basename(cmd);
  if (name === "shop" || name === "stateful-sqlite") return join(worldDir, "bin", name);
  if (name === "bun") return process.env["QA_TOOL_BUN"] ?? "bun";
  if (name === "tsc") return process.env["QA_TOOL_TSC"] ?? "tsc";
  if (name === "bunx") return process.env["QA_TOOL_BUNX"] ?? "bunx";
  return cmd;
}

export function buildTargetEnv(
  worldDir: string,
  fault: string | null,
  extraEnv: Readonly<Record<string, string>> = {},
): Record<string, string> {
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
  for (const [k, v] of Object.entries(extraEnv)) {
    if (SAFE_ENV_KEYS.has(k)) env[k] = v;
  }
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

function extractInlineTags(args: readonly string[], extra: readonly string[]): readonly string[] {
  const tags = new Set<string>(extra);
  for (const arg of args) {
    if (arg.startsWith("QA-")) tags.add(arg);
  }
  return [...tags];
}

interface ExecOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly progressOut?: string | undefined;
}

async function spawnWithProgressFd3(
  spawnArgv: readonly string[],
  env: Record<string, string>,
  stdinBytes: Uint8Array | undefined,
): Promise<ExecOutcome> {
  return new Promise((resolveDone, rejectDone) => {
    const child = nodeSpawn(spawnArgv[0] ?? "", spawnArgv.slice(1), {
      cwd: process.cwd(),
      env,
      stdio: [stdinBytes !== undefined ? "pipe" : "ignore", "pipe", "pipe", "pipe"],
    });
    const collect = (stream: NodeJS.ReadableStream | NodeJS.WritableStream | null): Promise<string> =>
      stream === null
        ? Promise.resolve("")
        : new Promise((res, rej) => {
            const chunks: Buffer[] = [];
            stream.on("data", (c: Buffer) => chunks.push(c));
            stream.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
            stream.on("error", rej);
          });
    if (stdinBytes !== undefined && child.stdin !== null) {
      child.stdin.write(stdinBytes);
      child.stdin.end();
    }
    const fd3 = child.stdio[3] ?? null;
    const streamsP = Promise.all([collect(child.stdout), collect(child.stderr), collect(fd3)]);
    child.on("error", rejectDone);
    child.on("close", (code) => {
      void streamsP.then(([stdout, stderr, progressOut]) => resolveDone({ stdout, stderr, exitCode: code ?? 1, progressOut }));
    });
  });
}

async function main(): Promise<number> {
  const parsed = parseWrapperArgs(process.argv.slice(2));
  const slotDir = resolveSlotDir();
  const worldDir = resolveWorldDir(slotDir);
  const slot = basename(slotDir);
  const mode = detectMode(parsed.cmd, parsed.args, parsed.mode);
  const resolvedBin = resolveTargetBinary(parsed.cmd, worldDir);
  const env = buildTargetEnv(worldDir, parsed.fault, parsed.env);
  applyFaultMarker(worldDir, parsed.fault);
  const spawnArgv = buildSpawnArgv(parsed, resolvedBin);
  const stdinBytes = await readStdinIfPiped(mode);
  const tsNs = process.hrtime.bigint().toString();
  const usesFd3 = !parsed.pty && extractFlagValue(parsed.args, "--progress-fd") === "3";
  let outcome: ExecOutcome;
  if (usesFd3) {
    outcome = await spawnWithProgressFd3(spawnArgv, env, stdinBytes);
  } else {
    const proc = Bun.spawn([...spawnArgv], {
      cwd: process.cwd(),
      env,
      stdin: stdinBytes !== undefined ? stdinBytes : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    outcome = { stdout, stderr, exitCode };
  }
  const record: TraceRecord = {
    ts_ns: tsNs,
    slot,
    mode,
    isatty: parsed.pty,
    fault: parsed.fault,
    argv: [parsed.cmd, ...parsed.args],
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    exit_code: outcome.exitCode,
    tags: extractInlineTags(parsed.args, parsed.tags),
    ...(Object.keys(parsed.env).length > 0 ? { env: parsed.env } : {}),
    ...(outcome.progressOut !== undefined ? { progress_out: outcome.progressOut } : {}),
  };
  writeTraceRecord(slotDir, record);
  if (outcome.stdout.length > 0) process.stdout.write(outcome.stdout);
  if (outcome.stderr.length > 0) process.stderr.write(outcome.stderr);
  process.stdout.write(`\n[exit=${outcome.exitCode}]\n`);
  return outcome.exitCode;
}

if (import.meta.main) {
  process.exit(await main());
}
