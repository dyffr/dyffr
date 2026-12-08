import type { ExitCode, JsonObject, TransportApp, TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
import { resolveProgressFdCore, writePrimaryFrameCore, writeProgressHeartbeatCore, writeStderrErrorCore } from "./channel.core";
import { serveCliCore } from "./cli.core";
import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";
import { parseCliArgsCore } from "./flags.core";
import { renderHumanTableCore } from "./render.core";

export function resolveProgressFd(rawFd?: number): number | null {
  return resolveProgressFdCore(rawFd);
}

export function writePrimaryFrame(text: string): void {
  writePrimaryFrameCore(text);
}

export function writeStderrError(payload: TransportErrorPayload): void {
  writeStderrErrorCore(payload);
}

export function writeProgressHeartbeat(event: TransportProgressEvent, options?: CliChannelOptions): void {
  writeProgressHeartbeatCore(event, options);
}

export function parseCliArgs(app: TransportApp, argv: readonly string[], isTty: boolean): ParsedCliInvocation {
  return parseCliArgsCore(app, argv, isTty);
}

export function renderHumanTable(entities: readonly JsonObject[], columns?: readonly string[]): string {
  return renderHumanTableCore(entities, columns);
}

export function serveCli(app: TransportApp, options?: ServeCliOptions): Promise<ExitCode> {
  return serveCliCore(app, options);
}
