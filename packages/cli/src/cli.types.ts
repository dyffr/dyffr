import { type AxisFlags, DyffrDomainError, type JsonObject, type TransportCommandSpec } from "@dyffr/contracts";

export interface CliChannelOptions {
  readonly progressFd?: number | undefined;
  readonly traceParent?: string | undefined;
}

export class CliFlagError extends DyffrDomainError<string> {
  public constructor(code: string, message: string, hint?: string) {
    super("CliFlagError", code, message, { details: { hint } });
  }
}

export interface ParsedCliInvocation {
  readonly command: TransportCommandSpec;
  readonly args: JsonObject;
  readonly sync: AxisFlags;
}

export interface ServeCliOptions {
  readonly argv?: readonly string[] | undefined;
  readonly isTty?: boolean | undefined;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly traceParent?: string | undefined;
}
