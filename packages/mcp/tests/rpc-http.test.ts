import { describe, expect, test } from "bun:test";
import { DyffrDomainError, PROTOCOL_VERSION } from "@dyffr/contracts";
import { serveMcpHttp } from "../src/index";
import { executeToolCallRpcCore, handleStaticRpcCore, rpcErrPayload, rpcOkPayload } from "../src/rpc.core";
import { type RpcWire, makeFakeMcpApp, okRpcResult, postJsonRpc, testRpcDeps } from "./fixtures";

async function postWire(url: string, body: string): Promise<{ status: number; wire: RpcWire; raw: string }> {
  const { status, raw } = await postJsonRpc(url, body);
  return { status, raw, wire: JSON.parse(raw) as RpcWire };
}

async function captureStderr<T>(fn: () => Promise<T>): Promise<{ readonly result: T; readonly stderr: string }> {
  const errChunks: string[] = [];
  const origErr = process.stderr.write;
  process.stderr.write = ((chunk: string) => {
    errChunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    return { result: await fn(), stderr: errChunks.join("") };
  } finally {
    process.stderr.write = origErr;
  }
}

describe("@dyffr/mcp rpc core and http transport", () => {
  test("builds rpc payloads and answers initialize, tools/list, and ping", () => {
    expect(rpcOkPayload(7, { ok: true })).toStrictEqual({ jsonrpc: "2.0", id: 7, result: { ok: true } });
    expect(rpcErrPayload(null, -32700, "Parse error")).toStrictEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    const app = makeFakeMcpApp(async () => okRpcResult);
    expect(handleStaticRpcCore(app, "ping", "2024-11-05", testRpcDeps)).toStrictEqual({});
    const init = handleStaticRpcCore(app, "initialize", "2024-11-05", testRpcDeps) as {
      protocolVersion: string;
      serverInfo: { name: string; version: string };
    };
    expect(init.protocolVersion).toBe("2024-11-05");
    expect(init.serverInfo).toStrictEqual({ name: "fake-svc", version: String(PROTOCOL_VERSION) });
    const tools = handleStaticRpcCore(app, "tools/list", "2024-11-05", testRpcDeps) as { tools: { name: string }[] };
    expect(tools.tools.map((t) => t.name)).toStrictEqual(["echo"]);
    expect(handleStaticRpcCore(app, "no/such", "2024-11-05", testRpcDeps)).toBe(null);
  });

  test("[MCP-001] streams progress notifications while a tool call runs", async () => {
    const progressEvents: object[] = [];
    const app = makeFakeMcpApp(async (_input, onProgress) => {
      onProgress?.({ progress: 1, total: 2, message: "half" });
      onProgress?.({ progress: 2, total: 2, message: "done" });
      return okRpcResult;
    });
    const res = await executeToolCallRpcCore(
      app,
      { name: "echo", args: {}, progressToken: "tok-77" },
      testRpcDeps,
      "Bearer x",
      { authorization: "Bearer x" },
      (payload) => {
        progressEvents.push(payload);
      },
    );
    expect(res).toStrictEqual({ isError: false, content: [{ type: "text", text: "@t1:1\n+ r1 v=1" }] });
    expect(progressEvents.length).toBe(2);
    expect(progressEvents[0]).toStrictEqual({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: "tok-77", progress: 1, message: "half" },
    });
    expect(progressEvents[1]).toStrictEqual({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: "tok-77", progress: 2, message: "done" },
    });
    const silent: object[] = [];
    await executeToolCallRpcCore(
      makeFakeMcpApp(async () => okRpcResult),
      { name: "echo", args: {}, progressToken: undefined },
      testRpcDeps,
      undefined,
      undefined,
      (payload) => {
        silent.push(payload);
      },
    );
    expect(silent.length).toBe(0);
  });

  test("maps domain errors to MCP error content and logs a notification to stderr", async () => {
    const failing = makeFakeMcpApp(async () => {
      throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: true, details: { hint: "h" } });
    });
    const { result, stderr } = await captureStderr(() =>
      executeToolCallRpcCore(failing, { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, () => {}),
    );
    const payload = result as {
      isError: boolean;
      _meta: { outcome: string; retryable: boolean; trace_id: string };
      content: { text: string }[];
    };
    expect(payload.isError && payload._meta.outcome === "ERROR" && payload._meta.retryable).toBe(true);
    expect(JSON.parse(payload.content[0]?.text ?? "{}")).toStrictEqual({
      code: "INVALID_ARGS",
      retryable: true,
      trace_id: payload._meta.trace_id,
      hint: "h",
    });
    expect(JSON.parse(stderr.trim())).toMatchObject({
      method: "notifications/message",
      params: { level: "error", data: "INVALID_ARGS: bad input", logger: "fake-svc" },
    });
  });

  test("answers failures that are not domain errors with a fail-closed INTERNAL_ERROR payload", async () => {
    const boom = makeFakeMcpApp(async () => {
      throw new TypeError("boom-no-domain");
    });
    const { result } = await captureStderr(() =>
      executeToolCallRpcCore(boom, { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, () => {}),
    );
    const payload = result as { isError: boolean; _meta: { retryable: boolean }; content: { text: string }[] };
    expect(payload.isError && payload._meta.retryable).toBe(true);
    expect(JSON.parse(payload.content[0]?.text ?? "{}")).toMatchObject({ code: "INTERNAL_ERROR", hint: "boom-no-domain" });
  });

  test("serves http transport with precise rpc error codes", async () => {
    const app = makeFakeMcpApp(async (_input, onProgress) => {
      onProgress?.({ progress: 1, message: "tick" });
      return okRpcResult;
    });
    const handle = await serveMcpHttp(app, { port: 0 });
    try {
      const parseErr = await postWire(handle.url, "not-json{{");
      expect(parseErr.status === 400 && parseErr.wire.id === null && parseErr.wire.error?.code === -32700).toBe(true);
      const invalidReq = await postWire(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 3 }));
      expect(invalidReq.wire.id === 3 && invalidReq.wire.error?.code === -32600).toBe(true);
      const unknownMethod = await postWire(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 4, method: "bogus" }));
      expect(unknownMethod.wire.error?.code).toBe(-32601);
      expect(unknownMethod.wire.error?.message).toBe("Method not found: bogus");
      const badParams = await postWire(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: {} }));
      expect(badParams.wire.error?.code).toBe(-32602);
      const withProgress = await postWire(
        handle.url,
        JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "echo", arguments: { _meta: { progressToken: "pt-1" } } },
        }),
      );
      expect(withProgress.wire.id === 6 && withProgress.wire.error === undefined && withProgress.wire.result?.isError === false).toBe(true);
      expect(withProgress.wire.result?.content?.[0]?.text).toBe("@t1:1\n+ r1 v=1");
      expect(
        (await fetch(new URL("/other", handle.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))
          .status,
      ).toBe(404);
      expect((await fetch(handle.url, { method: "GET" })).status).toBe(405);
    } finally {
      await handle.stop();
    }
  });

  test("streams internal tool failures over sse with a rpc error payload", async () => {
    const handle = await serveMcpHttp(
      makeFakeMcpApp(async () => {
        throw new TypeError("boom-sse");
      }),
      { port: 0 },
    );
    try {
      const res = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "echo", arguments: {} } }),
      });
      expect(res.status === 200 && res.headers.get("content-type") === "text/event-stream").toBe(true);
      const body = await res.text();
      expect(
        body.startsWith("data: ") &&
          body.endsWith("\n\n") &&
          body.includes('"id":9') &&
          body.includes('"isError":true') &&
          body.includes("boom-sse"),
      ).toBe(true);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-004] rejects non-'2.0' jsonrpc versions with -32600 without invoking tool", async () => {
    let invoked = 0;
    const handle = await serveMcpHttp(
      makeFakeMcpApp(async () => {
        invoked += 1;
        return okRpcResult;
      }),
      { port: 0 },
    );
    try {
      for (const badVersion of ["1.0", "3.0"] as const) {
        const res = await postWire(
          handle.url,
          JSON.stringify({ jsonrpc: badVersion, id: "v-check", method: "tools/call", params: { name: "echo", arguments: {} } }),
        );
        expect(res.wire.error?.code).toBe(-32600);
        expect(res.wire.result).toBe(undefined);
      }
      expect(invoked).toBe(0);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-005] answers uncaught driver/store throws over HTTP JSON POST with a JSON-RPC response, never HTTP 500 HTML", async () => {
    const handle = await serveMcpHttp(
      makeFakeMcpApp(async () => {
        throw new Error("backend list failed: 503");
      }),
      { port: 0 },
    );
    try {
      const { status, headers, raw } = await postJsonRpc(
        handle.url,
        JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "echo", arguments: {} } }),
        { accept: "application/json" },
      );
      expect(status === 200 && (headers.get("content-type") ?? "").includes("application/json")).toBe(true);
      const wire = JSON.parse(raw) as RpcWire;
      expect(wire.result?.isError === true || wire.error?.code === -32603).toBe(true);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-009] emits notifications/message diagnostics in-band over RPC notify callback and HTTP SSE", async () => {
    const failing = makeFakeMcpApp(async () => {
      throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: false });
    });
    const returnedError = makeFakeMcpApp(async (input) => ({
      outcome: "ERROR",
      exitCode: 1,
      error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: "Unknown command: nope" },
    }));
    for (const app of [failing, returnedError] as const) {
      const notified: object[] = [];
      const { stderr } = await captureStderr(() =>
        executeToolCallRpcCore(app, { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, (payload) => {
          notified.push(payload);
        }),
      );
      expect(notified.some((p) => (p as { method?: string }).method === "notifications/message")).toBe(true);
      expect(stderr).toContain("notifications/message");
    }

    const handle = await serveMcpHttp(failing, { port: 0 });
    try {
      const res = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "echo", arguments: {} } }),
      });
      expect(await res.text()).toContain("notifications/message");
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-010] rejects non-primitive JSON-RPC id and primitive params with -32600 Invalid Request", async () => {
    let invoked = 0;
    const handle = await serveMcpHttp(
      makeFakeMcpApp(async () => {
        invoked += 1;
        return okRpcResult;
      }),
      { port: 0 },
    );
    try {
      for (const payload of [
        '{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}',
        '{"jsonrpc":"2.0","id":[1],"method":"tools/list"}',
        '{"jsonrpc":"2.0","id":true,"method":"tools/list"}',
        '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":"x"}',
      ] as const) {
        const res = await postWire(handle.url, payload);
        expect(res.wire.error?.code).toBe(-32600);
        expect(res.wire.result).toBe(undefined);
        if (payload.includes('"id":1,')) expect(res.wire.id).toBe(1);
      }
      expect(invoked).toBe(0);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-011] echoes >53-bit integer JSON-RPC ids without IEEE-754 precision loss", async () => {
    const handle = await serveMcpHttp(
      makeFakeMcpApp(async () => okRpcResult),
      { port: 0 },
    );
    try {
      const bigId = "123456789012345678901234567890";
      for (const req of [
        `{"jsonrpc":"2.0","id":${bigId},"method":"tools/list"}`,
        `{"jsonrpc":"2.0","id":${bigId},"method":"tools/call","params":{"name":"echo","arguments":{}}}`,
      ] as const) {
        const { raw } = await postJsonRpc(handle.url, req);
        expect(raw).toContain(`"id":${bigId}`);
        expect(raw).not.toContain("e+");
      }
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-012] handles valid JSON containing __proto__ or constructor keys without -32700 or id:null", async () => {
    const handle = await serveMcpHttp(
      makeFakeMcpApp(async () => okRpcResult),
      { port: 0 },
    );
    try {
      const r1 = await postWire(
        handle.url,
        '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}',
      );
      expect(r1.wire.id === 9 && r1.wire.error?.code !== -32700).toBe(true);
      const r2 = await postWire(
        handle.url,
        '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"constructor":{"x":1}}}}}',
      );
      expect(r2.wire.id === 10 && r2.wire.error?.code !== -32700).toBe(true);
    } finally {
      await handle.stop();
    }
  });
});
