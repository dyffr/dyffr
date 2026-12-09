import type { ExitCode, JsonObject, TransportApp, TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
import {
  isStdoutTtyCore,
  resolveProgressFdCore,
  writePrimaryFrameCore,
  writeProgressHeartbeatCore,
  writeStderrErrorCore,
} from "./channel.core";
import { serveCliCore } from "./cli.core";
import { type CliChannelOptions, CliFlagError, type ParsedCliInvocation, type ServeCliOptions } from "./cli.types";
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

export async function serveCli(app: TransportApp, options?: ServeCliOptions): Promise<ExitCode> {
  try {
    return await serveCliCore(app, options, {
      parseArgs: parseCliArgsCore,
      isTty: isStdoutTtyCore,
      resolveProgressFd: resolveProgressFdCore,
      writePrimaryFrame: writePrimaryFrameCore,
      writeStderrError: writeStderrErrorCore,
      writeProgressHeartbeat: writeProgressHeartbeatCore,
      renderHumanTable: renderHumanTableCore,
    });
  } catch (error) {
    if (error instanceof CliFlagError) {
      writeStderrError({
        code: error.code,
        retryable: error.retryable,
        trace_id: crypto.randomUUID(),
        hint: error.details.hint,
      });
      return 1;
    }
    throw error;
  }
}
