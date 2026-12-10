import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import { parseCliArgs, renderHumanTable, serveCli } from "../src/index";

describe("@dyffr/cli", () => {
  test("parses flags, prevents -h value hijack, rejects malformed --have/--fields, and spawns piped CLI", async () => {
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
      const env = { ...process.env, XDG_CACHE_HOME: join(dir, "cache"), XDG_STATE_HOME: join(dir, "state") };
      const p1 = Bun.spawn(["bun", "run", shopEntry, "orders", "--budget", "75", "--fields", "status,ship,items"], {
        stdout: "pipe",
        stderr: "pipe",
        env,
      });
      const out1 = await new Response(p1.stdout).text();
      expect(await p1.exited).toBe(0);
      expect(out1.startsWith("@")).toBe(true);
      const tok = (out1.split("\n")[0] ?? "").slice(1);

      const p2 = Bun.spawn(
        ["bun", "run", shopEntry, "updateOrder", "--id", "ord-003", "--status", "canceled", "--if-state", tok, "--op-id", "op-1"],
        { stdout: "pipe", stderr: "pipe", env },
      );
      const [err2, code2] = await Promise.all([new Response(p2.stderr).text(), p2.exited]);
      expect(code2).toBe(4);
      expect(err2).toContain("HIDDEN_TARGET");

      const p3 = Bun.spawn(["bun", "run", shopEntry, "orders", "--have", "bad"], { stdout: "pipe", stderr: "pipe", env });
      expect(await p3.exited).toBe(1);
    });
  });
});
