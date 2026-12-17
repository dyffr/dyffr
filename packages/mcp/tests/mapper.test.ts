import { describe, expect, test } from "bun:test";
import {
  type JsonObject,
  PROTOCOL_VERSION,
  type TransportApp,
  type TransportCommandSpec,
  type TransportInvocationResult,
} from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import {
  buildMcpTools,
  extractSyncArgs,
  formatLogNotification,
  formatProgressNotification,
  formatResourceUpdatedNotification,
  mapOutcomeToMcp,
} from "../src/index";

describe("@dyffr/mcp mapping and schema", () => {
  test("maps outcomes to MCP results for every branch", () => {
    const ok: TransportInvocationResult = { outcome: "OK", exitCode: 0, frame: { kind: "delta", token: "t", text: "@t", json: "{}" } };
    const okMapped = mapOutcomeToMcp(ok);
    expect(okMapped.isError).toBe(false);
    expect(okMapped.content[0]?.text).toBe("@t");
    const okEmpty = mapOutcomeToMcp({ outcome: "OK", exitCode: 0 });
    expect(okEmpty.content[0]?.text).toBe("");
    const conflict: TransportInvocationResult = {
      outcome: "CONFLICT",
      exitCode: 4,
      error: { code: "CAS_CONFLICT", retryable: false, trace_id: "tr-1" },
      frame: { kind: "delta", token: null, text: "@conflict", json: "{}" },
    };
    const conflictMapped = mapOutcomeToMcp(conflict);
    expect(conflictMapped.isError).toBe(true);
    expect(conflictMapped._meta?.outcome).toBe("CONFLICT");
    expect(conflictMapped._meta?.retryable).toBe(false);
    expect(conflictMapped._meta?.trace_id).toBe("tr-1");
    expect(conflictMapped.content[0]?.text).toBe("@conflict");
    for (const guardCode of ["HIDDEN_TARGET", "FIELD_MASKED", "SCOPE_MISMATCH"] as const) {
      const guardConflict = mapOutcomeToMcp({
        outcome: "CONFLICT",
        exitCode: 4,
        error: { code: guardCode, retryable: true, trace_id: "tr-guard", hint: "guard rejected" },
      });
      expect(guardConflict.isError).toBe(true);
      expect(guardConflict._meta?.outcome).toBe("CONFLICT");
      const guardText = guardConflict.content[0]?.text ?? "";
      expect(guardText === "" || guardText.startsWith("@")).toBe(true);
    }
    const gateTimeout = mapOutcomeToMcp({
      outcome: "GATE_TIMEOUT",
      exitCode: 5,
      error: { code: "GATE_TIMEOUT", retryable: true, trace_id: "tr-3" },
    });
    expect(gateTimeout.isError).toBe(true);
    expect(gateTimeout._meta?.outcome).toBe("GATE_TIMEOUT");
    const errorOut = mapOutcomeToMcp({
      outcome: "ERROR",
      exitCode: 1,
      error: { code: "INVALID_ARGS", retryable: false, trace_id: "tr-4" },
    });
    expect(errorOut.isError).toBe(true);
    expect(errorOut._meta?.retryable).toBe(false);
    expect(errorOut.content[0]?.text).toContain("INVALID_ARGS");
    const ambiguous = mapOutcomeToMcp({
      outcome: "AMBIGUOUS_COMMIT",
      exitCode: 6,
      frame: { kind: "ambiguous", token: null, text: "?! op-9", json: "{}" },
      error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: "tr-5", op_id: "op-9" },
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous._meta?.outcome).toBe("AMBIGUOUS_COMMIT");
    expect(ambiguous.content[0]?.text).toContain("op-9");
    expect(ambiguous.content[0]?.text.includes("/")).toBe(false);
  });

  test("formats progress, log, and resource notifications", () => {
    const progress = formatProgressNotification("tok-1", { progress: 1, total: 2, message: "m" });
    expect(progress.method).toBe("notifications/progress");
    expect(progress.params.progressToken).toBe("tok-1");
    expect(progress.params.progress).toBe(1);
    const log = formatLogNotification("warning", "something happened", "shop");
    expect(log.method).toBe("notifications/message");
    expect(log.params.level).toBe("warning");
    expect(log.params.logger).toBe("shop");
    expect(log.params.data).toBe("something happened");
    const resource = formatResourceUpdatedNotification("dyffr://orders/1");
    expect(resource.method).toBe("notifications/resources/updated");
    expect(resource.params.uri).toBe("dyffr://orders/1");
  });

  test("[MCP-001] builds per-capability tool schemas and validates _sync strictly", async () => {
    const app = createShopApp();
    const tools = buildMcpTools(app);
    expect(tools.length).toBe(app.commands.length);
    const mutateTool = tools.find((t) => t.name === "updateOrder");
    expect(mutateTool === undefined).toBe(false);
    const syncSchema = mutateTool?.inputSchema.properties["_sync"] as { properties?: Record<string, unknown> } | undefined;
    expect(syncSchema?.properties?.["if_state"] !== undefined).toBe(true);
    expect(syncSchema?.properties?.["op_id"] !== undefined).toBe(true);

    const parsed = extractSyncArgs({ id: "x", _sync: { if_state: "t", op_id: "op-1", budget: 5 } }, app.capabilities, "mutate");
    expect(parsed.sync.ifState).toBe("t");
    expect(parsed.sync.opId).toBe("op-1");
    expect(parsed.sync.budget).toBe(5);
    expect(parsed.args["id"]).toBe("x");

    const paged = extractSyncArgs({ _sync: { after: "ord-001", budget: 25 } }, app.capabilities, "query");
    expect(paged.sync.after).toBe("ord-001");
    expect(paged.sync.budget).toBe(25);

    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: { bogus: 1 } }, app.capabilities, "query");
    }, "INVALID_SYNC_ARG");
    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: { budget: 0 } }, app.capabilities, "query");
    }, "INVALID_SYNC_ARG");
    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: { budget: 1.5 } }, app.capabilities, "query");
    }, "INVALID_SYNC_ARG");
    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: "nope" }, app.capabilities, "query");
    }, "INVALID_SYNC_ARG");
    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: { fields: [] } }, app.capabilities, "query");
    }, "INVALID_SYNC_ARG");
    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: { if_state: 5 } }, app.capabilities, "mutate");
    }, "INVALID_SYNC_ARG");
    await assertDomainErrorCode(() => {
      extractSyncArgs({ _sync: { since: "t" } }, app.capabilities, "mutate");
    }, "AXIS_VIOLATION");
  });

  test("[MCP-004] rejects unsafe and non-representable _sync.budget integers", async () => {
    const app = createShopApp();
    for (const unsafeBudget of [1152921504606847000, Number.MAX_SAFE_INTEGER + 1, 1e308] as const) {
      await assertDomainErrorCode(() => {
        extractSyncArgs({ _sync: { budget: unsafeBudget } }, app.capabilities, "query");
      }, "INVALID_SYNC_ARG");
    }
    const safeMax = extractSyncArgs({ _sync: { budget: Number.MAX_SAFE_INTEGER } }, app.capabilities, "query");
    expect(safeMax.sync.budget).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("[MCP-001] omits capability-gated _sync fields for a zero-polyfill app", () => {
    const echoSpec: TransportCommandSpec = {
      name: "echo",
      kind: "query",
      requireOpId: false,
      argKeys: ["msg"],
      inputSchema: { type: "object", properties: { msg: { type: "string" } } },
    };
    const app: TransportApp = {
      name: "zero-poly",
      version: PROTOCOL_VERSION,
      capabilities: { baseline: false, merkle: false, wal: false, gate: false },
      commands: [echoSpec],
      invoke: async () => ({ outcome: "OK", exitCode: 0 }),
    };
    const tools = buildMcpTools(app);
    expect(tools.length).toBe(1);
    const syncSchema = tools[0]?.inputSchema.properties["_sync"] as { properties?: Record<string, unknown> } | undefined;
    expect(syncSchema?.properties?.["since"]).toBe(undefined);
    expect(syncSchema?.properties?.["have"]).toBe(undefined);
    expect(syncSchema?.properties?.["repair"]).toBe(undefined);
    expect(syncSchema?.properties?.["op_id"]).toBe(undefined);
    expect(syncSchema?.properties?.["until"]).toBe(undefined);
    expect(syncSchema?.properties?.["timeout"]).toBe(undefined);
    expect(syncSchema?.properties?.["fields"] !== undefined).toBe(true);
    expect(syncSchema?.properties?.["if_state"] !== undefined).toBe(true);
  });

  test("[MCP-008] rejects non-boolean _sync.plan and numeric _sync.timeout per advertised schema", async () => {
    const app = createShopApp();
    for (const badPlan of ["yes", "true", 1, "", null] as const) {
      const raw = JSON.parse(JSON.stringify({ id: "ord-001", status: "packed", _sync: { plan: badPlan } })) as JsonObject;
      await assertDomainErrorCode(() => {
        extractSyncArgs(raw, app.capabilities, "mutate");
      }, "INVALID_SYNC_ARG");
    }
    await assertDomainErrorCode(() => {
      const raw = JSON.parse(JSON.stringify({ id: "ord-001", _sync: { until: "etaMin <= 0", timeout: 2.5 } })) as JsonObject;
      extractSyncArgs(raw, app.capabilities, "mutate");
    }, "INVALID_SYNC_ARG");
    const valid = extractSyncArgs(
      { id: "ord-001", _sync: { plan: true, until: "etaMin <= 0", timeout: "2s" } },
      app.capabilities,
      "mutate",
    );
    expect(valid.sync.plan).toBe(true);
    expect(valid.sync.timeoutMs).toBe(2000);
  });
});
