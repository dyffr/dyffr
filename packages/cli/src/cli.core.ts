import type {
  AxisFlags,
  ExitCode,
  FramePayload,
  JsonObject,
  TransportApp,
  TransportErrorPayload,
  TransportProgressEvent,
} from "@dyffr/contracts";
import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";

interface CliCoreDeps {
  readonly parseArgs: (app: TransportApp, argv: readonly string[], isTty: boolean) => ParsedCliInvocation;
  readonly isTty: () => boolean;
  readonly resolveProgressFd: (rawFd?: number) => number | null;
  readonly isHelpRequested: (app: TransportApp, argv: readonly string[]) => boolean;
  readonly writePrimaryFrame: (text: string) => void;
  readonly writeStderrError: (payload: TransportErrorPayload) => void;
  readonly writeStderrTrace: (traceParent: string, command: string, traceId: string) => void;
  readonly writeProgressHeartbeat: (event: TransportProgressEvent, options?: CliChannelOptions) => void;
  readonly renderHumanTable: (entities: readonly JsonObject[], columns?: readonly string[]) => string;
  readonly formatHelp: (app: TransportApp) => string;
}

function selectPrimaryOutput(
  format: AxisFlags["format"],
  frame: FramePayload,
  renderEntities: readonly JsonObject[] | undefined,
  fields: readonly string[] | undefined,
  deps: CliCoreDeps,
): string {
  if (format === "json") return frame.json;
  if (format === "human" && frame.kind === "snapshot" && renderEntities !== undefined) {
    const table = deps.renderHumanTable(renderEntities, fields);
    const lines = frame.text.split("\n");
    const boundary = lines[lines.length - 1];
    return boundary?.startsWith("... ") ? `${table}\n${boundary}` : table;
  }
  return frame.text;
}

export async function serveCliCore(app: TransportApp, options: ServeCliOptions | undefined, deps: CliCoreDeps): Promise<ExitCode> {
  const argv = options?.argv ?? process.argv.slice(2);
  if (deps.isHelpRequested(app, argv)) {
    deps.writePrimaryFrame(deps.formatHelp(app));
    return 0;
  }
  const isTty = options?.isTty ?? deps.isTty();
  const { command, args, sync } = deps.parseArgs(app, argv, isTty);
  const progressFd = deps.resolveProgressFd(sync.progressFd) ?? undefined;
  const traceParent = options?.traceParent ?? process.env["TRACEPARENT"];
  const traceId = crypto.randomUUID();
  if (traceParent !== undefined && traceParent.length > 0) deps.writeStderrTrace(traceParent, command.name, traceId);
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
    const out = selectPrimaryOutput(sync.format, result.frame, result.renderEntities, sync.fields, deps);
    deps.writePrimaryFrame(out);
  }
  if (result.error !== undefined) deps.writeStderrError(result.error);
  return result.exitCode;
}
