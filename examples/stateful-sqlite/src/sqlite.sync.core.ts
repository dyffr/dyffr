import type { CodecInstance, FramePrevInput } from "@dyffr/codec";
import {
  type BaselineCache,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { decodeFieldsTag, parseToken } from "@dyffr/viewsig";
import type { SqliteTask } from "./sqlite.types";

type ParsedSince = { readonly error: TransportInvocationResult } | { readonly error?: undefined; readonly token: ParsedToken | null };

export function parseSince(input: TransportInvocationInput): ParsedSince {
  if (input.sync.since === undefined) return { token: null };
  try {
    return { token: parseToken(input.sync.since) };
  } catch (err) {
    return {
      error: {
        outcome: "ERROR",
        exitCode: 1,
        error: { code: err instanceof ViewSigError ? err.code : "INVALID_TOKEN", retryable: false, trace_id: input.traceId },
      },
    };
  }
}

export function isSameScope(sinceScope: string | null, scope: string): boolean {
  return sinceScope === null || matchesDigestPrefix(sinceScope, scope);
}

export function sameScopeBaseline(ring: BaselineCache<SqliteTask>, scope: string, since: ParsedToken | null): readonly SqliteTask[] | null {
  if (since === null || !isSameScope(since.scope, scope)) return null;
  return ring.get(PROTOCOL_VERSION, scope, since.state);
}

export function buildPrevInput(since: ParsedToken | null, entities: readonly SqliteTask[] | null): FramePrevInput | null {
  if (since === null || entities === null) return null;
  return { state: since.state, cas: since.cas, entities, viewSig: since.viewSig };
}

export function viewFromToken(
  codec: CodecInstance<SqliteTask>,
  tok: ParsedToken | null,
  format: TransportInvocationInput["sync"]["format"],
): {
  readonly fields?: readonly string[] | undefined;
  readonly after?: string | undefined;
  readonly format?: "compact" | "json" | "human" | undefined;
} {
  const fields =
    tok?.viewSig?.fieldsTag !== undefined ? (decodeFieldsTag(codec.policy.knownPaths, tok.viewSig.fieldsTag) ?? undefined) : undefined;
  return {
    fields,
    after: tok?.viewSig?.afterKey,
    format,
  };
}
