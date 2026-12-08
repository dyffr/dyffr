import { type TransportErrorPayload, type TransportProgressEvent, UnimplementedError } from "@dyffr/contracts";
import type { CliChannelOptions } from "./cli.types";

export function resolveProgressFdCore(_rawFd?: number): number | null {
  throw new UnimplementedError("resolveProgressFd");
}

export function writePrimaryFrameCore(_text: string): void {
  throw new UnimplementedError("writePrimaryFrame");
}

export function writeStderrErrorCore(_payload: TransportErrorPayload): void {
  throw new UnimplementedError("writeStderrError");
}

export function writeProgressHeartbeatCore(_event: TransportProgressEvent, _options?: CliChannelOptions): void {
  throw new UnimplementedError("writeProgressHeartbeat");
}
