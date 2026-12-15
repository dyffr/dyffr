import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CryptoProvider,
  type EntityRecord,
  type IntentRecord,
  type IntentStore,
  type JsonObject,
  type JsonSchemaSpec,
  type ProtocolVersion,
  type StandardSchemaResult,
  type StoreBundle,
  encodeBase64Url,
  encodeUtf8,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";

export function makeMockCrypto(keySeed = "dyffr-test-key-32-bytes-00000001"): CryptoProvider {
  const key = encodeUtf8(keySeed.padEnd(32, "0").slice(0, 32));
  return {
    hmac: (val: string, fieldPath = ""): string => {
      const mac = new Uint8Array(
        createHmac("sha256", key)
          .update(encodeUtf8(`dyffr:v1:${fieldPath}\0${val}`))
          .digest(),
      );
      return `hmac:${encodeBase64Url(mac.subarray(0, 16))}`;
    },
    versionId: (val: string): string => {
      const mac = new Uint8Array(
        createHmac("sha256", key)
          .update(encodeUtf8(`dyffr:ver:v1\0${val}`))
          .digest(),
      );
      return `ver:${encodeBase64Url(mac.subarray(0, 16))}`;
    },
  };
}

export const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
  type: "object",
  properties: {},
  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
};

export interface IdArgs extends EntityRecord {
  readonly id: string;
}

export const IdArgsSchema: JsonSchemaSpec<IdArgs> = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<IdArgs> =>
    typeof v["id"] === "string" && v["id"].length > 0
      ? { value: { id: v["id"] } }
      : { issues: [{ message: "id is required", path: ["id"] }] },
};

export function makeEntityArgsSchema(extraStringProps: readonly string[] = []): JsonSchemaSpec<EntityRecord> {
  const properties: Record<string, { readonly type: "string" }> = { id: { type: "string" } };
  for (const key of extraStringProps) properties[key] = { type: "string" };
  return {
    type: "object",
    properties,
    required: ["id"],
    decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
      typeof v["id"] === "string" && v["id"].length > 0 ? { value: v } : { issues: [{ message: "id is required", path: ["id"] }] },
  };
}

export function loadCoreVectors(): JsonObject {
  const raw = readFileSync(join(import.meta.dir, "../spec/v1/vectors/core-v1.json"), "utf8");
  const parsed = parseJsonValue(raw);
  if (parsed === null || !isJsonObject(parsed)) throw new TypeError("corrupt spec/v1/vectors/core-v1.json");
  return parsed;
}

export function makeMemoryIntents(): IntentStore {
  const records = new Map<string, IntentRecord>();
  const keyOf = (ver: ProtocolVersion, scope: string, opId: string): string => `${String(ver)}:${scope}:${opId}`;
  return {
    getIntent: async (ver, scope, opId) => records.get(keyOf(ver, scope, opId)) ?? null,
    putIntentPending: async (record) => {
      const key = keyOf(record.protocolVer, record.scope, record.opId);
      if (records.has(key)) return false;
      records.set(key, record);
      return true;
    },
    finalizeIntent: async (ver, scope, opId, update) => {
      const key = keyOf(ver, scope, opId);
      const prev = records.get(key);
      if (prev !== undefined && prev.status === "PENDING") records.set(key, { ...prev, ...update });
    },
  };
}

export function makeThrowingStore(): StoreBundle {
  const fail = (msg: string) => async (): Promise<never> => {
    throw new Error(msg);
  };
  return {
    baselines: {
      getBaseline: fail("redis down"),
      putBaseline: fail("s3 down"),
      getScopeMeta: fail("redis down"),
      putScopeMeta: fail("s3 down"),
    },
    intents: makeMemoryIntents(),
    crypto: makeMockCrypto("throwing-store"),
  };
}

export function unwrapStep<T>(step: { readonly value?: T; readonly error?: unknown }): T | undefined {
  return step.error === undefined ? step.value : undefined;
}

export async function expectRejection(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new TypeError("expected promise rejection");
}

export function captureThrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return null;
}

export function makeTaskRecord(id: string, shift: "night" | "day", updatedAt: string): EntityRecord {
  return {
    id,
    worker: `w-${id}`,
    shift,
    status: "pending",
    site: { bay: `bay-padding-${id}-0001`, note: "" },
    loads: { [`plt-${id}`]: { qty: 1, weight: 50 } },
    etaMin: 25,
    updatedAt,
    pin: `pin-${id}`,
    reqId: `req-${id}`,
  };
}
