import { describe, expect, test } from "bun:test";
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import type { JsonSchemaProperty, TransportApp, TransportCommandSpec } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import { parseCliArgs } from "../src/index";
import { serveCli } from "../src/index";

const numberArgSpec: TransportCommandSpec = {
  name: "report",
  kind: "query",
  requireOpId: false,
  argKeys: ["limit", "verbose", "tags", "filter", "ratio"],
  inputSchema: {
    type: "object",
    properties: {
      limit: { type: "integer" },
      verbose: { type: "boolean" },
      tags: { type: "array" },
      filter: { type: "object" },
      ratio: { type: "number" },
    } as Record<string, JsonSchemaProperty>,
  },
};

const customApp: TransportApp = {
  name: "reporter",
  version: PROTOCOL_VERSION,
  capabilities: { baseline: true, merkle: true, wal: true, gate: true },
  commands: [numberArgSpec],
  invoke: async () => {
    throw new Error("invoke is unreachable from parseCliArgs tests");
  },
};

describe("@dyffr/cli schema coercion and serve paths", () => {
  test("coerces integer, number, boolean, array, and object flags", () => {
    const inv = parseCliArgs(
      customApp,
      ["report", "--limit", "5", "--ratio", "2.5", "--tags", "a,b,c", "--filter", '{"tier":"vip"}', "--verbose"],
      false,
    );
    expect(inv.args["limit"]).toBe(5);
    expect(inv.args["ratio"]).toBe(2.5);
    expect(inv.args["tags"]).toStrictEqual(["a", "b", "c"]);
    expect(inv.args["filter"]).toStrictEqual({ tier: "vip" });
    expect(inv.args["verbose"]).toBe(true);
    const boolNext = parseCliArgs(customApp, ["report", "--verbose", "--limit", "1"], false);
    expect(boolNext.args["verbose"]).toBe(true);
    const boolValue = parseCliArgs(customApp, ["report", "--verbose=false", "--limit=1"], false);
    expect(boolValue.args["verbose"]).toBe(false);
  });

  test("serveCli prints help and maps flag errors to stderr payloads", async () => {
    const shop = createShopApp();
    await withTempDir(async (_dir) => {
      const outPath = join(tmpdir(), `cli-help-${Date.now()}.txt`);
      const errPath = join(tmpdir(), `cli-err-${Date.now()}.txt`);
      const outFd = openSync(outPath, "w");
      const errFd = openSync(errPath, "w");
      const origOut = process.stdout.write;
      const origErr = process.stderr.write;
      const origEnv = process.env["DYFFR_PROGRESS_FD"];
      process.env["DYFFR_PROGRESS_FD"] = "not-a-fd";
      process.stdout.write = ((chunk: string) => {
        writeSync(outFd, chunk);
        return true;
      }) as typeof process.stdout.write;
      process.stderr.write = ((chunk: string) => {
        writeSync(errFd, chunk);
        return true;
      }) as typeof process.stderr.write;
      try {
        const helpExit = await serveCli(shop, { argv: ["--help"] });
        expect(helpExit).toBe(0);
        const flagExit = await serveCli(shop, { argv: ["bogusCommand"] });
        expect(flagExit).toBe(1);
      } finally {
        process.stdout.write = origOut;
        process.stderr.write = origErr;
        if (origEnv === undefined) Reflect.deleteProperty(process.env, "DYFFR_PROGRESS_FD");
        else process.env["DYFFR_PROGRESS_FD"] = origEnv;
        closeSync(outFd);
        closeSync(errFd);
      }
      const help = readFileSync(outPath, "utf8");
      expect(help).toContain("Usage: shop");
      expect(help).toContain("orders (query)");
      const errText = readFileSync(errPath, "utf8");
      expect(errText).toContain("UNKNOWN_COMMAND");
    });
  });

  test("serveCli renders query frames in compact mode", async () => {
    const shop = createShopApp({
      cacheDir: join(tmpdir(), `cli-frame-cache-${Date.now()}`),
      stateDir: join(tmpdir(), `cli-frame-state-${Date.now()}`),
    });
    const chunks: string[] = [];
    const origOut = process.stdout.write;
    process.stdout.write = ((chunk: string) => {
      chunks.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      const exit = await serveCli(shop, { argv: ["orders", "--budget", "40"] });
      expect(exit).toBe(0);
    } finally {
      process.stdout.write = origOut;
    }
    const out = chunks.join("");
    expect(out.startsWith("@")).toBe(true);
    expect(out).toContain("ord-001");
  });
});
