import { fstatSync, writeSync } from "node:fs";
import type { TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
import { type CliChannelOptions, CliFlagError } from "./cli.types";

export function resolveProgressFdCore(rawFd?: number): number | null {
  const candidate = rawFd !== undefined ? String(rawFd) : process.env["DYFFR_PROGRESS_FD"];
  if (candidate === undefined || candidate.length === 0) return null;
  if (!/^[1-9][0-9]*$/.test(candidate)) {
    throw new CliFlagError("INVALID_FLAG", `Invalid progress fd "${candidate}"`);
  }
  const fd = Number(candidate);
  if (!Number.isSafeInteger(fd) || fd <= 2) throw new CliFlagError("INVALID_FLAG", "Progress fd must be >= 3");
  try {
    fstatSync(fd);
  } catch {
    throw new CliFlagError("INVALID_FLAG", `Progress fd ${String(fd)} is not an open file descriptor`);
  }
  return fd;
}

export function isStdoutTtyCore(): boolean {
  return process.stdout.isTTY ?? false;
}

export function resolveTerminalWidthCore(): number {
  return process.stdout.columns ?? 100;
}

export function writePrimaryFrameCore(text: string): void {
  if (text.length > 0) process.stdout.write(`${text}\n`);
}

export function writeStderrErrorCore(payload: TransportErrorPayload): void {
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}

export function writeStderrTraceCore(traceParent: string, command: string, traceId: string): void {
  process.stderr.write(`${JSON.stringify({ traceparent: traceParent, trace_id: traceId, command })}\n`);
}

export function writeProgressHeartbeatCore(event: TransportProgressEvent, options?: CliChannelOptions): void {
  const line = `${JSON.stringify({ ...event, trace_id: options?.traceParent })}\n`;
  const fd = options?.progressFd;
  if (fd !== undefined && fd > 2) {
    try {
      writeSync(fd, line);
    } catch {
      throw new CliFlagError("INVALID_FLAG", `Failed to write progress to fd ${String(fd)}`);
    }
    return;
  }
  process.stderr.write(line);
}
