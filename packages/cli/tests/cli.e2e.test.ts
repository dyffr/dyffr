import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject, parseJsonValue } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { spawnCli, withTempDir } from "../../../scripts/test-invariants";
import { parseCliArgs, renderHumanTable, serveCli } from "../src/index";

describe("@dyffr/cli", () => {
  test("parses flags, isolates stdout/stderr channels, verifies --plan zero-mutation, and rejects malformed inputs", async () => {
    await withTempDir(async (dir) => {
      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const parsed = parseCliArgs(shopApp, ["orders", "--budget", "75", "--fields", "status"], false);
      expect(parsed.sync.budget).toBe(75);
      expect(parsed.sync.format).toBe("compact");
      expect(parseCliArgs(shopApp, ["orders", "--status", "-h"], false).args["status"]).toBe("-h");
      expect(() => parseCliArgs(shopApp, ["orders", "--plan"], false)).toThrow();
      expect(() => parseCliArgs(shopApp, ["orders", "--fields", ""], false)).toThrow();
      expect(() => parseCliArgs(shopApp, ["orders", "--have", "bad"], false)).toThrow();
      expect(await serveCli(shopApp, { argv: ["--help"] })).toBe(0);
      expect(await serveCli(shopApp, { argv: ["orders", "--status", "-h"] })).toBe(0);
      expect(renderHumanTable([])).toBe("(empty)");

      const shopEntry = join(import.meta.dir, "../../../examples/shop/src/index.ts");
      const env = { XDG_CACHE_HOME: join(dir, "cache"), XDG_STATE_HOME: join(dir, "state") };
      const r1 = await spawnCli(["bun", "run", shopEntry, "orders", "--budget", "75", "--fields", "status,ship,items"], env);
      expect(r1.exitCode).toBe(0);
      expect(r1.stderr).toBe("");
      expect(r1.stdout.startsWith("@")).toBe(true);
      const tok = (r1.stdout.split("\n")[0] ?? "").slice(1);

      const plan = await spawnCli(
        ["bun", "run", shopEntry, "updateOrder", "--id", "ord-001", "--status", "packed", "--if-state", tok, "--plan"],
        env,
      );
      expect(plan.exitCode).toBe(0);
      expect(plan.stderr).toBe("");
      expect(plan.stdout).toContain("? plan precond=ok");
      const afterPlan = await spawnCli(
        ["bun", "run", shopEntry, "orders", "--since", tok, "--fields", "status,ship,items", "--budget", "75"],
        env,
      );
      expect(afterPlan.exitCode).toBe(0);
      expect(afterPlan.stdout.trim()).toBe("=");

      const r2 = await spawnCli(
        ["bun", "run", shopEntry, "updateOrder", "--id", "ord-003", "--status", "canceled", "--if-state", tok, "--op-id", "op-1"],
        env,
      );
      expect(r2.exitCode).toBe(4);
      expect(r2.stdout).toBe("");
      const err2 = parseJsonValue(r2.stderr.trim());
      expect(err2 !== null && isJsonObject(err2) ? err2["code"] : null).toBe("HIDDEN_TARGET");

      const r3 = await spawnCli(["bun", "run", shopEntry, "orders", "--have", "bad"], env);
      expect(r3.exitCode).toBe(1);
      expect(r3.stdout).toBe("");
      const err3 = parseJsonValue(r3.stderr.trim());
      expect(err3 !== null && isJsonObject(err3) && typeof err3["code"] === "string" && typeof err3["trace_id"] === "string").toBe(true);
    });
  });

  test("enforces zero-polyfill XDG isolation and axis rejection on stateful-sqlite", async () => {
    await withTempDir(async (dir) => {
      const sqliteEntry = join(import.meta.dir, "../../../examples/stateful-sqlite/src/index.ts");
      const env = { XDG_CACHE_HOME: join(dir, "no-cache"), XDG_STATE_HOME: join(dir, "no-state") };
      const ok = await spawnCli(["bun", "run", sqliteEntry, "tasks"], env);
      expect(ok.exitCode).toBe(0);
      expect(ok.stderr).toBe("");
      expect(ok.stdout.startsWith("@")).toBe(true);
      expect(existsSync(join(dir, "no-cache", "stateful-sqlite", "dyffr"))).toBe(false);

      const badAxis = await spawnCli(["bun", "run", sqliteEntry, "tasks", "--op-id", "op-forbidden"], env);
      expect(badAxis.exitCode).toBe(1);
      expect(badAxis.stdout).toBe("");
      const errJson = parseJsonValue(badAxis.stderr.trim());
      expect(errJson !== null && isJsonObject(errJson) && typeof errJson["code"] === "string").toBe(true);
    });
  });
});
