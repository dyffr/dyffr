import {
  DyffrDomainError,
  type ExitCode,
  type JsonObject,
  type TransportApp,
  type TransportErrorPayload,
  type TransportProgressEvent,
  ViewSigError,
} from "@dyffr/contracts";
import {
  isStdoutTtyCore,
  resolveProgressFdCore,
  resolveTerminalWidthCore,
  writePrimaryFrameCore,
  writeProgressHeartbeatCore,
  writeStderrErrorCore,
  writeStderrTraceCore,
} from "./channel.core";
import { serveCliCore } from "./cli.core";
import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";
import { formatCliHelpCore, isHelpRequestedCore, parseCliArgsCore } from "./flags.core";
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
      isHelpRequested: isHelpRequestedCore,
      writePrimaryFrame: writePrimaryFrameCore,
      writeStderrError: writeStderrErrorCore,
      writeStderrTrace: writeStderrTraceCore,
      writeProgressHeartbeat: writeProgressHeartbeatCore,
      renderHumanTable: (entities, fields) => renderHumanTableCore(entities, fields, resolveTerminalWidthCore()),
      formatHelp: formatCliHelpCore,
    });
  } catch (error) {
    if (error instanceof DyffrDomainError) {
      writeStderrError({
        code: error.code,
        retryable: error.retryable,
        retry_after_ms: error.details.retryAfterMs,
        trace_id: crypto.randomUUID(),
        hint: error.details.hint ?? error.message,
        expected: error.details.expected,
        actual: error.details.actual,
        op_id: error.details.opId,
      });
      return error instanceof ViewSigError ? 4 : 1;
    }
    writeStderrError({
      code: "INTERNAL_ERROR",
      retryable: true,
      trace_id: crypto.randomUUID(),
      hint: error instanceof Error ? error.message : "Internal CLI execution error",
    });
    return 1;
  }
}
