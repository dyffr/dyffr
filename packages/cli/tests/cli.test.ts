import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUTCOME_TO_EXIT_CODE, PROTOCOL_VERSION, type TransportApp, type TransportCapabilities } from "@dyffr/contracts";
import { assertErrorPayload, spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
import { serveCli } from "../src/index";

function makeCapApp(
  caps: TransportCapabilities,
  onInvoke?: () => void,
  renderEntities?: readonly Record<string, string | number>[],
): TransportApp {
  return {
    name: "cli-cap-test",
    version: PROTOCOL_VERSION,
    capabilities: caps,
    commands: [
      {
        name: "orders",
        kind: "query",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        requireOpId: false,
        argKeys: [],
      },
      {
        name: "cancel",
        kind: "mutate",
        inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
        requireOpId: caps.wal,
        argKeys: ["id"],
      },
    ],
    invoke: async () => {
      onInvoke?.();
      return {
        outcome: "OK",
        exitCode: 0,
        frame: { kind: "snapshot", token: "k7m2p9x1/m3b8x2v9:v1", text: "k7m2p9x1/m3b8x2v9:v1", json: "{}" },
        renderEntities,
      };
    },
  };
}

function writeCliRunnerScript(runnerPath: string, dbPath: string): void {
  const cliIdx = join(import.meta.dir, "../src/index.ts");
  const contractsIdx = join(import.meta.dir, "../../contracts/src/index.ts");
  writeFileSync(
    runnerPath,
    [
      `import { Database } from "bun:sqlite";`,
      `import { serveCli } from ${JSON.stringify(cliIdx)};`,
      `import { PROTOCOL_VERSION } from ${JSON.stringify(contractsIdx)};`,
      `const db = new Database(${JSON.stringify(dbPath)});`,
      `db.exec("CREATE TABLE IF NOT EXISTS rows (id TEXT PRIMARY KEY, status TEXT, etaMin INTEGER, reqId TEXT, cardToken TEXT);");`,
      `if (db.query("SELECT COUNT(*) AS n FROM rows").get().n === 0) {`,
      `  db.query("INSERT INTO rows VALUES ('ord-001', 'open', 14, 'req-1', '[MASKED]')").run();`,
      "}",
      "const app = {",
      `  name: "cli-runner",`,
      "  version: PROTOCOL_VERSION,",
      "  capabilities: { baseline: true, merkle: true, wal: true, gate: true },",
      "  commands: [",
      `    { name: "orders", kind: "query", inputSchema: { type: "object", properties: {}, additionalProperties: false }, requireOpId: false, argKeys: [] },`,
      `    { name: "fail", kind: "mutate", inputSchema: { type: "object", properties: { mode: { type: "string" } }, required: ["mode"], additionalProperties: false }, requireOpId: false, argKeys: ["mode"] },`,
      "  ],",
      "  invoke: async (input, onProgress) => {",
      "    if (input.sync.until) {",
      `      onProgress?.({ progress: 1, total: 2, message: "polling" });`,
      `      onProgress?.({ progress: 2, total: 2, message: "converged" });`,
      "    }",
      `    if (input.command === "orders") {`,
      `      const rows = db.query("SELECT * FROM rows").all();`,
      `      const syncText = "@k7m2p9x1/m3b8x2v9:v1\\nord-001 status=open";`,
      "      return {",
      `        outcome: "OK",`,
      "        exitCode: 0,",
      `        frame: { kind: "snapshot", token: "k7m2p9x1/m3b8x2v9:v1", text: syncText, json: JSON.stringify({ token: "k7m2p9x1/m3b8x2v9:v1", kind: "snapshot", entities: rows }) },`,
      "        renderEntities: rows,",
      "      };",
      "    }",
      `    const mode = String(input.args["mode"] ?? "ERROR");`,
      `    if (mode === "RESOLVED") return { outcome: "OK", exitCode: 0, frame: { kind: "delta", token: "k7m2p9x1/n8c4q2z0:v2", text: "@n8c4q2z0:v2", json: "{}" } };`,
      `    if (mode === "HIDDEN_TARGET") return { outcome: "CONFLICT", exitCode: 4, error: { code: "HIDDEN_TARGET", retryable: false, trace_id: input.traceId, hint: "widen" } };`,
      `    if (mode === "CAS_CONFLICT") return { outcome: "CONFLICT", exitCode: 4, frame: { kind: "delta", token: "k7m2p9x1/n8c4q2z0:v2", text: "@n8c4q2z0:v2", json: "{}" }, error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId } };`,
      `    if (mode === "GATE_TIMEOUT") return { outcome: "GATE_TIMEOUT", exitCode: 5, frame: { kind: "delta", token: "k7m2p9x1/n8c4q2z0:v2", text: "@n8c4q2z0:v2", json: "{}" }, error: { code: "GATE_TIMEOUT", retryable: true, trace_id: input.traceId } };`,
      `    if (mode === "AMBIGUOUS_COMMIT") return { outcome: "AMBIGUOUS_COMMIT", exitCode: 6, frame: { kind: "ambiguous", token: null, text: "?! op-12", json: "{}" }, error: { code: "AMBIGUOUS_COMMIT", retryable: true, trace_id: input.traceId, op_id: "op-12" } };`,
      `    return { outcome: "ERROR", exitCode: 1, error: { code: "INTERNAL", retryable: false, trace_id: input.traceId } };`,
      "  },",
      "};",
      "const code = await serveCli(app);",
      "db.close();",
      "process.exit(code);",
    ].join("\n"),
  );
}

describe("CLI-TRANSPORT-AND-TTY", () => {
  it("[CLI-001] stdout emits only wire frames for snapshot, delta, and ambiguous outcome paths", async () => {
    await withTempDir(async (tmp) => {
      const runnerPath = join(tmp, "runner.ts");
      const dbPath = join(tmp, "cli.sqlite");
      writeCliRunnerScript(runnerPath, dbPath);
      const env = { TRACEPARENT: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" };

      const okRes = await spawnCliWithOptions(["bun", "run", runnerPath, "orders"], { env, timeoutMs: 5000 });
      expect(okRes.exitCode).toBe(0);
      expect(okRes.stdout.startsWith("@")).toBe(true);
      expect(okRes.stdout).toContain("k7m2p9x1/m3b8x2v9:v1");
      expect(okRes.stdout).toContain("ord-001 status=open");
      expect(okRes.stdout).not.toContain("\u001b[");

      const casRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "CAS_CONFLICT"], { env, timeoutMs: 5000 });
      expect(casRes.exitCode).toBe(OUTCOME_TO_EXIT_CODE.CONFLICT);
      expect(casRes.stdout.trim()).toBe("@n8c4q2z0:v2");

      const gateRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "GATE_TIMEOUT"], { env, timeoutMs: 5000 });
      expect(gateRes.exitCode).toBe(OUTCOME_TO_EXIT_CODE.GATE_TIMEOUT);
      expect(gateRes.stdout.trim()).toBe("@n8c4q2z0:v2");

      const ambRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "AMBIGUOUS_COMMIT"], { env, timeoutMs: 5000 });
      expect(ambRes.exitCode).toBe(OUTCOME_TO_EXIT_CODE.AMBIGUOUS_COMMIT);
      expect(ambRes.stdout.trim()).toBe("?! op-12");
    });
  });

  it("[CLI-001] stderr receives JSON error payloads and TRACEPARENT correlation lines", async () => {
    await withTempDir(async (tmp) => {
      const runnerPath = join(tmp, "runner.ts");
      const dbPath = join(tmp, "cli-errors.sqlite");
      writeCliRunnerScript(runnerPath, dbPath);
      const env = { TRACEPARENT: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" };

      const hiddenRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "HIDDEN_TARGET"], { env, timeoutMs: 5000 });
      expect(hiddenRes.exitCode).toBe(OUTCOME_TO_EXIT_CODE.CONFLICT);
      expect(hiddenRes.stdout.trim()).toBe("");
      expect(hiddenRes.stderr).toContain("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
      assertErrorPayload(hiddenRes.stderr, "HIDDEN_TARGET");

      const errRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "ERROR"], { env, timeoutMs: 5000 });
      expect(errRes.exitCode).toBe(1);
      expect(errRes.stdout.trim()).toBe("");
      assertErrorPayload(errRes.stderr, "INTERNAL");

      const casRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "CAS_CONFLICT"], { env, timeoutMs: 5000 });
      expect(casRes.exitCode).toBe(4);
      assertErrorPayload(casRes.stderr, "CAS_CONFLICT");

      const gateRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "GATE_TIMEOUT"], { env, timeoutMs: 5000 });
      expect(gateRes.exitCode).toBe(5);
      assertErrorPayload(gateRes.stderr, "GATE_TIMEOUT");

      const ambRes = await spawnCliWithOptions(["bun", "run", runnerPath, "fail", "--mode", "AMBIGUOUS_COMMIT"], { env, timeoutMs: 5000 });
      expect(ambRes.exitCode).toBe(6);
      assertErrorPayload(ambRes.stderr, "AMBIGUOUS_COMMIT");
    });
  });

  it("[CLI-001] --progress-fd 3 isolates progress heartbeats away from stdout and stderr", async () => {
    await withTempDir(async (tmp) => {
      const runnerPath = join(tmp, "runner.ts");
      const dbPath = join(tmp, "cli-progress.sqlite");
      const fd3Path = join(tmp, "fd3.log");
      writeCliRunnerScript(runnerPath, dbPath);
      const fd3Shell = `exec bun run "$1" fail --mode RESOLVED --until "etaMin <= 15" --progress-fd 3 3>"$2"`;
      const fd3Run = await spawnCliWithOptions(["sh", "-c", fd3Shell, "_", runnerPath, fd3Path], { timeoutMs: 5000 });
      expect(fd3Run.exitCode).toBe(0);
      expect(fd3Run.stdout).not.toContain("polling");
      expect(fd3Run.stderr).not.toContain("polling");
      const fd3Content = await Bun.file(fd3Path).text();
      expect(fd3Content).toContain("polling");
      expect(fd3Content).toContain("converged");
    });
  });

  it("[CLI-002] real PTY renders ANSI pi_render table while piped stdout emits compact pi_sync", async () => {
    const scriptBin = Bun.which("script");
    if (scriptBin === null) throw new Error("CLI-002 requires POSIX 'script' utility for real PTY testing");
    await withTempDir(async (tmp) => {
      const runnerPath = join(tmp, "runner.ts");
      const dbPath = join(tmp, "cli-tty.sqlite");
      writeCliRunnerScript(runnerPath, dbPath);

      const pipeRes = await spawnCliWithOptions(["bun", "run", runnerPath, "orders"], { timeoutMs: 5000 });
      expect(pipeRes.exitCode).toBe(0);
      expect(pipeRes.stdout).not.toContain("\u001b[");
      expect(pipeRes.stdout).toContain("ord-001 status=open");
      expect(pipeRes.stdout).not.toContain("STATUS");

      const ptyCmd =
        process.platform === "darwin"
          ? [scriptBin, "-q", "/dev/null", "bun", "run", runnerPath, "orders"]
          : [scriptBin, "-qec", `bun run ${JSON.stringify(runnerPath)} orders`, "/dev/null"];
      const ptyRes = await spawnCliWithOptions(ptyCmd, { timeoutMs: 5000 });
      expect(ptyRes.exitCode).toBe(0);
      expect(ptyRes.stdout).toContain("STATUS");
      expect(ptyRes.stdout).toContain("ord-001");
      expect(ptyRes.stdout).toContain("\r\n");
      expect(ptyRes.stdout).not.toContain("ord-001 status=open");
      expect(ptyRes.stdout).toContain("\u001b[");
    });
  });

  it("[CLI-003] unsupported capability flags fail statically without invoking the app", async () => {
    let invoked = 0;
    const partialApp = makeCapApp({ baseline: true, merkle: false, wal: false, gate: false }, () => {
      invoked += 1;
    });
    const bannedInvocations: readonly (readonly string[])[] = [
      ["orders", "--until", "etaMin <= 15"],
      ["orders", "--timeout", "1s"],
      ["orders", "--progress-fd", "3"],
      ["cancel", "--id", "ord-1", "--op-id", "op-1"],
      ["orders", "--have", "dead0000:0"],
      ["orders", "--repair", "ord-001"],
    ];
    for (const argv of bannedInvocations) {
      const code = await serveCli(partialApp, { argv: [...argv], isTty: false });
      expect(code).toBe(1);
    }
    expect(invoked).toBe(0);
  });

  it("[CLI-003] bun build --compile binaries run query and mutation flows in isolated XDG env", async () => {
    await withTempDir(async (tmp) => {
      const emptyCwd = join(tmp, "isolated-cwd");
      mkdirSync(emptyCwd);
      const shopEntry = join(import.meta.dir, "../../../examples/shop/src/index.ts");
      const sqliteEntry = join(import.meta.dir, "../../../examples/stateful-sqlite/src/index.ts");
      expect(existsSync(shopEntry)).toBe(true);
      expect(existsSync(sqliteEntry)).toBe(true);

      const shopBin = join(tmp, "shop-bin");
      const sqliteBin = join(tmp, "sqlite-bin");
      const buildShop = await spawnCliWithOptions(["bun", "build", shopEntry, "--compile", "--outfile", shopBin], { timeoutMs: 30_000 });
      const buildSqlite = await spawnCliWithOptions(["bun", "build", sqliteEntry, "--compile", "--outfile", sqliteBin], {
        timeoutMs: 30_000,
      });
      expect(buildShop.exitCode).toBe(0);
      expect(buildSqlite.exitCode).toBe(0);

      const env = { XDG_CACHE_HOME: join(tmp, "xdg-cache"), XDG_STATE_HOME: join(tmp, "xdg-state") };
      const shopQuery = await spawnCliWithOptions([shopBin, "orders", "--fields", "status,ship,items", "--budget", "75"], {
        cwd: emptyCwd,
        env,
        timeoutMs: 5000,
      });
      const sqliteQuery = await spawnCliWithOptions([sqliteBin, "tasks", "--state", "open"], { cwd: emptyCwd, env, timeoutMs: 5000 });
      const sqliteMut = await spawnCliWithOptions([sqliteBin, "completeTask", "--id", "task-1"], { cwd: emptyCwd, env, timeoutMs: 5000 });
      expect(shopQuery.exitCode).toBe(0);
      expect(shopQuery.stdout).toContain("ord-001");
      expect(sqliteQuery.exitCode).toBe(0);
      expect(sqliteQuery.stdout).toContain("task-1");
      expect(sqliteMut.exitCode).toBe(0);
      expect(sqliteMut.stdout).toContain("done");
    });
  });

  it("[CLI-004] unopened --progress-fd >= 3 and unsafe integer --budget emit structured JSON errors", async () => {
    await withTempDir(async (tmp) => {
      const runnerPath = join(tmp, "runner.ts");
      const dbPath = join(tmp, "cli-ebadf.sqlite");
      writeCliRunnerScript(runnerPath, dbPath);
      const ebadf = await spawnCliWithOptions(
        ["bun", "run", runnerPath, "fail", "--mode", "RESOLVED", "--until", "etaMin <= 15", "--progress-fd", "99"],
        { timeoutMs: 5000 },
      );
      expect(ebadf.exitCode).toBe(1);
      expect(ebadf.stdout.trim()).toBe("");
      expect(ebadf.stderr).not.toContain("writeProgressHeartbeatCore");
      const firstLine = ebadf.stderr.trim().split("\n")[0] ?? "";
      let structuredError = false;
      try {
        const parsedErr = JSON.parse(firstLine) as Record<string, unknown>;
        structuredError = typeof parsedErr["code"] === "string" && typeof parsedErr["trace_id"] === "string";
      } catch {
        structuredError = false;
      }
      expect(structuredError).toBe(true);

      for (const badBudget of ["1152921504606847000", "1e308"] as const) {
        const bad = await spawnCliWithOptions(["bun", "run", runnerPath, "orders", "--budget", badBudget], { timeoutMs: 5000 });
        expect(bad.exitCode).toBe(1);
        expect(bad.stdout.trim()).toBe("");
        assertErrorPayload(bad.stderr, "INVALID_FLAG");
      }

      for (const hugeFd of ["2147483647", "2147483648", "999999999999", "9007199254740993"] as const) {
        const huge = await spawnCliWithOptions(
          ["bun", "run", runnerPath, "fail", "--mode", "RESOLVED", "--until", "etaMin <= 15", "--progress-fd", hugeFd],
          { timeoutMs: 3000 },
        );
        expect(huge.exitCode).toBe(1);
        expect(huge.stdout.trim()).toBe("");
        assertErrorPayload(huge.stderr, "INVALID_FLAG");
      }
    });
  });

  it("[E2E-SQLITE-002] [E2E-SQLITE-003] stateful-sqlite persists txRev across CLI restarts and binds mcp --http despite stdin EOF", async () => {
    await withTempDir(async (tmp) => {
      const sqliteEntry = join(import.meta.dir, "../../../examples/stateful-sqlite/src/index.ts");
      const env = { HOME: tmp, XDG_CACHE_HOME: join(tmp, "cache"), XDG_STATE_HOME: join(tmp, "state") };

      const p1 = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks"], { env, timeoutMs: 5000 });
      expect(p1.exitCode).toBe(0);
      const tok1 = (p1.stdout.trim().split("\n")[0] ?? "").slice(1);

      const p2 = await spawnCliWithOptions(["bun", "run", sqliteEntry, "completeTask", "--id", "task-1", "--if-state", tok1], {
        env,
        timeoutMs: 5000,
      });
      expect(p2.exitCode).toBe(0);

      const p3 = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks"], { env, timeoutMs: 5000 });
      expect(p3.exitCode).toBe(0);
      expect(p3.stdout).toContain('task-1 state="done"');

      const p4 = await spawnCliWithOptions(["bun", "run", sqliteEntry, "completeTask", "--id", "task-2", "--if-state", tok1], {
        env,
        timeoutMs: 5000,
      });
      expect(p4.exitCode).toBe(4);
      assertErrorPayload(p4.stderr, "CAS_CONFLICT");

      const pFields = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks", "--fields", "state,title", "--budget", "30"], {
        env,
        timeoutMs: 5000,
      });
      expect(pFields.exitCode).toBe(0);
      const tokFields = (pFields.stdout.trim().split("\n")[0] ?? "").slice(1);
      expect(tokFields).toContain("~f");
      const mutFields = await spawnCliWithOptions(["bun", "run", sqliteEntry, "completeTask", "--id", "task-1", "--if-state", tokFields], {
        env,
        timeoutMs: 5000,
      });
      expect(mutFields.exitCode).toBe(0);
      const pMasked = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks", "--fields", "title"], { env, timeoutMs: 5000 });
      const mutMasked = await spawnCliWithOptions(
        ["bun", "run", sqliteEntry, "completeTask", "--id", "task-2", "--if-state", (pMasked.stdout.trim().split("\n")[0] ?? "").slice(1)],
        { env, timeoutMs: 5000 },
      );
      expect(mutMasked.exitCode).toBe(4);
      assertErrorPayload(mutMasked.stderr, "FIELD_MASKED");

      const hasBinCache =
        existsSync(env.XDG_CACHE_HOME) &&
        readdirSync(env.XDG_CACHE_HOME, { recursive: true }).some((entry) => String(entry).endsWith(".bin"));
      expect(hasBinCache).toBe(false);

      for (const badArgs of [
        ["tasks", "--until", "true"],
        ["tasks", "--have", "dead0000:0"],
        ["tasks", "--repair", "task-1"],
        ["completeTask", "--id", "task-1", "--op-id", "op-1"],
      ] as const) {
        const rejected = await spawnCliWithOptions(["bun", "run", sqliteEntry, ...badArgs], { env, timeoutMs: 5000 });
        expect(rejected.exitCode).toBe(1);
        expect(rejected.stdout.trim()).toBe("");
      }

      const probe = Bun.serve({ port: 0, fetch: () => new Response() });
      const port = probe.port;
      await probe.stop(true);
      const proc = Bun.spawn(["bun", "run", sqliteEntry, "mcp", "--http", "--port", String(port)], {
        env: { ...process.env, ...env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      try {
        let ok = false;
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && !ok) {
          try {
            const res = await fetch(`http://127.0.0.1:${String(port)}/mcp`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
            });
            ok = res.status === 200;
          } catch {
            await Bun.sleep(50);
          }
        }
        expect(ok).toBe(true);
      } finally {
        proc.kill();
        await proc.exited;
      }
    });
  });

  it("[CLI-005] shop CLI masks secret fields in --format json and rejects empty --add-sku and non-positive --qty", async () => {
    await withTempDir(async (tmp) => {
      const shopEntry = join(import.meta.dir, "../../../examples/shop/src/index.ts");
      const env = { XDG_CACHE_HOME: join(tmp, "xdg-cache"), XDG_STATE_HOME: join(tmp, "xdg-state") };
      const jsonRes = await spawnCliWithOptions(["bun", "run", shopEntry, "orders", "--format", "json"], { env, timeoutMs: 5000 });
      expect(jsonRes.exitCode).toBe(0);
      const parsed = JSON.parse(jsonRes.stdout) as { readonly token: string; readonly entities: readonly Record<string, string>[] };
      expect(parsed.entities[0]?.["cardToken"]).toBe("[REDACTED]");

      for (const badArgs of [
        ["--add-sku", "", "--qty", "1", "--op-id", "op-empty-sku"],
        ["--add-sku", "sku-7", "--qty", "-5", "--op-id", "op-qty-neg"],
        ["--add-sku", "sku-7", "--qty", "0", "--op-id", "op-qty-zero"],
      ] as const) {
        const rejected = await spawnCliWithOptions(
          ["bun", "run", shopEntry, "updateOrder", "--id", "ord-001", "--if-state", parsed.token, ...badArgs],
          { env, timeoutMs: 5000 },
        );
        expect(rejected.exitCode).toBe(1);
        expect(rejected.stdout.trim()).toBe("");
      }
      const afterJson = await spawnCliWithOptions(["bun", "run", shopEntry, "orders", "--format", "json"], { env, timeoutMs: 5000 });
      const items =
        (JSON.parse(afterJson.stdout) as { readonly entities: readonly { items?: Record<string, unknown> }[] }).entities[0]?.items ?? {};
      expect(Object.hasOwn(items, "") || Object.hasOwn(items, "sku-7")).toBe(false);
    });
  });

  it("[CLI-006] serveCli with isTty true emits ANSI escapes in human table output", async () => {
    const chunks: string[] = [];
    const origWrite = process.stdout.write;
    process.stdout.write = ((chunk: string) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await serveCli(
        makeCapApp({ baseline: true, merkle: true, wal: true, gate: true }, undefined, [
          { id: "n-01", status: "degraded", tempC: 88, traceId: "req_a81f", cardToken: "[REDACTED]" },
        ]),
        { argv: ["orders"], isTty: true },
      );
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }
    const rendered = chunks.join("");
    expect(rendered).toContain("\u001b[");
    expect(rendered).toContain("n-01");
    expect(rendered).toContain("88");
    expect(rendered).toContain("req_a81f");
  });
});
