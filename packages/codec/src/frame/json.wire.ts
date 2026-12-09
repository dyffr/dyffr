import type { FrameJsonEnvelope } from "@dyffr/contracts";
import { buildFrameJsonCore } from "./json.core";

export function buildFrameJson(envelope: FrameJsonEnvelope): string {
  return buildFrameJsonCore(envelope);
}
