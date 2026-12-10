import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import { parseCliArgs, serveCli } from "../src/index";

describe("@dyffr/cli", () => {
  test("parses flags, enforces axis orthogonality, and prints help", async () => {
    await withTempDir(async (dir) => {
      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const parsed = parseCliArgs(shopApp, ["orders", "--budget", "75", "--fields", "status"], false);
      expect(parsed.sync.budget).toBe(75);
      expect(parsed.sync.format).toBe("compact");
      expect(() => parseCliArgs(shopApp, ["orders", "--plan"], false)).toThrow();
      expect(await serveCli(shopApp, { argv: ["--help"] })).toBe(0);
    });
  });
});
