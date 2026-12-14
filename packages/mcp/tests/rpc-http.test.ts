import { describe, expect, test } from "bun:test";
import { DyffrDomainError, PROTOCOL_VERSION } from "@dyffr/contracts";
import type { TransportApp, TransportCommandSpec, TransportInvocationResult } from "@dyffr/contracts";
import { serveMcpHttp } from "../src/index";
import type { McpToolCallResult } from "../src/index";
import type { McpTransportDeps } from "../src/mcp.types";
import { executeToolCallRpcCore, handleStaticRpcCore, rpcErrPayload, rpcOkPayload } from "../src/rpc.core";

const echoSpec: TransportCommandSpec = {
  name: "echo",
  kind: "query",
  requireOpId: false,
  argKeys: ["msg"],
  inputSchema: { type: "object", properties: { msg: { type: "string" } } },
};

const okResult: TransportInvocationResult = {
  outcome: "OK",
  exitCode: 0,
  frame: { kind: "snapshot", token: "t1", text: "@t1:1\n+ r1 v=1", json: "{}" },
};

function fakeApp(invoke: TransportApp["invoke"]): TransportApp {
  return {
    name: "fake-svc",
    version: PROTOCOL_VERSION,
    capabilities: { baseline: true, merkle: true, wal: true, gate: true },
    commands: [echoSpec],
    invoke,
  };
}

const deps: McpTransportDeps = {
  buildTools: () => [{ name: "echo", description: "echo tool", inputSchema: { type: "object", properties: {} } }],
  extractSync: (args) => ({ args, sync: { format: "compact" } }),
  mapOutcome: (res) => ({ isError: res.outcome !== "OK", content: [{ type: "text", text: res.frame?.text ?? "" }] }),
  formatProgress: (token, ev) => ({
    method: "notifications/progress",
    params: { progressToken: token, progress: ev.progress, message: ev.message },
  }),
  formatLog: (level, data, logger) => ({ method: "notifications/message", params: { level, data, logger } }),
};

interface RpcWire {
  readonly id?: unknown;
  readonly error?: { readonly code?: number; readonly message?: string };
  readonly result?: McpToolCallResult;
}

async function postRaw(url: string, body: string, extraHeaders: Record<string, string> = {}): Promise<{ status: number; wire: RpcWire }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...extraHeaders }, body });
  return { status: res.status, wire: (await res.json()) as RpcWire };
}

describe("@dyffr/mcp rpc core and http transport", () => {
  test("builds rpc payloads and answers initialize, tools/list, and ping", () => {
    expect(rpcOkPayload(7, { ok: true })).toStrictEqual({ jsonrpc: "2.0", id: 7, result: { ok: true } });
    expect(rpcErrPayload(null, -32700, "Parse error")).toStrictEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    const app = fakeApp(async () => okResult);
    expect(handleStaticRpcCore(app, "ping", "2024-11-05", deps)).toStrictEqual({});
    const init = handleStaticRpcCore(app, "initialize", "2024-11-05", deps) as {
      protocolVersion: string;
      serverInfo: { name: string; version: string };
    };
    expect(init.protocolVersion).toBe("2024-11-05");
    expect(init.serverInfo.name).toBe("fake-svc");
    expect(init.serverInfo.version).toBe(String(PROTOCOL_VERSION));
    const tools = handleStaticRpcCore(app, "tools/list", "2024-11-05", deps) as { tools: { name: string }[] };
    expect(tools.tools.length).toBe(1);
    expect(tools.tools[0]?.name).toBe("echo");
    expect(handleStaticRpcCore(app, "no/such", "2024-11-05", deps)).toBe(null);
  });

  test("[MCP-001] streams progress notifications while a tool call runs", async () => {
    const progressEvents: object[] = [];
    const app = fakeApp(async (_input, onProgress) => {
      onProgress?.({ progress: 1, total: 2, message: "half" });
      onProgress?.({ progress: 2, total: 2, message: "done" });
      return okResult;
    });
    const res = await executeToolCallRpcCore(
      app,
      { name: "echo", args: {}, progressToken: "tok-77" },
      deps,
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
    const quietApp = fakeApp(async () => okResult);
    await executeToolCallRpcCore(quietApp, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, (payload) => {
      silent.push(payload);
    });
    expect(silent.length).toBe(0);
  });

  test("maps domain errors to MCP error content and logs a notification to stderr", async () => {
    const errChunks: string[] = [];
    const origErr = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      errChunks.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    const failing = fakeApp(async () => {
      throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: true, details: { hint: "h" } });
    });
    let res: object | null = null;
    try {
      res = await executeToolCallRpcCore(
        failing,
        { name: "echo", args: {}, progressToken: undefined },
        deps,
        undefined,
        undefined,
        () => {},
      );
    } finally {
      process.stderr.write = origErr;
    }
    const payload = res as {
      isError: boolean;
      _meta: { outcome: string; retryable: boolean; trace_id: string };
      content: { type: string; text: string }[];
    };
    expect(payload.isError).toBe(true);
    expect(payload._meta.outcome).toBe("ERROR");
    expect(payload._meta.retryable).toBe(true);
    expect(typeof payload._meta.trace_id).toBe("string");
    expect(JSON.parse(payload.content[0]?.text ?? "{}")).toStrictEqual({
      code: "INVALID_ARGS",
      retryable: true,
      trace_id: payload._meta.trace_id,
      hint: "h",
    });
    const log = JSON.parse(errChunks.join("").trim()) as { method: string; params: { level: string; data: string; logger: string } };
    expect(log.method).toBe("notifications/message");
    expect(log.params.level).toBe("error");
    expect(log.params.data).toBe("INVALID_ARGS: bad input");
    expect(log.params.logger).toBe("fake-svc");
  });

  test("answers failures that are not domain errors with a fail-closed INTERNAL_ERROR payload", async () => {
    const errChunks: string[] = [];
    const origErr = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      errChunks.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    const boom = fakeApp(async () => {
      throw new TypeError("boom-no-domain");
    });
    let res: object | null = null;
    try {
      res = await executeToolCallRpcCore(boom, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, () => {});
    } finally {
      process.stderr.write = origErr;
    }
    const payload = res as {
      isError: boolean;
      _meta: { outcome: string; retryable: boolean; trace_id: string };
      content: { type: string; text: string }[];
    };
    expect(payload.isError).toBe(true);
    expect(payload._meta.retryable).toBe(true);
    const parsed = JSON.parse(payload.content[0]?.text ?? "{}") as { code: string; hint: string };
    expect(parsed.code).toBe("INTERNAL_ERROR");
    expect(parsed.hint).toBe("boom-no-domain");
  });

  test("serves http transport with precise rpc error codes", async () => {
    const app = fakeApp(async (_input, onProgress) => {
      onProgress?.({ progress: 1, message: "tick" });
      return okResult;
    });
    const handle = await serveMcpHttp(app, { port: 0 });
    try {
      const parseErr = await postRaw(handle.url, "not-json{{");
      expect(parseErr.status).toBe(400);
      expect(parseErr.wire.id).toBe(null);
      expect(parseErr.wire.error?.code).toBe(-32700);
      const invalidReq = await postRaw(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 3 }));
      expect(invalidReq.wire.id).toBe(3);
      expect(invalidReq.wire.error?.code).toBe(-32600);
      const unknownMethod = await postRaw(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 4, method: "bogus" }));
      expect(unknownMethod.wire.error?.code).toBe(-32601);
      expect(unknownMethod.wire.error?.message).toBe("Method not found: bogus");
      const badParams = await postRaw(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: {} }));
      expect(badParams.wire.error?.code).toBe(-32602);
      const withProgress = await postRaw(
        handle.url,
        JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "echo", arguments: { _meta: { progressToken: "pt-1" } } },
        }),
      );
      expect(withProgress.wire.id).toBe(6);
      expect(withProgress.wire.error).toBe(undefined);
      expect(withProgress.wire.result?.isError).toBe(false);
      expect(withProgress.wire.result?.content?.[0]?.text).toBe("@t1:1\n+ r1 v=1");
      const notFound = await fetch(new URL("/other", handle.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(notFound.status).toBe(404);
      const wrongMethod = await fetch(handle.url, { method: "GET" });
      expect(wrongMethod.status).toBe(405);
    } finally {
      await handle.stop();
    }
  });

  test("streams internal tool failures over sse with a rpc error payload", async () => {
    const handle = await serveMcpHttp(
      fakeApp(async () => {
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
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/event-stream");
      const body = await res.text();
      expect(body.startsWith("data: ")).toBe(true);
      expect(body.endsWith("\n\n")).toBe(true);
      expect(body).toContain('"id":9');
      expect(body).toContain('"isError":true');
      expect(body).toContain("boom-sse");
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-004] rejects non-'2.0' jsonrpc versions with -32600 without invoking tool", async () => {
    let invoked = 0;
    const handle = await serveMcpHttp(
      fakeApp(async () => {
        invoked += 1;
        return okResult;
      }),
      { port: 0 },
    );
    try {
      for (const badVersion of ["1.0", "3.0"] as const) {
        const res = await postRaw(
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
      fakeApp(async () => {
        throw new Error("backend list failed: 503");
      }),
      { port: 0 },
    );
    try {
      const res = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "echo", arguments: {} } }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const wire = JSON.parse(await res.text()) as RpcWire;
      expect(wire.result?.isError === true || wire.error?.code === -32603).toBe(true);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-009] emits notifications/message diagnostics in-band over RPC notify callback and HTTP SSE", async () => {
    const notified: object[] = [];
    const failing = fakeApp(async () => {
      throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: false });
    });
    await executeToolCallRpcCore(failing, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, (payload) => {
      notified.push(payload);
    });
    expect(notified.some((p) => (p as { method?: string }).method === "notifications/message")).toBe(true);

    const handle = await serveMcpHttp(failing, { port: 0 });
    try {
      const res = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "echo", arguments: {} } }),
      });
      const sse = await res.text();
      expect(sse).toContain("notifications/message");
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-010] rejects non-primitive JSON-RPC id and primitive params with -32600 Invalid Request", async () => {
    let invoked = 0;
    const handle = await serveMcpHttp(
      fakeApp(async () => {
        invoked += 1;
        return okResult;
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
        const res = await postRaw(handle.url, payload);
        expect(res.wire.error?.code).toBe(-32600);
        expect(res.wire.result).toBe(undefined);
      }
      expect(invoked).toBe(0);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-011] echoes >53-bit integer JSON-RPC ids without IEEE-754 precision loss", async () => {
    const handle = await serveMcpHttp(
      fakeApp(async () => okResult),
      { port: 0 },
    );
    try {
      const bigId = "123456789012345678901234567890";
      const res = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: `{"jsonrpc":"2.0","id":${bigId},"method":"tools/list"}`,
      });
      const raw = await res.text();
      expect(raw).toContain(`"id":${bigId}`);
      expect(raw).not.toContain("e+");
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-012] handles valid JSON containing __proto__ or constructor keys without -32700 or id:null", async () => {
    const handle = await serveMcpHttp(
      fakeApp(async () => okResult),
      { port: 0 },
    );
    try {
      const protoBody =
        '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}';
      const r1 = await postRaw(handle.url, protoBody);
      expect(r1.wire.id).toBe(9);
      expect(r1.wire.error?.code).not.toBe(-32700);

      const ctorBody =
        '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"constructor":{"x":1}}}}}';
      const r2 = await postRaw(handle.url, ctorBody);
      expect(r2.wire.id).toBe(10);
      expect(r2.wire.error?.code).not.toBe(-32700);
    } finally {
      await handle.stop();
    }
  });
});
