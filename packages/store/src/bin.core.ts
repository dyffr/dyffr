import {
  BIN_FORMAT_VERSION,
  type BaselineEntry,
  DYFR_MAGIC,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  StoreError,
  blake3Digest,
  decodeBase64Url,
  decodeCbor,
  decodeUtf8,
  encodeBase64Url,
  encodeCbor,
  encodeUtf8,
  isJsonArray,
  isJsonObject,
  matchesDigestPrefix,
  toHex,
} from "@dyffr/contracts";

interface DecodedHeader {
  readonly stateDigest: string;
  readonly cas: string;
  readonly payloadBytes: Uint8Array;
}

interface DecodedPayload {
  readonly mac: string;
  readonly ver: number;
  readonly recScope: string;
  readonly entities: readonly EntityRecord[];
  readonly createdAtMs: number;
}

function requireStateBytes(entry: BaselineEntry): Uint8Array {
  const stateBytes = decodeBase64Url(entry.stateDigest);
  if (stateBytes === null || stateBytes.length !== 16) {
    throw new StoreError("CORRUPT_RECORD", `Invalid 128-bit stateDigest "${entry.stateDigest}"`);
  }
  return stateBytes;
}

function entitiesToCbor(entities: readonly EntityRecord[]): readonly JsonObject[] {
  const out: JsonObject[] = [];
  for (const entity of entities) {
    const clean: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(entity)) {
      if (value !== undefined) clean[key] = value;
    }
    out.push(clean);
  }
  return out;
}

function buildVerifiedPayload(entry: BaselineEntry): Uint8Array {
  const createdAt = entry.createdAtMs ?? 0;
  const inner = encodeCbor([entry.protocolVer, entry.scope, entry.cas, entitiesToCbor(entry.entities), createdAt]);
  const mac = toHex(blake3Digest(inner, 16));
  return encodeCbor([mac, entry.protocolVer, entry.scope, entitiesToCbor(entry.entities), createdAt]);
}

export function encodeBinRecordCore(entry: BaselineEntry): Uint8Array {
  const stateBytes = requireStateBytes(entry);
  const casBytes = encodeUtf8(entry.cas);
  const payload = buildVerifiedPayload(entry);
  const out = new Uint8Array(26 + casBytes.length + payload.length);
  out.set(encodeUtf8(DYFR_MAGIC), 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(4, entry.protocolVer, false);
  out.set(stateBytes, 6);
  dv.setUint32(22, casBytes.length, false);
  out.set(casBytes, 26);
  out.set(payload, 26 + casBytes.length);
  return out;
}

function readRecordHeader(bytes: Uint8Array, expectedStateOrPrefix?: string): DecodedHeader {
  if (bytes.length < 26) throw new StoreError("CORRUPT_RECORD", "Truncated DYFR record header");
  if (decodeUtf8(bytes.subarray(0, 4)) !== DYFR_MAGIC) throw new StoreError("CORRUPT_RECORD", "Invalid DYFR magic");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(4, false) !== BIN_FORMAT_VERSION) throw new StoreError("CORRUPT_RECORD", "Unsupported DYFR protocol version");
  const stateDigest = encodeBase64Url(bytes.subarray(6, 22));
  if (expectedStateOrPrefix !== undefined && !matchesDigestPrefix(expectedStateOrPrefix, stateDigest)) {
    throw new StoreError("CORRUPT_RECORD", "DYFR stateDigest header mismatch");
  }
  const casLen = dv.getUint32(22, false);
  const payloadStart = 26 + casLen;
  if (payloadStart >= bytes.length) throw new StoreError("CORRUPT_RECORD", "Truncated DYFR CAS/payload");
  return { stateDigest, cas: decodeUtf8(bytes.subarray(26, payloadStart)), payloadBytes: bytes.subarray(payloadStart) };
}

function toEntityRecords(val: JsonValue | undefined): readonly EntityRecord[] | null {
  if (val === undefined || !isJsonArray(val)) return null;
  const out: EntityRecord[] = [];
  for (const item of val) {
    if (!isJsonObject(item)) return null;
    out.push(item);
  }
  return out;
}

function validatePayloadFields(decoded: JsonValue, scope: string): DecodedPayload {
  if (!isJsonArray(decoded) || decoded.length !== 5) throw new StoreError("CORRUPT_RECORD", "Malformed DYFR CBOR payload");
  const [mac, ver, recScope, rawEntities, createdAtMs] = decoded;
  const entities = toEntityRecords(rawEntities);
  if (typeof mac !== "string") throw new StoreError("CORRUPT_RECORD", "Malformed DYFR CBOR payload");
  if (ver !== BIN_FORMAT_VERSION || recScope !== scope || entities === null || typeof createdAtMs !== "number") {
    throw new StoreError("CORRUPT_RECORD", "DYFR metadata mismatch");
  }
  return { mac, ver, recScope, entities, createdAtMs };
}

function verifyPayloadMac(payload: DecodedPayload, cas: string, stateDigest: string): BaselineEntry {
  const expectedMac = toHex(
    blake3Digest(encodeCbor([payload.ver, payload.recScope, cas, entitiesToCbor(payload.entities), payload.createdAtMs]), 16),
  );
  if (expectedMac !== payload.mac) throw new StoreError("CORRUPT_RECORD", "DYFR payload integrity mismatch");
  return {
    protocolVer: BIN_FORMAT_VERSION,
    scope: payload.recScope,
    stateDigest,
    cas,
    entities: payload.entities,
    createdAtMs: payload.createdAtMs > 0 ? payload.createdAtMs : undefined,
  };
}

export function decodeBinRecordCore(bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string): BaselineEntry {
  const header = readRecordHeader(bytes, expectedStateOrPrefix);
  const payload = validatePayloadFields(decodeCbor(header.payloadBytes), scope);
  return verifyPayloadMac(payload, header.cas, header.stateDigest);
}

export async function decodeVerifiedBaselineCore(
  bytes: Uint8Array,
  scope: string,
  expectedStateOrPrefix: string,
  onCorrupt: () => Promise<void> | void,
): Promise<BaselineEntry | null> {
  try {
    return decodeBinRecordCore(bytes, scope, expectedStateOrPrefix);
  } catch {
    await onCorrupt();
    return null;
  }
}
