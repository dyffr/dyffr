import { buildFrameJsonCore } from "./json.core";
import type { FrameJsonEnvelope } from "./json.types";

export function buildFrameJson(envelope: FrameJsonEnvelope): string {
  return buildFrameJsonCore(envelope);
}
