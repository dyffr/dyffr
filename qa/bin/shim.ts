import { spawn as nodeSpawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeSync } from "node:fs";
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

function parseProgressFd(args: readonly string[]): number | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--progress-fd") {
      const n = Number(args[i + 1] ?? "");
      return Number.isInteger(n) && n >= 3 ? n : null;
    }
    if (a.startsWith("--progress-fd=")) {
      const n = Number(a.slice("--progress-fd=".length));
      return Number.isInteger(n) && n >= 3 ? n : null;
    }
  }
  return null;
}

function extractCurlRawArg(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-d" || a === "--data" || a === "--data-raw" || a === "--data-binary" || a === "--json") {
      return args[i + 1] ?? null;
    }
    for (const pfx of ["--data=", "--data-raw=", "--data-binary=", "--json="]) {
      if (a.startsWith(pfx)) return a.slice(pfx.length);
    }
    if (a.startsWith("-d") && a.length > 2) return a.slice(2);
  }
  return null;
}

function resolveCurlBody(rawArg: string | null): string | undefined {
  if (rawArg === null || rawArg === "@-") return undefined;
  if (rawArg.startsWith("@") && rawArg.length > 1) {
    try {
      return readFileSync(rawArg.slice(1), "utf8");
    } catch {
      return undefined;
    }
  }
  return rawArg;
}

async function runPipedChild(
  argv: readonly string[],
  env: Record<string, string>,
  pipeStdin: boolean,
  progressFd: number | null,
): Promise<{
  readonly stdin: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly progressOut: string;
}> {
  const stdioCfg: ("inherit" | "pipe" | "ignore")[] = [pipeStdin ? "pipe" : "inherit", "pipe", "pipe"];
  if (progressFd !== null) {
    while (stdioCfg.length <= progressFd) stdioCfg.push("ignore");
    stdioCfg[progressFd] = "pipe";
  }
  return new Promise((resolveDone, rejectDone) => {
    const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd: process.cwd(), env, stdio: stdioCfg });
    const stdinChunks: Buffer[] = [];
    const onStdinData = (chunk: Buffer): void => {
      stdinChunks.push(chunk);
      child.stdin?.write(chunk);
    };
    const onStdinEnd = (): void => {
      child.stdin?.end();
    };
    if (pipeStdin) {
      child.stdin?.on("error", () => {});
      process.stdin.on("data", onStdinData);
      process.stdin.once("end", onStdinEnd);
      process.stdin.resume();
    }
    const forwardSig = (sig: NodeJS.Signals): void => {
      try {
        child.kill(sig);
      } catch {
        /* child already exited */
      }
    };
    process.on("SIGTERM", forwardSig);
    process.on("SIGINT", forwardSig);
    const collect = (s: NodeJS.ReadableStream | NodeJS.WritableStream | null, onChunk: (c: Buffer) => void): Promise<string> =>
      s === null
        ? Promise.resolve("")
        : new Promise((res, rej) => {
            const chunks: Buffer[] = [];
            s.on("data", (c: Buffer) => {
              chunks.push(c);
              onChunk(c);
            });
            s.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
            s.on("error", rej);
          });
    const writeFd = (c: Buffer): void => {
      if (progressFd === null) return;
      try {
        writeSync(progressFd, c);
      } catch {
        /* caller did not open progressFd */
      }
    };
    const pStream = progressFd !== null ? ((child.stdio[progressFd] as NodeJS.ReadableStream | undefined) ?? null) : null;
    const all = Promise.all([
      collect(child.stdout, (c) => void process.stdout.write(c)),
      collect(child.stderr, (c) => void process.stderr.write(c)),
      collect(pStream, writeFd),
    ]);
    child.on("error", rejectDone);
    child.on("close", (code) => {
      process.off("SIGTERM", forwardSig);
      process.off("SIGINT", forwardSig);
      if (pipeStdin) {
        process.stdin.off("data", onStdinData);
        process.stdin.off("end", onStdinEnd);
        process.stdin.pause();
        process.stdin.unref();
      }
      void all.then(([stdout, stderr, progressOut]) =>
        resolveDone({
          stdin: Buffer.concat(stdinChunks).toString("utf8"),
          stdout,
          stderr,
          exitCode: code ?? 1,
          progressOut,
        }),
      );
    });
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
  const mode = inferMode(cmd, args);
  const realBin = resolveRealBin(cmd, worldDir);
  const spawnArgv = buildArgv(cmd, realBin, args, isPty);
  const env = buildEnv(cmd, worldDir);
  const tsNs = process.hrtime.bigint().toString();
  const progressFd = !isPty ? parseProgressFd(args) : null;
  const curlRawArg = mode === "mcp-http" ? extractCurlRawArg(args) : null;
  const pipeStdin = !isPty && (mode === "mcp-stdio" || curlRawArg === "@-");

  let stdinText: string | undefined;
  let requestBody = mode === "mcp-http" ? resolveCurlBody(curlRawArg) : undefined;
  let stdout = "";
  let stderr = "";
  let exitCode = 1;
  let progressOut: string | undefined;

  if (!isPty) {
    const res = await runPipedChild(spawnArgv, env, pipeStdin, progressFd);
    stdinText = mode === "mcp-stdio" ? res.stdin : undefined;
    if (curlRawArg === "@-") requestBody = res.stdin;
    stdout = res.stdout;
    stderr = res.stderr;
    exitCode = res.exitCode;
    progressOut = progressFd !== null ? res.progressOut : undefined;
  } else {
    const proc = Bun.spawn([...spawnArgv], { cwd: process.cwd(), env, stdin: "inherit", stdout: "pipe", stderr: "pipe" });
    [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (stdout.length > 0) process.stdout.write(stdout);
    if (stderr.length > 0) process.stderr.write(stderr);
  }

  if (traceFile.length > 0) {
    mkdirSync(dirname(traceFile), { recursive: true });
    const rec = {
      ts_ns: tsNs,
      slot,
      mode,
      isatty: isPty,
      fault: env["DYFFR_QA_FAULT"] ?? null,
      argv: [cmd, ...args],
      ...(stdinText !== undefined ? { stdin: stdinText } : {}),
      ...(requestBody !== undefined ? { request_body: requestBody } : {}),
      stdout,
      stderr,
      exit_code: exitCode,
      ...(progressFd !== null ? { progress_fd: progressFd } : {}),
      ...(progressOut !== undefined ? { progress_out: progressOut } : {}),
    };
    appendFileSync(traceFile, `${JSON.stringify(rec)}\n`, "utf8");
  }

  return exitCode;
}

if (import.meta.main) {
  process.exit(await main());
}
