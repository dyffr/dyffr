import type { AxisFlags, ExitCode, JsonObject, TransportApp, TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";

interface CliCoreDeps {
  readonly parseArgs: (app: TransportApp, argv: readonly string[], isTty: boolean) => ParsedCliInvocation;
  readonly isTty: () => boolean;
  readonly resolveProgressFd: (rawFd?: number) => number | null;
  readonly writePrimaryFrame: (text: string) => void;
  readonly writeStderrError: (payload: TransportErrorPayload) => void;
  readonly writeProgressHeartbeat: (event: TransportProgressEvent, options?: CliChannelOptions) => void;
  readonly renderHumanTable: (entities: readonly JsonObject[], columns?: readonly string[]) => string;
}

function selectPrimaryOutput(
  format: AxisFlags["format"],
  text: string,
  json: string,
  renderEntities: readonly JsonObject[] | undefined,
  fields: readonly string[] | undefined,
  deps: CliCoreDeps,
): string {
  if (format === "json") return json;
  if (format === "human" && renderEntities !== undefined && renderEntities.length > 0 && !text.startsWith("=") && !text.startsWith("?!")) {
    return deps.renderHumanTable(renderEntities, fields);
  }
  return text;
}

export async function serveCliCore(app: TransportApp, options: ServeCliOptions | undefined, deps: CliCoreDeps): Promise<ExitCode> {
  const argv = options?.argv ?? process.argv.slice(2);
  const isTty = options?.isTty ?? deps.isTty();
  const { command, args, sync } = deps.parseArgs(app, argv, isTty);
  const progressFd = deps.resolveProgressFd(sync.progressFd) ?? undefined;
  const traceParent = options?.traceParent ?? process.env["TRACEPARENT"];
  const traceId = crypto.randomUUID();
  const result = await app.invoke(
    {
      command: command.name,
      args,
      sync,
      traceId,
      authHeader: options?.authHeader,
      headers: options?.headers,
    },
    (event) => deps.writeProgressHeartbeat(event, { progressFd, traceParent }),
  );
  if (result.frame !== undefined) {
    const out = selectPrimaryOutput(sync.format, result.frame.text, result.frame.json, result.renderEntities, sync.fields, deps);
    deps.writePrimaryFrame(out);
  }
  if (result.error !== undefined) deps.writeStderrError(result.error);
  return result.exitCode;
}
