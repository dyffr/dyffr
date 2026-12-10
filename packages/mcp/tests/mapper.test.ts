import { describe, expect, test } from "bun:test";
import type { TransportInvocationResult } from "@dyffr/contracts";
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
    const conflictNoFrame = mapOutcomeToMcp({ outcome: "CONFLICT", exitCode: 4, error: { code: "X", retryable: true, trace_id: "tr-2" } });
    expect(conflictNoFrame.content[0]?.text).toContain('"retryable":true');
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

  test("builds per-capability tool schemas and validates _sync strictly", async () => {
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
});
