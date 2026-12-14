import { describe, expect, test } from "bun:test";
import type { JsonObject } from "@dyffr/contracts";
import { createMcpClientProxy } from "../src/index";
import type { McpToolCallResult } from "../src/index";

function frameResult(text: string): McpToolCallResult {
  return { isError: false, content: [{ type: "text", text }] };
}

function syncOf(args: JsonObject | undefined): Record<string, unknown> {
  return (args?.["_sync"] ?? {}) as Record<string, unknown>;
}

describe("@dyffr/mcp client proxy state", () => {
  test("[MCP-003] tracks tokens, attestations, and cas refresh across queries and mutations", async () => {
    const calls: { name: string; args: JsonObject }[] = [];
    const listFrame = ["@tok:5", "+ e1 a=1", "+ e2 b=2"].join("\n");
    let listCalls = 0;
    const proxy = createMcpClientProxy({
      mutateTools: ["putItem"],
      callTool: async (name, args) => {
        calls.push({ name, args });
        if (name === "putItem") return frameResult("@tok:6\n+ e3 c=3");
        listCalls++;
        return frameResult(listCalls === 1 ? listFrame : "=:c9");
      },
    });
    const first = await proxy.call("listItems", {}, { fields: ["a"] });
    expect(first.isError).toBe(false);
    expect(syncOf(calls[0]?.args)).toStrictEqual({ fields: ["a"] });
    const second = await proxy.call("listItems", {});
    expect(second.content[0]?.text).toBe("=:c9");
    expect(second.isError).toBe(false);
    const secondSync = syncOf(calls[1]?.args);
    expect(secondSync["since"]).toBe("tok:5");
    expect(secondSync["fields"]).toBe(undefined);
    expect(String(secondSync["have"])).toMatch(/^[A-Za-z0-9_-]{8}:2$/);
    await proxy.call("listItems", {});
    expect(syncOf(calls[2]?.args)["since"]).toBe("tok:c9");
    const mutation = await proxy.call("putItem", { id: "e3", c: "3" }, { ifState: "tok:c9", opId: "op-7" });
    expect(mutation.isError).toBe(false);
    expect(syncOf(calls[3]?.args)).toStrictEqual({ if_state: "tok:c9", op_id: "op-7" });
    await proxy.call("listItems", {});
    expect(syncOf(calls[4]?.args)["since"]).toBe("tok:c9");
    proxy.resetCache();
    await proxy.call("listItems", {});
    expect(Object.hasOwn(calls[5]?.args ?? {}, "_sync")).toBe(false);
    expect(calls.length).toBe(6);
  });

  test("injects custom key fields and attestation computation into sync payloads", async () => {
    const attestations: string[] = [];
    const calls: { name: string; args: JsonObject }[] = [];
    const proxy = createMcpClientProxy({
      keyField: "sku",
      protocolVer: 1,
      computeAttestation: (entities, keyField, viewSig) => {
        attestations.push(`${keyField}:${entities.length}:${String(viewSig)}`);
        return "att-zz:9";
      },
      callTool: async (name, args) => {
        calls.push({ name, args });
        return frameResult(["@alt/9", "+ s1 price=5"].join("\n"));
      },
    });
    const first = await proxy.call("stock", { shelf: "a1" });
    expect(first.content[0]?.text).toBe("@alt/9\n+ s1 price=5");
    expect(syncOf(calls[0]?.args)).toStrictEqual({});

    await proxy.call("stock", {});
    expect(syncOf(calls[1]?.args)).toStrictEqual({});

    await proxy.call("stock", { shelf: "a1" });
    expect(syncOf(calls[2]?.args)["since"]).toBe("alt/9");
    expect(attestations).toStrictEqual(["sku:1:null"]);

    await proxy.call("stock", { shelf: "a1" }, { repair: "s1", allowRacyCas: true, timeoutMs: 2500 });
    expect(syncOf(calls[3]?.args)).toStrictEqual({
      repair: "s1",
      allow_racy_cas: true,
      timeout: "2500ms",
    });
  });
});
