import { describe, expect, test } from "bun:test";
import { closeSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@dyffr/contracts";
import {
  isStdoutTtyCore,
  resolveTerminalWidthCore,
  writePrimaryFrameCore,
  writeStderrErrorCore,
  writeStderrTraceCore,
} from "../src/channel.core";
import { CliFlagError } from "../src/cli.types";
import { renderHumanTable, resolveProgressFd, writePrimaryFrame, writeProgressHeartbeat, writeStderrError } from "../src/index";
import { renderHumanTableCore } from "../src/render.core";

describe("@dyffr/cli rendering and channels", () => {
  test("renders human tables with explicit, inferred, and truncated columns", () => {
    expect(renderHumanTable([])).toBe("(empty)");
    const rows: JsonObject[] = [
      { id: "ord-1", status: "pending", nested: { a: 1 } },
      { id: "ord-2", status: "packed", flag: true, none: null },
    ];
    const explicit = renderHumanTable(rows, ["id", "status"]);
    const explicitLines = explicit.split("\n");
    expect(explicitLines.length).toBe(3);
    expect(explicitLines[0]?.trim()).toBe("ID     STATUS");
    expect(explicitLines[1]).toContain("ord-1");
    expect(explicitLines[2]).toContain("packed");
    const inferred = renderHumanTable(rows);
    const inferredLines = inferred.split("\n");
    expect(inferredLines[0]?.trim()).toBe("ID     STATUS   NESTED   FLAG  NONE");
    expect(inferredLines[1]).toContain('{"a":1}');
    expect(inferredLines[2]).toContain("true");
    expect(inferredLines[2]).toContain("null");
    const truncated = renderHumanTableCore([{ long: "abcdefghijklmnopqrstuvwxyz" }], ["long"], 14);
    expect(truncated).toContain("…");
    expect(truncated.split("\n")[1]?.length).toBeLessThanOrEqual(14);
  });

  test("resolves progress fd from arg or env with validation", () => {
    expect(resolveProgressFd()).toBeNull();
    expect(resolveProgressFd(5)).toBe(5);
    expect(() => resolveProgressFd(2)).toThrow(CliFlagError);
    expect(() => resolveProgressFd(-1)).toThrow(CliFlagError);
    expect(() => resolveProgressFd(Number.NaN)).toThrow(CliFlagError);
  });

  test("writes heartbeat frames to an explicit fd", () => {
    const path = join(tmpdir(), `dyffr-heartbeat-${Date.now()}.jsonl`);
    const fd = openSync(path, "w");
    try {
      writeProgressHeartbeat({ progress: 3, total: 9, message: "render" }, { progressFd: fd, traceParent: "tr-1" });
    } finally {
      closeSync(fd);
    }
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as { progress: number; total: number; message: string; trace_id?: string };
    expect(parsed.progress).toBe(3);
    expect(parsed.total).toBe(9);
    expect(parsed.message).toBe("render");
    expect(parsed.trace_id).toBe("tr-1");
  });

  test("writes stderr error and trace payloads as single JSON lines", () => {
    const origErr = process.stderr.write;
    const origOut = process.stdout.write;
    const errChunks: string[] = [];
    const outChunks: string[] = [];
    process.stderr.write = ((chunk: string) => {
      errChunks.push(chunk);
      return true;
    }) as typeof process.stderr.write;
    process.stdout.write = ((chunk: string) => {
      outChunks.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      writeStderrErrorCore({ code: "CAS_CONFLICT", retryable: false, trace_id: "tr-9" });
      writeStderrTraceCore("traceparent-value", "orders", "tr-8");
      writePrimaryFrameCore("frame-body");
      writePrimaryFrameCore("");
      writeStderrError({ code: "GATE_TIMEOUT", retryable: true, trace_id: "tr-10" });
      writePrimaryFrame("wrapped-frame");
      writeProgressHeartbeat({ progress: 1, total: 4, message: "wrapped" });
    } finally {
      process.stderr.write = origErr;
      process.stdout.write = origOut;
    }
    const errText = errChunks.join("");
    expect(errText).toContain('"CAS_CONFLICT"');
    expect(errText).toContain('"traceparent-value"');
    expect(errText).toContain('"command":"orders"');
    const outText = outChunks.join("");
    expect(outText).toBe("frame-body\nwrapped-frame\n");
    expect([true, false]).toContain(isStdoutTtyCore());
    expect(resolveTerminalWidthCore()).toBeGreaterThanOrEqual(1);
  });
});
