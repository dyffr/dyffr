import { type AxisFlags, type JsonObject, type TransportApp, type TransportCommandSpec, UnimplementedError } from "@dyffr/viewsig";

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

export function parseCliArgs(_app: TransportApp, _argv: readonly string[], _isTty: boolean): ParsedCliInvocation {
  throw new UnimplementedError("parseCliArgs");
}
