import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/viewsig";

export interface ServeCliOptions {
  readonly argv?: readonly string[] | undefined;
  readonly isTty?: boolean | undefined;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly traceParent?: string | undefined;
}

export function serveCli(_app: TransportApp, _options?: ServeCliOptions): Promise<ExitCode> {
  throw new UnimplementedError("serveCli");
}

export {
  type CliChannelOptions,
  resolveProgressFd,
  writePrimaryFrame,
  writeProgressHeartbeat,
  writeStderrError,
} from "./channel";
export { CliFlagError, parseCliArgs, type ParsedCliInvocation } from "./flags";
export { renderHumanTable } from "./render-human";
