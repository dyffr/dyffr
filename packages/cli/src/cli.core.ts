import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/viewsig";
import type { ServeCliOptions } from "./cli.types";

export function serveCli(_app: TransportApp, _options?: ServeCliOptions): Promise<ExitCode> {
  throw new UnimplementedError("serveCli");
}
