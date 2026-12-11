import { spawn as nodeSpawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeSync } from "node:fs";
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

function buildArgv(cmd: string, realBin: string, args: readonly string[], isPty: boolean): readonly string[] {
  if (!isPty || (cmd !== "shop" && cmd !== "stateful-sqlite")) return [realBin, ...args];
  if (process.platform === "darwin") return ["script", "-q", "/dev/null", realBin, ...args];
  return ["script", "-q", "-e", "-c", [realBin, ...args].map(quotePosix).join(" "), "/dev/null"];
}

function buildEnv(cmd: string, worldDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env["XDG_CACHE_HOME"] ??= cmd === "stateful-sqlite" ? join(worldDir, "xdg-cache-sqlite") : join(worldDir, "xdg-cache");
  env["XDG_STATE_HOME"] ??= join(worldDir, "xdg-state");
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
    child.on(
      "close",
      (code) => void all.then(([stdout, stderr, progressOut]) => resolveDone({ stdout, stderr, exitCode: code ?? 1, progressOut })),
    );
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
  const spawnArgv = buildArgv(cmd, realBin, args, isPty);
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
    if (progressOut.length > 0) {
      try {
        writeSync(3, progressOut);
      } catch {
        /* caller did not open fd 3 */
      }
    }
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
