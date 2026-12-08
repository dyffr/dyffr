import type { AxisFlags, JsonObject, TransportCommandSpec } from "@dyffr/viewsig";

export interface CliChannelOptions {
  readonly progressFd?: number | undefined;
  readonly traceParent?: string | undefined;
}

export class CliFlagError extends Error {
  public readonly code: string;
  public readonly hint?: string | undefined;

  public constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = "CliFlagError";
    this.code = code;
    this.hint = hint;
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
