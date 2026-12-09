import { type TransportErrorPayload, type TransportProgressEvent, UnimplementedError } from "@dyffr/contracts";
import type { CliChannelOptions } from "./cli.types";

export function resolveProgressFdCore(_rawFd?: number): number | null {
  throw new UnimplementedError("resolveProgressFd");
}

export function writePrimaryFrameCore(_text: string): void {
  throw new UnimplementedError("writePrimaryFrame");
}

export function writeStderrErrorCore(payload: TransportErrorPayload): void {
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}

export function writeProgressHeartbeatCore(_event: TransportProgressEvent, _options?: CliChannelOptions): void {
  throw new UnimplementedError("writeProgressHeartbeat");
}
