import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/contracts";
import type { ServeCliOptions } from "./cli.types";

export function serveCliCore(_app: TransportApp, _options?: ServeCliOptions): Promise<ExitCode> {
  throw new UnimplementedError("serveCli");
}
