import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
import type { ServeMcpOptions } from "./mcp.types";

export function serveMcpCore(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
  throw new UnimplementedError("serveMcp");
}
