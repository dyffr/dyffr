import { type FrameJsonEnvelope, UnimplementedError } from "@dyffr/contracts";

export function buildFrameJsonCore(_envelope: FrameJsonEnvelope): string {
  throw new UnimplementedError("buildFrameJson");
}
