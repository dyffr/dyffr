import {
  type BaselineEntry,
  type BaselineStore,
  type ProtocolVersion,
  type ScopeMetadata,
  WIRE_PREFIX_CHARS,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import { S3Client } from "bun";
import type { S3ClientAdapter, S3StoreOptions } from "./s3.types";

interface S3StoreDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly parseScopeMeta: (text: string) => ScopeMetadata | null;
}

function defaultS3Adapter(options: S3StoreOptions): S3ClientAdapter {
  const client = new S3Client({
    bucket: options.bucket,
    ...(options.endpoint !== undefined && { endpoint: options.endpoint }),
    ...(options.region !== undefined && { region: options.region }),
  });
  return {
    getBytes: async (key) => {
      const f = client.file(key);
      return (await f.exists()) ? f.bytes() : null;
    },
    getText: async (key) => {
      const f = client.file(key);
      return (await f.exists()) ? f.text() : null;
    },
    put: async (key, data) => {
      await client.file(key).write(data);
    },
    del: async (key) => {
      await client.file(key).delete();
    },
    listKeys: async (prefix) => {
      const res = await client.list({ prefix });
      return (res.contents ?? []).map((item) => item.key).filter((k): k is string => typeof k === "string");
    },
  };
}

export function buildS3ObjectKeyCore(prefix: string, ver: ProtocolVersion, scope: string, file: string): string {
  const cleanPrefix = prefix.replace(/\/+$/, "");
  const path = `states/${String(ver)}/${scope}/${file}`;
  return cleanPrefix.length > 0 ? `${cleanPrefix}/${path}` : path;
}

async function resolveS3Scope(
  client: S3ClientAdapter,
  prefix: string,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
): Promise<string | null> {
  if (scopeOrPrefix.length > WIRE_PREFIX_CHARS) return scopeOrPrefix;
  const cleanPrefix = prefix.replace(/\/+$/, "");
  const dirPrefix = cleanPrefix.length > 0 ? `${cleanPrefix}/states/${String(ver)}/` : `states/${String(ver)}/`;
  const keys = await client.listKeys(`${dirPrefix}${scopeOrPrefix}`);
  const scopes = new Set<string>();
  for (const key of keys) {
    const rest = key.slice(dirPrefix.length);
    const slash = rest.indexOf("/");
    if (slash > 0) scopes.add(rest.slice(0, slash));
  }
  const scopeHit = findUniquePrefixHit([...scopes], scopeOrPrefix);
  return scopeHit === "miss" || scopeHit === "ambiguous" ? null : scopeHit;
}

async function resolveS3State(
  client: S3ClientAdapter,
  prefix: string,
  ver: ProtocolVersion,
  scope: string,
  stateOrPrefix: string,
): Promise<string | null> {
  if (stateOrPrefix.length > WIRE_PREFIX_CHARS) return stateOrPrefix;
  const statePrefix = buildS3ObjectKeyCore(prefix, ver, scope, stateOrPrefix);
  const dirLen = statePrefix.length - stateOrPrefix.length;
  const keys = await client.listKeys(statePrefix);
  const stems = keys.filter((k) => k.endsWith(".bin")).map((k) => k.slice(dirLen, -4));
  const stateHit = findUniquePrefixHit(stems, stateOrPrefix);
  return stateHit === "miss" || stateHit === "ambiguous" ? null : stateHit;
}

export function createS3StoreCore(options: S3StoreOptions, deps: S3StoreDeps): BaselineStore {
  const client = options.client ?? defaultS3Adapter(options);
  const prefix = options.prefix ?? "";
  return {
    getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
      const scope = await resolveS3Scope(client, prefix, ver, scopeOrPrefix);
      if (scope === null) return null;
      const state = await resolveS3State(client, prefix, ver, scope, stateOrPrefix);
      if (state === null) return null;
      const key = buildS3ObjectKeyCore(prefix, ver, scope, `${state}.bin`);
      const bytes = await client.getBytes(key);
      if (bytes === null) return null;
      try {
        return deps.decodeBin(bytes, scope, state);
      } catch {
        await client.del(key);
        return null;
      }
    },
    putBaseline: async (entry) => {
      const key = buildS3ObjectKeyCore(prefix, entry.protocolVer, entry.scope, `${entry.stateDigest}.bin`);
      await client.put(key, deps.encodeBin(entry));
    },
    getScopeMeta: async (ver, scopeOrPrefix) => {
      const scope = await resolveS3Scope(client, prefix, ver, scopeOrPrefix);
      if (scope === null) return null;
      const text = await client.getText(buildS3ObjectKeyCore(prefix, ver, scope, "scope.json"));
      return text !== null ? deps.parseScopeMeta(text) : null;
    },
    putScopeMeta: async (ver, scope, meta) => {
      await client.put(buildS3ObjectKeyCore(prefix, ver, scope, "scope.json"), JSON.stringify(meta));
    },
  };
}
