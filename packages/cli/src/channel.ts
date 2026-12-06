import { type TransportErrorPayload, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";

export interface CliChannelOptions {
  readonly progressFd?: number | undefined;
  readonly traceParent?: string | undefined;
}

export function resolveProgressFd(_rawFd?: number): number | null {
  throw new UnimplementedError("resolveProgressFd");
}

export function writePrimaryFrame(_text: string): void {
  throw new UnimplementedError("writePrimaryFrame");
}

export function writeStderrError(_payload: TransportErrorPayload): void {
  throw new UnimplementedError("writeStderrError");
}

export function writeProgressHeartbeat(_event: TransportProgressEvent, _options?: CliChannelOptions): void {
  throw new UnimplementedError("writeProgressHeartbeat");
}
