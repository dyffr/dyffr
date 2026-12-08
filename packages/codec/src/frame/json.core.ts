import { UnimplementedError } from "../errors.types";
import type { FrameJsonEnvelope } from "./json.types";

export function buildFrameJson(_envelope: FrameJsonEnvelope): string {
  throw new UnimplementedError("buildFrameJson");
}
