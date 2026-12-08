import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
import type { ParsedCliInvocation } from "./cli.types";

export function parseCliArgs(_app: TransportApp, _argv: readonly string[], _isTty: boolean): ParsedCliInvocation {
  throw new UnimplementedError("parseCliArgs");
}
