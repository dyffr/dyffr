import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/contracts";
import { CliFlagError, type ServeCliOptions } from "./cli.types";

export async function serveCliCore(app: TransportApp, options?: ServeCliOptions): Promise<ExitCode> {
  const argv = options?.argv ?? process.argv.slice(2);
  const command = argv[0];
  if (command === undefined || command.startsWith("-")) {
    throw new CliFlagError("INVALID_FLAG", `unknown or missing command for app "${app.name}"`);
  }
  throw new UnimplementedError("serveCli");
}
