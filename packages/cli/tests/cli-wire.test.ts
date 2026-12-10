import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import type { TransportApp, TransportCommandSpec } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { serveCli } from "../src/index";

const syncSpec: TransportCommandSpec = {
  name: "sync-up",
  kind: "query",
  requireOpId: false,
  argKeys: ["id"],
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
};

describe("@dyffr/cli serve error boundaries", () => {
  test("rethrows failures that are not domain errors instead of mapping them to exit codes", async () => {
    const crashingApp = {
      name: "crasher",
      version: PROTOCOL_VERSION,
      capabilities: { baseline: true, merkle: true, wal: true, gate: true },
      commands: [syncSpec],
      invoke: async () => {
        throw new TypeError("boom-invocation");
      },
    } satisfies TransportApp;
    await expect(serveCli(crashingApp, { argv: ["sync-up", "--id", "x"], isTty: false })).rejects.toThrow("boom-invocation");
  });

  test("renders human snapshot tables through the wired terminal-width renderer", async () => {
    const chunks: string[] = [];
    const origOut = process.stdout.write;
    process.stdout.write = ((chunk: string) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const exit = await serveCli(createShopApp(), { argv: ["orders", "--budget", "40"], isTty: true });
      expect(exit).toBe(0);
    } finally {
      process.stdout.write = origOut;
    }
    const out = chunks.join("");
    expect(out).toContain("ID");
    expect(out).toContain("ord-001");
  });
});
