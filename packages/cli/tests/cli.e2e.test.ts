import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { assertErrorPayload, spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";

type CliEnv = Readonly<Record<string, string | undefined>>;

function firstToken(stdout: string): string {
  return (stdout.trim().split("\n")[0] ?? "").slice(1);
}

async function expectFieldMasking(sqliteEntry: string, env: CliEnv): Promise<void> {
  const pFields = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks", "--fields", "state,title", "--budget", "30"], {
    env,
    timeoutMs: 5000,
  });
  expect(pFields.exitCode).toBe(0);
  const tokFields = firstToken(pFields.stdout);
  expect(tokFields).toContain("~f");
  const mutFields = await spawnCliWithOptions(["bun", "run", sqliteEntry, "completeTask", "--id", "task-1", "--if-state", tokFields], {
    env,
    timeoutMs: 5000,
  });
  expect(mutFields.exitCode).toBe(0);
  const pMasked = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks", "--fields", "title"], { env, timeoutMs: 5000 });
  const mutMasked = await spawnCliWithOptions(
    ["bun", "run", sqliteEntry, "completeTask", "--id", "task-2", "--if-state", firstToken(pMasked.stdout)],
    { env, timeoutMs: 5000 },
  );
  expect(mutMasked.exitCode).toBe(4);
  assertErrorPayload(mutMasked.stderr, "FIELD_MASKED");
}

async function expectMcpHttpBinding(sqliteEntry: string, env: CliEnv): Promise<void> {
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
}

describe("CLI-TRANSPORT-AND-TTY", () => {
  it("[E2E-SQLITE-002] [E2E-SQLITE-003] stateful-sqlite persists txRev across CLI restarts and binds mcp --http despite stdin EOF", async () => {
    await withTempDir(async (tmp) => {
      const sqliteEntry = join(import.meta.dir, "../../../examples/stateful-sqlite/src/index.ts");
      const env = { HOME: tmp, XDG_CACHE_HOME: join(tmp, "cache"), XDG_STATE_HOME: join(tmp, "state") };

      const p1 = await spawnCliWithOptions(["bun", "run", sqliteEntry, "tasks"], { env, timeoutMs: 5000 });
      expect(p1.exitCode).toBe(0);
      const tok1 = firstToken(p1.stdout);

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

      await expectFieldMasking(sqliteEntry, env);

      const hasBinCache =
        existsSync(env.XDG_CACHE_HOME) &&
        readdirSync(env.XDG_CACHE_HOME, { recursive: true }).some((entry) => String(entry).endsWith(".bin"));
      expect(hasBinCache).toBe(false);

      for (const badArgs of [
        ["tasks", "--until", "true"],
        ["tasks", "--have", "dead0000:0"],
        ["tasks", "--repair", "task-1"],
        ["completeTask", "--id", "task-1", "--op-id", "op-1"],
      ]) {
        const rejected = await spawnCliWithOptions(["bun", "run", sqliteEntry, ...badArgs], { env, timeoutMs: 5000 });
        expect(rejected.exitCode).toBe(1);
        expect(rejected.stdout.trim()).toBe("");
      }

      await expectMcpHttpBinding(sqliteEntry, env);
    });
  });
});
