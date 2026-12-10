import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import type {
  FramePayload,
  JsonObject,
  TransportApp,
  TransportCommandSpec,
  TransportErrorPayload,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/contracts";
import { serveCliCore } from "../src/cli.core";
import type { CliChannelOptions } from "../src/cli.types";

const peekSpec: TransportCommandSpec = {
  name: "peek",
  kind: "query",
  requireOpId: false,
  argKeys: ["depth"],
  inputSchema: { type: "object", properties: { depth: { type: "integer" } } },
};

interface Recorded {
  readonly primary: string[];
  readonly errors: TransportErrorPayload[];
  readonly traces: string[];
  readonly heartbeats: { readonly event: TransportProgressEvent; readonly options: CliChannelOptions }[];
  readonly invocations: TransportInvocationInput[];
}

function emptyRecord(): Recorded {
  return { primary: [], errors: [], traces: [], heartbeats: [], invocations: [] };
}

interface DepsOptions {
  readonly format?: "compact" | "json" | "human" | undefined;
  readonly progressFd?: number | undefined;
  readonly onInvoke?: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void) => void;
}

function recordingDeps(state: Recorded, options: DepsOptions = {}) {
  const format = options.format ?? "compact";
  const progressFd = options.progressFd ?? undefined;
  return {
    parseArgs: (_app: TransportApp, _argv: readonly string[], _isTty: boolean) => ({
      command: peekSpec,
      args: { depth: 2 },
      sync: { format, progressFd, fields: ["id", "note"] },
    }),
    isTty: () => false,
    resolveProgressFd: (rawFd?: number) => (rawFd === undefined ? null : rawFd),
    isHelpRequested: (_app: TransportApp, argv: readonly string[]) => argv.includes("--help"),
    writePrimaryFrame: (text: string) => {
      state.primary.push(text);
    },
    writeStderrError: (payload: TransportErrorPayload) => {
      state.errors.push(payload);
    },
    writeStderrTrace: (traceParent: string, command: string, traceId: string) => {
      state.traces.push(`${traceParent}|${command}|${traceId}`);
    },
    writeProgressHeartbeat: (event: TransportProgressEvent, heartbeatOptions?: CliChannelOptions) => {
      state.heartbeats.push({ event, options: heartbeatOptions ?? {} });
    },
    renderHumanTable: (entities: readonly JsonObject[], columns?: readonly string[]) =>
      `TBL:${entities.length}:${columns?.join("+") ?? "all"}`,
    formatHelp: (app: TransportApp) => `HELP:${app.name}`,
  };
}

function stagedApp(state: Recorded, result: TransportInvocationResult, onInvoke?: DepsOptions["onInvoke"]): TransportApp {
  return {
    name: "peeker",
    version: PROTOCOL_VERSION,
    capabilities: { baseline: true, merkle: true, wal: true, gate: true },
    commands: [peekSpec],
    invoke: async (input, onProgress) => {
      state.invocations.push(input);
      onInvoke?.(input, onProgress);
      return result;
    },
  };
}

const okFrame: FramePayload = { kind: "delta", token: "tk", text: "@tk:1\n+ e1 a=1", json: "{}" };

describe("@dyffr/cli serve core orchestration", () => {
  test("prints help, propagates trace ids, and forwards progress heartbeats", async () => {
    const helpState = emptyRecord();
    const helpExit = await serveCliCore(
      stagedApp(helpState, { outcome: "OK", exitCode: 0 }),
      { argv: ["--help"] },
      recordingDeps(helpState),
    );
    expect(helpExit).toBe(0);
    expect(helpState.primary).toStrictEqual(["HELP:peeker"]);
    expect(helpState.traces).toStrictEqual([]);

    const state = emptyRecord();
    const exit = await serveCliCore(
      stagedApp(state, { outcome: "OK", exitCode: 0, frame: okFrame }, (_input, onProgress) => {
        onProgress?.({ progress: 4, total: 8, message: "scan" });
      }),
      { argv: ["peek", "--depth", "2"], traceParent: "00-tr-x" },
      recordingDeps(state, { progressFd: 7 }),
    );
    expect(exit).toBe(0);
    expect(state.primary).toStrictEqual(["@tk:1\n+ e1 a=1"]);
    const traceParts = state.traces[0]?.split("|") ?? [];
    expect(traceParts.length).toBe(3);
    expect(traceParts[0]).toBe("00-tr-x");
    expect(traceParts[1]).toBe("peek");
    expect(traceParts[2]?.length).toBe(36);
    expect(state.heartbeats).toStrictEqual([
      { event: { progress: 4, total: 8, message: "scan" }, options: { progressFd: 7, traceParent: "00-tr-x" } },
    ]);
    expect(state.invocations.length).toBe(1);
    expect(state.invocations[0]?.command).toBe("peek");
    expect(state.invocations[0]?.args).toStrictEqual({ depth: 2 });
    expect(state.invocations[0]?.traceId.length).toBe(36);
    expect(state.invocations[0]?.authHeader).toBe(undefined);

    const plainState = emptyRecord();
    const plainExit = await serveCliCore(
      stagedApp(plainState, { outcome: "OK", exitCode: 0, frame: okFrame }, (_input, onProgress) => {
        onProgress?.({ progress: 1, message: "tick" });
      }),
      { argv: ["peek"] },
      recordingDeps(plainState),
    );
    expect(plainExit).toBe(0);
    expect(plainState.traces).toStrictEqual([]);
    expect(plainState.heartbeats).toStrictEqual([
      { event: { progress: 1, message: "tick" }, options: { progressFd: undefined, traceParent: undefined } },
    ]);
  });

  test("renders human snapshot tables and preserves boundary trailers", async () => {
    const boundaryState = emptyRecord();
    const boundaryFrame: FramePayload = { kind: "snapshot", token: "s1", text: "@s1:1\n+ e1 a=1\n... 1/3", json: "{}" };
    const exit = await serveCliCore(
      stagedApp(boundaryState, { outcome: "OK", exitCode: 0, frame: boundaryFrame, renderEntities: [{ id: "e1" }, { id: "e2" }] }),
      { argv: ["peek"] },
      recordingDeps(boundaryState, { format: "human" }),
    );
    expect(exit).toBe(0);
    expect(boundaryState.primary).toStrictEqual(["TBL:2:id+note\n... 1/3"]);

    const tableState = emptyRecord();
    const plainFrame: FramePayload = { kind: "snapshot", token: "s1", text: "@s1:1\n+ e1 a=1", json: "{}" };
    await serveCliCore(
      stagedApp(tableState, { outcome: "OK", exitCode: 0, frame: plainFrame, renderEntities: [{ id: "e1" }, { id: "e2" }] }),
      { argv: ["peek"] },
      recordingDeps(tableState, { format: "human" }),
    );
    expect(tableState.primary).toStrictEqual(["TBL:2:id+note"]);
  });

  test("emits json frames and stderr errors with mapped exit codes", async () => {
    const state = emptyRecord();
    const exit = await serveCliCore(
      stagedApp(state, {
        outcome: "CONFLICT",
        exitCode: 4,
        frame: { kind: "delta", token: null, text: "@c", json: '{"kind":"delta"}' },
        error: { code: "CAS_CONFLICT", retryable: false, trace_id: "tr-77" },
      }),
      { argv: ["peek"], authHeader: "Bearer z", headers: { "x-b": "2" } },
      recordingDeps(state, { format: "json" }),
    );
    expect(exit).toBe(4);
    expect(state.primary).toStrictEqual(['{"kind":"delta"}']);
    expect(state.errors).toStrictEqual([{ code: "CAS_CONFLICT", retryable: false, trace_id: "tr-77" }]);
    expect(state.invocations[0]?.authHeader).toBe("Bearer z");
    expect(state.invocations[0]?.headers).toStrictEqual({ "x-b": "2" });

    const noFrameState = emptyRecord();
    const noFrameExit = await serveCliCore(
      stagedApp(noFrameState, { outcome: "GATE_TIMEOUT", exitCode: 5, error: { code: "GATE_TIMEOUT", retryable: true, trace_id: "tr-9" } }),
      { argv: ["peek"] },
      recordingDeps(noFrameState),
    );
    expect(noFrameExit).toBe(5);
    expect(noFrameState.primary).toStrictEqual([]);
    expect(noFrameState.errors).toStrictEqual([{ code: "GATE_TIMEOUT", retryable: true, trace_id: "tr-9" }]);
  });
});
