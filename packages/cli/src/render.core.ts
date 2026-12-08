import { type JsonObject, UnimplementedError } from "@dyffr/contracts";

export function renderHumanTableCore(_entities: readonly JsonObject[], _columns?: readonly string[]): string {
  throw new UnimplementedError("renderHumanTable");
}
