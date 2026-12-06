import type { DiffOp } from "../codec/diff";
import { UnimplementedError } from "../errors";
import type { JsonObject } from "../schema/crypto";

export type FrameKind = "snapshot" | "delta" | "unchanged" | "plan";

export type PrecondStatus = "ok" | "stale" | "unverified";

export interface FrameBoundary {
  readonly shown: number;
  readonly total: number;
  readonly has_more?: boolean | undefined;
  readonly after: string;
}

export interface FrameJsonEnvelope {
  readonly token: string | null;
  readonly kind: FrameKind;
  readonly entities?: readonly JsonObject[] | undefined;
  readonly ops?: readonly DiffOp[] | undefined;
  readonly precond?: PrecondStatus | undefined;
  readonly boundary?: FrameBoundary | undefined;
}

export function buildFrameJson(_envelope: FrameJsonEnvelope): string {
  throw new UnimplementedError("buildFrameJson");
}
