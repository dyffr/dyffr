import { type TransportApp, UnimplementedError } from "@dyffr/contracts";
import type { ServeMcpOptions } from "./mcp.types";

export function serveMcpCore(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
  throw new UnimplementedError("serveMcp");
}
