import {
  BIN_FORMAT_VERSION,
  DYFR_MAGIC,
  type IntentRecord,
  type IntentStatus,
  type JsonObject,
  type JsonValue,
  StoreError,
  blake3Digest,
  decodeCbor,
  decodeUtf8,
  encodeCbor,
  encodeUtf8,
  isJsonArray,
  isJsonObject,
  toHex,
} from "@dyffr/contracts";

function isIntentStatus(val: string): val is IntentStatus {
  return val === "PENDING" || val === "COMMITTED" || val === "ABORTED" || val === "EXPIRED_AMBIGUOUS";
}

function intentToObject(record: IntentRecord): JsonObject {
  const out: Record<string, JsonValue> = {
    protocolVer: record.protocolVer,
    scope: record.scope,
    opId: record.opId,
    status: record.status,
    expectedCas: record.expectedCas,
    leaseExpiresAtMs: record.leaseExpiresAtMs,
  };
  if (record.intentHash !== undefined) out["intentHash"] = record.intentHash;
  if (record.resultFrameText !== undefined) out["resultFrameText"] = record.resultFrameText;
  if (record.resultFrameJson !== undefined) out["resultFrameJson"] = record.resultFrameJson;
  if (record.resultToken !== undefined) out["resultToken"] = record.resultToken;
  if (record.errorCode !== undefined) out["errorCode"] = record.errorCode;
  if (record.errorMessage !== undefined) out["errorMessage"] = record.errorMessage;
  if (record.errorRetryable !== undefined) out["errorRetryable"] = record.errorRetryable;
  if (record.actualCas !== undefined) out["actualCas"] = record.actualCas;
  return out;
}

function optionalString(obj: JsonObject, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

function optionalBoolean(obj: JsonObject, key: string): boolean | undefined {
  const val = obj[key];
  return typeof val === "boolean" ? val : undefined;
}

function optionalToken(obj: JsonObject, key: string): string | null | undefined {
  const val = obj[key];
  if (val === null || typeof val === "string") return val;
  return undefined;
}

function parseIntentObject(obj: JsonObject): IntentRecord | null {
  const status = obj["status"];
  if (typeof status !== "string" || !isIntentStatus(status)) return null;
  const scope = obj["scope"];
  const opId = obj["opId"];
  const expectedCas = obj["expectedCas"];
  const leaseExpiresAtMs = obj["leaseExpiresAtMs"];
  if (
    obj["protocolVer"] !== BIN_FORMAT_VERSION ||
    typeof scope !== "string" ||
    typeof opId !== "string" ||
    typeof leaseExpiresAtMs !== "number" ||
    (expectedCas !== null && typeof expectedCas !== "string")
  ) {
    return null;
  }
  return {
    protocolVer: BIN_FORMAT_VERSION,
    scope,
    opId,
    status,
    expectedCas,
    intentHash: optionalString(obj, "intentHash"),
    leaseExpiresAtMs,
    resultFrameText: optionalString(obj, "resultFrameText"),
    resultFrameJson: optionalString(obj, "resultFrameJson"),
    resultToken: optionalToken(obj, "resultToken"),
    errorCode: optionalString(obj, "errorCode"),
    errorMessage: optionalString(obj, "errorMessage"),
    errorRetryable: optionalBoolean(obj, "errorRetryable"),
    actualCas: optionalString(obj, "actualCas"),
  };
}

export function encodeIntentRecordCore(record: IntentRecord): Uint8Array {
  const obj = intentToObject(record);
  const mac = toHex(blake3Digest(encodeCbor(obj), 16));
  const payload = encodeCbor([mac, obj]);
  const out = new Uint8Array(10 + payload.length);
  out.set(encodeUtf8(DYFR_MAGIC), 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(4, record.protocolVer, false);
  dv.setUint32(6, payload.length, false);
  out.set(payload, 10);
  return out;
}

export function decodeIntentRecordCore(bytes: Uint8Array): IntentRecord {
  if (bytes.length < 10) throw new StoreError("CORRUPT_RECORD", "Truncated DYFR intent record header");
  const magic = decodeUtf8(bytes.subarray(0, 4));
  if (magic !== DYFR_MAGIC) throw new StoreError("CORRUPT_RECORD", "Invalid DYFR magic");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(4, false) !== BIN_FORMAT_VERSION) throw new StoreError("CORRUPT_RECORD", "Unsupported DYFR intent version");
  const payloadLen = dv.getUint32(6, false);
  if (10 + payloadLen !== bytes.length) throw new StoreError("CORRUPT_RECORD", "DYFR intent payload length mismatch");
  const decoded = decodeCbor(bytes.subarray(10));
  if (!isJsonArray(decoded) || decoded.length !== 2) throw new StoreError("CORRUPT_RECORD", "Malformed DYFR intent payload");
  const [mac, rawObj] = decoded;
  if (typeof mac !== "string" || rawObj === undefined || !isJsonObject(rawObj)) {
    throw new StoreError("CORRUPT_RECORD", "Malformed DYFR intent object");
  }
  if (toHex(blake3Digest(encodeCbor(rawObj), 16)) !== mac) throw new StoreError("CORRUPT_RECORD", "DYFR intent checksum mismatch");
  const parsed = parseIntentObject(rawObj);
  if (parsed === null) throw new StoreError("CORRUPT_RECORD", "Invalid DYFR intent fields");
  return parsed;
}
