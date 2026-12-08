import { type TransportApp, UnimplementedError } from "@dyffr/contracts";
import type { ParsedCliInvocation } from "./cli.types";

export function parseCliArgsCore(_app: TransportApp, _argv: readonly string[], _isTty: boolean): ParsedCliInvocation {
  throw new UnimplementedError("parseCliArgs");
}
