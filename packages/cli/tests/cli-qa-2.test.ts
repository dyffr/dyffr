import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { PROTOCOL_VERSION, type TransportApp, type TransportCapabilities } from "@dyffr/contracts";
import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
import { serveCli } from "../src/index";

function makeCapApp(caps: TransportCapabilities): TransportApp {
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
    ],
    invoke: async () => ({
      outcome: "OK",
      exitCode: 0,
      frame: { kind: "snapshot", token: "k7m2p9x1/m3b8x2v9:v1", text: "k7m2p9x1/m3b8x2v9:v1", json: "{}" },
    }),
  };
}

describe("CLI-QA-2", () => {
  it("[CLI-005] shop CLI masks secret fields in --format json and rejects non-positive --qty", async () => {
    await withTempDir(async (tmp) => {
      const shopEntry = join(import.meta.dir, "../../../examples/shop/src/index.ts");
      const env = { XDG_CACHE_HOME: join(tmp, "xdg-cache"), XDG_STATE_HOME: join(tmp, "xdg-state") };
      const jsonRes = await spawnCliWithOptions(["bun", "run", shopEntry, "orders", "--format", "json"], { env, timeoutMs: 5000 });
      expect(jsonRes.exitCode).toBe(0);
      const parsed = JSON.parse(jsonRes.stdout) as { readonly token: string; readonly entities: readonly Record<string, string>[] };
      expect(String(parsed.entities[0]?.["cardToken"] ?? "").startsWith("hmac:")).toBe(false);

      for (const badQty of ["-5", "0"] as const) {
        const rejected = await spawnCliWithOptions(
          [
            "bun",
            "run",
            shopEntry,
            "updateOrder",
            "--id",
            "ord-001",
            "--add-sku",
            "sku-7",
            "--qty",
            badQty,
            "--if-state",
            parsed.token,
            "--op-id",
            `op-qty-${badQty}`,
          ],
          { env, timeoutMs: 5000 },
        );
        expect(rejected.exitCode).toBe(1);
        expect(rejected.stdout.trim()).toBe("");
      }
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
      const app = makeCapApp({ baseline: true, merkle: true, wal: true, gate: true });
      const code = await serveCli(app, { argv: ["orders"], isTty: true });
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }
    expect(chunks.join("")).toContain("\u001b[");
  });
});
