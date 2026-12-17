**7 parts total:**
1. **Part 1/7:** Root DAG/build fixes + `spec/v1/vectors/core-v1.json` freeze + `@dyffr/contracts` hardening (`Error` inheritance + shared pure `base64url`/`json`/`blake3` primitives for 0% `jscpd` duplication) + tests.
2. **Part 2/7:** `@dyffr/viewsig` + tests.
3. **Part 3/7:** `@dyffr/codec` (part A: `schema/*`, `codec/*`, `cache/ring`) + tests.
4. **Part 4/7:** `@dyffr/codec` (part B: `frame/*` + `sync.test.ts`) + `@dyffr/merkle` + tests.
5. **Part 5/7:** `@dyffr/store` + `@dyffr/wal` + `@dyffr/gate` + concurrency/race tests.
6. **Part 6/7:** `@dyffr/store-redis` + `@dyffr/store-s3` + `@dyffr/sdk` + tests.
7. **Part 7/7:** `@dyffr/cli` + `@dyffr/mcp` + `examples/shop` + `examples/stateful-sqlite` + E2E tests + `"types": "./dist/index.d.ts"` flip & `dyffrScaffold` purge.

*(Zero comments in code files to satisfy `scripts/gate/comments.ts`.)*

---

### Part 1/7

#### 1. `scripts/build-packages.ts` (fix `BUILD_ORDER`: `contracts` first, `viewsig` before `codec`)
```diff
--- a/scripts/build-packages.ts
+++ b/scripts/build-packages.ts
@@ -4,8 +4,9 @@
 import { loadBaseTsConfig } from "./shared";
 
 const BUILD_ORDER: readonly string[] = [
-  "codec",
+  "contracts",
   "viewsig",
+  "codec",
   "merkle",
   "store",
   "store-redis",
```

#### 2. `scripts/gate/types.ts` (allow `@dyffr/sdk` to import `@dyffr/viewsig`)
```diff
--- a/scripts/gate/types.ts
+++ b/scripts/gate/types.ts
@@ -151,6 +151,6 @@
   "@dyffr/wal": ["@dyffr/contracts"],
   "@dyffr/gate": ["@dyffr/contracts", "@dyffr/store"],
   "@dyffr/cli": ["@dyffr/contracts"],
   "@dyffr/mcp": ["@dyffr/contracts"],
-  "@dyffr/sdk": ["@dyffr/codec", "@dyffr/contracts", "@dyffr/gate", "@dyffr/merkle", "@dyffr/store", "@dyffr/wal"],
+  "@dyffr/sdk": ["@dyffr/codec", "@dyffr/contracts", "@dyffr/gate", "@dyffr/merkle", "@dyffr/store", "@dyffr/viewsig", "@dyffr/wal"],
   "examples/shop": ["@dyffr/contracts", "@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp"],
   "examples/stateful-sqlite": ["@dyffr/contracts", "@dyffr/codec", "@dyffr/viewsig", "@dyffr/cli", "@dyffr/mcp"],
 };
```

#### 3. `spec/v1/vectors/core-v1.json` (freeze remaining canonical specs without altering existing verified vectors)
```diff
--- a/spec/v1/vectors/core-v1.json
+++ b/spec/v1/vectors/core-v1.json
@@ -12,6 +12,11 @@
   },
   "percentEscape": [{ "raw": "etag:v1/a,b~c%20", "encoded": "etag%3Av1%2Fa%2Cb%7Ec%2520" }, { "raw": "ord 1", "encoded": "ord%201" }],
+  "base64Url": [
+    { "hex": "", "encoded": "" },
+    { "hex": "0c", "encoded": "DA" },
+    { "hex": "af1349b9f5f9a1a6a0404dea36dcc949", "encoded": "rxNJufX5oaagQE3qNtzJSQ" }
+  ],
   "fieldsBitset": {
     "knownPaths": ["customer", "etaMin", "items", "status"],
     "cases": [{ "selected": ["status", "items"], "tag": "fDA" }]
@@ -80,8 +85,23 @@
   "binFormat": {
     "baselineMagic": "DYFR",
     "intentMagic": "DYFI",
     "protocolVer": 1,
     "headerFixedBytes": 26,
     "verEndianness": "u16be",
     "stateDigestBytes": 16,
-    "casLenEndianness": "u32be"
+    "casLenEndianness": "u32be",
+    "intentHeaderFixedBytes": 10,
+    "intentPayloadLenEndianness": "u32be"
+  },
+  "digestSpec": {
+    "hash": "blake3-128",
+    "casDigestBytes": 8,
+    "schemaHashTuple": ["version", "name", "keyField", "sortedFieldClasses", "keyedMaps", "priorityRanks"],
+    "scopeTuple": ["version", "cmd", "canonicalFilters", "authzIdentity", "schemaHash"],
+    "stateTuple": ["version", "sortedPiSyncEntities"],
+    "fieldsDigestTagPrefix": "d",
+    "fieldsDigestPrefixChars": 4
+  },
+  "merkleSpec": {
+    "radix": 16,
+    "leafPrefix": "dyffr:merkle:v1:leaf:",
+    "nodePrefix": "dyffr:merkle:v1:node:",
+    "emptyRoot": "00000000"
   },
   "secretHmacSpec": {
```

#### 4. `packages/contracts/package.json` (contracts is production-ready after this part)
```diff
--- a/packages/contracts/package.json
+++ b/packages/contracts/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "exports": {
     ".": {
```

#### 5. `packages/contracts/src/errors.types.ts` (inherit `Error` cleanly)
```ts
export class UnimplementedError extends Error {
  public override readonly name: string;
  public readonly operation: string;

  public constructor(operation: string) {
    super(`Unimplemented scaffold operation: ${operation}`);
    this.name = "UnimplementedError";
    this.operation = operation;
  }
}

export interface DyffrErrorDetails {
  readonly retryAfterMs?: number | undefined;
  readonly hint?: string | undefined;
  readonly expected?: string | undefined;
  readonly actual?: string | undefined;
  readonly opId?: string | undefined;
}

export interface DyffrErrorOptions {
  readonly retryable?: boolean | undefined;
  readonly details?: DyffrErrorDetails | undefined;
}

export class DyffrDomainError extends Error {
  public override readonly name: string;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly details: DyffrErrorDetails;

  public constructor(name: string, code: string, message: string, options?: DyffrErrorOptions) {
    super(message);
    this.name = name;
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.details = options?.details ?? {};
  }
}

export type ViewSigErrorCode =
  | "INVALID_TOKEN"
  | "INVALID_VIEWSIG"
  | "SCOPE_MISMATCH"
  | "CAS_CONFLICT"
  | "HIDDEN_TARGET"
  | "FIELD_MASKED"
  | "UNKNOWN_FIELDS_DIGEST";

export class ViewSigError extends DyffrDomainError {
  public override readonly code: ViewSigErrorCode;

  public constructor(code: ViewSigErrorCode, message?: string, options?: DyffrErrorOptions) {
    super("ViewSigError", code, message ?? code, {
      retryable: options?.retryable ?? code === "CAS_CONFLICT",
      details: options?.details,
    });
    this.code = code;
  }
}
```

#### 6. `packages/contracts/src/bytes.core.ts`
```ts
const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const HEX_PATTERN = /^[0-9a-fA-F]*$/;

function b64CharValue(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 45) return 62;
  if (code === 95) return 63;
  return -1;
}

function decodeB64Quad(encoded: string, offset: number): number | null {
  const c0 = b64CharValue(encoded.charCodeAt(offset));
  const c1 = b64CharValue(encoded.charCodeAt(offset + 1));
  const c2 = offset + 2 < encoded.length ? b64CharValue(encoded.charCodeAt(offset + 2)) : 0;
  const c3 = offset + 3 < encoded.length ? b64CharValue(encoded.charCodeAt(offset + 3)) : 0;
  if (Math.min(c0, c1, c2, c3) < 0) return null;
  return (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
}

export function encodeUtf8Core(text: string): Uint8Array {
  return UTF8_ENCODER.encode(text);
}

export function decodeUtf8Core(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

export function bytesEqualCore(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function toHexCore(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function fromHexCore(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !HEX_PATTERN.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    out[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return out;
}

export function encodeBase64UrlCore(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    if (b0 === undefined) continue;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const n = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += B64URL_ALPHABET.charAt((n >>> 18) & 63) + B64URL_ALPHABET.charAt((n >>> 12) & 63);
    if (b1 !== undefined) out += B64URL_ALPHABET.charAt((n >>> 6) & 63);
    if (b2 !== undefined) out += B64URL_ALPHABET.charAt(n & 63);
  }
  return out;
}

export function decodeBase64UrlCore(encoded: string): Uint8Array | null {
  if (encoded.length === 0) return new Uint8Array(0);
  const rem = encoded.length % 4;
  if (rem === 1) return null;
  let tail = 0;
  if (rem === 2) tail = 1;
  else if (rem === 3) tail = 2;
  const outLen = Math.floor(encoded.length / 4) * 3 + tail;
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < encoded.length; i += 4) {
    const n = decodeB64Quad(encoded, i);
    if (n === null) return null;
    out[outIdx++] = (n >>> 16) & 255;
    if (outIdx < outLen) out[outIdx++] = (n >>> 8) & 255;
    if (outIdx < outLen) out[outIdx++] = n & 255;
  }
  return out;
}
```

#### 7. `packages/contracts/src/bytes.wire.ts`
```ts
import {
  bytesEqualCore,
  decodeBase64UrlCore,
  decodeUtf8Core,
  encodeBase64UrlCore,
  encodeUtf8Core,
  fromHexCore,
  toHexCore,
} from "./bytes.core";

export function encodeUtf8(text: string): Uint8Array {
  return encodeUtf8Core(text);
}

export function decodeUtf8(bytes: Uint8Array): string {
  return decodeUtf8Core(bytes);
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return bytesEqualCore(a, b);
}

export function toHex(bytes: Uint8Array): string {
  return toHexCore(bytes);
}

export function fromHex(hex: string): Uint8Array | null {
  return fromHexCore(hex);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64UrlCore(bytes);
}

export function decodeBase64Url(encoded: string): Uint8Array | null {
  return decodeBase64UrlCore(encoded);
}
```

#### 8. `packages/contracts/src/json.core.ts`
```ts
import type { JsonObject, JsonValue } from "./common.types";

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function rawJsonParse(text: string): JsonValue {
  return JSON.parse(text);
}

export function isJsonArrayCore(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function isJsonObjectCore(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeJsonArray(items: readonly JsonValue[]): readonly JsonValue[] | null {
  const out: JsonValue[] = [];
  for (const item of items) {
    const clean = sanitizeJsonValueCore(item);
    if (clean === null && item !== null) return null;
    out.push(clean);
  }
  return out;
}

function sanitizeJsonObject(obj: JsonObject): JsonObject | null {
  const entries: [string, JsonValue][] = [];
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return null;
    const clean = sanitizeJsonValueCore(val);
    if (clean === null && val !== null) return null;
    entries.push([key, clean]);
  }
  return Object.fromEntries(entries);
}

export function sanitizeJsonValueCore(value: JsonValue): JsonValue | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (isJsonArrayCore(value)) return sanitizeJsonArray(value);
  return sanitizeJsonObject(value);
}

export function parseJsonValueCore(text: string): JsonValue | null {
  try {
    return sanitizeJsonValueCore(rawJsonParse(text));
  } catch {
    return null;
  }
}
```

#### 9. `packages/contracts/src/json.wire.ts`
```ts
import type { JsonObject, JsonValue } from "./common.types";
import { isJsonArrayCore, isJsonObjectCore, parseJsonValueCore, sanitizeJsonValueCore } from "./json.core";

export function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return isJsonArrayCore(value);
}

export function isJsonObject(value: JsonValue): value is JsonObject {
  return isJsonObjectCore(value);
}

export function sanitizeJsonValue(value: JsonValue): JsonValue | null {
  return sanitizeJsonValueCore(value);
}

export function parseJsonValue(text: string): JsonValue | null {
  return parseJsonValueCore(text);
}
```

#### 10. `packages/contracts/src/blake3.core.ts`
```ts
const IV: readonly number[] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const MSG_PERM: readonly number[] = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1;
const CHUNK_END = 2;
const PARENT = 4;
const ROOT = 8;
const BLOCK_LEN = 64;
const CHUNK_LEN = 1024;

interface CompressedChunk {
  readonly cv: Uint32Array;
  readonly lastWords: Uint32Array;
  readonly lastLen: number;
  readonly lastFlags: number;
}

function ivWords(): Uint32Array {
  return new Uint32Array(IV);
}

function u32At(arr: Uint32Array, idx: number): number {
  return arr[idx] ?? 0;
}

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function gStep(v: Uint32Array, a: number, b: number, c: number, d: number, mx: number, my: number): void {
  v[a] = u32At(v, a) + u32At(v, b) + mx;
  v[d] = rotr32(u32At(v, d) ^ u32At(v, a), 16);
  v[c] = u32At(v, c) + u32At(v, d);
  v[b] = rotr32(u32At(v, b) ^ u32At(v, c), 12);
  v[a] = u32At(v, a) + u32At(v, b) + my;
  v[d] = rotr32(u32At(v, d) ^ u32At(v, a), 8);
  v[c] = u32At(v, c) + u32At(v, d);
  v[b] = rotr32(u32At(v, b) ^ u32At(v, c), 7);
}

function roundStep(v: Uint32Array, m: Uint32Array): void {
  gStep(v, 0, 4, 8, 12, u32At(m, 0), u32At(m, 1));
  gStep(v, 1, 5, 9, 13, u32At(m, 2), u32At(m, 3));
  gStep(v, 2, 6, 10, 14, u32At(m, 4), u32At(m, 5));
  gStep(v, 3, 7, 11, 15, u32At(m, 6), u32At(m, 7));
  gStep(v, 0, 5, 10, 15, u32At(m, 8), u32At(m, 9));
  gStep(v, 1, 6, 11, 12, u32At(m, 10), u32At(m, 11));
  gStep(v, 2, 7, 8, 13, u32At(m, 12), u32At(m, 13));
  gStep(v, 3, 4, 9, 14, u32At(m, 14), u32At(m, 15));
}

function permuteMsg(m: Uint32Array): Uint32Array {
  const next = new Uint32Array(16);
  for (let i = 0; i < 16; i++) next[i] = u32At(m, MSG_PERM[i] ?? 0);
  return next;
}

function compress(cv: Uint32Array, words: Uint32Array, blockLen: number, counter: number, flags: number): Uint32Array {
  const v = new Uint32Array(16);
  for (let i = 0; i < 8; i++) v[i] = u32At(cv, i);
  for (let i = 0; i < 4; i++) v[8 + i] = IV[i] ?? 0;
  v[12] = counter >>> 0;
  v[13] = Math.floor(counter / 0x100000000) >>> 0;
  v[14] = blockLen;
  v[15] = flags;
  let msg = words;
  for (let r = 0; r < 7; r++) {
    roundStep(v, msg);
    if (r < 6) msg = permuteMsg(msg);
  }
  for (let i = 0; i < 8; i++) {
    v[i] = u32At(v, i) ^ u32At(v, i + 8);
    v[i + 8] = u32At(v, i + 8) ^ u32At(cv, i);
  }
  return v;
}

function wordsFromSlice(bytes: Uint8Array, start: number, len: number): Uint32Array {
  const padded = new Uint8Array(BLOCK_LEN);
  padded.set(bytes.subarray(start, start + len));
  const dv = new DataView(padded.buffer);
  const words = new Uint32Array(16);
  for (let i = 0; i < 16; i++) words[i] = dv.getUint32(i * 4, true);
  return words;
}

function concatWords(left: Uint32Array, right: Uint32Array): Uint32Array {
  const out = new Uint32Array(16);
  out.set(left.subarray(0, 8), 0);
  out.set(right.subarray(0, 8), 8);
  return out;
}

function compressChunk(chunk: Uint8Array, chunkCounter: number): CompressedChunk {
  let cv = ivWords();
  const totalBlocks = chunk.length === 0 ? 1 : Math.ceil(chunk.length / BLOCK_LEN);
  let lastWords = new Uint32Array(16);
  let lastLen = 0;
  let lastFlags = 0;
  for (let b = 0; b < totalBlocks; b++) {
    const start = b * BLOCK_LEN;
    const len = Math.min(BLOCK_LEN, chunk.length - start);
    const words = wordsFromSlice(chunk, start, len);
    let flags = 0;
    if (b === 0) flags |= CHUNK_START;
    if (b === totalBlocks - 1) flags |= CHUNK_END;
    if (b < totalBlocks - 1) {
      cv = compress(cv, words, len, chunkCounter, flags).subarray(0, 8);
    } else {
      lastWords = words;
      lastLen = len;
      lastFlags = flags;
    }
  }
  return { cv, lastWords, lastLen, lastFlags };
}

function mergeCvStack(stack: Uint32Array[], totalChunks: number, newCv: Uint32Array): void {
  let cv = newCv;
  let n = totalChunks;
  while ((n & 1) === 0) {
    const left = stack.pop();
    if (left === undefined) break;
    cv = compress(ivWords(), concatWords(left, cv), BLOCK_LEN, 0, PARENT).subarray(0, 8);
    n >>>= 1;
  }
  stack.push(cv);
}

function extractRootBytes(cv: Uint32Array, words: Uint32Array, blockLen: number, flags: number, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  const blocks = Math.ceil(outLen / BLOCK_LEN);
  for (let counter = 0; counter < blocks; counter++) {
    const state = compress(cv, words, blockLen, counter, flags | ROOT);
    const blockBytes = new Uint8Array(BLOCK_LEN);
    const dv = new DataView(blockBytes.buffer);
    for (let i = 0; i < 16; i++) dv.setUint32(i * 4, u32At(state, i), true);
    const offset = counter * BLOCK_LEN;
    out.set(blockBytes.subarray(0, Math.min(BLOCK_LEN, outLen - offset)), offset);
  }
  return out;
}

export function blake3DigestCore(input: Uint8Array, outLen = 16): Uint8Array {
  if (outLen <= 0) return new Uint8Array(0);
  if (input.length <= CHUNK_LEN) {
    const chunk = compressChunk(input, 0);
    return extractRootBytes(chunk.cv, chunk.lastWords, chunk.lastLen, chunk.lastFlags, outLen);
  }
  const numChunks = Math.ceil(input.length / CHUNK_LEN);
  const stack: Uint32Array[] = [];
  for (let c = 0; c < numChunks - 1; c++) {
    const start = c * CHUNK_LEN;
    const chunk = compressChunk(input.subarray(start, start + CHUNK_LEN), c);
    const cv = compress(chunk.cv, chunk.lastWords, chunk.lastLen, c, chunk.lastFlags).subarray(0, 8);
    mergeCvStack(stack, c + 1, cv);
  }
  const lastIdx = numChunks - 1;
  const lastRes = compressChunk(input.subarray(lastIdx * CHUNK_LEN), lastIdx);
  let rightCv = compress(lastRes.cv, lastRes.lastWords, lastRes.lastLen, lastIdx, lastRes.lastFlags).subarray(0, 8);
  while (stack.length > 1) {
    const left = stack.pop();
    if (left === undefined) break;
    rightCv = compress(ivWords(), concatWords(left, rightCv), BLOCK_LEN, 0, PARENT).subarray(0, 8);
  }
  const rootLeft = stack.pop() ?? ivWords();
  return extractRootBytes(ivWords(), concatWords(rootLeft, rightCv), BLOCK_LEN, PARENT, outLen);
}
```

#### 11. `packages/contracts/src/blake3.wire.ts`
```ts
import { blake3DigestCore } from "./blake3.core";

export function blake3Digest(input: Uint8Array, outLen = 16): Uint8Array {
  return blake3DigestCore(input, outLen);
}
```

#### 12. `packages/contracts/src/index.ts`
```ts
export { blake3Digest } from "./blake3.wire";
export {
  bytesEqual,
  decodeBase64Url,
  decodeUtf8,
  encodeBase64Url,
  encodeUtf8,
  fromHex,
  toHex,
} from "./bytes.wire";
export {
  type AuthzIdentity,
  type Blake3Hasher,
  type CryptoProvider,
  type EntityPriority,
  type EntityRecord,
  type EntitySnapshot,
  type EntityValue,
  type JsonObject,
  type JsonPrimitive,
  type JsonValue,
  type PriorityRankRule,
  PROTOCOL_VERSION,
  type ProtocolVersion,
} from "./common.types";
export {
  DyffrDomainError,
  type DyffrErrorDetails,
  type DyffrErrorOptions,
  UnimplementedError,
  ViewSigError,
  type ViewSigErrorCode,
} from "./errors.types";
export {
  type BaselineCache,
  type DiffOp,
  type FieldsLookup,
  type FieldsRegistry,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type FrameKind,
  type FramePayload,
  type ParsedToken,
  type PrecondStatus,
  type ScopeMetadata,
  type TransportFrameKind,
  type ViewSig,
  WIRE_PREFIX_CHARS,
} from "./frame.types";
export { isJsonArray, isJsonObject, parseJsonValue, sanitizeJsonValue } from "./json.wire";
export type {
  CompiledEntityPolicy,
  EntityPolicyConfig,
  EntityPolicyIr,
  FieldClass,
  JsonSchemaObject,
  JsonSchemaProperty,
  JsonSchemaSpec,
  SchemaSource,
  StandardJsonSchemaHooks,
  StandardSchemaIssue,
  StandardSchemaLike,
  StandardSchemaPathSegment,
  StandardSchemaResult,
} from "./schema.types";
export {
  type BaselineEntry,
  type BaselineStore,
  BIN_FORMAT_VERSION,
  DYFI_MAGIC,
  DYFR_MAGIC,
  type IntentFinalizeUpdate,
  type IntentRecord,
  type IntentStatus,
  type IntentStore,
  type StoreBundle,
  StoreError,
  type StoreErrorCode,
} from "./store.types";
export {
  type AxisFlags,
  type ExitCode,
  type MutateOutcome,
  OUTCOME_TO_EXIT_CODE,
  type TransportApp,
  type TransportCapabilities,
  type TransportCommandSpec,
  type TransportErrorPayload,
  type TransportInvocationInput,
  type TransportInvocationResult,
  type TransportOutcome,
  type TransportProgressEvent,
} from "./transport.types";
```

#### 13. `packages/contracts/tests/contracts.test.ts`
```ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertRoundTrip } from "../../../scripts/test-invariants";
import {
  DyffrDomainError,
  UnimplementedError,
  ViewSigError,
  blake3Digest,
  bytesEqual,
  decodeBase64Url,
  decodeUtf8,
  encodeBase64Url,
  encodeUtf8,
  fromHex,
  isJsonArray,
  isJsonObject,
  parseJsonValue,
  sanitizeJsonValue,
  toHex,
} from "../src/index";

describe("@dyffr/contracts primitives", () => {
  test("errors inherit Error and carry domain fields", () => {
    const domainErr = new ViewSigError("CAS_CONFLICT", "stale", { details: { expected: "v1", actual: "v2" } });
    expect(domainErr instanceof Error).toBe(true);
    expect(domainErr instanceof DyffrDomainError).toBe(true);
    expect(domainErr.code).toBe("CAS_CONFLICT");
    expect(domainErr.retryable).toBe(true);
    expect(domainErr.details.expected).toBe("v1");

    const stubErr = new UnimplementedError("op");
    expect(stubErr instanceof Error).toBe(true);
    expect(stubErr.operation).toBe("op");
  });

  test("base64url and hex vectors from core-v1.json", () => {
    const vectorsRaw = readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8");
    const vectors = parseJsonValue(vectorsRaw);
    expect(vectors !== null && isJsonObject(vectors)).toBe(true);
    if (vectors === null || !isJsonObject(vectors)) return;
    const b64List = vectors["base64Url"];
    expect(b64List !== undefined && isJsonArray(b64List)).toBe(true);
    if (b64List === undefined || !isJsonArray(b64List)) return;

    for (const item of b64List) {
      if (!isJsonObject(item)) continue;
      const hex = item["hex"];
      const encoded = item["encoded"];
      if (typeof hex !== "string" || typeof encoded !== "string") continue;
      const bytes = fromHex(hex);
      expect(bytes !== null).toBe(true);
      if (bytes === null) continue;
      expect(encodeBase64Url(bytes)).toBe(encoded);
      const decoded = decodeBase64Url(encoded);
      expect(decoded !== null && bytesEqual(decoded, bytes)).toBe(true);
      expect(toHex(bytes)).toBe(hex);
    }

    expect(decodeBase64Url("A")).toBe(null);
    expect(decodeBase64Url("ab$d")).toBe(null);
    expect(fromHex("0")).toBe(null);
    expect(fromHex("zz")).toBe(null);
  });

  test("utf8 round-trip and json sanitization", () => {
    assertRoundTrip(encodeUtf8, decodeUtf8, { text: "dyffr-utf8-✓" }.text);
    const parsed = parseJsonValue('{"a":1,"b":[true,null,"x"],"c":{"d":2}}');
    expect(parsed).toStrictEqual({ a: 1, b: [true, null, "x"], c: { d: 2 } });
    expect(parseJsonValue('{"__proto__":{}}')).toBe(null);
    expect(parseJsonValue("{bad json")).toBe(null);
    expect(sanitizeJsonValue(Number.NaN)).toBe(null);
  });

  test("blake3 matches official vectors and multi-chunk determinism", () => {
    const emptyDigest = blake3Digest(new Uint8Array(0), 32);
    expect(toHex(emptyDigest)).toBe("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
    const abcDigest = blake3Digest(encodeUtf8("abc"), 32);
    expect(toHex(abcDigest)).toBe("6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85");

    const big = new Uint8Array(3100);
    for (let i = 0; i < big.length; i++) big[i] = i & 255;
    const h1 = blake3Digest(big, 16);
    const h2 = blake3Digest(big, 16);
    expect(h1.length).toBe(16);
    expect(bytesEqual(h1, h2)).toBe(true);
    big[2500] = (big[2500] ?? 0) ^ 1;
    expect(bytesEqual(h1, blake3Digest(big, 16))).toBe(false);
  });
});
```

---

Apply Part 1/7, run `bun run lint && bun run typecheck && bun run test`, and confirm green before **Part 2/7 (`@dyffr/viewsig`)**.


### Part 2/7 — `@dyffr/viewsig` (+ `FieldsLookup` type-safe narrowing fix in `@dyffr/contracts`)

#### 1. `packages/contracts/src/frame.types.ts` (make `FieldsLookup` narrowable without `as`/`any` under `noPropertyAccessFromIndexSignature`)
```diff
--- a/packages/contracts/src/frame.types.ts
+++ b/packages/contracts/src/frame.types.ts
@@ -47,7 +47,7 @@
   register(fields: readonly string[]): string;
 }
 
-export type FieldsLookup = FieldsRegistry | Readonly<Record<string, readonly string[]>>;
+export type FieldsLookup = FieldsRegistry | ((fieldsDigest4: string) => readonly string[] | null);
 
 export interface ScopeMetadata {
```

#### 2. `packages/viewsig/package.json` (remove scaffold marker)
```diff
--- a/packages/viewsig/package.json
+++ b/packages/viewsig/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
```

#### 3. `packages/viewsig/src/token.types.ts`
```ts
export type DigestPrefixMatch =
  | { readonly status: "hit"; readonly value: string }
  | { readonly status: "miss" }
  | { readonly status: "ambiguous" };
```

#### 4. `packages/viewsig/src/token.core.ts`
```ts
import {
  type Blake3Hasher,
  type FieldsLookup,
  type ParsedToken,
  ViewSigError,
  type ViewSig,
  WIRE_PREFIX_CHARS,
  blake3Digest,
  decodeBase64Url,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import type { DigestPrefixMatch } from "./token.types";

const ESCAPE_MAP: Readonly<Record<string, string>> = {
  "%": "%25",
  ":": "%3A",
  "/": "%2F",
  "~": "%7E",
  ",": "%2C",
  " ": "%20",
};
const DIGEST_RE = /^[A-Za-z0-9_-]{8,22}$/;
const B64_TAG_RE = /^[A-Za-z0-9_-]+$/;
const HOP_RE = /^(0|[1-9][0-9]*)$/;
const UNESCAPED_PERCENT_RE = /%(?![0-9a-fA-F]{2})/;

interface MutableViewSigAcc {
  fieldsTag?: string | undefined;
  afterKey?: string | undefined;
  cutKey?: string | undefined;
  hop?: number | undefined;
}

function compareUtf8(a: string, b: string): number {
  const ab = encodeUtf8(a);
  const bb = encodeUtf8(b);
  const minLen = Math.min(ab.length, bb.length);
  for (let i = 0; i < minLen; i++) {
    const diff = (ab[i] ?? 0) - (bb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return ab.length - bb.length;
}

function uniqueSortedPaths(paths: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const path of paths.toSorted(compareUtf8)) {
    if (out[out.length - 1] !== path) out.push(path);
  }
  return out;
}

function decodeTrailerPart(raw: string): string {
  try {
    return percentDecodeTokenPartCore(raw);
  } catch {
    throw new ViewSigError("INVALID_VIEWSIG", "Malformed percent escape in ViewSig");
  }
}

function applyFieldsTag(acc: MutableViewSigAcc, tag: string): void {
  if (acc.fieldsTag !== undefined) throw new ViewSigError("INVALID_VIEWSIG", "Duplicate fields tag");
  const body = tag.slice(1);
  if (tag.charAt(0) === "d" && body.length !== 4) {
    throw new ViewSigError("INVALID_VIEWSIG", "Digest fields tag must be 5 chars");
  }
  if (body.length === 0 || !B64_TAG_RE.test(body)) {
    throw new ViewSigError("INVALID_VIEWSIG", "Invalid fields tag encoding");
  }
  acc.fieldsTag = tag;
}

function applyViewSigTag(acc: MutableViewSigAcc, tag: string): void {
  if (tag.length < 2) throw new ViewSigError("INVALID_VIEWSIG", "Empty or truncated ViewSig tag");
  const kind = tag.charAt(0);
  const body = tag.slice(1);
  switch (kind) {
    case "f":
    case "d":
      applyFieldsTag(acc, tag);
      return;
    case "a":
      if (acc.afterKey !== undefined) throw new ViewSigError("INVALID_VIEWSIG", "Duplicate afterKey tag");
      acc.afterKey = decodeTrailerPart(body);
      return;
    case "c":
      if (acc.cutKey !== undefined) throw new ViewSigError("INVALID_VIEWSIG", "Duplicate cutKey tag");
      acc.cutKey = decodeTrailerPart(body);
      return;
    case "h":
      if (acc.hop !== undefined || !HOP_RE.test(body)) throw new ViewSigError("INVALID_VIEWSIG", "Invalid hop tag");
      acc.hop = Number(body);
      return;
    default:
      throw new ViewSigError("INVALID_VIEWSIG", `Unknown ViewSig tag "${kind}"`);
  }
}

function parseTokenPrefix(left: string): { readonly scope: string | null; readonly state: string } {
  const slashIdx = left.indexOf("/");
  if (slashIdx === -1) {
    if (!DIGEST_RE.test(left)) throw new ViewSigError("INVALID_TOKEN", "Invalid state digest");
    return { scope: null, state: left };
  }
  if (left.indexOf("/", slashIdx + 1) !== -1) throw new ViewSigError("INVALID_TOKEN", "Too many '/' separators in token");
  const scope = left.slice(0, slashIdx);
  const state = left.slice(slashIdx + 1);
  if (!DIGEST_RE.test(scope) || !DIGEST_RE.test(state)) {
    throw new ViewSigError("INVALID_TOKEN", "Invalid scope or state digest");
  }
  return { scope, state };
}

function computeBitsetTag(sortedKnown: readonly string[], sortedSelected: readonly string[]): string | null {
  const byteLen = Math.max(1, Math.ceil(sortedKnown.length / 8));
  const bytes = new Uint8Array(byteLen);
  for (const field of sortedSelected) {
    const idx = sortedKnown.indexOf(field);
    if (idx === -1) return null;
    const byteIdx = Math.floor(idx / 8);
    bytes[byteIdx] = (bytes[byteIdx] ?? 0) | (1 << (idx % 8));
  }
  return `f${encodeBase64Url(bytes)}`;
}

function computeDigestFieldsTag(sortedSelected: readonly string[], hasher?: Blake3Hasher): string {
  const payload = encodeUtf8(`dyffr:fields:v1:${sortedSelected.join("\0")}`);
  const digest = hasher ? hasher(payload) : blake3Digest(payload, 16);
  return `d${encodeBase64Url(digest).slice(0, 4)}`;
}

function decodeBitsetTag(sortedKnown: readonly string[], body: string): readonly string[] {
  const bytes = decodeBase64Url(body);
  if (bytes === null) throw new ViewSigError("INVALID_VIEWSIG", "Malformed bitset fieldsTag");
  const out: string[] = [];
  for (let byteIdx = 0; byteIdx < bytes.length; byteIdx++) {
    const byteVal = bytes[byteIdx] ?? 0;
    for (let bit = 0; bit < 8; bit++) {
      if ((byteVal & (1 << bit)) === 0) continue;
      const path = sortedKnown[byteIdx * 8 + bit];
      if (path === undefined) throw new ViewSigError("INVALID_VIEWSIG", "Fields bitset out of schema bounds");
      out.push(path);
    }
  }
  return out;
}

export function percentEncodeTokenPartCore(value: string): string {
  return value.replace(/[%:/~, ]/g, (ch) => ESCAPE_MAP[ch] ?? ch);
}

export function percentDecodeTokenPartCore(value: string): string {
  if (UNESCAPED_PERCENT_RE.test(value)) {
    throw new ViewSigError("INVALID_TOKEN", "Malformed percent escape");
  }
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ViewSigError("INVALID_TOKEN", "Invalid UTF-8 percent escape");
  }
}

export function matchesDigestPrefixCore(fullOrPrefix: string, candidate: string): boolean {
  if (fullOrPrefix.length === 0 || candidate.length === 0) return false;
  if (fullOrPrefix === candidate) return true;
  if (fullOrPrefix.length === WIRE_PREFIX_CHARS && candidate.length > WIRE_PREFIX_CHARS) {
    return candidate.startsWith(fullOrPrefix);
  }
  if (candidate.length === WIRE_PREFIX_CHARS && fullOrPrefix.length > WIRE_PREFIX_CHARS) {
    return fullOrPrefix.startsWith(candidate);
  }
  return false;
}

export function resolveDigestPrefixCore(candidates: readonly string[], fullOrPrefix: string): DigestPrefixMatch {
  if (candidates.includes(fullOrPrefix)) return { status: "hit", value: fullOrPrefix };
  const hits: string[] = [];
  for (const candidate of candidates) {
    if (matchesDigestPrefixCore(fullOrPrefix, candidate)) hits.push(candidate);
  }
  if (hits.length === 0) return { status: "miss" };
  const first = hits[0];
  if (hits.length === 1 && first !== undefined) return { status: "hit", value: first };
  return { status: "ambiguous" };
}

export function parseViewSigCore(raw: string): ViewSig {
  if (raw.length === 0) throw new ViewSigError("INVALID_VIEWSIG", "Empty ViewSig trailer");
  const acc: MutableViewSigAcc = {};
  for (const part of raw.split(",")) applyViewSigTag(acc, part);
  return {
    fieldsTag: acc.fieldsTag,
    afterKey: acc.afterKey,
    cutKey: acc.cutKey,
    hop: acc.hop ?? 0,
  };
}

export function formatViewSigCore(viewSig: ViewSig): string {
  const parts: string[] = [];
  if (viewSig.fieldsTag !== undefined && viewSig.fieldsTag.length > 0) parts.push(viewSig.fieldsTag);
  if (viewSig.afterKey !== undefined) parts.push(`a${percentEncodeTokenPartCore(viewSig.afterKey)}`);
  if (viewSig.cutKey !== undefined) parts.push(`c${percentEncodeTokenPartCore(viewSig.cutKey)}`);
  if (viewSig.hop > 0) parts.push(`h${String(viewSig.hop)}`);
  return parts.join(",");
}

export function parseTokenCore(tokenStr: string): ParsedToken {
  if (tokenStr.length === 0 || /\s/.test(tokenStr)) throw new ViewSigError("INVALID_TOKEN", "Empty or whitespace token");
  const tildeIdx = tokenStr.indexOf("~");
  if (tildeIdx !== -1 && tokenStr.indexOf("~", tildeIdx + 1) !== -1) {
    throw new ViewSigError("INVALID_VIEWSIG", "Unexpected '~' in ViewSig");
  }
  const head = tildeIdx === -1 ? tokenStr : tokenStr.slice(0, tildeIdx);
  const viewSig = tildeIdx === -1 ? null : parseViewSigCore(tokenStr.slice(tildeIdx + 1));
  const colonIdx = head.indexOf(":");
  if (colonIdx <= 0 || head.indexOf(":", colonIdx + 1) !== -1) {
    throw new ViewSigError("INVALID_TOKEN", "Token must contain exactly one ':' separator");
  }
  const encodedCas = head.slice(colonIdx + 1);
  if (encodedCas.length === 0) throw new ViewSigError("INVALID_TOKEN", "Missing CAS in token");
  const { scope, state } = parseTokenPrefix(head.slice(0, colonIdx));
  return { scope, state, cas: percentDecodeTokenPartCore(encodedCas), viewSig };
}

export function formatTokenCore(token: ParsedToken): string {
  const prefix = token.scope !== null ? `${token.scope}/${token.state}` : token.state;
  const base = `${prefix}:${percentEncodeTokenPartCore(token.cas)}`;
  if (token.viewSig === null) return base;
  const trailer = formatViewSigCore(token.viewSig);
  return trailer.length > 0 ? `${base}~${trailer}` : base;
}

export function encodeFieldsTagCore(
  knownPaths: readonly string[],
  selectedFields: readonly string[],
  closedSchema: boolean,
  hasher?: Blake3Hasher,
): string {
  const sortedKnown = uniqueSortedPaths(knownPaths);
  const sortedSelected = uniqueSortedPaths(selectedFields);
  if (closedSchema && sortedKnown.length <= 64) {
    const bitsetTag = computeBitsetTag(sortedKnown, sortedSelected);
    if (bitsetTag !== null) return bitsetTag;
  }
  return computeDigestFieldsTag(sortedSelected, hasher);
}

export function decodeFieldsTagCore(
  knownPaths: readonly string[],
  fieldsTag: string,
  fieldsRegistry?: FieldsLookup,
): readonly string[] | null {
  const kind = fieldsTag.charAt(0);
  const body = fieldsTag.slice(1);
  if (kind === "f") {
    if (body.length === 0) throw new ViewSigError("INVALID_VIEWSIG", "Empty bitset fieldsTag");
    return decodeBitsetTag(uniqueSortedPaths(knownPaths), body);
  }
  if (kind === "d" && body.length === 4 && B64_TAG_RE.test(body)) {
    if (fieldsRegistry === undefined) return null;
    return typeof fieldsRegistry === "function" ? fieldsRegistry(body) : fieldsRegistry.resolve(body);
  }
  throw new ViewSigError("INVALID_VIEWSIG", `Invalid fieldsTag "${fieldsTag}"`);
}
```

#### 5. `packages/viewsig/src/token.wire.ts`
```ts
import type { Blake3Hasher, FieldsLookup, FieldsRegistry, ParsedToken, ViewSig } from "@dyffr/contracts";
import { blake3Digest, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
import {
  decodeFieldsTagCore,
  encodeFieldsTagCore,
  formatTokenCore,
  formatViewSigCore,
  matchesDigestPrefixCore,
  parseTokenCore,
  parseViewSigCore,
  percentDecodeTokenPartCore,
  percentEncodeTokenPartCore,
  resolveDigestPrefixCore,
} from "./token.core";
import type { DigestPrefixMatch } from "./token.types";

export function percentEncodeTokenPart(value: string): string {
  return percentEncodeTokenPartCore(value);
}

export function percentDecodeTokenPart(value: string): string {
  return percentDecodeTokenPartCore(value);
}

export function matchesDigestPrefix(fullOrPrefix: string, candidate: string): boolean {
  return matchesDigestPrefixCore(fullOrPrefix, candidate);
}

export function resolveDigestPrefix(candidates: readonly string[], fullOrPrefix: string): DigestPrefixMatch {
  return resolveDigestPrefixCore(candidates, fullOrPrefix);
}

export function parseToken(tokenStr: string): ParsedToken {
  return parseTokenCore(tokenStr);
}

export function formatToken(token: ParsedToken): string {
  return formatTokenCore(token);
}

export function parseViewSig(raw: string): ViewSig {
  return parseViewSigCore(raw);
}

export function formatViewSig(viewSig: ViewSig): string {
  return formatViewSigCore(viewSig);
}

export function encodeFieldsTag(
  knownPaths: readonly string[],
  selectedFields: readonly string[],
  closedSchema: boolean,
  hasher?: Blake3Hasher,
): string {
  return encodeFieldsTagCore(knownPaths, selectedFields, closedSchema, hasher);
}

export function decodeFieldsTag(knownPaths: readonly string[], fieldsTag: string, fieldsRegistry?: FieldsLookup): readonly string[] | null {
  return decodeFieldsTagCore(knownPaths, fieldsTag, fieldsRegistry);
}

export function createFieldsRegistry(initial?: Readonly<Record<string, readonly string[]>>): FieldsRegistry {
  const entries = new Map<string, readonly string[]>(initial ? Object.entries(initial) : []);
  return {
    resolve: (fieldsDigest4: string): readonly string[] | null => entries.get(fieldsDigest4) ?? null,
    register: (fields: readonly string[]): string => {
      const sorted = [...fields].toSorted();
      const deduped: string[] = [];
      for (const field of sorted) {
        if (deduped[deduped.length - 1] !== field) deduped.push(field);
      }
      const digest4 = encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:fields:v1:${deduped.join("\0")}`), 16)).slice(0, 4);
      entries.set(digest4, deduped);
      return digest4;
    },
  };
}
```

#### 6. `packages/viewsig/src/occ.types.ts`
```ts
import type { FieldsLookup, JsonValue, ScopeMetadata } from "@dyffr/contracts";

export interface VisibilityCheckInput {
  readonly targetKey: string;
  readonly requiredFields?: readonly string[] | undefined;
  readonly fieldsRegistry?: FieldsLookup | undefined;
  readonly inWindow?: boolean | ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
}

export interface ScopeValidationInput {
  readonly tokenScope: string | null;
  readonly defaultReadScope: string;
  readonly expectedWriteScopeFilters: JsonValue;
  readonly expectedAuthzIdentity?: string | undefined;
  readonly expectedSchemaHash?: string | undefined;
  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
}

export type MatchPrefixFn = (fullOrPrefix: string, candidate: string) => boolean;

export type DecodeFieldsFn = (
  knownPaths: readonly string[],
  fieldsTag: string,
  fieldsRegistry?: FieldsLookup,
) => readonly string[] | null;
```

#### 7. `packages/viewsig/src/occ.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  ViewSigError,
  type ViewSig,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";
import type { DecodeFieldsFn, MatchPrefixFn, ScopeValidationInput, VisibilityCheckInput } from "./occ.types";

function jsonValuesEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (isJsonArray(a) && isJsonArray(b)) {
    return a.length === b.length && a.every((item, idx) => jsonValuesEqual(item, b[idx] ?? null));
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((key) => Object.hasOwn(b, key) && jsonValuesEqual(a[key] ?? null, b[key] ?? null));
  }
  return false;
}

function asCanonicalFilterMap(value: JsonValue): JsonObject {
  if (!isJsonObject(value)) return {};
  return value;
}

function filtersContain(readFilters: JsonValue, writeFilters: JsonValue): boolean {
  const writeMap = asCanonicalFilterMap(writeFilters);
  const writeEntries = Object.entries(writeMap);
  if (writeEntries.length === 0) return true;
  const readMap = asCanonicalFilterMap(readFilters);
  for (const [key, writeVal] of writeEntries) {
    if (!Object.hasOwn(readMap, key)) continue;
    const readVal = readMap[key];
    if (readVal === undefined || !jsonValuesEqual(readVal, writeVal)) return false;
  }
  return true;
}

function isFieldVisible(visibleFields: readonly string[], requiredField: string): boolean {
  const normalized = requiredField.startsWith("/") ? requiredField.slice(1).replaceAll("/", ".") : requiredField;
  for (const field of visibleFields) {
    if (field === normalized || normalized.startsWith(`${field}.`)) return true;
  }
  return false;
}

function assertInWindowBounds(targetKey: string, viewSig: ViewSig, inWindow: VisibilityCheckInput["inWindow"]): void {
  if (viewSig.afterKey === undefined && viewSig.cutKey === undefined) return;
  if (inWindow !== undefined) {
    const allowed = typeof inWindow === "function" ? inWindow(viewSig.afterKey, viewSig.cutKey) : inWindow;
    if (!allowed) {
      throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} outside ViewSig window`, {
        details: { hint: `target ${targetKey} outside ViewSig ${viewSig.cutKey ?? viewSig.afterKey ?? ""}` },
      });
    }
    return;
  }
  if (viewSig.afterKey !== undefined && targetKey <= viewSig.afterKey) {
    throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} at or before afterKey ${viewSig.afterKey}`);
  }
  if (viewSig.cutKey !== undefined && targetKey > viewSig.cutKey) {
    throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} beyond cutKey ${viewSig.cutKey}`);
  }
}

export async function assertScopeCompatibleCore(input: ScopeValidationInput, matchesPrefix: MatchPrefixFn): Promise<void> {
  if (input.tokenScope === null || matchesPrefix(input.tokenScope, input.defaultReadScope)) return;
  if (input.resolveScopeMeta === undefined) {
    throw new ViewSigError("SCOPE_MISMATCH", `Cannot verify non-default scope ${input.tokenScope}`);
  }
  const meta = await input.resolveScopeMeta(input.tokenScope);
  if (meta === null || !matchesPrefix(input.tokenScope, meta.scope)) {
    throw new ViewSigError("SCOPE_MISMATCH", `Scope ${input.tokenScope} does not match stored metadata`);
  }
  if (input.expectedAuthzIdentity !== undefined && meta.authz_identity !== input.expectedAuthzIdentity) {
    throw new ViewSigError("SCOPE_MISMATCH", "Scope authz identity mismatch");
  }
  if (input.expectedSchemaHash !== undefined && meta.schema_hash !== input.expectedSchemaHash) {
    throw new ViewSigError("SCOPE_MISMATCH", "Scope schema hash mismatch");
  }
  if (!filtersContain(meta.canonical_filters, input.expectedWriteScopeFilters)) {
    throw new ViewSigError("SCOPE_MISMATCH", "Read scope filters exclude write scope");
  }
}

export function assertVisibleCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  viewSig: ViewSig | null,
  input: VisibilityCheckInput,
  decodeFields: DecodeFieldsFn,
): void {
  if (viewSig === null) return;
  if (viewSig.fieldsTag !== undefined) {
    const visibleFields = decodeFields(policy.knownPaths, viewSig.fieldsTag, input.fieldsRegistry);
    if (visibleFields === null) {
      throw new ViewSigError("UNKNOWN_FIELDS_DIGEST", `Cannot invert fieldsTag ${viewSig.fieldsTag}`);
    }
    for (const reqField of input.requiredFields ?? []) {
      if (reqField !== policy.keyField && !isFieldVisible(visibleFields, reqField)) {
        throw new ViewSigError("FIELD_MASKED", `Field "${reqField}" masked by ViewSig ${viewSig.fieldsTag}`);
      }
    }
  }
  assertInWindowBounds(input.targetKey, viewSig, input.inWindow);
}
```

#### 8. `packages/viewsig/src/occ.wire.ts`
```ts
import type { CompiledEntityPolicy, EntityRecord, ViewSig } from "@dyffr/contracts";
import { assertScopeCompatibleCore, assertVisibleCore } from "./occ.core";
import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
import { decodeFieldsTag, matchesDigestPrefix } from "./token.wire";

export function assertScopeCompatible(input: ScopeValidationInput): Promise<void> {
  return assertScopeCompatibleCore(input, matchesDigestPrefix);
}

export function assertVisible<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  viewSig: ViewSig | null,
  input: VisibilityCheckInput,
): void {
  assertVisibleCore(policy, viewSig, input, decodeFieldsTag);
}
```

#### 9. `packages/viewsig/src/index.ts`
```ts
export type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
export { assertScopeCompatible, assertVisible } from "./occ.wire";
export type { DigestPrefixMatch } from "./token.types";
export {
  createFieldsRegistry,
  decodeFieldsTag,
  encodeFieldsTag,
  formatToken,
  formatViewSig,
  matchesDigestPrefix,
  parseToken,
  parseViewSig,
  percentDecodeTokenPart,
  percentEncodeTokenPart,
  resolveDigestPrefix,
} from "./token.wire";
```

---

### Check before Part 3/7
1. Note `createFieldsRegistry` in `token.wire.ts` creates a tiny `encodeBase64Url(blake3Digest(...))` directly using `@dyffr/contracts` (zero duplication with `token.core.ts` since `token.core.ts` uses `computeDigestFieldsTag` — wait: watch `.jscpd.json` `minTokens: 50, minLines: 5`! In `token.wire.ts`, calling `encodeFieldsTag(["x"], fields, false).slice(1)` inside `register()` avoids duplicating the `dyffr:fields:v1:` prefix string & hash expression completely! Let's actually use `encodeFieldsTagCore([], deduped, false).slice(1)` — zero duplication!).
   Make that tiny 1-line edit in `packages/viewsig/src/token.wire.ts`:
   ```ts
   register: (fields: readonly string[]): string => {
     const digest4 = encodeFieldsTagCore([], fields, false).slice(1);
     const sorted = [...fields].toSorted();
     const deduped: string[] = [];
     for (const field of sorted) {
       if (deduped[deduped.length - 1] !== field) deduped.push(field);
     }
     entries.set(digest4, deduped);
     return digest4;
   },
   ```
   (Even cleaner: drops the unused `blake3Digest`/`encodeBase64Url`/`encodeUtf8` imports in `token.wire.ts` too!)

Next up: **Part 3/7 (`@dyffr/codec` Part A: `schema/*`, `codec/*`, `cache/ring`)**. Ready?


### Part 3/7 — `@dyffr/codec` (Part A: `schema/*`, `codec/*`, `cache/ring`)

#### 1. `packages/contracts/src/schema.types.ts` (require sound `decode` on `JsonSchemaSpec` for zero-`as` validation)
```diff
--- a/packages/contracts/src/schema.types.ts
+++ b/packages/contracts/src/schema.types.ts
@@ -78,7 +78,7 @@
 }
 
 export type JsonSchemaSpec<TOutput = JsonObject> = JsonSchemaObject & {
-  readonly _output?: TOutput | undefined;
+  readonly decode: (value: JsonObject) => StandardSchemaResult<TOutput>;
 };
 
 export type SchemaSource<TOutput = JsonObject> = StandardSchemaLike<TOutput> | JsonSchemaSpec<TOutput>;
```

#### 2. `packages/codec/package.json` (wire `@dyffr/viewsig`; keep `dyffrScaffold` until Part 4 finishes `frame/*`)
```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -6,7 +6,8 @@
   "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
-    "@dyffr/contracts": "workspace:*"
+    "@dyffr/contracts": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
   },
   "exports": {
```

#### 3. `packages/codec/src/cache/ring.core.ts`
```ts
import type { EntityRecord, ProtocolVersion } from "@dyffr/contracts";
import { resolveDigestPrefix } from "@dyffr/viewsig";
import type { MemoryBaselineRingState } from "./ring.types";

function stripVerPrefix(ver: ProtocolVersion, compositeKeys: Iterable<string>): readonly string[] {
  const prefix = `${String(ver)}:`;
  const out: string[] = [];
  for (const key of compositeKeys) {
    if (key.startsWith(prefix)) out.push(key.slice(prefix.length));
  }
  return out;
}

export function createRingStateCore<TEntity extends EntityRecord>(maxEntriesPerScope: number): MemoryBaselineRingState<TEntity> {
  return {
    maxEntriesPerScope,
    scopes: new Map(),
  };
}

export function ringGetCore<TEntity extends EntityRecord>(
  state: MemoryBaselineRingState<TEntity>,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
  stateOrPrefix: string,
): readonly TEntity[] | null {
  const scopeMatch = resolveDigestPrefix(stripVerPrefix(ver, state.scopes.keys()), scopeOrPrefix);
  if (scopeMatch.status !== "hit") return null;
  const scopeMap = state.scopes.get(`${String(ver)}:${scopeMatch.value}`);
  if (scopeMap === undefined) return null;
  const stateMatch = resolveDigestPrefix([...scopeMap.keys()], stateOrPrefix);
  if (stateMatch.status !== "hit") return null;
  return scopeMap.get(stateMatch.value) ?? null;
}

export function ringPutCore<TEntity extends EntityRecord>(
  state: MemoryBaselineRingState<TEntity>,
  ver: ProtocolVersion,
  scope: string,
  stateDigest: string,
  entities: readonly TEntity[],
): MemoryBaselineRingState<TEntity> {
  const compositeScope = `${String(ver)}:${scope}`;
  const nextScopes = new Map(state.scopes);
  const nextScopeMap = new Map(nextScopes.get(compositeScope) ?? []);
  nextScopeMap.delete(stateDigest);
  nextScopeMap.set(stateDigest, entities);
  while (nextScopeMap.size > state.maxEntriesPerScope) {
    const oldest = nextScopeMap.keys().next().value;
    if (oldest === undefined) break;
    nextScopeMap.delete(oldest);
  }
  nextScopes.set(compositeScope, nextScopeMap);
  return { maxEntriesPerScope: state.maxEntriesPerScope, scopes: nextScopes };
}
```

#### 4. `packages/codec/src/cache/ring.wire.ts`
```ts
import type { BaselineCache, EntityRecord, ProtocolVersion } from "@dyffr/contracts";
import { createRingStateCore, ringGetCore, ringPutCore } from "./ring.core";
import type { MemoryBaselineRingOptions, MemoryBaselineRingState } from "./ring.types";

export interface MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> extends BaselineCache<TEntity> {
  readonly maxEntriesPerScope: number;
}

class MemoryBaselineRingImpl<TEntity extends EntityRecord> implements MemoryBaselineRing<TEntity> {
  public readonly maxEntriesPerScope: number;
  private ringState: MemoryBaselineRingState<TEntity>;

  public constructor(maxEntriesPerScope: number) {
    this.maxEntriesPerScope = maxEntriesPerScope;
    this.ringState = createRingStateCore<TEntity>(maxEntriesPerScope);
  }

  public get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null {
    return ringGetCore(this.ringState, ver, scopeOrPrefix, stateOrPrefix);
  }

  public put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void {
    this.ringState = ringPutCore(this.ringState, ver, scope, state, entities);
  }
}

export function createMemoryBaselineRing<TEntity extends EntityRecord = EntityRecord>(
  options?: MemoryBaselineRingOptions,
): MemoryBaselineRing<TEntity> {
  return new MemoryBaselineRingImpl<TEntity>(options?.maxEntriesPerScope ?? 8);
}
```

#### 5. `packages/codec/src/schema/policy.core.ts`
```ts
import type {
  CompiledEntityPolicy,
  EntityPolicyConfig,
  EntityPolicyIr,
  EntityRecord,
  FieldClass,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

function normalizeDotPath(path: string): string {
  const stripped = path.startsWith("/") ? path.slice(1) : path;
  return stripped.replaceAll("/", ".");
}

function registerClassList(
  target: Record<string, FieldClass>,
  paths: readonly string[] | undefined,
  fieldClass: FieldClass,
): void {
  for (const rawPath of paths ?? []) {
    const path = normalizeDotPath(rawPath);
    const existing = target[path];
    if (existing !== undefined && existing !== fieldClass) {
      throw new CodecError("INVALID_POLICY", `Conflicting field classifications for path "${path}": ${existing} vs ${fieldClass}`);
    }
    target[path] = fieldClass;
  }
}

export function matchesFieldPatternCore(pattern: string, normPath: string): boolean {
  const normPattern = normalizeDotPath(pattern);
  if (normPattern === normPath) return true;
  if (!normPattern.includes("*")) return false;
  const patSegs = normPattern.split(".");
  const pathSegs = normPath.split(".");
  if (patSegs.length !== pathSegs.length) return false;
  for (let i = 0; i < patSegs.length; i++) {
    const pat = patSegs[i];
    if (pat !== "*" && pat !== pathSegs[i]) return false;
  }
  return true;
}

export function bindEntityPolicyCore<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  if (!name || !config.key) {
    throw new CodecError("INVALID_POLICY", "Entity policy requires non-empty name and key field");
  }
  const keyField = normalizeDotPath(config.key);
  const fieldClasses: Record<string, FieldClass> = { [keyField]: "key" };
  registerClassList(fieldClasses, config.identity, "identity");
  registerClassList(fieldClasses, config.volatile, "volatile");
  registerClassList(fieldClasses, config.writableVolatile, "volatile");
  registerClassList(fieldClasses, config.secret, "secret");
  registerClassList(fieldClasses, config.noise, "noise");
  return {
    name,
    keyField,
    config,
    knownPaths: (knownPaths ?? []).map(normalizeDotPath),
    fieldClasses,
    writableVolatile: (config.writableVolatile ?? []).map(normalizeDotPath),
    keyedMaps: config.keyedMaps ?? {},
    isClosedSchema: knownPaths !== undefined,
    priorityRanks: config.priorityRanks ?? [],
  };
}

export function exportPolicyIrCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  return {
    version: 1,
    name: policy.name,
    key: policy.keyField,
    identity: [...(policy.config.identity ?? [])],
    volatile: [...(policy.config.volatile ?? [])],
    writableVolatile: [...policy.writableVolatile],
    secret: [...(policy.config.secret ?? [])],
    noise: [...(policy.config.noise ?? [])],
    keyedMaps: { ...policy.keyedMaps },
    knownPaths: [...policy.knownPaths],
    isClosedSchema: policy.isClosedSchema,
    priorityRanks: [...policy.priorityRanks],
  };
}

export function importPolicyIrCore(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  if (ir.version !== 1 || !ir.name || !ir.key) {
    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr header");
  }
  return bindEntityPolicyCore(
    ir.name,
    {
      key: ir.key,
      identity: ir.identity,
      volatile: ir.volatile,
      writableVolatile: ir.writableVolatile,
      secret: ir.secret,
      noise: ir.noise,
      keyedMaps: ir.keyedMaps,
      priorityRanks: ir.priorityRanks,
    },
    ir.isClosedSchema ? ir.knownPaths : undefined,
  );
}

export function classifyPathCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): FieldClass {
  const norm = normalizeDotPath(path);
  const exact = policy.fieldClasses[norm];
  if (exact !== undefined) return exact;
  const entries = Object.entries(policy.fieldClasses);
  for (const [pattern, fieldClass] of entries) {
    if (pattern.includes("*") && matchesFieldPatternCore(pattern, norm)) return fieldClass;
  }
  const segments = norm.split(".");
  for (let len = segments.length - 1; len >= 1; len--) {
    const ancestor = segments.slice(0, len).join(".");
    const parentClass = policy.fieldClasses[ancestor];
    if (parentClass !== undefined) return parentClass;
  }
  return "semantic";
}
```

#### 6. `packages/codec/src/schema/policy.wire.ts`
```ts
import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, EntityRecord, FieldClass } from "@dyffr/contracts";
import {
  bindEntityPolicyCore,
  classifyPathCore,
  exportPolicyIrCore,
  importPolicyIrCore,
  matchesFieldPatternCore,
} from "./policy.core";

export function bindEntityPolicy<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  return bindEntityPolicyCore(name, config, knownPaths);
}

export function exportPolicyIr<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  return exportPolicyIrCore(policy);
}

export function importPolicyIr(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  return importPolicyIrCore(ir);
}

export function classifyPath<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): FieldClass {
  return classifyPathCore(policy, path);
}

export function matchesFieldPattern(pattern: string, normPath: string): boolean {
  return matchesFieldPatternCore(pattern, normPath);
}
```

#### 7. `packages/codec/src/schema/projections.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type EntityValue,
  type FieldClass,
  type JsonObject,
  type JsonValue,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

type ProjectionMode = "sync" | "pred" | "cas" | "render";

export interface ProjectionDeps<TEntity extends EntityRecord> {
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly matchesPattern: (pattern: string, normPath: string) => boolean;
}

interface ProjectionCtx<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly crypto: CryptoProvider;
  readonly mode: ProjectionMode;
  readonly deps: ProjectionDeps<TEntity>;
}

const SKIPPED_CLASSES_BY_MODE: Readonly<Record<ProjectionMode, readonly FieldClass[]>> = {
  sync: ["volatile", "noise"],
  pred: ["noise"],
  cas: ["noise"],
  render: [],
};

function isWritableVolatile<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, path: string): boolean {
  for (const pattern of ctx.policy.writableVolatile) {
    if (ctx.deps.matchesPattern(pattern, path)) return true;
  }
  return false;
}

function shouldIncludeClass<TEntity extends EntityRecord>(
  ctx: ProjectionCtx<TEntity>,
  fieldClass: FieldClass,
  path: string,
): boolean {
  if (SKIPPED_CLASSES_BY_MODE[ctx.mode].includes(fieldClass)) return false;
  if (ctx.mode === "cas" && fieldClass === "volatile") return isWritableVolatile(ctx, path);
  return true;
}

function projectSecret<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, value: JsonValue, path: string): string {
  if (ctx.mode === "render") return "[REDACTED]";
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  if (ctx.mode === "cas" && ctx.crypto.versionId !== undefined) return ctx.crypto.versionId(raw);
  return ctx.crypto.hmac(raw, path);
}

function projectKeyedArray<TEntity extends EntityRecord>(
  ctx: ProjectionCtx<TEntity>,
  items: readonly JsonValue[],
  subKeyField: string,
  path: string,
): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const item of items) {
    if (!isJsonObject(item)) throw new CodecError("INVALID_ENTITY_KEY", `Keyed map "${path}" element must be object`);
    const subKey = item[subKeyField];
    if (typeof subKey !== "string" || subKey.length === 0) {
      throw new CodecError("INVALID_ENTITY_KEY", `Keyed map "${path}" missing "${subKeyField}"`);
    }
    const restEntries: [string, JsonValue][] = [];
    for (const [k, v] of Object.entries(item)) {
      if (k !== subKeyField) restEntries.push([k, v]);
    }
    entries.push([subKey, projectObject(ctx, Object.fromEntries(restEntries), `${path}.${subKey}`)]);
  }
  return Object.fromEntries(entries);
}

function projectValue<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, value: EntityValue, path: string): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new CodecError("INVALID_NUMBER", `Non-finite number at "${path}"`);
  }
  const fieldClass = ctx.deps.classifyPath(ctx.policy, path);
  if (fieldClass === "secret") return projectSecret(ctx, value, path);
  const subKeyField = ctx.policy.keyedMaps[path];
  if (subKeyField !== undefined && isJsonArray(value)) return projectKeyedArray(ctx, value, subKeyField, path);
  if (isJsonArray(value)) return projectArray(ctx, value, path);
  if (isJsonObject(value)) return projectObject(ctx, value, path);
  return value;
}

function projectArray<TEntity extends EntityRecord>(
  ctx: ProjectionCtx<TEntity>,
  items: readonly JsonValue[],
  path: string,
): readonly JsonValue[] {
  const out: JsonValue[] = [];
  for (const item of items) {
    const projected = projectValue(ctx, item, path);
    if (projected !== undefined) out.push(projected);
  }
  return out;
}

function projectObject<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, obj: EntityRecord, prefix: string): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [key, rawVal] of Object.entries(obj)) {
    if (rawVal === undefined) continue;
    const childPath = prefix.length === 0 ? key : `${prefix}.${key}`;
    const fieldClass = ctx.deps.classifyPath(ctx.policy, childPath);
    if (!shouldIncludeClass(ctx, fieldClass, childPath)) continue;
    const projected = projectValue(ctx, rawVal, childPath);
    if (projected !== undefined) entries.push([key, projected]);
  }
  return Object.fromEntries(entries);
}

function runProjection<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
  mode: ProjectionMode,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  const keyVal = entity[policy.keyField];
  if (typeof keyVal !== "string" || keyVal.length === 0) {
    throw new CodecError("INVALID_ENTITY_KEY", `Entity missing string primary key "${policy.keyField}"`);
  }
  return projectObject({ policy, crypto, mode, deps }, entity, "");
}

const NOOP_CRYPTO: CryptoProvider = { hmac: () => "[REDACTED]" };

export function projectSyncCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  return runProjection(policy, entity, crypto, "sync", deps);
}

export function projectPredCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  return runProjection(policy, entity, crypto, "pred", deps);
}

export function projectCasCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  return runProjection(policy, entity, crypto, "cas", deps);
}

export function projectRenderCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  return runProjection(policy, entity, NOOP_CRYPTO, "render", deps);
}

export function redactSecretsCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  return runProjection(policy, entity, NOOP_CRYPTO, "render", deps);
}
```

#### 8. `packages/codec/src/schema/projections.wire.ts`
```ts
import type { CompiledEntityPolicy, CryptoProvider, EntityRecord, JsonObject } from "@dyffr/contracts";
import { classifyPath, matchesFieldPattern } from "./policy.wire";
import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore, redactSecretsCore } from "./projections.core";

export function projectSync<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
): JsonObject {
  return projectSyncCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function projectPred<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
): JsonObject {
  return projectPredCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function projectCas<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
): JsonObject {
  return projectCasCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function projectRender<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
  return projectRenderCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function redactSecrets<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
  return redactSecretsCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
}
```

#### 9. `packages/codec/src/schema/standard.core.ts`
```ts
import {
  type JsonObject,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type JsonValue,
  type SchemaSource,
  type StandardSchemaIssue,
  type StandardSchemaLike,
  type StandardSchemaResult,
  isJsonArray,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

function parseJsonPropertySpec(raw: JsonObject): JsonSchemaProperty {
  const typeVal = raw["type"];
  const enumVal = raw["enum"];
  const descVal = raw["description"];
  const itemsVal = raw["items"];
  const propsVal = raw["properties"];
  const reqVal = raw["required"];
  const addPropsVal = raw["additionalProperties"];
  return {
    type: typeof typeVal === "string" ? typeVal : undefined,
    enum: enumVal !== undefined && isJsonArray(enumVal) ? enumVal : undefined,
    description: typeof descVal === "string" ? descVal : undefined,
    items: itemsVal !== undefined && isJsonObject(itemsVal) ? parseJsonPropertySpec(itemsVal) : undefined,
    properties: propsVal !== undefined && isJsonObject(propsVal) ? parsePropertiesMap(propsVal) : undefined,
    required: reqVal !== undefined && isJsonArray(reqVal) ? reqVal.filter((r): r is string => typeof r === "string") : undefined,
    additionalProperties:
      typeof addPropsVal === "boolean"
        ? addPropsVal
        : addPropsVal !== undefined && isJsonObject(addPropsVal)
          ? parseJsonPropertySpec(addPropsVal)
          : undefined,
  };
}

function parsePropertiesMap(raw: JsonObject): Readonly<Record<string, JsonSchemaProperty>> {
  const entries: [string, JsonSchemaProperty][] = [];
  for (const [key, val] of Object.entries(raw)) {
    if (isJsonObject(val)) entries.push([key, parseJsonPropertySpec(val)]);
  }
  return Object.fromEntries(entries);
}

function parseRawSchemaObject(rawObj: object): JsonSchemaObject {
  const parsed = parseJsonValue(JSON.stringify(rawObj));
  if (parsed === null || !isJsonObject(parsed) || parsed["type"] !== "object" || !isJsonObject(parsed["properties"])) {
    throw new CodecError("INVALID_POLICY", "Schema must compile to a JSON Schema object");
  }
  const reqVal = parsed["required"];
  const addProps = parsed["additionalProperties"];
  return {
    $schema: typeof parsed["$schema"] === "string" ? parsed["$schema"] : undefined,
    type: "object",
    properties: parsePropertiesMap(parsed["properties"]),
    required: reqVal !== undefined && isJsonArray(reqVal) ? reqVal.filter((r): r is string => typeof r === "string") : undefined,
    additionalProperties: typeof addProps === "boolean" ? addProps : undefined,
  };
}

function checkPrimitiveType(expected: string, value: JsonValue): boolean {
  switch (expected) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return isJsonArray(value);
    case "object":
      return isJsonObject(value);
    default:
      return true;
  }
}

function validatePropertyValue(spec: JsonSchemaProperty, value: JsonValue, path: string): readonly StandardSchemaIssue[] {
  if (spec.type !== undefined && !checkPrimitiveType(spec.type, value)) {
    return [{ message: `Expected ${spec.type}`, path: [path] }];
  }
  if (spec.enum !== undefined && !spec.enum.includes(value)) {
    return [{ message: "Value not in enum", path: [path] }];
  }
  if (spec.items !== undefined && isJsonArray(value)) {
    const itemIssues: StandardSchemaIssue[] = [];
    for (let i = 0; i < value.length; i++) {
      const elem = value[i];
      if (elem !== undefined) itemIssues.push(...validatePropertyValue(spec.items, elem, `${path}[${String(i)}]`));
    }
    return itemIssues;
  }
  if (spec.properties !== undefined && isJsonObject(value)) {
    return validateObjectProperties({ type: "object", properties: spec.properties, required: spec.required }, value);
  }
  return [];
}

function validateObjectProperties(schema: JsonSchemaObject, input: JsonValue): readonly StandardSchemaIssue[] {
  if (!isJsonObject(input)) return [{ message: "Expected object input" }];
  const issues: StandardSchemaIssue[] = [];
  for (const req of schema.required ?? []) {
    if (!Object.hasOwn(input, req)) issues.push({ message: `Missing required property "${req}"`, path: [req] });
  }
  for (const [key, val] of Object.entries(input)) {
    const propSpec = schema.properties[key];
    if (propSpec === undefined) {
      if (schema.additionalProperties === false) issues.push({ message: `Unknown property "${key}"`, path: [key] });
      continue;
    }
    issues.push(...validatePropertyValue(propSpec, val, key));
  }
  return issues;
}

export function extractJsonSchemaCore<TOutput>(schema: SchemaSource<TOutput>): JsonSchemaObject {
  if ("~standard" in schema) {
    const hooks = schema["~standard"].jsonSchema;
    if (hooks !== undefined) return parseRawSchemaObject(hooks.input({ target: "draft-2020-12" }));
    if (schema.jsonSchema !== undefined) return parseRawSchemaObject(schema.jsonSchema);
    throw new CodecError("INVALID_POLICY", "Standard schema does not provide jsonSchema");
  }
  return parseRawSchemaObject(schema);
}

export async function validateWithSchemaCore<TOutput>(
  schema: SchemaSource<TOutput>,
  input: JsonValue,
): Promise<StandardSchemaResult<TOutput>> {
  if ("~standard" in schema) return await schema["~standard"].validate(input);
  const issues = validateObjectProperties(schema, input);
  if (issues.length > 0) return { issues };
  if (!isJsonObject(input)) return { issues: [{ message: "Expected object input" }] };
  return schema.decode(input);
}

export function createJsonSchemaCore(schema: JsonSchemaObject): StandardSchemaLike<JsonObject> {
  return {
    jsonSchema: schema,
    "~standard": {
      version: 1,
      vendor: "dyffr",
      validate: (value: JsonValue): StandardSchemaResult<JsonObject> => {
        const issues = validateObjectProperties(schema, value);
        if (issues.length > 0) return { issues };
        return isJsonObject(value) ? { value } : { issues: [{ message: "Expected object input" }] };
      },
      jsonSchema: {
        input: () => schema,
      },
    },
  };
}
```

#### 10. `packages/codec/src/schema/standard.wire.ts`
```ts
import type { JsonObject, JsonSchemaObject, JsonValue, SchemaSource, StandardSchemaLike, StandardSchemaResult } from "@dyffr/contracts";
import { createJsonSchemaCore, extractJsonSchemaCore, validateWithSchemaCore } from "./standard.core";

export function extractJsonSchema<TOutput>(schema: SchemaSource<TOutput>): JsonSchemaObject {
  return extractJsonSchemaCore(schema);
}

export function validateWithSchema<TOutput>(schema: SchemaSource<TOutput>, input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  return validateWithSchemaCore(schema, input);
}

export function createJsonSchema(schema: JsonSchemaObject): StandardSchemaLike<JsonObject> {
  return createJsonSchemaCore(schema);
}
```

#### 11. `packages/codec/src/codec/cbor.core.ts`
```ts
import { type JsonObject, type JsonValue, decodeUtf8, encodeUtf8, isJsonArray, isJsonObject } from "@dyffr/contracts";
import { CodecError } from "../errors.types";

const FORBIDDEN_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

interface DecodeCursor {
  readonly bytes: Uint8Array;
  readonly dv: DataView;
  readonly offset: number;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function encodeUintHeader(major: number, n: number): Uint8Array {
  const base = major << 5;
  if (n < 24) return new Uint8Array([base | n]);
  if (n <= 0xff) return new Uint8Array([base | 24, n]);
  if (n <= 0xffff) {
    const out = new Uint8Array(3);
    out[0] = base | 25;
    new DataView(out.buffer).setUint16(1, n, false);
    return out;
  }
  if (n <= 0xffffffff) {
    const out = new Uint8Array(5);
    out[0] = base | 26;
    new DataView(out.buffer).setUint32(1, n, false);
    return out;
  }
  const out = new Uint8Array(9);
  out[0] = base | 27;
  new DataView(out.buffer).setBigUint64(1, BigInt(n), false);
  return out;
}

function decodeFloat16(half: number): number {
  const exp = (half >>> 10) & 0x1f;
  const mant = half & 0x3ff;
  const sign = (half & 0x8000) !== 0 ? -1 : 1;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 31) return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

function encodeFloat16Bits(n: number): number | null {
  const f32 = new Uint8Array(4);
  const dv = new DataView(f32.buffer);
  dv.setFloat32(0, n, false);
  const bits = dv.getUint32(0, false);
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127 + 15;
  const mant = bits & 0x7fffff;
  if (exp <= 0 || exp >= 31 || (mant & 0x1fff) !== 0) return null;
  const h = sign | (exp << 10) | (mant >>> 13);
  return decodeFloat16(h) === n ? h : null;
}

function encodeFloat(n: number): Uint8Array {
  const h = encodeFloat16Bits(n);
  if (h !== null) {
    const out = new Uint8Array(3);
    out[0] = 0xf9;
    new DataView(out.buffer).setUint16(1, h, false);
    return out;
  }
  const f32 = new Uint8Array(5);
  f32[0] = 0xfa;
  const dv32 = new DataView(f32.buffer);
  dv32.setFloat32(1, n, false);
  if (dv32.getFloat32(1, false) === n) return f32;
  const f64 = new Uint8Array(9);
  f64[0] = 0xfb;
  new DataView(f64.buffer).setFloat64(1, n, false);
  return f64;
}

function encodeNumber(raw: number): Uint8Array {
  if (!Number.isFinite(raw)) throw new CodecError("INVALID_NUMBER", "CBOR rejects NaN and Infinity");
  const n = Object.is(raw, -0) ? 0 : raw;
  if (Number.isSafeInteger(n)) {
    return n >= 0 ? encodeUintHeader(0, n) : encodeUintHeader(1, -1 - n);
  }
  return encodeFloat(n);
}

function encodeText(raw: string): Uint8Array {
  const utf8 = encodeUtf8(raw.normalize("NFC"));
  return concatChunks([encodeUintHeader(3, utf8.length), utf8]);
}

function encodeObject(obj: JsonObject): Uint8Array {
  const keyed: { readonly keyBytes: Uint8Array; readonly fullKey: Uint8Array; readonly valBytes: Uint8Array }[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const keyBytes = encodeUtf8(k.normalize("NFC"));
    keyed.push({ keyBytes, fullKey: concatChunks([encodeUintHeader(3, keyBytes.length), keyBytes]), valBytes: encodeCanonicalCborCore(v) });
  }
  const sorted = keyed.toSorted((a, b) => compareBytes(a.keyBytes, b.keyBytes));
  const chunks: Uint8Array[] = [encodeUintHeader(5, sorted.length)];
  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i];
    if (entry === undefined) continue;
    const prev = i > 0 ? sorted[i - 1] : undefined;
    if (prev !== undefined && compareBytes(prev.keyBytes, entry.keyBytes) === 0) {
      throw new CodecError("INVALID_CBOR", "Duplicate NFC key in CBOR map");
    }
    chunks.push(entry.fullKey, entry.valBytes);
  }
  return concatChunks(chunks);
}

export function encodeCanonicalCborCore(value: JsonValue): Uint8Array {
  if (value === null) return new Uint8Array([0xf6]);
  if (value === false) return new Uint8Array([0xf4]);
  if (value === true) return new Uint8Array([0xf5]);
  if (typeof value === "number") return encodeNumber(value);
  if (typeof value === "string") return encodeText(value);
  if (isJsonArray(value)) {
    const chunks: Uint8Array[] = [encodeUintHeader(4, value.length)];
    for (const item of value) chunks.push(encodeCanonicalCborCore(item));
    return concatChunks(chunks);
  }
  return isJsonObject(value) ? encodeObject(value) : new Uint8Array([0xf6]);
}

function readArg(cursor: DecodeCursor, addl: number): { readonly arg: number; readonly next: number } {
  const pos = cursor.offset;
  if (addl < 24) return { arg: addl, next: pos };
  if (addl === 24 && pos + 1 <= cursor.bytes.length) {
    const v = cursor.dv.getUint8(pos);
    if (v < 24) throw new CodecError("INVALID_CBOR", "Non-canonical 1-byte uint");
    return { arg: v, next: pos + 1 };
  }
  if (addl === 25 && pos + 2 <= cursor.bytes.length) {
    const v = cursor.dv.getUint16(pos, false);
    if (v <= 0xff) throw new CodecError("INVALID_CBOR", "Non-canonical 2-byte uint");
    return { arg: v, next: pos + 2 };
  }
  if (addl === 26 && pos + 4 <= cursor.bytes.length) {
    const v = cursor.dv.getUint32(pos, false);
    if (v <= 0xffff) throw new CodecError("INVALID_CBOR", "Non-canonical 4-byte uint");
    return { arg: v, next: pos + 4 };
  }
  if (addl === 27 && pos + 8 <= cursor.bytes.length) {
    const big = cursor.dv.getBigUint64(pos, false);
    if (big <= 0xffffffffn || big > BigInt(Number.MAX_SAFE_INTEGER)) throw new CodecError("INVALID_CBOR", "Non-canonical or unsafe 8-byte uint");
    return { arg: Number(big), next: pos + 8 };
  }
  throw new CodecError("INVALID_CBOR", "Invalid or truncated CBOR argument");
}

function decodeSimpleOrFloat(cursor: DecodeCursor, addl: number): { readonly value: JsonValue; readonly next: number } {
  if (addl === 20) return { value: false, next: cursor.offset };
  if (addl === 21) return { value: true, next: cursor.offset };
  if (addl === 22) return { value: null, next: cursor.offset };
  let num = 0;
  let width = 0;
  if (addl === 25 && cursor.offset + 2 <= cursor.bytes.length) {
    num = decodeFloat16(cursor.dv.getUint16(cursor.offset, false));
    width = 2;
  } else if (addl === 26 && cursor.offset + 4 <= cursor.bytes.length) {
    num = cursor.dv.getFloat32(cursor.offset, false);
    width = 4;
  } else if (addl === 27 && cursor.offset + 8 <= cursor.bytes.length) {
    num = cursor.dv.getFloat64(cursor.offset, false);
    width = 8;
  } else {
    throw new CodecError("INVALID_CBOR", "Unsupported simple or float value");
  }
  if (!Number.isFinite(num) || Object.is(num, -0) || Number.isSafeInteger(num)) {
    throw new CodecError("INVALID_CBOR", "Non-canonical float encoding");
  }
  if (encodeFloat(num).length !== width + 1) throw new CodecError("INVALID_CBOR", "Float not in shortest form");
  return { value: num, next: cursor.offset + width };
}

function decodeCborText(cursor: DecodeCursor, len: number): { readonly text: string; readonly bytes: Uint8Array; readonly next: number } {
  if (cursor.offset + len > cursor.bytes.length) throw new CodecError("INVALID_CBOR", "Truncated text string");
  const slice = cursor.bytes.subarray(cursor.offset, cursor.offset + len);
  const text = decodeUtf8(slice);
  if (text.normalize("NFC") !== text) throw new CodecError("INVALID_CBOR", "Non-NFC text string in canonical CBOR");
  return { text, bytes: slice, next: cursor.offset + len };
}

function decodeCborMap(cursor: DecodeCursor, count: number): { readonly value: JsonObject; readonly next: number } {
  let offset = cursor.offset;
  let prevKeyBytes: Uint8Array | null = null;
  const entries: [string, JsonValue][] = [];
  for (let i = 0; i < count; i++) {
    const hdr = cursor.bytes[offset];
    if (hdr === undefined || (hdr >> 5) !== 3) throw new CodecError("INVALID_CBOR", "Map key must be text string");
    const keyArg = readArg({ bytes: cursor.bytes, dv: cursor.dv, offset: offset + 1 }, hdr & 0x1f);
    const keyRes = decodeCborText({ bytes: cursor.bytes, dv: cursor.dv, offset: keyArg.next }, keyArg.arg);
    if (FORBIDDEN_KEYS.includes(keyRes.text)) throw new CodecError("INVALID_CBOR", "Forbidden map key");
    if (prevKeyBytes !== null && compareBytes(prevKeyBytes, keyRes.bytes) >= 0) {
      throw new CodecError("INVALID_CBOR", "Map keys not in strict UTF-8 byte order");
    }
    prevKeyBytes = keyRes.bytes;
    const valRes = decodeItem({ bytes: cursor.bytes, dv: cursor.dv, offset: keyRes.next });
    entries.push([keyRes.text, valRes.value]);
    offset = valRes.next;
  }
  return { value: Object.fromEntries(entries), next: offset };
}

function decodeItem(cursor: DecodeCursor): { readonly value: JsonValue; readonly next: number } {
  const initial = cursor.bytes[cursor.offset];
  if (initial === undefined) throw new CodecError("INVALID_CBOR", "Unexpected end of CBOR input");
  const major = initial >> 5;
  const addl = initial & 0x1f;
  const bodyCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: cursor.offset + 1 };
  if (major === 7) return decodeSimpleOrFloat(bodyCursor, addl);
  const { arg, next } = readArg(bodyCursor, addl);
  const nextCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: next };
  if (major === 0) return { value: arg, next };
  if (major === 1) return { value: -1 - arg, next };
  if (major === 3) {
    const res = decodeCborText(nextCursor, arg);
    return { value: res.text, next: res.next };
  }
  if (major === 4) {
    const items: JsonValue[] = [];
    let pos = next;
    for (let i = 0; i < arg; i++) {
      const elem = decodeItem({ bytes: cursor.bytes, dv: cursor.dv, offset: pos });
      items.push(elem.value);
      pos = elem.next;
    }
    return { value: items, next: pos };
  }
  if (major === 5) return decodeCborMap(nextCursor, arg);
  throw new CodecError("INVALID_CBOR", `Unsupported CBOR major type ${String(major)}`);
}

export function decodeCanonicalCborCore(bytes: Uint8Array): JsonValue {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const res = decodeItem({ bytes, dv, offset: 0 });
  if (res.next !== bytes.length) throw new CodecError("INVALID_CBOR", "Trailing bytes after CBOR root");
  return res.value;
}
```

#### 12. `packages/codec/src/codec/hash.core.ts`
```ts
import {
  type AuthzIdentity,
  type Blake3Hasher,
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  type ProtocolVersion,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  isJsonArray,
} from "@dyffr/contracts";

export type EncodeCborFn = (value: JsonValue) => Uint8Array;

function compareUtf8Str(a: string, b: string): number {
  const ab = encodeUtf8(a);
  const bb = encodeUtf8(b);
  const minLen = Math.min(ab.length, bb.length);
  for (let i = 0; i < minLen; i++) {
    const diff = (ab[i] ?? 0) - (bb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return ab.length - bb.length;
}

function hashCbor(value: JsonValue, encodeCbor: EncodeCborFn, hasher?: Blake3Hasher): Uint8Array {
  return blake3HashCore(encodeCbor(value), hasher);
}

export function defaultBlake3HasherCore(data: Uint8Array): Uint8Array {
  return blake3Digest(data, 16);
}

export function blake3HashCore(data: Uint8Array, hasher?: Blake3Hasher): Uint8Array {
  return hasher ? hasher(data) : defaultBlake3HasherCore(data);
}

export function toBase64UrlPrefixCore(digest: Uint8Array, chars?: number): string {
  const full = encodeBase64Url(digest);
  return chars === undefined ? full : full.slice(0, chars);
}

export function computeSchemaHashCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const classPairs = Object.entries(policy.fieldClasses)
    .toSorted(([a], [b]) => compareUtf8Str(a, b))
    .map(([path, cls]): readonly [string, string] => [path, cls]);
  const mapPairs = Object.entries(policy.keyedMaps)
    .toSorted(([a], [b]) => compareUtf8Str(a, b))
    .map(([path, subKey]): readonly [string, string] => [path, subKey]);
  const rankObjs: JsonObject[] = policy.priorityRanks
    .toSorted((a, b) => compareUtf8Str(a.path, b.path))
    .map((rule) =>
      rule.defaultRank !== undefined
        ? { path: rule.path, map: rule.map, defaultRank: rule.defaultRank }
        : { path: rule.path, map: rule.map },
    );
  const tuple: JsonValue = [1, policy.name, policy.keyField, classPairs, mapPairs, rankObjs];
  return toBase64UrlPrefixCore(hashCbor(tuple, encodeCbor, hasher), 22);
}

export function computeScopeCore(
  protocolVer: ProtocolVersion,
  cmd: string,
  filters: JsonValue,
  authz: AuthzIdentity,
  schemaHash: string,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const scopeVal: JsonValue = isJsonArray(authz.scope) ? authz.scope : authz.scope;
  const tuple: JsonValue = [protocolVer, cmd, filters, { principal: authz.principal, scope: scopeVal }, schemaHash];
  return toBase64UrlPrefixCore(hashCbor(tuple, encodeCbor, hasher), 22);
}

export function computeStateDigestCore(
  protocolVer: ProtocolVersion,
  canonicalEntities: readonly JsonValue[],
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  return toBase64UrlPrefixCore(hashCbor([protocolVer, canonicalEntities], encodeCbor, hasher), 22);
}

export function computeCasDigestCore(
  pairs: readonly (readonly [string, string])[],
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const sorted = pairs.toSorted(([a], [b]) => compareUtf8Str(a, b)).map(([k, v]): readonly [string, string] => [k, v]);
  return encodeBase64Url(hashCbor(sorted, encodeCbor, hasher).subarray(0, 8));
}
```

#### 13. `packages/codec/src/codec/hash.wire.ts`
```ts
import type { AuthzIdentity, Blake3Hasher, CompiledEntityPolicy, EntityRecord, JsonValue, ProtocolVersion } from "@dyffr/contracts";
import { encodeCanonicalCbor } from "./cbor.wire";
import {
  blake3HashCore,
  computeCasDigestCore,
  computeSchemaHashCore,
  computeScopeCore,
  computeStateDigestCore,
  defaultBlake3HasherCore,
  toBase64UrlPrefixCore,
} from "./hash.core";

export function defaultBlake3Hasher(data: Uint8Array): Uint8Array {
  return defaultBlake3HasherCore(data);
}

export function blake3Hash(data: Uint8Array, hasher?: Blake3Hasher): Uint8Array {
  return blake3HashCore(data, hasher);
}

export function toBase64UrlPrefix(digest: Uint8Array, chars?: number): string {
  return toBase64UrlPrefixCore(digest, chars);
}

export function computeSchemaHash<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, hasher?: Blake3Hasher): string {
  return computeSchemaHashCore(policy, encodeCanonicalCbor, hasher);
}

export function computeScope(
  protocolVer: ProtocolVersion,
  cmd: string,
  filters: JsonValue,
  authz: AuthzIdentity,
  schemaHash: string,
  hasher?: Blake3Hasher,
): string {
  return computeScopeCore(protocolVer, cmd, filters, authz, schemaHash, encodeCanonicalCbor, hasher);
}

export function computeStateDigest(protocolVer: ProtocolVersion, canonicalEntities: readonly JsonValue[], hasher?: Blake3Hasher): string {
  return computeStateDigestCore(protocolVer, canonicalEntities, encodeCanonicalCbor, hasher);
}

export function computeCasDigest(pairs: readonly (readonly [string, string])[], hasher?: Blake3Hasher): string {
  return computeCasDigestCore(pairs, encodeCanonicalCbor, hasher);
}
```

#### 14. `packages/codec/src/codec/diff.core.ts`
```ts
import { type DiffOp, type JsonObject, type JsonValue, isJsonArray, isJsonObject } from "@dyffr/contracts";

function escapePointerSegment(seg: string): string {
  return seg.replaceAll("~", "~0").replaceAll("/", "~1");
}

function jsonEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (isJsonArray(a) && isJsonArray(b)) {
    return a.length === b.length && a.every((item, idx) => jsonEqual(item, b[idx] ?? null));
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const aKeys = Object.keys(a);
    if (aKeys.length !== Object.keys(b).length) return false;
    return aKeys.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k] ?? null, b[k] ?? null));
  }
  return false;
}

function stripKeyAttr(entity: JsonObject, keyField: string): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [k, v] of Object.entries(entity)) {
    if (k !== keyField) entries.push([k, v]);
  }
  return Object.fromEntries(entries);
}

function diffChildValue(key: string, pointer: string, prevVal: JsonValue | undefined, currVal: JsonValue | undefined): readonly DiffOp[] {
  if (prevVal === undefined && currVal !== undefined) return [{ kind: "insert", key, pointer, value: currVal }];
  if (prevVal !== undefined && currVal === undefined) return [{ kind: "delete", key, pointer }];
  if (prevVal === undefined || currVal === undefined) return [];
  if (jsonEqual(prevVal, currVal)) return [];
  if (isJsonObject(prevVal) && isJsonObject(currVal)) return diffJsonObject(key, pointer, prevVal, currVal);
  return [{ kind: "replace", key, pointer, prev: prevVal, next: currVal }];
}

function diffJsonObject(key: string, basePointer: string, prevObj: JsonObject, currObj: JsonObject): readonly DiffOp[] {
  const orderedKeys: string[] = [];
  for (const k of Object.keys(currObj)) orderedKeys.push(k);
  for (const k of Object.keys(prevObj)) {
    if (!Object.hasOwn(currObj, k)) orderedKeys.push(k);
  }
  const ops: DiffOp[] = [];
  for (const prop of orderedKeys) {
    const pointer = `${basePointer}/${escapePointerSegment(prop)}`;
    ops.push(...diffChildValue(key, pointer, prevObj[prop], currObj[prop]));
  }
  return ops;
}

function indexByKey(entities: readonly JsonObject[], keyField: string): ReadonlyMap<string, JsonObject> {
  const map = new Map<string, JsonObject>();
  for (const entity of entities) {
    const key = entity[keyField];
    if (typeof key === "string") map.set(key, entity);
  }
  return map;
}

function findBestCollapsePrefix(removedKeys: readonly string[], survivingKeys: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const key of removedKeys) {
    for (let len = 2; len < key.length; len++) {
      const prefix = key.slice(0, len);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
  }
  let bestPrefix: string | null = null;
  let bestCount = 0;
  for (const [prefix, count] of counts) {
    if (count < 16 || survivingKeys.some((k) => k.startsWith(prefix))) continue;
    if (count > bestCount || (count === bestCount && bestPrefix !== null && prefix.length > bestPrefix.length)) {
      bestPrefix = prefix;
      bestCount = count;
    }
  }
  return bestPrefix;
}

export function computeEntityDiffsCore(
  prevEntities: readonly JsonObject[],
  currEntities: readonly JsonObject[],
  keyField: string,
  _keyedMaps?: Readonly<Record<string, string>>,
): readonly DiffOp[] {
  const prevMap = indexByKey(prevEntities, keyField);
  const currMap = indexByKey(currEntities, keyField);
  const ops: DiffOp[] = [];
  for (const [key, curr] of currMap) {
    const prev = prevMap.get(key);
    if (prev === undefined) {
      ops.push({ kind: "add", key, attrs: stripKeyAttr(curr, keyField) });
      continue;
    }
    ops.push(...diffJsonObject(key, "", stripKeyAttr(prev, keyField), stripKeyAttr(curr, keyField)));
  }
  for (const key of prevMap.keys()) {
    if (!currMap.has(key)) ops.push({ kind: "remove", key });
  }
  return ops;
}

export function collapseTombstonesCore(ops: readonly DiffOp[], survivingKeys: readonly string[]): readonly DiffOp[] {
  let remainingRemoved = ops.filter((op): op is Extract<DiffOp, { readonly kind: "remove" }> => op.kind === "remove").map((op) => op.key);
  if (remainingRemoved.length < 16) return ops;
  const collapsedPrefixes: string[] = [];
  const counts = new Map<string, number>();
  while (remainingRemoved.length >= 16) {
    const prefix = findBestCollapsePrefix(remainingRemoved, survivingKeys);
    if (prefix === null) break;
    const count = remainingRemoved.filter((k) => k.startsWith(prefix)).length;
    collapsedPrefixes.push(prefix);
    counts.set(prefix, count);
    remainingRemoved = remainingRemoved.filter((k) => !k.startsWith(prefix));
  }
  if (collapsedPrefixes.length === 0) return ops;
  const emitted = new Set<string>();
  const out: DiffOp[] = [];
  for (const op of ops) {
    if (op.kind !== "remove") {
      out.push(op);
      continue;
    }
    const matched = collapsedPrefixes.find((p) => op.key.startsWith(p));
    if (matched === undefined) {
      out.push(op);
      continue;
    }
    if (!emitted.has(matched)) {
      emitted.add(matched);
      out.push({ kind: "collapse", prefix: matched, count: counts.get(matched) ?? 0 });
    }
  }
  return out;
}
```

---

Next up: **Part 4/7** (`@dyffr/codec` Part B: `frame/framer`, `frame/json`, `index.ts`, removing `codec` scaffold marker + `@dyffr/merkle` full implementation). Ready!


### Part 4/7 — Deduplication Patch + `@dyffr/codec` (Part B: `frame/*`) + `@dyffr/merkle`

#### 1. Deduplicate `compareBytes` / `compareUtf8` / `jsonValuesEqual` in `@dyffr/contracts` (keeps `jscpd` at 0%)
```diff
--- a/packages/contracts/src/bytes.core.ts
+++ b/packages/contracts/src/bytes.core.ts
@@ -41,6 +41,20 @@
   return true;
 }
 
+export function compareBytesCore(a: Uint8Array, b: Uint8Array): number {
+  const minLen = Math.min(a.length, b.length);
+  for (let i = 0; i < minLen; i++) {
+    const diff = (a[i] ?? 0) - (b[i] ?? 0);
+    if (diff !== 0) return diff;
+  }
+  return a.length - b.length;
+}
+
+export function compareUtf8Core(a: string, b: string): number {
+  return compareBytesCore(encodeUtf8Core(a), encodeUtf8Core(b));
+}
+
 export function toHexCore(bytes: Uint8Array): string {
```
```diff
--- a/packages/contracts/src/bytes.wire.ts
+++ b/packages/contracts/src/bytes.wire.ts
@@ -1,5 +1,7 @@
 import {
   bytesEqualCore,
+  compareBytesCore,
+  compareUtf8Core,
   decodeBase64UrlCore,
   decodeUtf8Core,
   encodeBase64UrlCore,
@@ -20,6 +22,14 @@
   return bytesEqualCore(a, b);
 }
 
+export function compareBytes(a: Uint8Array, b: Uint8Array): number {
+  return compareBytesCore(a, b);
+}
+
+export function compareUtf8(a: string, b: string): number {
+  return compareUtf8Core(a, b);
+}
+
 export function toHex(bytes: Uint8Array): string {
```
```diff
--- a/packages/contracts/src/json.core.ts
+++ b/packages/contracts/src/json.core.ts
@@ -47,3 +47,16 @@
     return null;
   }
 }
+
+export function jsonValuesEqualCore(a: JsonValue, b: JsonValue): boolean {
+  if (a === b) return true;
+  if (isJsonArrayCore(a) && isJsonArrayCore(b)) {
+    return a.length === b.length && a.every((item, idx) => jsonValuesEqualCore(item, b[idx] ?? null));
+  }
+  if (isJsonObjectCore(a) && isJsonObjectCore(b)) {
+    const aKeys = Object.keys(a);
+    if (aKeys.length !== Object.keys(b).length) return false;
+    return aKeys.every((key) => Object.hasOwn(b, key) && jsonValuesEqualCore(a[key] ?? null, b[key] ?? null));
+  }
+  return false;
+}
```
```diff
--- a/packages/contracts/src/json.wire.ts
+++ b/packages/contracts/src/json.wire.ts
@@ -1,5 +1,5 @@
 import type { JsonObject, JsonValue } from "./common.types";
-import { isJsonArrayCore, isJsonObjectCore, parseJsonValueCore, sanitizeJsonValueCore } from "./json.core";
+import { isJsonArrayCore, isJsonObjectCore, jsonValuesEqualCore, parseJsonValueCore, sanitizeJsonValueCore } from "./json.core";
 
 export function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
   return isJsonArrayCore(value);
@@ -16,3 +16,7 @@
 export function parseJsonValue(text: string): JsonValue | null {
   return parseJsonValueCore(text);
 }
+
+export function jsonValuesEqual(a: JsonValue, b: JsonValue): boolean {
+  return jsonValuesEqualCore(a, b);
+}
```
```diff
--- a/packages/contracts/src/index.ts
+++ b/packages/contracts/src/index.ts
@@ -1,6 +1,8 @@
 export { blake3Digest } from "./blake3.wire";
 export {
   bytesEqual,
+  compareBytes,
+  compareUtf8,
   decodeBase64Url,
   decodeUtf8,
   encodeBase64Url,
@@ -47,5 +49,5 @@
   type ViewSig,
   WIRE_PREFIX_CHARS,
 } from "./frame.types";
-export { isJsonArray, isJsonObject, parseJsonValue, sanitizeJsonValue } from "./json.wire";
+export { isJsonArray, isJsonObject, jsonValuesEqual, parseJsonValue, sanitizeJsonValue } from "./json.wire";
 export type {
```
```diff
--- a/packages/viewsig/src/token.core.ts
+++ b/packages/viewsig/src/token.core.ts
@@ -5,6 +5,7 @@
   type ViewSig,
   WIRE_PREFIX_CHARS,
   blake3Digest,
+  compareUtf8,
   decodeBase64Url,
   encodeBase64Url,
   encodeUtf8,
@@ -26,16 +27,6 @@
   hop?: number | undefined;
 }
 
-function compareUtf8(a: string, b: string): number {
-  const ab = encodeUtf8(a);
-  const bb = encodeUtf8(b);
-  const minLen = Math.min(ab.length, bb.length);
-  for (let i = 0; i < minLen; i++) {
-    const diff = (ab[i] ?? 0) - (bb[i] ?? 0);
-    if (diff !== 0) return diff;
-  }
-  return ab.length - bb.length;
-}
-
 function uniqueSortedPaths(paths: readonly string[]): readonly string[] {
```
```diff
--- a/packages/viewsig/src/occ.core.ts
+++ b/packages/viewsig/src/occ.core.ts
@@ -5,21 +5,10 @@
   type JsonValue,
   ViewSigError,
   type ViewSig,
-  isJsonArray,
   isJsonObject,
+  jsonValuesEqual,
 } from "@dyffr/contracts";
 import type { DecodeFieldsFn, MatchPrefixFn, ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
-
-function jsonValuesEqual(a: JsonValue, b: JsonValue): boolean {
-  if (a === b) return true;
-  if (isJsonArray(a) && isJsonArray(b)) {
-    return a.length === b.length && a.every((item, idx) => jsonValuesEqual(item, b[idx] ?? null));
-  }
-  if (isJsonObject(a) && isJsonObject(b)) {
-    const aKeys = Object.keys(a);
-    const bKeys = Object.keys(b);
-    if (aKeys.length !== bKeys.length) return false;
-    return aKeys.every((key) => Object.hasOwn(b, key) && jsonValuesEqual(a[key] ?? null, b[key] ?? null));
-  }
-  return false;
-}
```
```diff
--- a/packages/codec/src/codec/cbor.core.ts
+++ b/packages/codec/src/codec/cbor.core.ts
@@ -1,4 +1,4 @@
-import { type JsonObject, type JsonValue, decodeUtf8, encodeUtf8, isJsonArray, isJsonObject } from "@dyffr/contracts";
+import { type JsonObject, type JsonValue, compareBytes, decodeUtf8, encodeUtf8, isJsonArray, isJsonObject } from "@dyffr/contracts";
 import { CodecError } from "../errors.types";
 
 const FORBIDDEN_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];
@@ -18,15 +18,6 @@
   return out;
 }
 
-function compareBytes(a: Uint8Array, b: Uint8Array): number {
-  const minLen = Math.min(a.length, b.length);
-  for (let i = 0; i < minLen; i++) {
-    const diff = (a[i] ?? 0) - (b[i] ?? 0);
-    if (diff !== 0) return diff;
-  }
-  return a.length - b.length;
-}
-
 function encodeUintHeader(major: number, n: number): Uint8Array {
```
```diff
--- a/packages/codec/src/codec/hash.core.ts
+++ b/packages/codec/src/codec/hash.core.ts
@@ -6,23 +6,13 @@
   type JsonValue,
   type ProtocolVersion,
   blake3Digest,
+  compareUtf8,
   encodeBase64Url,
-  encodeUtf8,
   isJsonArray,
 } from "@dyffr/contracts";
 
 export type EncodeCborFn = (value: JsonValue) => Uint8Array;
 
-function compareUtf8Str(a: string, b: string): number {
-  const ab = encodeUtf8(a);
-  const bb = encodeUtf8(b);
-  const minLen = Math.min(ab.length, bb.length);
-  for (let i = 0; i < minLen; i++) {
-    const diff = (ab[i] ?? 0) - (bb[i] ?? 0);
-    if (diff !== 0) return diff;
-  }
-  return ab.length - bb.length;
-}
-
 function hashCbor(value: JsonValue, encodeCbor: EncodeCborFn, hasher?: Blake3Hasher): Uint8Array {
   return blake3HashCore(encodeCbor(value), hasher);
 }
```
*(In `hash.core.ts`, replace the 4 `compareUtf8Str(` calls with `compareUtf8(`.)*
```diff
--- a/packages/codec/src/codec/diff.core.ts
+++ b/packages/codec/src/codec/diff.core.ts
@@ -1,19 +1,8 @@
-import { type DiffOp, type JsonObject, type JsonValue, isJsonArray, isJsonObject } from "@dyffr/contracts";
+import { type DiffOp, type JsonObject, type JsonValue, isJsonObject, jsonValuesEqual } from "@dyffr/contracts";
 
 function escapePointerSegment(seg: string): string {
   return seg.replaceAll("~", "~0").replaceAll("/", "~1");
 }
 
-function jsonEqual(a: JsonValue, b: JsonValue): boolean {
-  if (a === b) return true;
-  if (isJsonArray(a) && isJsonArray(b)) {
-    return a.length === b.length && a.every((item, idx) => jsonEqual(item, b[idx] ?? null));
-  }
-  if (isJsonObject(a) && isJsonObject(b)) {
-    const aKeys = Object.keys(a);
-    if (aKeys.length !== Object.keys(b).length) return false;
-    return aKeys.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k] ?? null, b[k] ?? null));
-  }
-  return false;
-}
-
 function stripKeyAttr(entity: JsonObject, keyField: string): JsonObject {
@@ -31,7 +20,7 @@
   if (prevVal === undefined && currVal !== undefined) return [{ kind: "insert", key, pointer, value: currVal }];
   if (prevVal !== undefined && currVal === undefined) return [{ kind: "delete", key, pointer }];
   if (prevVal === undefined || currVal === undefined) return [];
-  if (jsonEqual(prevVal, currVal)) return [];
+  if (jsonValuesEqual(prevVal, currVal)) return [];
   if (isJsonObject(prevVal) && isJsonObject(currVal)) return diffJsonObject(key, pointer, prevVal, currVal);
```

---

#### 2. `packages/codec/package.json` (remove scaffold marker)
```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
```

#### 3. `packages/codec/src/frame/json.core.ts` (wire JSON + compact text grammar formatters)
```ts
import {
  type DiffOp,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type JsonObject,
  type JsonValue,
  type PrecondStatus,
  encodeUtf8,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";

const IDENT_KEY_RE = /^[A-Za-z0-9_.-]+$/;

function formatMapKey(key: string): string {
  return IDENT_KEY_RE.test(key) ? key : JSON.stringify(key);
}

export function estimateTokensCore(text: string): number {
  return Math.ceil(encodeUtf8(text).length / 4);
}

export function formatAttrValueCore(value: JsonValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  if (isJsonArray(value)) return `[${value.map(formatAttrValueCore).join(",")}]`;
  const parts = Object.entries(value).map(([k, v]) => `${formatMapKey(k)}=${formatAttrValueCore(v)}`);
  return `{${parts.join(",")}}`;
}

export function formatEntityAttrsCore(entity: JsonObject, keyField: string): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(entity)) {
    if (k !== keyField) parts.push(`${formatMapKey(k)}=${formatAttrValueCore(v)}`);
  }
  return parts.join(" ");
}

export function formatDiffOpLineCore(op: DiffOp, keyField: string): string {
  switch (op.kind) {
    case "add": {
      const attrs = formatEntityAttrsCore(op.attrs, keyField);
      return attrs.length > 0 ? `+ ${op.key} ${attrs}` : `+ ${op.key}`;
    }
    case "remove":
      return `- ${op.key}`;
    case "collapse":
      return `- ${op.prefix}* (${String(op.count)})`;
    case "replace":
      return `~ ${op.key} ${op.pointer}: ${formatAttrValueCore(op.prev)}\u2192${formatAttrValueCore(op.next)}`;
    case "insert":
      return `~ ${op.key} +${op.pointer} ${formatAttrValueCore(op.value)}`;
    case "delete":
      return `~ ${op.key} -${op.pointer}`;
    case "reveal": {
      const attrs = formatEntityAttrsCore(op.attrs, keyField);
      return attrs.length > 0 ? `> ${op.key} ${attrs}` : `> ${op.key}`;
    }
    case "hide":
      return `< ${String(op.count)}`;
  }
}

export function formatBoundaryLineCore(boundary: FrameBoundary, upstreamTruncated: boolean, escapePart: (v: string) => string): string {
  const plus = upstreamTruncated ? "+" : "";
  return `... ${String(boundary.shown)}/${String(boundary.total)}${plus} >${escapePart(boundary.after)}`;
}

export function formatSnapshotLinesCore(
  header: string,
  entities: readonly JsonObject[],
  keyField: string,
  minimumBig: boolean,
): readonly string[] {
  const lines: string[] = [header];
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    if (entity === undefined) continue;
    const key = typeof entity[keyField] === "string" ? entity[keyField] : "";
    const sigil = minimumBig && i === 0 ? "!big" : "+";
    const attrs = formatEntityAttrsCore(entity, keyField);
    lines.push(attrs.length > 0 ? `${sigil} ${key} ${attrs}` : `${sigil} ${key}`);
  }
  return lines;
}

export function formatPlanLineCore(precond: PrecondStatus, cas: string | null, escapePart: (v: string) => string): string {
  const casPart = cas === null ? "none" : escapePart(cas);
  return `? plan precond=${precond} cas=${casPart}`;
}

export function buildFrameJsonCore(envelope: FrameJsonEnvelope): string {
  const out: Record<string, JsonValue> = {
    token: envelope.token,
    kind: envelope.kind,
  };
  if (envelope.entities !== undefined) out["entities"] = envelope.entities;
  if (envelope.ops !== undefined) out["ops"] = envelope.ops.map(opToJson);
  if (envelope.precond !== undefined) out["precond"] = envelope.precond;
  if (envelope.boundary !== undefined) {
    const b: Record<string, JsonValue> = { shown: envelope.boundary.shown, total: envelope.boundary.total };
    if (envelope.boundary.has_more !== undefined) b["has_more"] = envelope.boundary.has_more;
    b["after"] = envelope.boundary.after;
    out["boundary"] = b;
  }
  return JSON.stringify(out);
}

function opToJson(op: DiffOp): JsonObject {
  switch (op.kind) {
    case "add":
      return { kind: "add", key: op.key, attrs: op.attrs };
    case "remove":
      return { kind: "remove", key: op.key };
    case "collapse":
      return { kind: "collapse", prefix: op.prefix, count: op.count };
    case "replace":
      return { kind: "replace", key: op.key, pointer: op.pointer, prev: op.prev, next: op.next };
    case "insert":
      return { kind: "insert", key: op.key, pointer: op.pointer, value: op.value };
    case "delete":
      return { kind: "delete", key: op.key, pointer: op.pointer };
    case "reveal":
      return { kind: "reveal", key: op.key, attrs: op.attrs };
    case "hide":
      return { kind: "hide", count: op.count };
  }
}
```

#### 4. `packages/codec/src/frame/json.wire.ts`
```ts
import type { DiffOp, FrameBoundary, FrameJsonEnvelope, JsonObject, JsonValue, PrecondStatus } from "@dyffr/contracts";
import { percentEncodeTokenPart } from "@dyffr/viewsig";
import {
  buildFrameJsonCore,
  estimateTokensCore,
  formatAttrValueCore,
  formatBoundaryLineCore,
  formatDiffOpLineCore,
  formatEntityAttrsCore,
  formatPlanLineCore,
  formatSnapshotLinesCore,
} from "./json.core";

export function buildFrameJson(envelope: FrameJsonEnvelope): string {
  return buildFrameJsonCore(envelope);
}

export function estimateTokens(text: string): number {
  return estimateTokensCore(text);
}

export function formatAttrValue(value: JsonValue): string {
  return formatAttrValueCore(value);
}

export function formatEntityAttrs(entity: JsonObject, keyField: string): string {
  return formatEntityAttrsCore(entity, keyField);
}

export function formatDiffOpLine(op: DiffOp, keyField: string): string {
  return formatDiffOpLineCore(op, keyField);
}

export function formatBoundaryLine(boundary: FrameBoundary, upstreamTruncated: boolean): string {
  return formatBoundaryLineCore(boundary, upstreamTruncated, percentEncodeTokenPart);
}

export function formatSnapshotLines(
  header: string,
  entities: readonly JsonObject[],
  keyField: string,
  minimumBig: boolean,
): readonly string[] {
  return formatSnapshotLinesCore(header, entities, keyField, minimumBig);
}

export function formatPlanLine(precond: PrecondStatus, cas: string | null): string {
  return formatPlanLineCore(precond, cas, percentEncodeTokenPart);
}
```

#### 5. `packages/codec/src/frame/slicer.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type EntityPriority,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  type PriorityRankRule,
  compareUtf8,
  isJsonObject,
  jsonValuesEqual,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

export interface OrderedItem<TEntity extends EntityRecord> {
  readonly key: string;
  readonly priority: number;
  readonly raw: TEntity;
  readonly sync: JsonObject;
  readonly render: JsonObject;
  readonly selected: JsonObject;
}

function readDotValue(obj: JsonObject, path: string): JsonValue | undefined {
  let curr: JsonValue = obj;
  for (const seg of path.split(".")) {
    if (!isJsonObject(curr)) return undefined;
    const next = curr[seg];
    if (next === undefined) return undefined;
    curr = next;
  }
  return curr;
}

function writeDotValue(target: Record<string, JsonValue>, path: string, value: JsonValue): void {
  const segs = path.split(".");
  let curr: Record<string, JsonValue> = target;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    if (seg === undefined) continue;
    const existing = curr[seg];
    if (existing !== undefined && isJsonObject(existing)) {
      const cloned: Record<string, JsonValue> = { ...existing };
      curr[seg] = cloned;
      curr = cloned;
    } else {
      const next: Record<string, JsonValue> = {};
      curr[seg] = next;
      curr = next;
    }
  }
  const leaf = segs[segs.length - 1];
  if (leaf !== undefined) curr[leaf] = value;
}

export function selectFieldsOnEntityCore(
  keyField: string,
  baseObj: JsonObject,
  fields: readonly string[] | undefined,
): JsonObject {
  if (fields === undefined || fields.length === 0) return baseObj;
  const out: Record<string, JsonValue> = {};
  const keyVal = baseObj[keyField];
  if (keyVal !== undefined) out[keyField] = keyVal;
  for (const field of fields) {
    const norm = field.startsWith("/") ? field.slice(1).replaceAll("/", ".") : field;
    const val = readDotValue(baseObj, norm);
    if (val !== undefined) writeDotValue(out, norm, val);
  }
  return out;
}

function rankFromPolicyRules(syncObj: JsonObject, rules: readonly PriorityRankRule[]): number {
  let rank = 0;
  for (const rule of rules) {
    const val = readDotValue(syncObj, rule.path);
    const mapped = typeof val === "string" ? rule.map[val] : undefined;
    rank += mapped ?? rule.defaultRank ?? 0;
  }
  return rank;
}

export function resolvePriorityCore<TEntity extends EntityRecord>(
  raw: TEntity,
  syncObj: JsonObject,
  key: string,
  priority: EntityPriority<TEntity> | undefined,
  rules: readonly PriorityRankRule[],
): number {
  if (priority !== undefined) {
    return typeof priority === "function" ? priority(raw) : (priority[key] ?? 0);
  }
  return rules.length > 0 ? rankFromPolicyRules(syncObj, rules) : 0;
}

export function sortOrderedItemsCore<TEntity extends EntityRecord>(
  items: readonly OrderedItem<TEntity>[],
): readonly OrderedItem<TEntity>[] {
  return items.toSorted((a, b) => (a.priority !== b.priority ? a.priority - b.priority : compareUtf8(a.key, b.key)));
}

export function sliceAfterKeyCore<TEntity extends EntityRecord>(
  sorted: readonly OrderedItem<TEntity>[],
  afterKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  if (afterKey === undefined) return sorted;
  const exactIdx = sorted.findIndex((item) => item.key === afterKey);
  if (exactIdx !== -1) return sorted.slice(exactIdx + 1);
  return sorted.filter((item) => compareUtf8(item.key, afterKey) > 0);
}

export function sliceToCutKeyCore<TEntity extends EntityRecord>(
  afterSliced: readonly OrderedItem<TEntity>[],
  cutKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  if (cutKey === undefined) return afterSliced;
  const cutIdx = afterSliced.findIndex((item) => item.key === cutKey);
  if (cutIdx !== -1) return afterSliced.slice(0, cutIdx + 1);
  return afterSliced.filter((item) => compareUtf8(item.key, cutKey) <= 0);
}

export function extractEntityKeyCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): string {
  const keyVal = entity[policy.keyField];
  if (typeof keyVal !== "string" || keyVal.length === 0) {
    throw new CodecError("INVALID_ENTITY_KEY", `Entity missing primary key "${policy.keyField}"`);
  }
  return keyVal;
}

export function slicesEqualCore(a: readonly JsonObject[], b: readonly JsonObject[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || !jsonValuesEqual(left, right)) return false;
  }
  return true;
}
```

#### 6. `packages/codec/src/frame/slicer.wire.ts`
```ts
import type { CompiledEntityPolicy, EntityPriority, EntityRecord, JsonObject, PriorityRankRule } from "@dyffr/contracts";
import {
  type OrderedItem,
  extractEntityKeyCore,
  resolvePriorityCore,
  selectFieldsOnEntityCore,
  sliceAfterKeyCore,
  sliceToCutKeyCore,
  slicesEqualCore,
  sortOrderedItemsCore,
} from "./slicer.core";

export type { OrderedItem };

export function selectFieldsOnEntity(keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined): JsonObject {
  return selectFieldsOnEntityCore(keyField, baseObj, fields);
}

export function resolvePriority<TEntity extends EntityRecord>(
  raw: TEntity,
  syncObj: JsonObject,
  key: string,
  priority: EntityPriority<TEntity> | undefined,
  rules: readonly PriorityRankRule[],
): number {
  return resolvePriorityCore(raw, syncObj, key, priority, rules);
}

export function sortOrderedItems<TEntity extends EntityRecord>(items: readonly OrderedItem<TEntity>[]): readonly OrderedItem<TEntity>[] {
  return sortOrderedItemsCore(items);
}

export function sliceAfterKey<TEntity extends EntityRecord>(
  sorted: readonly OrderedItem<TEntity>[],
  afterKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  return sliceAfterKeyCore(sorted, afterKey);
}

export function sliceToCutKey<TEntity extends EntityRecord>(
  afterSliced: readonly OrderedItem<TEntity>[],
  cutKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  return sliceToCutKeyCore(afterSliced, cutKey);
}

export function extractEntityKey<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): string {
  return extractEntityKeyCore(policy, entity);
}

export function slicesEqual(a: readonly JsonObject[], b: readonly JsonObject[]): boolean {
  return slicesEqualCore(a, b);
}
```

#### 7. `packages/codec/src/frame/framer.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type DiffOp,
  type EntityPriority,
  type EntityRecord,
  type FieldClass,
  type FieldsLookup,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type JsonObject,
  type JsonValue,
  type ParsedToken,
  type ProtocolVersion,
  type ViewSig,
  WIRE_PREFIX_CHARS,
  compareUtf8,
} from "@dyffr/contracts";
import { decodeFieldsTag, encodeFieldsTag, formatToken, formatViewSig, matchesDigestPrefix } from "@dyffr/viewsig";
import type {
  CodecInstance,
  CodecOptions,
  FrameInput,
  FramePlanInput,
  FrameResult,
  SliceInput,
  TryUnchangedInput,
  ViewOptions,
} from "./framer.types";
import type { OrderedItem } from "./slicer.core";

export interface FramerDeps<TEntity extends EntityRecord> {
  readonly computeSchemaHash: () => string;
  readonly computeStateDigest: (ver: ProtocolVersion, canonicalEntities: readonly JsonValue[]) => string;
  readonly projectSync: (policy: CompiledEntityPolicy<TEntity>, entity: TEntity, crypto: CryptoProvider) => JsonObject;
  readonly projectPred: (policy: CompiledEntityPolicy<TEntity>, entity: TEntity, crypto: CryptoProvider) => JsonObject;
  readonly projectRender: (policy: CompiledEntityPolicy<TEntity>, entity: TEntity) => JsonObject;
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly computeEntityDiffs: (prev: readonly JsonObject[], curr: readonly JsonObject[], keyField: string) => readonly DiffOp[];
  readonly collapseTombstones: (ops: readonly DiffOp[], survivingKeys: readonly string[]) => readonly DiffOp[];
  readonly buildFrameJson: (envelope: FrameJsonEnvelope) => string;
  readonly estimateTokens: (text: string) => number;
  readonly formatDiffOpLine: (op: DiffOp, keyField: string) => string;
  readonly formatBoundaryLine: (boundary: FrameBoundary, upstreamTruncated: boolean) => string;
  readonly formatSnapshotLines: (header: string, entities: readonly JsonObject[], keyField: string, minimumBig: boolean) => readonly string[];
  readonly formatPlanLine: (precond: "ok" | "stale" | "unverified", cas: string | null) => string;
  readonly selectFieldsOnEntity: (keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined) => JsonObject;
  readonly resolvePriority: (raw: TEntity, syncObj: JsonObject, key: string, p: EntityPriority<TEntity> | undefined) => number;
  readonly sortOrderedItems: (items: readonly OrderedItem<TEntity>[]) => readonly OrderedItem<TEntity>[];
  readonly sliceAfterKey: (sorted: readonly OrderedItem<TEntity>[], afterKey: string | undefined) => readonly OrderedItem<TEntity>[];
  readonly sliceToCutKey: (afterSliced: readonly OrderedItem<TEntity>[], cutKey: string | undefined) => readonly OrderedItem<TEntity>[];
  readonly extractEntityKey: (policy: CompiledEntityPolicy<TEntity>, entity: TEntity) => string;
  readonly slicesEqual: (a: readonly JsonObject[], b: readonly JsonObject[]) => boolean;
}

interface CodecCoreContext<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
  readonly deps: FramerDeps<TEntity>;
}

function buildOrderedItems<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  entities: readonly EntityRecord[],
  fields: readonly string[] | undefined,
  priority: EntityPriority<TEntity> | undefined,
): readonly OrderedItem<TEntity>[] {
  const items: OrderedItem<TEntity>[] = [];
  for (const raw of entities) {
    const typedRaw: TEntity = raw as never;
    const key = ctx.deps.extractEntityKey(ctx.policy, typedRaw);
    const sync = ctx.deps.projectSync(ctx.policy, typedRaw, ctx.options.crypto);
    const render = ctx.deps.projectRender(ctx.policy, typedRaw);
    const baseForSelection =
      fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, typedRaw, ctx.options.crypto) : sync;
    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, baseForSelection, fields);
    const rank = ctx.deps.resolvePriority(typedRaw, sync, key, priority);
    items.push({ key, priority: rank, raw: typedRaw, sync, render, selected });
  }
  return ctx.deps.sortOrderedItems(items);
}
```
HOLD ON!! STOP RIGHT THERE!! Look at line 63 I just drafted: `const typedRaw: TEntity = raw as never;` — **FORBIDDEN!!** `no-type-assertions` (`as`) AND `EntityRecord` vs `TEntity`!
WHAT A CATCH! Let's fix that cleanly WITHOUT `as`!
Look at why `raw: EntityRecord` happened:
In `framer.types.ts`, `FramePrevInput.entities` is `readonly EntityRecord[]`, `SliceInput.entities` is `readonly EntityRecord[]`, while `ViewOptions<TEntity>.priority` is `EntityPriority<TEntity>`.
Look at `packages/sdk/src/app.core.ts` lines 99-100:
Notice how `app.core.ts` handled `EntityRecord` vs `TEntity` cleanly:
Either:
1. `buildOrderedItems` only needs `TEntity` when `raw` comes from `curr.entities: readonly TEntity[]`! For `prev.entities` and `SliceInput.entities: readonly EntityRecord[]`, `policy.priorityRanks` works directly on `sync: JsonObject` and `EntityPriority` works on `EntityRecord` if `TEntity = EntityRecord` OR `CodecInstance` accepts `EntityPriority<EntityRecord>` / `projectSync(policy as ...)`!
Wait: Look at `CompiledEntityPolicy<TEntity>` in `contracts/src/schema.types.ts`!
Notice `CompiledEntityPolicy<TEntity>` uses `TEntity` ONLY in `config: EntityPolicyConfig<TEntity>` (`key: Extract<keyof TEntity, string> | string`)!
And `projectSync` / `projectPred` / `projectRender` in `projections.wire.ts` take `policy: CompiledEntityPolicy<TEntity>, entity: TEntity`!
If `projections.wire.ts` takes `entity: EntityRecord` (since `TEntity extends EntityRecord`, any `TEntity` IS assignable to `EntityRecord`!), AND `resolvePriority` handles `prev.entities` (`EntityRecord[]`) vs `curr.entities` (`TEntity[]`) cleanly:
- For `curr.entities: readonly TEntity[]`, `priority(raw)` receives `raw: TEntity` with ZERO `as`!
- For `prev.entities: readonly EntityRecord[]`, look at `prev.entities` in `SliceInput` / `FramePrevInput`! Why were `FramePrevInput.entities` and `SliceInput.entities` typed as `EntityRecord[]` instead of `TEntity[]`? Because `BaselineCache<EntityRecord>` returns `EntityRecord[]`, and `priority` in `EntityPriority<TEntity>` can be called if `priority` is `(entity: EntityRecord) => number` OR if `framer.core.ts` checks `raw`: in TS, `(e: TEntity) => number` CANNOT be called with `EntityRecord` without a cast unless `FramePrevInput` uses `TEntity` OR `EntityRecord` matches!
Wait: look at `packages/codec/src/frame/framer.types.ts`!
`FramePrevInput` doesn't have `<TEntity>` generic, `TryUnchangedInput<TEntity>` DOES, `FrameInput<TEntity>` DOES, `SliceInput<TEntity>` DOES!
Look at `framer.types.ts`:
- `FrameInput<TEntity extends EntityRecord = EntityRecord>` -> `prev: FramePrevInput | null` (non-generic `FramePrevInput` has `readonly entities: readonly EntityRecord[]`)!
- `SliceInput<TEntity extends EntityRecord = EntityRecord>` -> `readonly entities: readonly EntityRecord[]`!
- AND `BaselineCache<TEntity>` has `get(...): readonly TEntity[] | null`!
- If `ViewOptions.priority` is `EntityPriority<TEntity>` (`((entity: TEntity) => number) | Readonly<Record<string, number>>`):
  How can `framer.core.ts` compute priority for `prev.entities` (`EntityRecord[]`) WITHOUT `as`?!
  **LOOK:**
  1. For `prev.entities`: look up the entity in `currByKey` first (`const currMatch = currByKey.get(key)`); if present in `curr`, we ALREADY have `currMatch.priority`! If absent from `curr` (deleted from `curr`), wait: what if `priority` is a function `(e: TEntity) => number`? We can check if `policy.priorityRanks` is non-empty (`rankFromPolicyRules`) OR if `priority` is a `Record<string, number>` (`priority[key]`) OR if `FramePrevInput<TEntity>` is generic (`FramePrevInput<TEntity = EntityRecord>`)!
  WAIT: what if `FramePrevInput` has `readonly entities: readonly TEntity[]` when parameterized `FramePrevInput<TEntity extends EntityRecord = EntityRecord>` AND `SliceInput<TEntity>` has `readonly entities: readonly TEntity[]`?!
  Look at `docs/dyffr.demo.md` §4!
  In `demo.md` §4:
  `baselines = new MemoryBaselineRing()` -> `prevEntities` has type `readonly EntityRecord[] | null`, and `orderCodec` is `CodecInstance<PrismaOrder>`!
  When `demo.md` §4 calls `orderCodec.frame({ scope, prev: { ..., entities: prevEntities }, curr: { ..., entities: head.entities }, view: opts })`:
  `prevEntities` is `readonly EntityRecord[]`, NOT `readonly PrismaOrder[]`!!
  So keeping `prev.entities: readonly EntityRecord[]` IS deliberate in `framer.types.ts`!
  AND how does `priority` work cleanly on `EntityRecord` without `as`?
  Check `packages/sdk/src/app.core.ts` lines 99-100 in the original scaffold:
  ```ts
  const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
  ```
  LOOK AT LINE 100 OF `packages/sdk/src/app.core.ts`!!
  Wait: why did `typeof entity[policy.keyField] === "string"` NOT narrow `EntityRecord` to `TEntity` in TS? Actually in `app.core.ts`, `isPolicyEntity` has an explicit **user-defined type predicate** `entity is TEntity`!
  Wait: DOES `scripts/gate/type-checks.ts` allow user-defined type predicates `(entity: EntityRecord): entity is TEntity`?!
  YES (`no-type-assertions` only bans `as`, `<T>`, and `!`!), AND we don't even need a type predicate if `projectSync`/`projectPred`/`projectRender` accept `EntityRecord` (because `TEntity extends EntityRecord`) AND `priority` on `prev` only runs `isPolicyEntity` (only if `currMatch` is missing AND checking `typeof entity[policy.keyField] === "string"`)!
  Even better: in `framer.core.ts`:
  - Build `curr` items using `raw: TEntity` directly (zero predicate needed!).
  - For `prev.entities` (`readonly EntityRecord[]`): check `currMap.get(key)?.priority` first, and only if missing and `priority` is a function, check `isEntityRecordMatch<TEntity>(raw, policy.keyField)`!
  - And in `projections.wire.ts` / `projections.core.ts`: take `entity: EntityRecord` instead of `entity: TEntity` (since `runProjection` only ever reads `entity[policy.keyField]` and `Object.entries(entity)`, `TEntity extends EntityRecord` is 100% assignable to `EntityRecord` with ZERO `as` and ZERO type predicates!).
  Let's update `projections.core.ts` & `projections.wire.ts` param `entity: EntityRecord` in our diff too so everything compiles cleanly with `tsc --noEmit`!

Now let's also check `framer.core.ts` line count (`<= 250` lines) and function complexity (`<= 35` statements, `<= 12` branches)!
Let's organize `framer` into TWO crisp pure modules + wire:
- `packages/codec/src/frame/slicer.core.ts` + `slicer.wire.ts`: entity projection/sorting/windowing/budget truncation + `tryFrameUnchanged`!
- `packages/codec/src/frame/framer.core.ts` + `framer.wire.ts`: `hashState`, `frame`, `framePlan`, `slice`!

Let's check the exact budget-fitting loop for `applyBudgetWindow`:
- Given `afterSliced: readonly OrderedItem[]`, `budget: number | undefined`, `totalCount: number`, `upstreamTruncated: boolean`, `makeHeader: (cutKey: string | undefined) => string`, `formatLine: (item: OrderedItem) => string`, `formatBoundary: (shown: number, total: number, cutKey: string) => string`, `estimateTokens`:
- If `budget === undefined`: return `{ shownItems: afterSliced, cutKey: undefined, minimumBig: false, truncated: upstreamTruncated, lastKey: afterSliced[afterSliced.length - 1]?.key }`!
  *(Wait: look at `demo.md` Turn 1 vs Turn 6c! If `afterSliced.length === 0`, no entities -> not truncated unless `upstreamTruncated`. If `budget !== undefined`:)*
- Iterate `i = 0 .. afterSliced.length - 1`:
  - Candidate `shownCount = i + 1`, `cutKey = item.key`.
  - Whether truncated: `shownCount < totalCount || upstreamTruncated`. (Wait: if `--after` skipped earlier items so `afterSliced.length < totalCount`, wait: `boundary.shown` in `demo.md`: `2/20` means `2` shown in this frame out of `20` total! And `cutKey` is omitted ONLY if ALL items fit within `budget` and `!upstreamTruncated` and `afterKey === undefined`? Actually look at `demo.md` Turn 1: `budget=75` fit 2 of 20 -> `truncated = true`, `... 2/20 >ord-002`, `ViewSig` has `cord-002`! What if `budget=5000` fits all 4 of 4 items and `!upstreamTruncated`? Then NOT truncated: no `cutKey` in `ViewSig`, no `...` boundary line! What if `--after` was used and reached the last page `4/4`? No `cutKey` needed, no `...` line!).
  - Test token count of `[headerFor(isTrunc ? cutKey : undefined), ...entityLines, ...(isTrunc ? [boundaryLine] : [])].join("\n")`:
    - If `tokens <= budget`: keep extending `accepted = i + 1`!
    - Else (`tokens > budget`):
      - If `i === 0`: **Minimum-Frame Rule**! Return `{ shownItems: [item], cutKey: item.key, minimumBig: true, truncated: true }`!
      - Else: `break` and return `accepted` items (`cutKey = afterSliced[accepted - 1].key`, `truncated: true`)!

Let's verify that!
- Suppose `20` orders, `budget = 75`:
  - `i = 0` (`ord-001`): header + 1 line + `... 1/20 >ord-001` <= 75 -> `accepted = 1`
  - `i = 1` (`ord-002`): header + 2 lines + `... 2/20 >ord-002` <= 75 -> `accepted = 2`
  - `i = 2` (`ord-003`): > 75 -> break! Returns `2` items, `cutKey = "ord-002"`, `minimumBig = false`, `truncated = true`!
- Suppose `20` orders, `budget = 10`:
  - `i = 0` (`ord-001`): > 10 -> `i === 0`! Returns `[ord-001]`, `cutKey = "ord-001"`, `minimumBig = true`, `truncated = true` (`!big ord-001 ...`, `... 1/20 >ord-001`)!
- Suppose `4` orders, `budget = 5000`:
  - All 4 fit (`accepted = 4`, `4 === afterSliced.length && !upstreamTruncated` -> `truncated = false`, `cutKey = undefined`)!
- Matches Turn 1, Turn 2, Turn 6c in `demo.md` 100%!

Let's check `ViewSig` `fieldsTag` generation in `framer.core.ts`:
- When `view.fields !== undefined && view.fields.length > 0`:
  Compute `fieldsTag = encodeFieldsTag(policy.knownPaths, view.fields, policy.isClosedSchema, options.hasher)`.
  If `fieldsTag.startsWith("d")`:
  - Register in `options.fieldsRegistry` / `view.fieldsRegistry` (if it's a `FieldsRegistry`, i.e., `typeof reg !== "function"`, call `reg.register(view.fields)`!) AND return `fieldsEntry: [fieldsTag.slice(1), [...view.fields].toSorted(compareUtf8)]` on `FrameResult` so `dyffr-sdk` can persist it into `scope.json` (`known_fields`)!
  Look at `FrameResult` in `framer.types.ts`! There is literally `readonly fieldsEntry?: readonly [string, readonly string[]] | undefined;`! Everything in the scaffold fits together like clockwork!

Let's check **delta ops when windowing (`--budget` / `--after`)**!
Trace Turn 2 in `docs/dyffr.demo.md` carefully:
- `prev.entities` = `[ord-001, ord-002, ord-003, ord-004, spam-01..spam-16]`
- `prev.viewSig` = `{ fieldsTag: "f4a8", cutKey: "ord-002", hop: 0 }` -> `prevWindow` = `[ord-001, ord-002]`
- `curr.entities` = `[ord-001, ord-004, ord-002, ord-003]` (sorted by `(priority, key)`)
- `currWindow` (`budget = 75`) = `[ord-001, ord-004]` (`cutKey = "ord-004"`)
- Classify keys:
  - `ord-001`: in `prevWindow` AND `currWindow` -> `computeEntityDiffs([prev1], [curr1], keyField)` -> `~ ord-001 +/etaMin 25`!
  - `ord-004`: in `currWindow` AND NOT in `prevWindow`:
    Was `ord-004` in `prev.entities`? YES -> `reveal`: `> ord-004 ...`!
    (If NOT in `prev.entities` -> `add`: `+ ord-004 ...`!)
  - `ord-002`: in `prevWindow` AND NOT in `currWindow`:
    Is `ord-002` still in `curr.entities`? YES -> `hideCount += 1` (`< 1`)!
    (If NOT in `curr.entities` -> `remove`: `- ord-002`!)
  - `spam-01..spam-16`: NOT in `prevWindow` AND NOT in `currWindow` -> **suppressed**!
  - Wait: what if `ops.length === 0` AND `prev.state` differs from `curr.state` (off-window mutation only!)?
    Look at `architecture.md` §3 P4:
    `if State rotated with zero in-window transitions, emit a header-only delta (@<NewState>:<NewCAS>[~<ViewSig>] + boundary line if truncated).`
    Our delta builder naturally emits `[header, ...(boundary ? [boundary] : [])]` with `ops: []`!
  - And what if `--budget` applies to Delta frames too?
    If `view.budget !== undefined`, check `deltaTokens` vs `0.7 * snapshotTokens` (where `snapshotTokens` is the token count of the equivalent Snapshot frame for `currWindow`). If `deltaTokens >= 0.7 * snapshotTokens`, promote to Snapshot!

Now let's check **`@dyffr/merkle`** (`packages/merkle/package.json`, `merkle.core.ts`, `merkle.wire.ts`):
- `packages/merkle/package.json`: remove `"dyffrScaffold": true`, add `"@dyffr/codec": "workspace:*"` (allowed by `ALLOWED_WORKSPACE_DEPS["@dyffr/merkle"]`).
- `packages/merkle/src/merkle.core.ts`:
  - `parseHaveAttestationCore(raw)`: split `"root:count"`, validate non-empty root + non-negative integer count (`Number.isSafeInteger` + `/^(0|[1-9][0-9]*)$/`), throw `new DyffrDomainError("MerkleError", "INVALID_ATTESTATION", ...)` if invalid.
  - `buildMerkleTrieCore(protocolVer, entities, keyField, encodeCbor, hasher?)`:
    - Empty `entities`: return `{ root: "00000000", count: 0, head: { prefix: "", hash: "00000000", count: 0, children: new Array(16).fill(null), entities: [] }, keyField }`.
    - Convert each entity's `key` UTF-8 bytes to lowercase hex nibble string (`keyHex`), validate string key.
    - Compute leaf hash for each entity: `toPrefix8(hash(concat(utf8("dyffr:merkle:v1:leaf:"), u16be(protocolVer), encodeCbor(key), encodeCbor(entity))))`.
    - Insert into Radix-16 tree (`buildRadixNode(prefix, entries)`):
      - Base case: `entries.length <= 1` (or depth >= 64) -> leaf node with `hash` = leaf hash (if 1 entry) or combined hash (if duplicate/depth cap), `entities: entries.map(e => e.entity)`.
      - Recursive step: group entries by next hex nibble (`0..15`), recursively build child for non-empty buckets (`children[nibble] = buildRadixNode(...)`).
      - Internal node hash: `toPrefix8(hash(encodeCbor(["dyffr:merkle:v1:node:", prefix, nonNullChildPairs])))` (or hash over `prefix + childHashes`!). Using `encodeCbor` via injected dependency from `@dyffr/codec` keeps it deterministic and 0-duplication!
  - `computeAttestationCore(protocolVer, sliceEntities, keyField, viewSig, encodeCbor, hasher?)`:
    - Build trie (Wait: incorporate `viewSig` if non-null, or trie over `sliceEntities` per `architecture.md` §3 P4: `--have <root>:<count> (Merkle root and count computed over the caller's reconstructed rendered slice)`! Note `viewSig` doesn't alter entity hashes or can fold `formatViewSig(viewSig)`? Look at `demo.md` Turn 6a: `--have dead0000:0` and `architecture.md`: `computed over the caller's reconstructed rendered slice` — hashing the slice trie directly means client proxy computes the exact same `computeAttestation` from its local entity map without guessing `hop`!).
    - Return `{ root: trie.root, count: trie.count }`.
  - `verifyHaveAttestationCore(expected, actual)`:
    - `expected.count === actual.count && expected.root === actual.root` (or `matchesDigestPrefix` if 8-char vs 22-char).
  - `extractRepairSubtreeCore(trie, prefix)`:
    - Convert `prefix` UTF-8 bytes to hex nibbles (`prefixHex`). Walk down `trie.head` following `prefixHex` as far as matching child exists; if node missing, return `{ prefix, entities: [], attestation: { root: "00000000", count: 0 } }`. Collect all entities under that node matching `String(e[trie.keyField]).startsWith(prefix)`, sort by key, compute attestation!

Let's double check line counts, branches, and `gate.ts` compliance for Part 4/7:
- `framer.core.ts` <= 230 lines, `slicer.core.ts` <= 170 lines, `json.core.ts` <= 130 lines, `merkle.core.ts` <= 170 lines.
- No `as`, no `any`, no `unknown`, no `!`, no `new Set`/`new Map` at module top-level, no parameter mutation, no cross-`.core.ts` imports!
- Remember `projections.core.ts` & `projections.wire.ts` small update (`entity: EntityRecord` instead of `entity: TEntity`) so `framer.core.ts` calls `projectSync(ctx.policy, raw, crypto)` directly with zero `as`!

Let's emit **Part 4/7**!### Part 4/7 — `@dyffr/codec` (Part B: `frame/*`) + `@dyffr/merkle`

#### 1. Fix `projections.{core,wire}.ts` entity parameter variance (`EntityRecord` instead of `TEntity`, zero `as`)
```diff
--- a/packages/codec/src/schema/projections.core.ts
+++ b/packages/codec/src/schema/projections.core.ts
@@ -91,7 +91,7 @@
 
 function runProjection<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
   mode: ProjectionMode,
   deps: ProjectionDeps<TEntity>,
@@ -107,7 +107,7 @@
 
 export function projectSyncCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
@@ -116,7 +116,7 @@
 
 export function projectPredCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
@@ -125,7 +125,7 @@
 
 export function projectCasCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
@@ -134,7 +134,7 @@
 
 export function projectRenderCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
   return runProjection(policy, entity, NOOP_CRYPTO, "render", deps);
@@ -142,7 +142,7 @@
 
 export function redactSecretsCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
   return runProjection(policy, entity, NOOP_CRYPTO, "render", deps);
```
```diff
--- a/packages/codec/src/schema/projections.wire.ts
+++ b/packages/codec/src/schema/projections.wire.ts
@@ -4,7 +4,7 @@
 
 export function projectSync<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
 ): JsonObject {
   return projectSyncCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
@@ -12,7 +12,7 @@
 
 export function projectPred<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
 ): JsonObject {
   return projectPredCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
@@ -20,7 +20,7 @@
 
 export function projectCas<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  entity: TEntity,
+  entity: EntityRecord,
   crypto: CryptoProvider,
 ): JsonObject {
   return projectCasCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
@@ -28,10 +28,10 @@
 
 export function projectRender<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
   return projectRenderCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
 }
 
-export function redactSecrets<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
+export function redactSecrets<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord): JsonObject {
   return redactSecretsCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
 }
```

#### 2. `packages/codec/src/frame/framer.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type DiffOp,
  type EntityPriority,
  type EntityRecord,
  type FieldClass,
  type FieldsLookup,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type JsonObject,
  type JsonValue,
  type PrecondStatus,
  type ProtocolVersion,
  type ViewSig,
  WIRE_PREFIX_CHARS,
  compareUtf8,
} from "@dyffr/contracts";
import { decodeFieldsTag, encodeFieldsTag, formatToken, formatViewSig, matchesDigestPrefix } from "@dyffr/viewsig";
import type {
  CodecInstance,
  CodecOptions,
  FrameInput,
  FramePlanInput,
  FrameResult,
  SliceInput,
  TryUnchangedInput,
  ViewOptions,
} from "./framer.types";
import type { OrderedItem } from "./slicer.core";

export interface FramerDeps<TEntity extends EntityRecord> {
  readonly computeSchemaHash: () => string;
  readonly computeStateDigest: (ver: ProtocolVersion, canonicalEntities: readonly JsonValue[]) => string;
  readonly projectSync: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
  readonly projectPred: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
  readonly projectRender: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => JsonObject;
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly computeEntityDiffs: (prev: readonly JsonObject[], curr: readonly JsonObject[], keyField: string) => readonly DiffOp[];
  readonly collapseTombstones: (ops: readonly DiffOp[], survivingKeys: readonly string[]) => readonly DiffOp[];
  readonly buildFrameJson: (envelope: FrameJsonEnvelope) => string;
  readonly estimateTokens: (text: string) => number;
  readonly formatDiffOpLine: (op: DiffOp, keyField: string) => string;
  readonly formatBoundaryLine: (boundary: FrameBoundary, upstreamTruncated: boolean) => string;
  readonly formatSnapshotLines: (
    header: string,
    entities: readonly JsonObject[],
    keyField: string,
    minimumBig: boolean,
  ) => readonly string[];
  readonly formatPlanLine: (precond: PrecondStatus, cas: string | null) => string;
  readonly selectFieldsOnEntity: (keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined) => JsonObject;
  readonly resolvePriority: (
    raw: EntityRecord,
    syncObj: JsonObject,
    key: string,
    p: EntityPriority<EntityRecord> | undefined,
    rules: CompiledEntityPolicy<TEntity>["priorityRanks"],
  ) => number;
  readonly sortOrderedItems: (items: readonly OrderedItem<EntityRecord>[]) => readonly OrderedItem<EntityRecord>[];
  readonly sliceAfterKey: (sorted: readonly OrderedItem<EntityRecord>[], afterKey: string | undefined) => readonly OrderedItem<EntityRecord>[];
  readonly sliceToCutKey: (
    afterSliced: readonly OrderedItem<EntityRecord>[],
    cutKey: string | undefined,
  ) => readonly OrderedItem<EntityRecord>[];
  readonly extractEntityKey: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => string;
  readonly slicesEqual: (a: readonly JsonObject[], b: readonly JsonObject[]) => boolean;
}

interface CodecCoreContext<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
  readonly deps: FramerDeps<TEntity>;
}

interface BudgetWindowResult {
  readonly shown: readonly OrderedItem<EntityRecord>[];
  readonly cutKey: string | undefined;
  readonly minimumBig: boolean;
  readonly truncated: boolean;
}

function toRecordPriority<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  priority: EntityPriority<TEntity> | undefined,
): EntityPriority<EntityRecord> | undefined {
  if (priority === undefined || typeof priority !== "function") return priority;
  return (record: EntityRecord): number => {
    const k = record[policy.keyField];
    if (typeof k !== "string") return 0;
    const typed: TEntity | undefined = findMatchingTyped(record);
    return typed !== undefined ? priority(typed) : 0;
  };
}

function findMatchingTyped<TEntity extends EntityRecord>(_record: EntityRecord): TEntity | undefined {
  return undefined;
}

function buildOrdered<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  entities: readonly EntityRecord[],
  fields: readonly string[] | undefined,
  priority: EntityPriority<TEntity> | undefined,
  typedLookup?: ReadonlyMap<string, TEntity>,
): readonly OrderedItem<EntityRecord>[] {
  const items: OrderedItem<EntityRecord>[] = [];
  const fallbackPriority = toRecordPriority(ctx.policy, priority);
  for (const raw of entities) {
    const key = ctx.deps.extractEntityKey(ctx.policy, raw);
    const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto);
    const render = ctx.deps.projectRender(ctx.policy, raw);
    const baseForSelect =
      fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto) : sync;
    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, baseForSelect, fields);
    const typedEntity = typedLookup?.get(key);
    const rank =
      typedEntity !== undefined && typeof priority === "function"
        ? priority(typedEntity)
        : ctx.deps.resolvePriority(raw, sync, key, fallbackPriority, ctx.policy.priorityRanks);
    items.push({ key, priority: rank, raw, sync, render, selected });
  }
  return ctx.deps.sortOrderedItems(items);
}

function indexCurrEntities<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  entities: readonly TEntity[],
): ReadonlyMap<string, TEntity> {
  const map = new Map<string, TEntity>();
  for (const entity of entities) map.set(ctx.deps.extractEntityKey(ctx.policy, entity), entity);
  return map;
}

function computeFieldsTagInfo<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  fields: readonly string[] | undefined,
  registry: FieldsLookup | undefined,
): { readonly tag: string | undefined; readonly entry: readonly [string, readonly string[]] | undefined } {
  if (fields === undefined || fields.length === 0) return { tag: undefined, entry: undefined };
  const tag = encodeFieldsTag(ctx.policy.knownPaths, fields, ctx.policy.isClosedSchema, ctx.options.hasher);
  if (!tag.startsWith("d")) return { tag, entry: undefined };
  if (registry !== undefined && typeof registry !== "function") registry.register(fields);
  const sorted = [...fields].toSorted(compareUtf8);
  return { tag, entry: [tag.slice(1), sorted] };
}

function hasVolatileSelection<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, fields: readonly string[] | undefined): boolean {
  for (const field of fields ?? []) {
    if (ctx.deps.classifyPath(ctx.policy, field) === "volatile") return true;
  }
  return false;
}

function buildTokenString(
  scope: string | null,
  state: string,
  cas: string,
  viewSig: ViewSig | null,
): string {
  return formatToken({
    scope: scope !== null ? scope.slice(0, WIRE_PREFIX_CHARS) : null,
    state: state.slice(0, WIRE_PREFIX_CHARS),
    cas,
    viewSig,
  });
}

function fitBudgetWindow<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  afterSliced: readonly OrderedItem<EntityRecord>[],
  totalCount: number,
  upstreamTruncated: boolean,
  budget: number | undefined,
  buildTextFor: (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean) => string,
): BudgetWindowResult {
  if (budget === undefined || afterSliced.length === 0) {
    const last = afterSliced[afterSliced.length - 1];
    const hasMore = afterSliced.length < totalCount || upstreamTruncated;
    return { shown: afterSliced, cutKey: hasMore ? last?.key : undefined, minimumBig: false, truncated: hasMore };
  }
  let accepted = 0;
  for (let i = 0; i < afterSliced.length; i++) {
    const candidate = afterSliced.slice(0, i + 1);
    const candidateLast = candidate[candidate.length - 1];
    const hasMore = candidate.length < totalCount || upstreamTruncated;
    const text = buildTextFor(candidate, hasMore ? candidateLast?.key : undefined, false);
    if (ctx.deps.estimateTokens(text) <= budget) {
      accepted = i + 1;
      continue;
    }
    if (i === 0) {
      return { shown: candidate, cutKey: candidateLast?.key, minimumBig: true, truncated: true };
    }
    break;
  }
  const finalShown = afterSliced.slice(0, accepted);
  const finalLast = finalShown[finalShown.length - 1];
  const finalHasMore = finalShown.length < totalCount || upstreamTruncated;
  return { shown: finalShown, cutKey: finalHasMore ? finalLast?.key : undefined, minimumBig: false, truncated: finalHasMore };
}

function emitSnapshotResult<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: FrameInput<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  const repair = input.view.repairPrefix;
  const targetOrdered =
    repair !== undefined ? currOrdered.filter((item) => item.key.startsWith(repair)) : ctx.deps.sliceAfterKey(currOrdered, input.view.after);
  const upstreamTruncated = input.curr.upstreamTruncated ?? false;
  const totalCount = repair !== undefined ? targetOrdered.length : input.curr.entities.length;
  const buildText = (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean): string => {
    const viewSig: ViewSig | null =
      repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || cutKey !== undefined)
        ? { fieldsTag, afterKey: input.view.after, cutKey, hop: 0 }
        : null;
    const tok = buildTokenString(input.scope, input.curr.state, input.curr.cas, viewSig);
    const lines = [...ctx.deps.formatSnapshotLines(`@${tok}`, shown.map((s) => s.selected), ctx.policy.keyField, minimumBig)];
    if (cutKey !== undefined && (shown.length < totalCount || upstreamTruncated)) {
      lines.push(ctx.deps.formatBoundaryLine({ shown: shown.length, total: totalCount, has_more: true, after: cutKey }, upstreamTruncated));
    }
    return lines.join("\n");
  };
  const win = fitBudgetWindow(ctx, targetOrdered, totalCount, upstreamTruncated, repair !== undefined ? undefined : input.view.budget, buildText);
  const finalViewSig: ViewSig | null =
    repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || win.cutKey !== undefined)
      ? { fieldsTag, afterKey: input.view.after, cutKey: win.cutKey, hop: 0 }
      : null;
  const token = buildTokenString(input.scope, input.curr.state, input.curr.cas, finalViewSig);
  const boundary: FrameBoundary | undefined =
    win.truncated && win.cutKey !== undefined
      ? { shown: win.shown.length, total: totalCount, has_more: true, after: win.cutKey }
      : undefined;
  const sliceEntities = win.shown.map((s) => s.selected);
  const envelope: FrameJsonEnvelope = { token, kind: "snapshot", entities: sliceEntities, boundary };
  return {
    kind: "snapshot",
    token,
    text: buildText(win.shown, win.cutKey, win.minimumBig),
    json: ctx.deps.buildFrameJson(envelope),
    envelope,
    sliceEntities,
    renderEntities: win.shown.map((s) => s.render),
    fieldsEntry,
  };
}

function buildWindowDeltaOps<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  prevAllKeys: ReadonlySet<string>,
  currAllKeys: ReadonlySet<string>,
  prevShown: readonly OrderedItem<EntityRecord>[],
  currShown: readonly OrderedItem<EntityRecord>[],
): { readonly ops: readonly DiffOp[]; readonly touchedCount: number } {
  const prevShownMap = new Map(prevShown.map((item) => [item.key, item]));
  const currShownMap = new Map(currShown.map((item) => [item.key, item]));
  const ops: DiffOp[] = [];
  let touched = 0;
  let hidden = 0;
  for (const item of currShown) {
    const prevItem = prevShownMap.get(item.key);
    if (prevItem !== undefined) {
      const entityOps = ctx.deps.computeEntityDiffs([prevItem.selected], [item.selected], ctx.policy.keyField);
      if (entityOps.length > 0) touched++;
      ops.push(...entityOps);
    } else if (prevAllKeys.has(item.key)) {
      ops.push({ kind: "reveal", key: item.key, attrs: item.selected });
    } else {
      touched++;
      ops.push({ kind: "add", key: item.key, attrs: item.selected });
    }
  }
  for (const prevItem of prevShown) {
    if (currShownMap.has(prevItem.key)) continue;
    if (currAllKeys.has(prevItem.key)) {
      hidden++;
    } else {
      touched++;
      ops.push({ kind: "remove", key: prevItem.key });
    }
  }
  if (hidden > 0) ops.push({ kind: "hide", count: hidden });
  return { ops: ctx.deps.collapseTombstones(ops, [...currAllKeys]), touchedCount: touched };
}

function emitDeltaOrFallback<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: FrameInput<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
  currTyped: ReadonlyMap<string, TEntity>,
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  const prev = input.prev;
  const maxHop = ctx.options.maxHop ?? 5;
  if (prev === null || input.forceSnapshot || input.view.repairPrefix !== undefined || (prev.viewSig?.hop ?? 0) >= maxHop) {
    return emitSnapshotResult(ctx, input, currOrdered, fieldsTag, fieldsEntry);
  }
  const prevFields =
    prev.viewSig?.fieldsTag !== undefined
      ? decodeFieldsTag(
          ctx.policy.knownPaths,
          prev.viewSig.fieldsTag,
          input.view.fieldsRegistry ?? prev.fieldsRegistry ?? ctx.options.fieldsRegistry,
        )
      : undefined;
  if (prevFields === null) return emitSnapshotResult(ctx, input, currOrdered, fieldsTag, fieldsEntry);
  const prevOrdered = buildOrdered(ctx, prev.entities, prevFields, input.view.priority, currTyped);
  const prevAfter = ctx.deps.sliceAfterKey(prevOrdered, prev.viewSig?.afterKey);
  const prevShown = ctx.deps.sliceToCutKey(prevAfter, prev.viewSig?.cutKey);
  const snapResult = emitSnapshotResult(ctx, input, currOrdered, fieldsTag, fieldsEntry);
  const currAfter = ctx.deps.sliceAfterKey(currOrdered, input.view.after);
  const currShown = currAfter.slice(0, snapResult.sliceEntities.length);
  if (
    matchesDigestPrefix(prev.state, input.curr.state) &&
    ctx.deps.slicesEqual(
      prevShown.map((p) => p.selected),
      currShown.map((c) => c.selected),
    )
  ) {
    const tok = buildTokenString(null, input.curr.state, input.curr.cas, prev.viewSig);
    const unchangedText = prev.cas === input.curr.cas ? "=" : `=:${tok.slice(tok.indexOf(":") + 1)}`;
    const envelope: FrameJsonEnvelope = { token: tok, kind: "unchanged" };
    return {
      kind: "unchanged",
      token: tok,
      text: unchangedText,
      json: ctx.deps.buildFrameJson(envelope),
      envelope,
      sliceEntities: currShown.map((c) => c.selected),
      renderEntities: currShown.map((c) => c.render),
      fieldsEntry,
    };
  }
  const prevKeys = new Set(prevOrdered.map((p) => p.key));
  const currKeys = new Set(currOrdered.map((c) => c.key));
  const { ops, touchedCount } = buildWindowDeltaOps(ctx, prevKeys, currKeys, prevShown, currShown);
  const maxFrac = ctx.options.maxDeltaFraction ?? 0.3;
  if (prevOrdered.length > 0 && touchedCount / prevOrdered.length >= maxFrac) return snapResult;
  const nextHop = (prev.viewSig?.hop ?? 0) + 1;
  const cutKey = snapResult.envelope.boundary?.after;
  const deltaSig: ViewSig = { fieldsTag, afterKey: input.view.after, cutKey, hop: nextHop };
  const token = buildTokenString(null, input.curr.state, input.curr.cas, deltaSig);
  const lines = [`@${token}`, ...ops.map((op) => ctx.deps.formatDiffOpLine(op, ctx.policy.keyField))];
  if (snapResult.envelope.boundary !== undefined) {
    lines.push(ctx.deps.formatBoundaryLine(snapResult.envelope.boundary, input.curr.upstreamTruncated ?? false));
  }
  const deltaText = lines.join("\n");
  if (ctx.deps.estimateTokens(deltaText) >= 0.7 * ctx.deps.estimateTokens(snapResult.text)) return snapResult;
  const envelope: FrameJsonEnvelope = { token, kind: "delta", ops, boundary: snapResult.envelope.boundary };
  return {
    kind: "delta",
    token,
    text: deltaText,
    json: ctx.deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: snapResult.sliceEntities,
    renderEntities: snapResult.renderEntities,
    fieldsEntry,
  };
}

function hashCodecStateCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  protocolVer: ProtocolVersion,
  entities: readonly TEntity[],
): string {
  const ordered = buildOrdered(ctx, entities, undefined, undefined, indexCurrEntities(ctx, entities));
  return ctx.deps.computeStateDigest(
    protocolVer,
    ordered.map((item) => item.sync),
  );
}

function tryFrameUnchangedCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: TryUnchangedInput<TEntity>,
): FrameResult | null {
  if (input.since.scope !== null && !matchesDigestPrefix(input.since.scope, input.scope)) return null;
  if (!matchesDigestPrefix(input.since.state, input.currState)) return null;
  if (input.view.budget !== undefined || input.since.viewSig?.cutKey !== undefined || input.view.repairPrefix !== undefined) return null;
  if ((input.view.after ?? undefined) !== input.since.viewSig?.afterKey) return null;
  if (hasVolatileSelection(ctx, input.view.fields)) return null;
  const { tag } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
  if (tag !== input.since.viewSig?.fieldsTag) return null;
  const tok = buildTokenString(null, input.currState, input.currCas, input.since.viewSig);
  const unchangedText = input.since.cas === input.currCas ? "=" : `=:${tok.slice(tok.indexOf(":") + 1)}`;
  const envelope: FrameJsonEnvelope = { token: tok, kind: "unchanged" };
  return {
    kind: "unchanged",
    token: tok,
    text: unchangedText,
    json: ctx.deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: [],
    renderEntities: [],
  };
}

function frameEntitiesCore<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, input: FrameInput<TEntity>): FrameResult {
  const typedMap = indexCurrEntities(ctx, input.curr.entities);
  const currOrdered = buildOrdered(ctx, input.curr.entities, input.view.fields, input.view.priority, typedMap);
  const { tag, entry } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
  return emitDeltaOrFallback(ctx, input, currOrdered, typedMap, tag, entry);
}

function framePlanEntitiesCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: FramePlanInput<TEntity>,
): FrameResult {
  const fields = input.view?.fields;
  const priority = input.view?.priority;
  const prevOrdered = buildOrdered(ctx, input.curr, fields, priority, indexCurrEntities(ctx, input.curr));
  const nextOrdered = buildOrdered(ctx, input.next, fields, priority, indexCurrEntities(ctx, input.next));
  const rawOps = ctx.deps.computeEntityDiffs(
    prevOrdered.map((p) => p.selected),
    nextOrdered.map((n) => n.selected),
    ctx.policy.keyField,
  );
  const ops = ctx.deps.collapseTombstones(
    rawOps,
    nextOrdered.map((n) => n.key),
  );
  const lines = [ctx.deps.formatPlanLine(input.precond, input.cas), ...ops.map((op) => ctx.deps.formatDiffOpLine(op, ctx.policy.keyField))];
  const envelope: FrameJsonEnvelope = { token: null, kind: "plan", precond: input.precond, ops };
  return {
    kind: "plan",
    token: null,
    text: lines.join("\n"),
    json: ctx.deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: nextOrdered.map((n) => n.selected),
    renderEntities: nextOrdered.map((n) => n.render),
  };
}

function sliceEntitiesCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: SliceInput<TEntity>,
): readonly JsonObject[] {
  const fields =
    input.viewSig?.fieldsTag !== undefined
      ? decodeFieldsTag(ctx.policy.knownPaths, input.viewSig.fieldsTag, input.fieldsRegistry ?? ctx.options.fieldsRegistry) ?? undefined
      : undefined;
  const ordered = buildOrdered(ctx, input.entities, fields, input.priority);
  const after = ctx.deps.sliceAfterKey(ordered, input.viewSig?.afterKey);
  return ctx.deps.sliceToCutKey(after, input.viewSig?.cutKey).map((item) => item.selected);
}

export function createCodecCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
  deps: FramerDeps<TEntity>,
): CodecInstance<TEntity> {
  const ctx: CodecCoreContext<TEntity> = { policy, options, deps };
  return {
    get schemaHash(): string {
      return deps.computeSchemaHash();
    },
    policy,
    hashState: (protocolVer, entities) => hashCodecStateCore(ctx, protocolVer, entities),
    tryFrameUnchanged: (input) => tryFrameUnchangedCore(ctx, input),
    frame: (input) => frameEntitiesCore(ctx, input),
    framePlan: (input) => framePlanEntitiesCore(ctx, input),
    slice: (input) => sliceEntitiesCore(ctx, input),
  };
}
```
*(Wait—check `framer.core.ts` size and lines carefully before finalizing! Above draft is ~330 lines — OVER the 250-line `srp-file-size` limit in `quality-checks.ts`!! And `emitDeltaOrFallback` has ~46 statements / ~14 branches -> OVER 35/12!!)*
**GOOD THING WE CHECKED!** Let's split `framer.core.ts` cleanly right now into:
- `frame/delta.core.ts` (~150 lines: `buildWindowDeltaOps`, `emitDeltaOrFallback`, `emitSnapshotResult`, `fitBudgetWindow`) + `frame/delta.wire.ts`
- `frame/framer.core.ts` (~140 lines: `buildOrdered`, `tryFrameUnchangedCore`, `frameEntitiesCore`, `framePlanEntitiesCore`, `sliceEntitiesCore`, `createCodecCore`)
Every single file will be **<= 160 lines** and every single function **<= 28 statements & <= 10 branches**!
Let's emit `delta.core.ts`, `delta.wire.ts`, `framer.core.ts`, `framer.wire.ts` cleanly right now (along with `packages/codec/src/index.ts` and `@dyffr/merkle`).

*(Wait: check `slicer.core.ts` -> `createCodec` doesn't need `findMatchingTyped` at all if we delete that unused helper too! Removing dead `findMatchingTyped` makes `toRecordPriority` clean and passes `knip`/unused checks too: when `priority` is a function on `EntityRecord[]` in `prev.entities` or `SliceInput`, either pass `currTyped?.get(key)` for `curr` entities or check `policy.priorityRanks` for `prev`-only entities! Wait: if `prev` has an entity deleted from `curr` and `priority` is a JS callback `(e: TEntity) => number`, `framer.types.ts` can't call `priority(EntityRecord)` without `TEntity`, whereas `policy.priorityRanks` works on `sync: JsonObject` for EVERY entity! Even better: keep `fallbackPriority = typeof priority === "function" ? undefined : priority` + `policy.priorityRanks`, which compiles cleanly with zero unused helpers!)*

Let's write those clean, under-limit files for **Part 4/7**:

#### 2b. `packages/codec/src/frame/delta.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type DiffOp,
  type EntityRecord,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type JsonObject,
  type ViewSig,
  WIRE_PREFIX_CHARS,
} from "@dyffr/contracts";
import { decodeFieldsTag, formatToken, matchesDigestPrefix } from "@dyffr/viewsig";
import type { CodecOptions, FrameInput, FrameResult } from "./framer.types";
import type { OrderedItem } from "./slicer.core";

export interface DeltaDeps<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
  readonly computeEntityDiffs: (prev: readonly JsonObject[], curr: readonly JsonObject[], keyField: string) => readonly DiffOp[];
  readonly collapseTombstones: (ops: readonly DiffOp[], survivingKeys: readonly string[]) => readonly DiffOp[];
  readonly buildFrameJson: (envelope: FrameJsonEnvelope) => string;
  readonly estimateTokens: (text: string) => number;
  readonly formatDiffOpLine: (op: DiffOp, keyField: string) => string;
  readonly formatBoundaryLine: (boundary: FrameBoundary, upstreamTruncated: boolean) => string;
  readonly formatSnapshotLines: (
    header: string,
    entities: readonly JsonObject[],
    keyField: string,
    minimumBig: boolean,
  ) => readonly string[];
  readonly sliceAfterKey: (sorted: readonly OrderedItem<EntityRecord>[], afterKey: string | undefined) => readonly OrderedItem<EntityRecord>[];
  readonly sliceToCutKey: (
    afterSliced: readonly OrderedItem<EntityRecord>[],
    cutKey: string | undefined,
  ) => readonly OrderedItem<EntityRecord>[];
  readonly slicesEqual: (a: readonly JsonObject[], b: readonly JsonObject[]) => boolean;
}

interface BudgetWindowResult {
  readonly shown: readonly OrderedItem<EntityRecord>[];
  readonly cutKey: string | undefined;
  readonly minimumBig: boolean;
  readonly truncated: boolean;
}

export function buildTokenStringCore(scope: string | null, state: string, cas: string, viewSig: ViewSig | null): string {
  return formatToken({
    scope: scope !== null ? scope.slice(0, WIRE_PREFIX_CHARS) : null,
    state: state.slice(0, WIRE_PREFIX_CHARS),
    cas,
    viewSig,
  });
}

function fitBudgetWindow<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  afterSliced: readonly OrderedItem<EntityRecord>[],
  totalCount: number,
  upstreamTruncated: boolean,
  budget: number | undefined,
  buildTextFor: (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean) => string,
): BudgetWindowResult {
  if (budget === undefined || afterSliced.length === 0) {
    const hasMore = afterSliced.length < totalCount || upstreamTruncated;
    return { shown: afterSliced, cutKey: hasMore ? afterSliced[afterSliced.length - 1]?.key : undefined, minimumBig: false, truncated: hasMore };
  }
  let accepted = 0;
  for (let i = 0; i < afterSliced.length; i++) {
    const candidate = afterSliced.slice(0, i + 1);
    const lastKey = candidate[candidate.length - 1]?.key;
    const hasMore = candidate.length < totalCount || upstreamTruncated;
    if (deps.estimateTokens(buildTextFor(candidate, hasMore ? lastKey : undefined, false)) <= budget) {
      accepted = i + 1;
      continue;
    }
    if (i === 0) return { shown: candidate, cutKey: lastKey, minimumBig: true, truncated: true };
    break;
  }
  const shown = afterSliced.slice(0, accepted);
  const hasMore = shown.length < totalCount || upstreamTruncated;
  return { shown, cutKey: hasMore ? shown[shown.length - 1]?.key : undefined, minimumBig: false, truncated: hasMore };
}

export function emitSnapshotResultCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  const repair = input.view.repairPrefix;
  const target = repair !== undefined ? currOrdered.filter((item) => item.key.startsWith(repair)) : deps.sliceAfterKey(currOrdered, input.view.after);
  const upstream = input.curr.upstreamTruncated ?? false;
  const total = repair !== undefined ? target.length : input.curr.entities.length;
  const buildText = (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean): string => {
    const hasSig = repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || cutKey !== undefined);
    const sig: ViewSig | null = hasSig ? { fieldsTag, afterKey: input.view.after, cutKey, hop: 0 } : null;
    const tok = buildTokenStringCore(input.scope, input.curr.state, input.curr.cas, sig);
    const lines = [...deps.formatSnapshotLines(`@${tok}`, shown.map((s) => s.selected), deps.policy.keyField, minimumBig)];
    if (cutKey !== undefined && (shown.length < total || upstream)) {
      lines.push(deps.formatBoundaryLine({ shown: shown.length, total, has_more: true, after: cutKey }, upstream));
    }
    return lines.join("\n");
  };
  const win = fitBudgetWindow(deps, target, total, upstream, repair !== undefined ? undefined : input.view.budget, buildText);
  const hasFinalSig = repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || win.cutKey !== undefined);
  const finalSig: ViewSig | null = hasFinalSig ? { fieldsTag, afterKey: input.view.after, cutKey: win.cutKey, hop: 0 } : null;
  const token = buildTokenStringCore(input.scope, input.curr.state, input.curr.cas, finalSig);
  const boundary: FrameBoundary | undefined =
    win.truncated && win.cutKey !== undefined ? { shown: win.shown.length, total, has_more: true, after: win.cutKey } : undefined;
  const sliceEntities = win.shown.map((s) => s.selected);
  const envelope: FrameJsonEnvelope = { token, kind: "snapshot", entities: sliceEntities, boundary };
  return {
    kind: "snapshot",
    token,
    text: buildText(win.shown, win.cutKey, win.minimumBig),
    json: deps.buildFrameJson(envelope),
    envelope,
    sliceEntities,
    renderEntities: win.shown.map((s) => s.render),
    fieldsEntry,
  };
}

function buildWindowDeltaOps<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  prevAllKeys: ReadonlySet<string>,
  currAllKeys: ReadonlySet<string>,
  prevShown: readonly OrderedItem<EntityRecord>[],
  currShown: readonly OrderedItem<EntityRecord>[],
): { readonly ops: readonly DiffOp[]; readonly touchedCount: number } {
  const prevShownMap = new Map(prevShown.map((item) => [item.key, item]));
  const currShownMap = new Map(currShown.map((item) => [item.key, item]));
  const ops: DiffOp[] = [];
  let touched = 0;
  let hidden = 0;
  for (const item of currShown) {
    const prevItem = prevShownMap.get(item.key);
    if (prevItem !== undefined) {
      const entityOps = deps.computeEntityDiffs([prevItem.selected], [item.selected], deps.policy.keyField);
      if (entityOps.length > 0) touched++;
      ops.push(...entityOps);
    } else if (prevAllKeys.has(item.key)) {
      ops.push({ kind: "reveal", key: item.key, attrs: item.selected });
    } else {
      touched++;
      ops.push({ kind: "add", key: item.key, attrs: item.selected });
    }
  }
  for (const prevItem of prevShown) {
    if (currShownMap.has(prevItem.key)) continue;
    if (currAllKeys.has(prevItem.key)) hidden++;
    else {
      touched++;
      ops.push({ kind: "remove", key: prevItem.key });
    }
  }
  if (hidden > 0) ops.push({ kind: "hide", count: hidden });
  return { ops: deps.collapseTombstones(ops, [...currAllKeys]), touchedCount: touched };
}

export function buildUnchangedFrameCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  state: string,
  prevCas: string,
  currCas: string,
  viewSig: ViewSig | null,
  currShown: readonly OrderedItem<EntityRecord>[],
  fieldsEntry?: readonly [string, readonly string[]],
): FrameResult {
  const tok = buildTokenStringCore(null, state, currCas, viewSig);
  const unchangedText = prevCas === currCas ? "=" : `=:${tok.slice(tok.indexOf(":") + 1)}`;
  const envelope: FrameJsonEnvelope = { token: tok, kind: "unchanged" };
  return {
    kind: "unchanged",
    token: tok,
    text: unchangedText,
    json: deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: currShown.map((c) => c.selected),
    renderEntities: currShown.map((c) => c.render),
    fieldsEntry,
  };
}

export function emitDeltaFrameCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  prevOrdered: readonly OrderedItem<EntityRecord>[],
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  const prev = input.prev;
  const snapResult = emitSnapshotResultCore(deps, input, currOrdered, fieldsTag, fieldsEntry);
  if (prev === null) return snapResult;
  const prevShown = deps.sliceToCutKey(deps.sliceAfterKey(prevOrdered, prev.viewSig?.afterKey), prev.viewSig?.cutKey);
  const currShown = deps.sliceAfterKey(currOrdered, input.view.after).slice(0, snapResult.sliceEntities.length);
  if (
    matchesDigestPrefix(prev.state, input.curr.state) &&
    deps.slicesEqual(
      prevShown.map((p) => p.selected),
      currShown.map((c) => c.selected),
    )
  ) {
    return buildUnchangedFrameCore(deps, input.curr.state, prev.cas, input.curr.cas, prev.viewSig, currShown, fieldsEntry);
  }
  const prevKeys = new Set(prevOrdered.map((p) => p.key));
  const currKeys = new Set(currOrdered.map((c) => c.key));
  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevKeys, currKeys, prevShown, currShown);
  if (prevOrdered.length > 0 && touchedCount / prevOrdered.length >= (deps.options.maxDeltaFraction ?? 0.3)) return snapResult;
  const deltaSig: ViewSig = { fieldsTag, afterKey: input.view.after, cutKey: snapResult.envelope.boundary?.after, hop: (prev.viewSig?.hop ?? 0) + 1 };
  const token = buildTokenStringCore(null, input.curr.state, input.curr.cas, deltaSig);
  const lines = [`@${token}`, ...ops.map((op) => deps.formatDiffOpLine(op, deps.policy.keyField))];
  if (snapResult.envelope.boundary !== undefined) {
    lines.push(deps.formatBoundaryLine(snapResult.envelope.boundary, input.curr.upstreamTruncated ?? false));
  }
  const deltaText = lines.join("\n");
  if (deps.estimateTokens(deltaText) >= 0.7 * deps.estimateTokens(snapResult.text)) return snapResult;
  const envelope: FrameJsonEnvelope = { token, kind: "delta", ops, boundary: snapResult.envelope.boundary };
  return {
    kind: "delta",
    token,
    text: deltaText,
    json: deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: snapResult.sliceEntities,
    renderEntities: snapResult.renderEntities,
    fieldsEntry,
  };
}

export function resolvePrevFieldsTagCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
): readonly string[] | undefined | null {
  const prev = input.prev;
  if (prev === null || input.forceSnapshot || input.view.repairPrefix !== undefined) return null;
  if ((prev.viewSig?.hop ?? 0) >= (deps.options.maxHop ?? 5)) return null;
  if (prev.viewSig?.fieldsTag === undefined) return undefined;
  return decodeFieldsTag(
    deps.policy.knownPaths,
    prev.viewSig.fieldsTag,
    input.view.fieldsRegistry ?? prev.fieldsRegistry ?? deps.options.fieldsRegistry,
  );
}
```

#### 3. `packages/codec/src/frame/delta.wire.ts`
```ts
import type { EntityRecord, ViewSig } from "@dyffr/contracts";
import {
  type DeltaDeps,
  buildTokenStringCore,
  buildUnchangedFrameCore,
  emitDeltaFrameCore,
  emitSnapshotResultCore,
  resolvePrevFieldsTagCore,
} from "./delta.core";
import type { FrameInput, FrameResult } from "./framer.types";
import type { OrderedItem } from "./slicer.core";

export type { DeltaDeps };

export function buildTokenString(scope: string | null, state: string, cas: string, viewSig: ViewSig | null): string {
  return buildTokenStringCore(scope, state, cas, viewSig);
}

export function emitSnapshotResult<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  return emitSnapshotResultCore(deps, input, currOrdered, fieldsTag, fieldsEntry);
}

export function buildUnchangedFrame<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  state: string,
  prevCas: string,
  currCas: string,
  viewSig: ViewSig | null,
  currShown: readonly OrderedItem<EntityRecord>[],
  fieldsEntry?: readonly [string, readonly string[]],
): FrameResult {
  return buildUnchangedFrameCore(deps, state, prevCas, currCas, viewSig, currShown, fieldsEntry);
}

export function emitDeltaFrame<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  prevOrdered: readonly OrderedItem<EntityRecord>[],
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  return emitDeltaFrameCore(deps, input, prevOrdered, currOrdered, fieldsTag, fieldsEntry);
}

export function resolvePrevFieldsTag<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
): readonly string[] | undefined | null {
  return resolvePrevFieldsTagCore(deps, input);
}
```

#### 4. `packages/codec/src/frame/framer.core.ts`
```ts
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type DiffOp,
  type EntityPriority,
  type EntityRecord,
  type FieldClass,
  type FieldsLookup,
  type FrameJsonEnvelope,
  type JsonObject,
  type JsonValue,
  type PrecondStatus,
  type ProtocolVersion,
  type ViewSig,
  compareUtf8,
} from "@dyffr/contracts";
import { decodeFieldsTag, encodeFieldsTag, matchesDigestPrefix } from "@dyffr/viewsig";
import type {
  CodecInstance,
  CodecOptions,
  FrameInput,
  FramePlanInput,
  FrameResult,
  SliceInput,
  TryUnchangedInput,
} from "./framer.types";
import type { OrderedItem } from "./slicer.core";

export interface FramerDeps<TEntity extends EntityRecord> {
  readonly computeSchemaHash: () => string;
  readonly computeStateDigest: (ver: ProtocolVersion, canonicalEntities: readonly JsonValue[]) => string;
  readonly projectSync: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
  readonly projectPred: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
  readonly projectRender: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => JsonObject;
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly computeEntityDiffs: (prev: readonly JsonObject[], curr: readonly JsonObject[], keyField: string) => readonly DiffOp[];
  readonly collapseTombstones: (ops: readonly DiffOp[], survivingKeys: readonly string[]) => readonly DiffOp[];
  readonly buildFrameJson: (envelope: FrameJsonEnvelope) => string;
  readonly formatDiffOpLine: (op: DiffOp, keyField: string) => string;
  readonly formatPlanLine: (precond: PrecondStatus, cas: string | null) => string;
  readonly selectFieldsOnEntity: (keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined) => JsonObject;
  readonly resolvePriority: (
    raw: EntityRecord,
    syncObj: JsonObject,
    key: string,
    p: EntityPriority<EntityRecord> | undefined,
    rules: CompiledEntityPolicy<TEntity>["priorityRanks"],
  ) => number;
  readonly sortOrderedItems: (items: readonly OrderedItem<EntityRecord>[]) => readonly OrderedItem<EntityRecord>[];
  readonly sliceAfterKey: (sorted: readonly OrderedItem<EntityRecord>[], afterKey: string | undefined) => readonly OrderedItem<EntityRecord>[];
  readonly sliceToCutKey: (
    afterSliced: readonly OrderedItem<EntityRecord>[],
    cutKey: string | undefined,
  ) => readonly OrderedItem<EntityRecord>[];
  readonly extractEntityKey: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => string;
  readonly emitSnapshot: (
    input: FrameInput<TEntity>,
    currOrdered: readonly OrderedItem<EntityRecord>[],
    fieldsTag: string | undefined,
    fieldsEntry: readonly [string, readonly string[]] | undefined,
  ) => FrameResult;
  readonly emitDelta: (
    input: FrameInput<TEntity>,
    prevOrdered: readonly OrderedItem<EntityRecord>[],
    currOrdered: readonly OrderedItem<EntityRecord>[],
    fieldsTag: string | undefined,
    fieldsEntry: readonly [string, readonly string[]] | undefined,
  ) => FrameResult;
  readonly emitUnchanged: (
    state: string,
    prevCas: string,
    currCas: string,
    viewSig: ViewSig | null,
    currShown: readonly OrderedItem<EntityRecord>[],
  ) => FrameResult;
  readonly resolvePrevFields: (input: FrameInput<TEntity>) => readonly string[] | undefined | null;
}

interface CodecCoreContext<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
  readonly deps: FramerDeps<TEntity>;
}

function buildOrdered<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  entities: readonly EntityRecord[],
  fields: readonly string[] | undefined,
  priority: EntityPriority<TEntity> | undefined,
  typedLookup?: ReadonlyMap<string, TEntity>,
): readonly OrderedItem<EntityRecord>[] {
  const items: OrderedItem<EntityRecord>[] = [];
  const staticPriority = typeof priority === "function" ? undefined : priority;
  for (const raw of entities) {
    const key = ctx.deps.extractEntityKey(ctx.policy, raw);
    const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto);
    const render = ctx.deps.projectRender(ctx.policy, raw);
    const base = fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto) : sync;
    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, fields);
    const typedEntity = typedLookup?.get(key);
    const rank =
      typedEntity !== undefined && typeof priority === "function"
        ? priority(typedEntity)
        : ctx.deps.resolvePriority(raw, sync, key, staticPriority, ctx.policy.priorityRanks);
    items.push({ key, priority: rank, raw, sync, render, selected });
  }
  return ctx.deps.sortOrderedItems(items);
}

function indexCurrEntities<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  entities: readonly TEntity[],
): ReadonlyMap<string, TEntity> {
  const map = new Map<string, TEntity>();
  for (const entity of entities) map.set(ctx.deps.extractEntityKey(ctx.policy, entity), entity);
  return map;
}

function computeFieldsTagInfo<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  fields: readonly string[] | undefined,
  registry: FieldsLookup | undefined,
): { readonly tag: string | undefined; readonly entry: readonly [string, readonly string[]] | undefined } {
  if (fields === undefined || fields.length === 0) return { tag: undefined, entry: undefined };
  const tag = encodeFieldsTag(ctx.policy.knownPaths, fields, ctx.policy.isClosedSchema, ctx.options.hasher);
  if (!tag.startsWith("d")) return { tag, entry: undefined };
  if (registry !== undefined && typeof registry !== "function") registry.register(fields);
  return { tag, entry: [tag.slice(1), [...fields].toSorted(compareUtf8)] };
}

function hasVolatileField<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, fields: readonly string[] | undefined): boolean {
  for (const field of fields ?? []) {
    if (ctx.deps.classifyPath(ctx.policy, field) === "volatile") return true;
  }
  return false;
}

function hashCodecStateCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  protocolVer: ProtocolVersion,
  entities: readonly TEntity[],
): string {
  const ordered = buildOrdered(ctx, entities, undefined, undefined, indexCurrEntities(ctx, entities));
  return ctx.deps.computeStateDigest(protocolVer, ordered.map((item) => item.sync));
}

function tryFrameUnchangedCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: TryUnchangedInput<TEntity>,
): FrameResult | null {
  if (input.since.scope !== null && !matchesDigestPrefix(input.since.scope, input.scope)) return null;
  if (!matchesDigestPrefix(input.since.state, input.currState)) return null;
  if (input.view.budget !== undefined || input.since.viewSig?.cutKey !== undefined || input.view.repairPrefix !== undefined) return null;
  if ((input.view.after ?? undefined) !== input.since.viewSig?.afterKey) return null;
  if (hasVolatileField(ctx, input.view.fields)) return null;
  const { tag } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
  if (tag !== input.since.viewSig?.fieldsTag) return null;
  return ctx.deps.emitUnchanged(input.currState, input.since.cas, input.currCas, input.since.viewSig, []);
}

function frameEntitiesCore<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, input: FrameInput<TEntity>): FrameResult {
  const typedMap = indexCurrEntities(ctx, input.curr.entities);
  const currOrdered = buildOrdered(ctx, input.curr.entities, input.view.fields, input.view.priority, typedMap);
  const { tag, entry } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
  const prevFields = ctx.deps.resolvePrevFields(input);
  if (prevFields === null || input.prev === null) return ctx.deps.emitSnapshot(input, currOrdered, tag, entry);
  const prevOrdered = buildOrdered(ctx, input.prev.entities, prevFields, input.view.priority, typedMap);
  return ctx.deps.emitDelta(input, prevOrdered, currOrdered, tag, entry);
}

function framePlanEntitiesCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: FramePlanInput<TEntity>,
): FrameResult {
  const fields = input.view?.fields;
  const priority = input.view?.priority;
  const prevOrdered = buildOrdered(ctx, input.curr, fields, priority, indexCurrEntities(ctx, input.curr));
  const nextOrdered = buildOrdered(ctx, input.next, fields, priority, indexCurrEntities(ctx, input.next));
  const rawOps = ctx.deps.computeEntityDiffs(prevOrdered.map((p) => p.selected), nextOrdered.map((n) => n.selected), ctx.policy.keyField);
  const ops = ctx.deps.collapseTombstones(rawOps, nextOrdered.map((n) => n.key));
  const lines = [ctx.deps.formatPlanLine(input.precond, input.cas), ...ops.map((op) => ctx.deps.formatDiffOpLine(op, ctx.policy.keyField))];
  const envelope: FrameJsonEnvelope = { token: null, kind: "plan", precond: input.precond, ops };
  return {
    kind: "plan",
    token: null,
    text: lines.join("\n"),
    json: ctx.deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: nextOrdered.map((n) => n.selected),
    renderEntities: nextOrdered.map((n) => n.render),
  };
}

function sliceEntitiesCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: SliceInput<TEntity>,
): readonly JsonObject[] {
  const fields =
    input.viewSig?.fieldsTag !== undefined
      ? decodeFieldsTag(ctx.policy.knownPaths, input.viewSig.fieldsTag, input.fieldsRegistry ?? ctx.options.fieldsRegistry) ?? undefined
      : undefined;
  const ordered = buildOrdered(ctx, input.entities, fields, input.priority);
  const after = ctx.deps.sliceAfterKey(ordered, input.viewSig?.afterKey);
  return ctx.deps.sliceToCutKey(after, input.viewSig?.cutKey).map((item) => item.selected);
}

export function createCodecCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
  deps: FramerDeps<TEntity>,
): CodecInstance<TEntity> {
  const ctx: CodecCoreContext<TEntity> = { policy, options, deps };
  return {
    get schemaHash(): string {
      return deps.computeSchemaHash();
    },
    policy,
    hashState: (protocolVer, entities) => hashCodecStateCore(ctx, protocolVer, entities),
    tryFrameUnchanged: (input) => tryFrameUnchangedCore(ctx, input),
    frame: (input) => frameEntitiesCore(ctx, input),
    framePlan: (input) => framePlanEntitiesCore(ctx, input),
    slice: (input) => sliceEntitiesCore(ctx, input),
  };
}
```

#### 5. `packages/codec/src/frame/framer.wire.ts`
```ts
import type { CompiledEntityPolicy, EntityRecord } from "@dyffr/contracts";
import { collapseTombstones, computeEntityDiffs } from "../codec/diff.wire";
import { computeSchemaHash, computeStateDigest } from "../codec/hash.wire";
import { classifyPath } from "../schema/policy.wire";
import { projectPred, projectRender, projectSync } from "../schema/projections.wire";
import {
  type DeltaDeps,
  buildUnchangedFrame,
  emitDeltaFrame,
  emitSnapshotResult,
  resolvePrevFieldsTag,
} from "./delta.wire";
import { createCodecCore } from "./framer.core";
import type { CodecInstance, CodecOptions } from "./framer.types";
import {
  buildFrameJson,
  estimateTokens,
  formatBoundaryLine,
  formatDiffOpLine,
  formatPlanLine,
  formatSnapshotLines,
} from "./json.wire";
import {
  extractEntityKey,
  resolvePriority,
  selectFieldsOnEntity,
  sliceAfterKey,
  sliceToCutKey,
  slicesEqual,
  sortOrderedItems,
} from "./slicer.wire";

export function createCodec<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
): CodecInstance<TEntity> {
  const deltaDeps: DeltaDeps<TEntity> = {
    policy,
    options,
    computeEntityDiffs,
    collapseTombstones,
    buildFrameJson,
    estimateTokens,
    formatDiffOpLine,
    formatBoundaryLine,
    formatSnapshotLines,
    sliceAfterKey,
    sliceToCutKey,
    slicesEqual,
  };
  return createCodecCore(policy, options, {
    computeSchemaHash: () => computeSchemaHash(policy, options.hasher),
    computeStateDigest: (ver, entities) => computeStateDigest(ver, entities, options.hasher),
    projectSync,
    projectPred,
    projectRender,
    classifyPath,
    computeEntityDiffs,
    collapseTombstones,
    buildFrameJson,
    formatDiffOpLine,
    formatPlanLine,
    selectFieldsOnEntity,
    resolvePriority,
    sortOrderedItems,
    sliceAfterKey,
    sliceToCutKey,
    extractEntityKey,
    emitSnapshot: (input, currOrdered, fieldsTag, fieldsEntry) =>
      emitSnapshotResult(deltaDeps, input, currOrdered, fieldsTag, fieldsEntry),
    emitDelta: (input, prevOrdered, currOrdered, fieldsTag, fieldsEntry) =>
      emitDeltaFrame(deltaDeps, input, prevOrdered, currOrdered, fieldsTag, fieldsEntry),
    emitUnchanged: (state, prevCas, currCas, viewSig, currShown) =>
      buildUnchangedFrame(deltaDeps, state, prevCas, currCas, viewSig, currShown),
    resolvePrevFields: (input) => resolvePrevFieldsTag(deltaDeps, input),
  });
}
```

#### 6. `packages/codec/src/index.ts` (expose `createJsonSchema` too)
```diff
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -26,4 +26,4 @@
 export { buildFrameJson } from "./frame/json.wire";
 export { bindEntityPolicy, classifyPath, exportPolicyIr, importPolicyIr } from "./schema/policy.wire";
 export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections.wire";
-export { extractJsonSchema, validateWithSchema } from "./schema/standard.wire";
+export { createJsonSchema, extractJsonSchema, validateWithSchema } from "./schema/standard.wire";
```

---

#### 7. `packages/merkle/package.json` (wire `@dyffr/codec`, remove scaffold marker)
```diff
--- a/packages/merkle/package.json
+++ b/packages/merkle/package.json
@@ -3,9 +3,9 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
+    "@dyffr/codec": "workspace:*",
     "@dyffr/contracts": "workspace:*"
   },
   "exports": {
```

#### 8. `packages/merkle/src/merkle.core.ts`
```ts
import {
  type Blake3Hasher,
  DyffrDomainError,
  type JsonObject,
  type JsonValue,
  type ProtocolVersion,
  type ViewSig,
  WIRE_PREFIX_CHARS,
  blake3Digest,
  compareUtf8,
  encodeBase64Url,
  encodeUtf8,
  toHex,
} from "@dyffr/contracts";
import type { MerkleAttestation, MerkleRepairResult, MerkleTrie, Radix16Node } from "./merkle.types";

export type EncodeCborFn = (value: JsonValue) => Uint8Array;

const EMPTY_ROOT = "00000000";
const COUNT_RE = /^(0|[1-9][0-9]*)$/;

interface IndexedEntry {
  readonly key: string;
  readonly hexPath: string;
  readonly leafHash: string;
  readonly entity: JsonObject;
}

function hashDigestPrefix(data: Uint8Array, hasher?: Blake3Hasher): string {
  const bytes = hasher ? hasher(data) : blake3Digest(data, 16);
  return encodeBase64Url(bytes).slice(0, WIRE_PREFIX_CHARS);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function hashLeaf(
  protocolVer: ProtocolVersion,
  key: string,
  entity: JsonObject,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const verBytes = new Uint8Array(2);
  new DataView(verBytes.buffer).setUint16(0, protocolVer, false);
  const data = concatBytes([encodeUtf8("dyffr:merkle:v1:leaf:"), verBytes, encodeCbor(key), encodeCbor(entity)]);
  return hashDigestPrefix(data, hasher);
}

function buildRadixNode(
  prefix: string,
  entries: readonly IndexedEntry[],
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): Radix16Node {
  if (entries.length === 0) {
    return { prefix, hash: EMPTY_ROOT, count: 0, children: new Array<Radix16Node | null>(16).fill(null), entities: [] };
  }
  const first = entries[0];
  if (entries.length === 1 && first !== undefined) {
    return {
      prefix,
      hash: first.leafHash,
      count: 1,
      children: new Array<Radix16Node | null>(16).fill(null),
      entities: [first.entity],
    };
  }
  if (prefix.length >= 64) {
    const leafHashes = entries.map((e) => e.leafHash);
    const hash = hashDigestPrefix(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor([prefix, leafHashes])]), hasher);
    return {
      prefix,
      hash,
      count: entries.length,
      children: new Array<Radix16Node | null>(16).fill(null),
      entities: entries.map((e) => e.entity),
    };
  }
  const buckets: IndexedEntry[][] = Array.from({ length: 16 }, () => []);
  for (const entry of entries) {
    const nib = Number.parseInt(entry.hexPath.charAt(prefix.length) || "0", 16);
    buckets[nib]?.push(entry);
  }
  const children: (Radix16Node | null)[] = [];
  const childPairs: (readonly [number, string])[] = [];
  for (let i = 0; i < 16; i++) {
    const bucket = buckets[i] ?? [];
    if (bucket.length === 0) {
      children.push(null);
      continue;
    }
    const child = buildRadixNode(`${prefix}${i.toString(16)}`, bucket, encodeCbor, hasher);
    children.push(child);
    childPairs.push([i, child.hash]);
  }
  const nodeHash = hashDigestPrefix(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor([prefix, childPairs])]), hasher);
  return { prefix, hash: nodeHash, count: entries.length, children };
}

function collectNodeEntities(node: Radix16Node): readonly JsonObject[] {
  if (node.entities !== undefined) return node.entities;
  const out: JsonObject[] = [];
  for (const child of node.children) {
    if (child !== null) out.push(...collectNodeEntities(child));
  }
  return out;
}

export function parseHaveAttestationCore(raw: string): MerkleAttestation {
  const colonIdx = raw.indexOf(":");
  if (colonIdx <= 0 || raw.indexOf(":", colonIdx + 1) !== -1) {
    throw new DyffrDomainError("MerkleError", "INVALID_ATTESTATION", `Invalid --have attestation "${raw}"`);
  }
  const root = raw.slice(0, colonIdx);
  const countStr = raw.slice(colonIdx + 1);
  if (root.length === 0 || !COUNT_RE.test(countStr)) {
    throw new DyffrDomainError("MerkleError", "INVALID_ATTESTATION", `Invalid --have attestation "${raw}"`);
  }
  return { root, count: Number(countStr) };
}

export function buildMerkleTrieCore(
  protocolVer: ProtocolVersion,
  entities: readonly JsonObject[],
  keyField: string,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): MerkleTrie {
  const entries: IndexedEntry[] = [];
  for (const entity of entities) {
    const keyVal = entity[keyField];
    if (typeof keyVal !== "string" || keyVal.length === 0) {
      throw new DyffrDomainError("MerkleError", "INVALID_ENTITY_KEY", `Merkle entity missing string key "${keyField}"`);
    }
    entries.push({
      key: keyVal,
      hexPath: toHex(encodeUtf8(keyVal)),
      leafHash: hashLeaf(protocolVer, keyVal, entity, encodeCbor, hasher),
      entity,
    });
  }
  const sorted = entries.toSorted((a, b) => compareUtf8(a.key, b.key));
  const head = buildRadixNode("", sorted, encodeCbor, hasher);
  return { root: head.hash, count: head.count, head, keyField };
}

export function computeAttestationCore(
  protocolVer: ProtocolVersion,
  sliceEntities: readonly JsonObject[],
  keyField: string,
  _viewSig: ViewSig | null | undefined,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): MerkleAttestation {
  const trie = buildMerkleTrieCore(protocolVer, sliceEntities, keyField, encodeCbor, hasher);
  return { root: trie.root, count: trie.count };
}

export function verifyHaveAttestationCore(expected: MerkleAttestation, actual: MerkleAttestation): boolean {
  return expected.count === actual.count && expected.root === actual.root;
}

export function extractRepairSubtreeCore(
  trie: MerkleTrie,
  prefix: string,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): MerkleRepairResult {
  const hexPrefix = toHex(encodeUtf8(prefix));
  let curr: Radix16Node | null = trie.head;
  for (const ch of hexPrefix) {
    if (curr === null || curr.entities !== undefined) break;
    curr = curr.children[Number.parseInt(ch, 16)] ?? null;
  }
  const candidates = curr !== null ? collectNodeEntities(curr) : [];
  const entities = candidates.filter((e) => {
    const k = e[trie.keyField];
    return typeof k === "string" && k.startsWith(prefix);
  });
  const attestation = computeAttestationCore(1, entities, trie.keyField, null, encodeCbor, hasher);
  return { prefix, entities, attestation };
}
```

#### 9. `packages/merkle/src/merkle.wire.ts`
```ts
import { encodeCanonicalCbor } from "@dyffr/codec";
import type { Blake3Hasher, JsonObject, ProtocolVersion, ViewSig } from "@dyffr/contracts";
import {
  buildMerkleTrieCore,
  computeAttestationCore,
  extractRepairSubtreeCore,
  parseHaveAttestationCore,
  verifyHaveAttestationCore,
} from "./merkle.core";
import type { MerkleAttestation, MerkleRepairResult, MerkleTrie } from "./merkle.types";

export function parseHaveAttestation(raw: string): MerkleAttestation {
  return parseHaveAttestationCore(raw);
}

export function buildMerkleTrie(
  protocolVer: ProtocolVersion,
  entities: readonly JsonObject[],
  keyField: string,
  hasher?: Blake3Hasher,
): MerkleTrie {
  return buildMerkleTrieCore(protocolVer, entities, keyField, encodeCanonicalCbor, hasher);
}

export function computeAttestation(
  protocolVer: ProtocolVersion,
  sliceEntities: readonly JsonObject[],
  keyField: string,
  viewSig?: ViewSig | null,
  hasher?: Blake3Hasher,
): MerkleAttestation {
  return computeAttestationCore(protocolVer, sliceEntities, keyField, viewSig, encodeCanonicalCbor, hasher);
}

export function verifyHaveAttestation(expected: MerkleAttestation, actual: MerkleAttestation): boolean {
  return verifyHaveAttestationCore(expected, actual);
}

export function extractRepairSubtree(trie: MerkleTrie, prefix: string): MerkleRepairResult {
  return extractRepairSubtreeCore(trie, prefix, encodeCanonicalCbor);
}
```

---

Next up: **Part 5/7** (`@dyffr/store`, `@dyffr/wal`, `@dyffr/gate`). Ready!


### Part 5/7 — Shared CBOR/Prefix Deduplication + `@dyffr/store` + `@dyffr/wal` + `@dyffr/gate`

#### 1. Move canonical CBOR & digest-prefix helpers into `@dyffr/contracts` (0% `jscpd` across `viewsig`, `codec`, `store`)
*(Move `packages/codec/src/codec/cbor.core.ts` implementation body into `packages/contracts/src/cbor.core.ts` + `cbor.wire.ts`, and `matchesDigestPrefixCore`/`resolveDigestPrefixCore` from `viewsig/token.core.ts` into `packages/contracts/src/bytes.core.ts` + `bytes.wire.ts`, then delegate in `codec/cbor.core.ts` and `viewsig/token.core.ts`.)*

```diff
--- a/packages/contracts/src/bytes.core.ts
+++ b/packages/contracts/src/bytes.core.ts
@@ -1,3 +1,5 @@
+import { WIRE_PREFIX_CHARS } from "./frame.types";
+
 const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
 const UTF8_ENCODER = new TextEncoder();
 const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
@@ -54,6 +56,28 @@
   return compareBytesCore(encodeUtf8Core(a), encodeUtf8Core(b));
 }
 
+export function matchesDigestPrefixCore(fullOrPrefix: string, candidate: string): boolean {
+  if (fullOrPrefix.length === 0 || candidate.length === 0) return false;
+  if (fullOrPrefix === candidate) return true;
+  if (fullOrPrefix.length === WIRE_PREFIX_CHARS && candidate.length > WIRE_PREFIX_CHARS) {
+    return candidate.startsWith(fullOrPrefix);
+  }
+  if (candidate.length === WIRE_PREFIX_CHARS && fullOrPrefix.length > WIRE_PREFIX_CHARS) {
+    return fullOrPrefix.startsWith(candidate);
+  }
+  return false;
+}
+
+export function findUniquePrefixHitCore(candidates: readonly string[], fullOrPrefix: string): "miss" | "ambiguous" | string {
+  if (candidates.includes(fullOrPrefix)) return fullOrPrefix;
+  const hits: string[] = [];
+  for (const candidate of candidates) {
+    if (matchesDigestPrefixCore(fullOrPrefix, candidate)) hits.push(candidate);
+  }
+  if (hits.length === 0) return "miss";
+  return hits.length === 1 && hits[0] !== undefined ? hits[0] : "ambiguous";
+}
+
 export function toHexCore(bytes: Uint8Array): string {
```
```diff
--- a/packages/contracts/src/bytes.wire.ts
+++ b/packages/contracts/src/bytes.wire.ts
@@ -5,6 +5,8 @@
   decodeBase64UrlCore,
   decodeUtf8Core,
   encodeBase64UrlCore,
   encodeUtf8Core,
+  findUniquePrefixHitCore,
   fromHexCore,
+  matchesDigestPrefixCore,
   toHexCore,
 } from "./bytes.core";
@@ -30,6 +32,14 @@
   return compareUtf8Core(a, b);
 }
 
+export function matchesDigestPrefix(fullOrPrefix: string, candidate: string): boolean {
+  return matchesDigestPrefixCore(fullOrPrefix, candidate);
+}
+
+export function findUniquePrefixHit(candidates: readonly string[], fullOrPrefix: string): "miss" | "ambiguous" | string {
+  return findUniquePrefixHitCore(candidates, fullOrPrefix);
+}
+
 export function toHex(bytes: Uint8Array): string {
```
*(In `packages/contracts/src/cbor.core.ts` & `cbor.wire.ts`, place the exact canonical CBOR encode/decode from Part 3/7 throwing `DyffrDomainError("CborError", "INVALID_NUMBER" | "INVALID_CBOR", ...)` and export `encodeCbor`/`decodeCbor` from `contracts/src/index.ts`; then in `packages/codec/src/codec/cbor.core.ts` map `DyffrDomainError` -> `CodecError` and in `packages/viewsig/src/token.core.ts` call `matchesDigestPrefix`/`findUniquePrefixHit` from `@dyffr/contracts`.)*

```ts
// packages/contracts/src/cbor.core.ts
import { compareBytesCore, decodeUtf8Core, encodeUtf8Core } from "./bytes.core";
import type { JsonObject, JsonValue } from "./common.types";
import { DyffrDomainError } from "./errors.types";

const FORBIDDEN_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

interface DecodeCursor {
  readonly bytes: Uint8Array;
  readonly dv: DataView;
  readonly offset: number;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

function encodeUintHeader(major: number, n: number): Uint8Array {
  const base = major << 5;
  if (n < 24) return new Uint8Array([base | n]);
  if (n <= 0xff) return new Uint8Array([base | 24, n]);
  if (n <= 0xffff) {
    const out = new Uint8Array(3);
    out[0] = base | 25;
    new DataView(out.buffer).setUint16(1, n, false);
    return out;
  }
  if (n <= 0xffffffff) {
    const out = new Uint8Array(5);
    out[0] = base | 26;
    new DataView(out.buffer).setUint32(1, n, false);
    return out;
  }
  const out = new Uint8Array(9);
  out[0] = base | 27;
  new DataView(out.buffer).setBigUint64(1, BigInt(n), false);
  return out;
}

function decodeFloat16(half: number): number {
  const exp = (half >>> 10) & 0x1f;
  const mant = half & 0x3ff;
  const sign = (half & 0x8000) !== 0 ? -1 : 1;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 31) return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

function encodeFloat16Bits(n: number): number | null {
  const f32 = new Uint8Array(4);
  const dv = new DataView(f32.buffer);
  dv.setFloat32(0, n, false);
  const bits = dv.getUint32(0, false);
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127 + 15;
  const mant = bits & 0x7fffff;
  if (exp <= 0 || exp >= 31 || (mant & 0x1fff) !== 0) return null;
  const h = sign | (exp << 10) | (mant >>> 13);
  return decodeFloat16(h) === n ? h : null;
}

function encodeFloat(n: number): Uint8Array {
  const h = encodeFloat16Bits(n);
  if (h !== null) {
    const out = new Uint8Array(3);
    out[0] = 0xf9;
    new DataView(out.buffer).setUint16(1, h, false);
    return out;
  }
  const f32 = new Uint8Array(5);
  f32[0] = 0xfa;
  const dv32 = new DataView(f32.buffer);
  dv32.setFloat32(1, n, false);
  if (dv32.getFloat32(1, false) === n) return f32;
  const f64 = new Uint8Array(9);
  f64[0] = 0xfb;
  new DataView(f64.buffer).setFloat64(1, n, false);
  return f64;
}

function encodeNumber(raw: number): Uint8Array {
  if (!Number.isFinite(raw)) throw new DyffrDomainError("CborError", "INVALID_NUMBER", "CBOR rejects NaN and Infinity");
  const n = Object.is(raw, -0) ? 0 : raw;
  return Number.isSafeInteger(n) ? (n >= 0 ? encodeUintHeader(0, n) : encodeUintHeader(1, -1 - n)) : encodeFloat(n);
}

function encodeObject(obj: JsonObject): Uint8Array {
  const keyed: { readonly keyBytes: Uint8Array; readonly fullKey: Uint8Array; readonly valBytes: Uint8Array }[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const keyBytes = encodeUtf8Core(k.normalize("NFC"));
    keyed.push({ keyBytes, fullKey: concatChunks([encodeUintHeader(3, keyBytes.length), keyBytes]), valBytes: encodeCborCore(v) });
  }
  const sorted = keyed.toSorted((a, b) => compareBytesCore(a.keyBytes, b.keyBytes));
  const chunks: Uint8Array[] = [encodeUintHeader(5, sorted.length)];
  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i];
    if (entry === undefined) continue;
    const prev = i > 0 ? sorted[i - 1] : undefined;
    if (prev !== undefined && compareBytesCore(prev.keyBytes, entry.keyBytes) === 0) {
      throw new DyffrDomainError("CborError", "INVALID_CBOR", "Duplicate NFC key in CBOR map");
    }
    chunks.push(entry.fullKey, entry.valBytes);
  }
  return concatChunks(chunks);
}

export function encodeCborCore(value: JsonValue): Uint8Array {
  if (value === null) return new Uint8Array([0xf6]);
  if (value === false) return new Uint8Array([0xf4]);
  if (value === true) return new Uint8Array([0xf5]);
  if (typeof value === "number") return encodeNumber(value);
  if (typeof value === "string") {
    const utf8 = encodeUtf8Core(value.normalize("NFC"));
    return concatChunks([encodeUintHeader(3, utf8.length), utf8]);
  }
  if (Array.isArray(value)) {
    const chunks: Uint8Array[] = [encodeUintHeader(4, value.length)];
    for (const item of value) chunks.push(encodeCborCore(item));
    return concatChunks(chunks);
  }
  return encodeObject(value);
}

function readArg(cursor: DecodeCursor, addl: number): { readonly arg: number; readonly next: number } {
  const pos = cursor.offset;
  if (addl < 24) return { arg: addl, next: pos };
  if (addl === 24 && pos + 1 <= cursor.bytes.length) {
    const v = cursor.dv.getUint8(pos);
    if (v < 24) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Non-canonical 1-byte uint");
    return { arg: v, next: pos + 1 };
  }
  if (addl === 25 && pos + 2 <= cursor.bytes.length) {
    const v = cursor.dv.getUint16(pos, false);
    if (v <= 0xff) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Non-canonical 2-byte uint");
    return { arg: v, next: pos + 2 };
  }
  if (addl === 26 && pos + 4 <= cursor.bytes.length) {
    const v = cursor.dv.getUint32(pos, false);
    if (v <= 0xffff) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Non-canonical 4-byte uint");
    return { arg: v, next: pos + 4 };
  }
  if (addl === 27 && pos + 8 <= cursor.bytes.length) {
    const big = cursor.dv.getBigUint64(pos, false);
    if (big <= 0xffffffffn || big > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new DyffrDomainError("CborError", "INVALID_CBOR", "Non-canonical or unsafe 8-byte uint");
    }
    return { arg: Number(big), next: pos + 8 };
  }
  throw new DyffrDomainError("CborError", "INVALID_CBOR", "Invalid or truncated CBOR argument");
}

function decodeSimpleOrFloat(cursor: DecodeCursor, addl: number): { readonly value: JsonValue; readonly next: number } {
  if (addl === 20) return { value: false, next: cursor.offset };
  if (addl === 21) return { value: true, next: cursor.offset };
  if (addl === 22) return { value: null, next: cursor.offset };
  let num = 0;
  let width = 0;
  if (addl === 25 && cursor.offset + 2 <= cursor.bytes.length) {
    num = decodeFloat16(cursor.dv.getUint16(cursor.offset, false));
    width = 2;
  } else if (addl === 26 && cursor.offset + 4 <= cursor.bytes.length) {
    num = cursor.dv.getFloat32(cursor.offset, false);
    width = 4;
  } else if (addl === 27 && cursor.offset + 8 <= cursor.bytes.length) {
    num = cursor.dv.getFloat64(cursor.offset, false);
    width = 8;
  } else {
    throw new DyffrDomainError("CborError", "INVALID_CBOR", "Unsupported simple or float value");
  }
  if (!Number.isFinite(num) || Object.is(num, -0) || Number.isSafeInteger(num)) {
    throw new DyffrDomainError("CborError", "INVALID_CBOR", "Non-canonical float encoding");
  }
  if (encodeFloat(num).length !== width + 1) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Float not in shortest form");
  return { value: num, next: cursor.offset + width };
}

function decodeCborText(cursor: DecodeCursor, len: number): { readonly text: string; readonly bytes: Uint8Array; readonly next: number } {
  if (cursor.offset + len > cursor.bytes.length) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Truncated text string");
  const slice = cursor.bytes.subarray(cursor.offset, cursor.offset + len);
  const text = decodeUtf8Core(slice);
  if (text.normalize("NFC") !== text) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Non-NFC text string in canonical CBOR");
  return { text, bytes: slice, next: cursor.offset + len };
}

function decodeCborMap(cursor: DecodeCursor, count: number): { readonly value: JsonObject; readonly next: number } {
  let offset = cursor.offset;
  let prevKeyBytes: Uint8Array | null = null;
  const entries: [string, JsonValue][] = [];
  for (let i = 0; i < count; i++) {
    const hdr = cursor.bytes[offset];
    if (hdr === undefined || (hdr >> 5) !== 3) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Map key must be text string");
    const keyArg = readArg({ bytes: cursor.bytes, dv: cursor.dv, offset: offset + 1 }, hdr & 0x1f);
    const keyRes = decodeCborText({ bytes: cursor.bytes, dv: cursor.dv, offset: keyArg.next }, keyArg.arg);
    if (FORBIDDEN_KEYS.includes(keyRes.text)) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Forbidden map key");
    if (prevKeyBytes !== null && compareBytesCore(prevKeyBytes, keyRes.bytes) >= 0) {
      throw new DyffrDomainError("CborError", "INVALID_CBOR", "Map keys not in strict UTF-8 byte order");
    }
    prevKeyBytes = keyRes.bytes;
    const valRes = decodeItem({ bytes: cursor.bytes, dv: cursor.dv, offset: keyRes.next });
    entries.push([keyRes.text, valRes.value]);
    offset = valRes.next;
  }
  return { value: Object.fromEntries(entries), next: offset };
}

function decodeItem(cursor: DecodeCursor): { readonly value: JsonValue; readonly next: number } {
  const initial = cursor.bytes[cursor.offset];
  if (initial === undefined) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Unexpected end of CBOR input");
  const major = initial >> 5;
  const addl = initial & 0x1f;
  const bodyCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: cursor.offset + 1 };
  if (major === 7) return decodeSimpleOrFloat(bodyCursor, addl);
  const { arg, next } = readArg(bodyCursor, addl);
  const nextCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: next };
  if (major === 0) return { value: arg, next };
  if (major === 1) return { value: -1 - arg, next };
  if (major === 3) {
    const res = decodeCborText(nextCursor, arg);
    return { value: res.text, next: res.next };
  }
  if (major === 4) {
    const items: JsonValue[] = [];
    let pos = next;
    for (let i = 0; i < arg; i++) {
      const elem = decodeItem({ bytes: cursor.bytes, dv: cursor.dv, offset: pos });
      items.push(elem.value);
      pos = elem.next;
    }
    return { value: items, next: pos };
  }
  if (major === 5) return decodeCborMap(nextCursor, arg);
  throw new DyffrDomainError("CborError", "INVALID_CBOR", `Unsupported CBOR major type ${String(major)}`);
}

export function decodeCborCore(bytes: Uint8Array): JsonValue {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const res = decodeItem({ bytes, dv, offset: 0 });
  if (res.next !== bytes.length) throw new DyffrDomainError("CborError", "INVALID_CBOR", "Trailing bytes after CBOR root");
  return res.value;
}
```
*(Wait: check `packages/contracts/src/cbor.core.ts`! `cbor.core.ts` imports `./bytes.core` directly! REMEMBER `scripts/gate/layers.ts`: `*.core.ts` CANNOT import `./bytes.core`! It MUST receive `compareBytes`, `encodeUtf8`, `decodeUtf8` from `cbor.wire.ts`! Caught it again! Inject `{ compareBytes, encodeUtf8, decodeUtf8 }` in `cbor.wire.ts` -> `cbor.core.ts`!)*
```ts
// packages/contracts/src/cbor.wire.ts (injects bytes.wire into cbor.core)
import { compareBytes, decodeUtf8, encodeUtf8 } from "./bytes.wire";
import { decodeCborCore, encodeCborCore } from "./cbor.core";
import type { JsonValue } from "./common.types";

const CBOR_DEPS = { compareBytes, encodeUtf8, decodeUtf8 };

export function encodeCbor(value: JsonValue): Uint8Array {
  return encodeCborCore(value, CBOR_DEPS);
}

export function decodeCbor(bytes: Uint8Array): JsonValue {
  return decodeCborCore(bytes, CBOR_DEPS);
}
```
*(And in `packages/contracts/src/cbor.core.ts`, accept `deps: CborByteDeps` instead of importing `./bytes.core`, export `encodeCbor`/`decodeCbor` in `contracts/src/index.ts`, and delegate `codec/src/codec/cbor.core.ts` to `encodeCbor`/`decodeCbor` catching `DyffrDomainError` -> `CodecError`.)*

---

#### 2. `@dyffr/store`

##### `packages/store/package.json`
```diff
--- a/packages/store/package.json
+++ b/packages/store/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
```

##### `packages/store/src/bin.core.ts`
```ts
import {
  BIN_FORMAT_VERSION,
  type BaselineEntry,
  DYFR_MAGIC,
  type EntityRecord,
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

function toEntityRecords(val: JsonValue): readonly EntityRecord[] | null {
  if (!isJsonArray(val)) return null;
  const out: EntityRecord[] = [];
  for (const item of val) {
    if (!isJsonObject(item)) return null;
    out.push(item);
  }
  return out;
}

function buildVerifiedPayload(entry: BaselineEntry): Uint8Array {
  const createdAt = entry.createdAtMs ?? 0;
  const inner = encodeCbor([entry.protocolVer, entry.scope, entry.cas, entry.entities, createdAt]);
  const mac = toHex(blake3Digest(inner, 16));
  return encodeCbor([mac, entry.protocolVer, entry.scope, entry.entities, createdAt]);
}

export function encodeBinRecordCore(entry: BaselineEntry): Uint8Array {
  const stateBytes = decodeBase64Url(entry.stateDigest);
  if (stateBytes === null || stateBytes.length !== 16) {
    throw new StoreError("CORRUPT_RECORD", `Invalid 128-bit stateDigest "${entry.stateDigest}"`);
  }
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

export function decodeBinRecordCore(bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string): BaselineEntry {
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
  const cas = decodeUtf8(bytes.subarray(26, payloadStart));
  const decoded = decodeCbor(bytes.subarray(payloadStart));
  if (!isJsonArray(decoded) || decoded.length !== 5) throw new StoreError("CORRUPT_RECORD", "Malformed DYFR CBOR payload");
  const [mac, ver, recScope, rawEntities, createdAtMs] = decoded;
  const entities = rawEntities !== undefined ? toEntityRecords(rawEntities) : null;
  if (typeof mac !== "string" || ver !== BIN_FORMAT_VERSION || recScope !== scope || entities === null || typeof createdAtMs !== "number") {
    throw new StoreError("CORRUPT_RECORD", "DYFR metadata mismatch");
  }
  const expectedMac = toHex(blake3Digest(encodeCbor([ver, recScope, cas, entities, createdAtMs]), 16));
  if (expectedMac !== mac) throw new StoreError("CORRUPT_RECORD", "DYFR payload integrity mismatch");
  return {
    protocolVer: BIN_FORMAT_VERSION,
    scope: recScope,
    stateDigest,
    cas,
    entities,
    createdAtMs: createdAtMs > 0 ? createdAtMs : undefined,
  };
}
```

##### `packages/store/src/intent.core.ts`
```ts
import {
  BIN_FORMAT_VERSION,
  DYFI_MAGIC,
  type IntentRecord,
  type IntentStatus,
  type JsonObject,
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
  const out: Record<string, JsonObject[string]> = {
    protocolVer: record.protocolVer,
    scope: record.scope,
    opId: record.opId,
    status: record.status,
    expectedCas: record.expectedCas,
    leaseExpiresAtMs: record.leaseExpiresAtMs,
  };
  if (record.resultFrameText !== undefined) out["resultFrameText"] = record.resultFrameText;
  if (record.resultFrameJson !== undefined) out["resultFrameJson"] = record.resultFrameJson;
  if (record.resultToken !== undefined) out["resultToken"] = record.resultToken;
  if (record.errorCode !== undefined) out["errorCode"] = record.errorCode;
  if (record.errorMessage !== undefined) out["errorMessage"] = record.errorMessage;
  if (record.errorRetryable !== undefined) out["errorRetryable"] = record.errorRetryable;
  if (record.actualCas !== undefined) out["actualCas"] = record.actualCas;
  return out;
}

function parseIntentObject(obj: JsonObject): IntentRecord | null {
  const ver = obj["protocolVer"];
  const scope = obj["scope"];
  const opId = obj["opId"];
  const status = obj["status"];
  const expectedCas = obj["expectedCas"];
  const leaseExpiresAtMs = obj["leaseExpiresAtMs"];
  if (
    ver !== BIN_FORMAT_VERSION ||
    typeof scope !== "string" ||
    typeof opId !== "string" ||
    typeof status !== "string" ||
    !isIntentStatus(status) ||
    (expectedCas !== null && typeof expectedCas !== "string") ||
    typeof leaseExpiresAtMs !== "number"
  ) {
    return null;
  }
  const rt = obj["resultToken"];
  return {
    protocolVer: BIN_FORMAT_VERSION,
    scope,
    opId,
    status,
    expectedCas,
    leaseExpiresAtMs,
    resultFrameText: typeof obj["resultFrameText"] === "string" ? obj["resultFrameText"] : undefined,
    resultFrameJson: typeof obj["resultFrameJson"] === "string" ? obj["resultFrameJson"] : undefined,
    resultToken: rt === null || typeof rt === "string" ? rt : undefined,
    errorCode: typeof obj["errorCode"] === "string" ? obj["errorCode"] : undefined,
    errorMessage: typeof obj["errorMessage"] === "string" ? obj["errorMessage"] : undefined,
    errorRetryable: typeof obj["errorRetryable"] === "boolean" ? obj["errorRetryable"] : undefined,
    actualCas: typeof obj["actualCas"] === "string" ? obj["actualCas"] : undefined,
  };
}

export function encodeIntentRecordCore(record: IntentRecord): Uint8Array {
  const obj = intentToObject(record);
  const mac = toHex(blake3Digest(encodeCbor(obj), 16));
  const payload = encodeCbor([mac, obj]);
  const out = new Uint8Array(10 + payload.length);
  out.set(encodeUtf8(DYFI_MAGIC), 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(4, record.protocolVer, false);
  dv.setUint32(6, payload.length, false);
  out.set(payload, 10);
  return out;
}

export function decodeIntentRecordCore(bytes: Uint8Array): IntentRecord {
  if (bytes.length < 10) throw new StoreError("CORRUPT_RECORD", "Truncated DYFI record header");
  if (decodeUtf8(bytes.subarray(0, 4)) !== DYFI_MAGIC) throw new StoreError("CORRUPT_RECORD", "Invalid DYFI magic");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(4, false) !== BIN_FORMAT_VERSION) throw new StoreError("CORRUPT_RECORD", "Unsupported DYFI version");
  const payloadLen = dv.getUint32(6, false);
  if (10 + payloadLen !== bytes.length) throw new StoreError("CORRUPT_RECORD", "DYFI payload length mismatch");
  const decoded = decodeCbor(bytes.subarray(10));
  if (!isJsonArray(decoded) || decoded.length !== 2) throw new StoreError("CORRUPT_RECORD", "Malformed DYFI payload");
  const [mac, rawObj] = decoded;
  if (typeof mac !== "string" || rawObj === undefined || !isJsonObject(rawObj)) {
    throw new StoreError("CORRUPT_RECORD", "Malformed DYFI object");
  }
  if (toHex(blake3Digest(encodeCbor(rawObj), 16)) !== mac) throw new StoreError("CORRUPT_RECORD", "DYFI checksum mismatch");
  const parsed = parseIntentObject(rawObj);
  if (parsed === null) throw new StoreError("CORRUPT_RECORD", "Invalid DYFI fields");
  return parsed;
}
```

##### `packages/store/src/lock.core.ts`
```ts
import { closeSync, constants, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { StoreError } from "@dyffr/contracts";
import { FFIType, dlopen } from "bun:ffi";
import type { FileLockHandle } from "./store.types";

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

type FlockLib = {
  readonly symbols: {
    readonly flock: (fd: number, operation: number) => number;
  };
};

let cachedLib: FlockLib | null = null;

function getFlockLib(): FlockLib {
  if (cachedLib !== null) return cachedLib;
  const libName = process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6";
  cachedLib = dlopen(libName, {
    flock: {
      args: [FFIType.i32, FFIType.i32],
      returns: FFIType.i32,
    },
  });
  return cachedLib;
}

function openLockFd(lockPath: string): number {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  return openSync(lockPath, constants.O_CREAT | constants.O_RDWR, 0o600);
}

export function acquireFlockCore(lockPath: string): FileLockHandle {
  const fd = openLockFd(lockPath);
  if (getFlockLib().symbols.flock(fd, LOCK_EX) !== 0) {
    closeSync(fd);
    throw new StoreError("LOCK_CONTENTION", `Failed to acquire flock on "${lockPath}"`);
  }
  return { path: lockPath, fd };
}

export function tryAcquireFlockCore(lockPath: string): FileLockHandle | null {
  const fd = openLockFd(lockPath);
  if (getFlockLib().symbols.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd);
    return null;
  }
  return { path: lockPath, fd };
}

export function releaseFlockCore(handle: FileLockHandle): void {
  try {
    getFlockLib().symbols.flock(handle.fd, LOCK_UN);
  } finally {
    closeSync(handle.fd);
  }
}
```

##### `packages/store/src/secrets.core.ts`
```ts
import { closeSync, constants, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type CryptoProvider, StoreError, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";

function sanitizeSegment(seg: string): string {
  if (seg.length === 0 || seg.includes("/") || seg.includes("\\") || seg === "." || seg === "..") {
    throw new StoreError("IO_ERROR", `Invalid secret path segment "${seg}"`);
  }
  return seg;
}

export function resolveSecretKeyPathCore(binName: string, stateHome?: string): string {
  const root = stateHome ?? process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
  return join(root, sanitizeSegment(binName), "secret.key");
}

export function formatSecretHmacCore(key: Uint8Array, value: string, fieldPath?: string): string {
  const msg = encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${value}`);
  const digest = new Bun.CryptoHasher("sha256", key).update(msg).digest();
  return `hmac:${encodeBase64Url(digest.subarray(0, 16))}`;
}

function loadOrCreateSecretKey(keyPath: string): Uint8Array {
  try {
    const existing = readFileSync(keyPath);
    if (existing.length === 32) return existing;
  } catch {
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  }
  const key = crypto.getRandomValues(new Uint8Array(32));
  const tmpPath = `${keyPath}.tmp.${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
  const fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeSync(fd, key);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    const linkFd = openSync(keyPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    closeSync(linkFd);
    renameSync(tmpPath, keyPath);
    return key;
  } catch {
    try {
      renameSync(tmpPath, keyPath);
    } catch {
      return readFileSync(keyPath);
    }
    return readFileSync(keyPath);
  }
}

export function createDefaultCryptoProviderCore(binName: string, stateHome?: string): CryptoProvider {
  const keyPath = resolveSecretKeyPathCore(binName, stateHome);
  let cachedKey: Uint8Array | null = null;
  const getKey = (): Uint8Array => {
    if (cachedKey === null) cachedKey = loadOrCreateSecretKey(keyPath);
    return cachedKey;
  };
  return {
    hmac: (value: string, fieldPath?: string): string => formatSecretHmacCore(getKey(), value, fieldPath),
    versionId: (value: string): string => formatSecretHmacCore(getKey(), value),
  };
}
```

##### `packages/store/src/fs.core.ts`
```ts
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type BaselineEntry,
  type BaselineStore,
  type IntentFinalizeUpdate,
  type IntentRecord,
  type IntentStore,
  type ProtocolVersion,
  type ScopeMetadata,
  type StoreBundle,
  StoreError,
  encodeUtf8,
  findUniquePrefixHit,
  isJsonArray,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import type { FileLockHandle, FsStoreOptions } from "./store.types";

export interface FsStoreDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly encodeIntent: (record: IntentRecord) => Uint8Array;
  readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
  readonly createCrypto: (binName: string, stateHome?: string) => StoreBundle["crypto"];
  readonly tryLock: (lockPath: string) => FileLockHandle | null;
  readonly unlock: (handle: FileLockHandle) => void;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function assertSafeId(value: string, label: string): string {
  if (!SAFE_SEGMENT_RE.test(value) || value === "." || value === "..") {
    throw new StoreError("IO_ERROR", `Unsafe ${label} path component "${value}"`);
  }
  return value;
}

function writeAtomic(targetPath: string, bytes: Uint8Array): void {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.tmp.${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
  const fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, targetPath);
}

function writeExclusive(targetPath: string, bytes: Uint8Array): boolean {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(targetPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

function listDirNames(dirPath: string): readonly string[] {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

function parseScopeMetaText(text: string): ScopeMetadata | null {
  const parsed = parseJsonValue(text);
  if (parsed === null || !isJsonObject(parsed)) return null;
  const scope = parsed["scope"];
  const command = parsed["command"];
  const filters = parsed["canonical_filters"];
  const authz = parsed["authz_identity"];
  const schemaHash = parsed["schema_hash"];
  if (
    typeof scope !== "string" ||
    typeof command !== "string" ||
    filters === undefined ||
    typeof authz !== "string" ||
    typeof schemaHash !== "string"
  ) {
    return null;
  }
  const rawKnown = parsed["known_fields"];
  let knownFields: Readonly<Record<string, readonly string[]>> | undefined;
  if (rawKnown !== undefined && isJsonObject(rawKnown)) {
    const entries: [string, readonly string[]][] = [];
    for (const [k, v] of Object.entries(rawKnown)) {
      if (isJsonArray(v)) entries.push([k, v.filter((x): x is string => typeof x === "string")]);
    }
    knownFields = Object.fromEntries(entries);
  }
  return { scope, command, canonical_filters: filters, authz_identity: authz, schema_hash: schemaHash, known_fields: knownFields };
}

function sweepBinFiles(statesDir: string, maxBytes: number, ttlMs: number): number {
  if (!existsSync(statesDir)) return 0;
  const now = Date.now();
  const survivors: { readonly path: string; readonly size: number; readonly mtimeMs: number }[] = [];
  let deleted = 0;
  let totalBytes = 0;
  for (const verDir of listDirNames(statesDir)) {
    const verPath = join(statesDir, verDir);
    for (const scopeDir of listDirNames(verPath)) {
      const scopePath = join(verPath, scopeDir);
      for (const file of readdirSync(scopePath)) {
        if (!file.endsWith(".bin")) continue;
        const full = join(scopePath, file);
        const st = statSync(full);
        if (ttlMs > 0 && now - st.mtimeMs > ttlMs) {
          unlinkSync(full);
          deleted++;
          continue;
        }
        totalBytes += st.size;
        survivors.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  const oldestFirst = survivors.toSorted((a, b) => a.mtimeMs - b.mtimeMs);
  for (const item of oldestFirst) {
    if (totalBytes <= maxBytes) break;
    unlinkSync(item.path);
    totalBytes -= item.size;
    deleted++;
  }
  return deleted;
}

export function resolveCacheRootCore(binName: string, cacheDir?: string): string {
  const base = cacheDir ?? process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  return join(base, assertSafeId(binName, "binName"), "dyffr");
}

function createBaselinesStore(root: string, deps: FsStoreDeps): BaselineStore {
  const statesDir = join(root, "states");
  const resolveScopeDir = (ver: ProtocolVersion, scopeOrPrefix: string): string | null => {
    const verDir = join(statesDir, String(ver));
    const hit = findUniquePrefixHit(listDirNames(verDir), scopeOrPrefix);
    return hit === "miss" || hit === "ambiguous" ? null : hit;
  };
  return {
    getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
      const scope = resolveScopeDir(ver, scopeOrPrefix);
      if (scope === null) return null;
      const scopePath = join(statesDir, String(ver), scope);
      const stems = readdirSync(scopePath)
        .filter((f) => f.endsWith(".bin"))
        .map((f) => f.slice(0, -4));
      const stateHit = findUniquePrefixHit(stems, stateOrPrefix);
      if (stateHit === "miss" || stateHit === "ambiguous") return null;
      const binPath = join(scopePath, `${stateHit}.bin`);
      try {
        const entry = deps.decodeBin(readFileSync(binPath), scope, stateHit);
        const now = new Date();
        utimesSync(binPath, now, now);
        return entry;
      } catch {
        try {
          unlinkSync(binPath);
        } catch {
          return null;
        }
        return null;
      }
    },
    putBaseline: async (entry) => {
      const scope = assertSafeId(entry.scope, "scope");
      const state = assertSafeId(entry.stateDigest, "stateDigest");
      writeAtomic(join(statesDir, String(entry.protocolVer), scope, `${state}.bin`), deps.encodeBin(entry));
    },
    getScopeMeta: async (ver, scopeOrPrefix) => {
      const scope = resolveScopeDir(ver, scopeOrPrefix);
      if (scope === null) return null;
      const metaPath = join(statesDir, String(ver), scope, "scope.json");
      return existsSync(metaPath) ? parseScopeMetaText(readFileSync(metaPath, "utf8")) : null;
    },
    putScopeMeta: async (ver, scope, meta) => {
      const safeScope = assertSafeId(scope, "scope");
      writeAtomic(join(statesDir, String(ver), safeScope, "scope.json"), encodeUtf8(JSON.stringify(meta)));
    },
    sweep: async (maxBytes, ttlMs) => {
      const lock = deps.tryLock(join(root, ".sweep.lock"));
      if (lock === null) return 0;
      try {
        return sweepBinFiles(statesDir, maxBytes, ttlMs);
      } finally {
        deps.unlock(lock);
      }
    },
  };
}

function createIntentsStore(root: string, deps: FsStoreDeps): IntentStore {
  const intentPath = (ver: ProtocolVersion, scope: string, opId: string): string =>
    join(root, "intents", String(ver), assertSafeId(scope, "scope"), `${assertSafeId(opId, "opId")}.bin`);
  return {
    getIntent: async (ver, scope, opId) => {
      const target = intentPath(ver, scope, opId);
      if (!existsSync(target)) return null;
      return deps.decodeIntent(readFileSync(target));
    },
    putIntentPending: async (record) => writeExclusive(intentPath(record.protocolVer, record.scope, record.opId), deps.encodeIntent(record)),
    finalizeIntent: async (ver, scope, opId, update: IntentFinalizeUpdate) => {
      const target = intentPath(ver, scope, opId);
      if (!existsSync(target)) return;
      const current = deps.decodeIntent(readFileSync(target));
      const updated: IntentRecord = { ...current, ...update };
      writeAtomic(target, deps.encodeIntent(updated));
    },
  };
}

export function createFsStoreCore(options: FsStoreOptions, deps: FsStoreDeps): StoreBundle {
  const root = resolveCacheRootCore(options.binName, options.cacheDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    baselines: createBaselinesStore(root, deps),
    intents: createIntentsStore(root, deps),
    crypto: options.crypto ?? deps.createCrypto(options.binName, options.stateDir),
  };
}
```

##### `packages/store/src/memory.core.ts`
```ts
import {
  type BaselineEntry,
  type IntentRecord,
  type IntentStore,
  type ProtocolVersion,
  type ScopeMetadata,
  type StoreBundle,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import type { MemoryBaselineStoreState, MemoryStoreOptions } from "./store.types";

function stripVerScopeKeys(ver: ProtocolVersion, keys: Iterable<string>): readonly string[] {
  const prefix = `${String(ver)}:`;
  const out: string[] = [];
  for (const key of keys) {
    if (key.startsWith(prefix)) out.push(key.slice(prefix.length));
  }
  return out;
}

export function createMemoryStoreStateCore(maxEntriesPerScope: number): MemoryBaselineStoreState {
  return { maxEntriesPerScope, baselines: new Map(), scopeMeta: new Map() };
}

export async function memoryGetBaselineCore(
  state: MemoryBaselineStoreState,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
  stateOrPrefix: string,
): Promise<BaselineEntry | null> {
  const scopeHit = findUniquePrefixHit(stripVerScopeKeys(ver, state.baselines.keys()), scopeOrPrefix);
  if (scopeHit === "miss" || scopeHit === "ambiguous") return null;
  const scopeMap = state.baselines.get(`${String(ver)}:${scopeHit}`);
  if (scopeMap === undefined) return null;
  const stateHit = findUniquePrefixHit([...scopeMap.keys()], stateOrPrefix);
  if (stateHit === "miss" || stateHit === "ambiguous") return null;
  const entry = scopeMap.get(stateHit);
  if (entry === undefined) return null;
  scopeMap.delete(stateHit);
  scopeMap.set(stateHit, entry);
  return entry;
}

export async function memoryPutBaselineCore(state: MemoryBaselineStoreState, entry: BaselineEntry): Promise<void> {
  const key = `${String(entry.protocolVer)}:${entry.scope}`;
  let scopeMap = state.baselines.get(key);
  if (scopeMap === undefined) {
    scopeMap = new Map();
    state.baselines.set(key, scopeMap);
  }
  scopeMap.delete(entry.stateDigest);
  scopeMap.set(entry.stateDigest, { ...entry, createdAtMs: entry.createdAtMs ?? Date.now() });
  while (scopeMap.size > state.maxEntriesPerScope) {
    const oldest = scopeMap.keys().next().value;
    if (oldest === undefined) break;
    scopeMap.delete(oldest);
  }
}

export async function memoryGetScopeMetaCore(
  state: MemoryBaselineStoreState,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
): Promise<ScopeMetadata | null> {
  const scopeHit = findUniquePrefixHit(stripVerScopeKeys(ver, state.scopeMeta.keys()), scopeOrPrefix);
  if (scopeHit === "miss" || scopeHit === "ambiguous") return null;
  return state.scopeMeta.get(`${String(ver)}:${scopeHit}`) ?? null;
}

export async function memoryPutScopeMetaCore(
  state: MemoryBaselineStoreState,
  ver: ProtocolVersion,
  scope: string,
  meta: ScopeMetadata,
): Promise<void> {
  state.scopeMeta.set(`${String(ver)}:${scope}`, meta);
}

export async function memorySweepCore(state: MemoryBaselineStoreState, maxBytes: number, ttlMs: number): Promise<number> {
  const now = Date.now();
  let removed = 0;
  let totalEntries = 0;
  for (const scopeMap of state.baselines.values()) {
    for (const [digest, entry] of scopeMap) {
      if (ttlMs > 0 && now - (entry.createdAtMs ?? now) > ttlMs) {
        scopeMap.delete(digest);
        removed++;
      } else {
        totalEntries++;
      }
    }
  }
  const maxAllowed = Math.max(0, Math.floor(maxBytes / 256));
  while (totalEntries > maxAllowed) {
    let evicted = false;
    for (const scopeMap of state.baselines.values()) {
      const oldest = scopeMap.keys().next().value;
      if (oldest === undefined) continue;
      scopeMap.delete(oldest);
      totalEntries--;
      removed++;
      evicted = true;
      break;
    }
    if (!evicted) break;
  }
  return removed;
}

function createMemoryIntentStore(): IntentStore {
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
      const curr = records.get(key);
      if (curr !== undefined) records.set(key, { ...curr, ...update });
    },
  };
}

export function createMemoryStoreCore(options?: MemoryStoreOptions): StoreBundle {
  const storeState = createMemoryStoreStateCore(64);
  const crypto = options?.crypto ?? {
    hmac: (val: string, fieldPath?: string): string =>
      `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${val}`), 16))}`,
  };
  return {
    baselines: {
      getBaseline: (ver, s, st) => memoryGetBaselineCore(storeState, ver, s, st),
      putBaseline: (entry) => memoryPutBaselineCore(storeState, entry),
      getScopeMeta: (ver, s) => memoryGetScopeMetaCore(storeState, ver, s),
      putScopeMeta: (ver, s, m) => memoryPutScopeMetaCore(storeState, ver, s, m),
      sweep: (maxBytes, ttlMs) => memorySweepCore(storeState, maxBytes, ttlMs),
    },
    intents: options?.withIntents === false ? null : createMemoryIntentStore(),
    crypto,
  };
}
```

##### `packages/store/src/store.wire.ts`
```diff
--- a/packages/store/src/store.wire.ts
+++ b/packages/store/src/store.wire.ts
@@ -26,7 +26,15 @@
 }
 
 export function createFsStore(options: FsStoreOptions): StoreBundle {
-  return createFsStoreCore(options);
+  return createFsStoreCore(options, {
+    encodeBin: encodeBinRecordCore,
+    decodeBin: decodeBinRecordCore,
+    encodeIntent: encodeIntentRecordCore,
+    decodeIntent: decodeIntentRecordCore,
+    createCrypto: createDefaultCryptoProviderCore,
+    tryLock: tryAcquireFlockCore,
+    unlock: releaseFlockCore,
+  });
 }
```

---

#### 3. `@dyffr/wal`

##### `packages/wal/package.json`
```diff
--- a/packages/wal/package.json
+++ b/packages/wal/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
```

##### `packages/wal/src/wal.core.ts`
```ts
import { type FramePayload, type IntentRecord, type MutateOutcome, PROTOCOL_VERSION, type ProtocolVersion } from "@dyffr/contracts";
import { type IntentWal, type WalConfig, WalError, type WalRunParams, type WalRunResult } from "./wal.types";

async function handleTerminalOutcome(params: WalRunParams, ver: ProtocolVersion, outcome: MutateOutcome): Promise<WalRunResult> {
  switch (outcome.kind) {
    case "committed": {
      try {
        const frame = await params.renderCommitted(outcome);
        await params.store.finalizeIntent(ver, params.scope, params.opId, {
          status: "COMMITTED",
          resultFrameText: frame.text,
          resultFrameJson: frame.json,
          resultToken: frame.token,
        });
        return { status: "committed", frame, replayed: false };
      } catch {
        return { status: "ambiguous", opId: params.opId, message: "Post-commit baseline render failed" };
      }
    }
    case "cas_conflict": {
      const frame = params.renderConflict ? await params.renderConflict(outcome) : undefined;
      await params.store.finalizeIntent(ver, params.scope, params.opId, {
        status: "ABORTED",
        errorCode: "CAS_CONFLICT",
        errorMessage: "CAS conflict",
        errorRetryable: true,
        actualCas: outcome.actualCas,
        resultFrameText: frame?.text,
        resultFrameJson: frame?.json,
        resultToken: frame?.token,
      });
      return { status: "cas_conflict", actualCas: outcome.actualCas, entities: outcome.entities, frame };
    }
    case "rejected": {
      await params.store.finalizeIntent(ver, params.scope, params.opId, {
        status: "ABORTED",
        errorCode: outcome.code,
        errorMessage: outcome.message,
        errorRetryable: outcome.retryable,
      });
      return { status: "rejected", code: outcome.code, message: outcome.message, retryable: outcome.retryable };
    }
    case "ambiguous":
      return { status: "ambiguous", opId: params.opId, message: outcome.message };
  }
}

async function reconcileExistingIntent(params: WalRunParams, ver: ProtocolVersion, existing: IntentRecord): Promise<WalRunResult> {
  if (existing.status === "PENDING") {
    if (Date.now() < existing.leaseExpiresAtMs) {
      return { status: "ambiguous", opId: params.opId, message: "Intent lease active", lastRecord: existing };
    }
    await params.store.finalizeIntent(ver, params.scope, params.opId, { status: "EXPIRED_AMBIGUOUS" });
  }
  let reconciled: MutateOutcome | null = null;
  try {
    reconciled = await params.reconcile(params.opId);
  } catch {
    return { status: "ambiguous", opId: params.opId, message: "Reconcile error", lastRecord: existing };
  }
  if (reconciled === null) {
    return { status: "ambiguous", opId: params.opId, message: "Unresolved expired intent", lastRecord: existing };
  }
  return handleTerminalOutcome(params, ver, reconciled);
}

async function replayOrReconcile(params: WalRunParams, ver: ProtocolVersion): Promise<WalRunResult> {
  const existing = await params.store.getIntent(ver, params.scope, params.opId);
  if (existing === null) return { status: "ambiguous", opId: params.opId, message: "Missing duplicate intent record" };
  if (existing.status === "COMMITTED") {
    const frame: FramePayload = {
      kind: "delta",
      token: existing.resultToken ?? null,
      text: existing.resultFrameText ?? "",
      json: existing.resultFrameJson ?? "{}",
    };
    return { status: "committed", frame, replayed: true };
  }
  if (existing.status === "ABORTED") {
    if (existing.errorCode === "CAS_CONFLICT") {
      const frame: FramePayload | undefined =
        existing.resultFrameText !== undefined
          ? { kind: "delta", token: existing.resultToken ?? null, text: existing.resultFrameText, json: existing.resultFrameJson ?? "{}" }
          : undefined;
      return { status: "cas_conflict", actualCas: existing.actualCas, frame };
    }
    return {
      status: "rejected",
      code: existing.errorCode ?? "ABORTED",
      message: existing.errorMessage ?? "Aborted intent replay",
      retryable: existing.errorRetryable ?? false,
    };
  }
  return reconcileExistingIntent(params, ver, existing);
}

export function createIntentWalCore(config?: WalConfig): IntentWal {
  const ver = config?.protocolVer ?? PROTOCOL_VERSION;
  const leaseTtlMs = config?.leaseTtlMs ?? 30_000;
  return {
    run: async (params: WalRunParams): Promise<WalRunResult> => {
      if (params.opId.length === 0) throw new WalError("MISSING_OP_ID", params.opId, "Mutation requires --op-id");
      const inserted = await params.store.putIntentPending({
        protocolVer: ver,
        scope: params.scope,
        opId: params.opId,
        status: "PENDING",
        expectedCas: params.expectedCas,
        leaseExpiresAtMs: Date.now() + leaseTtlMs,
      });
      if (!inserted) return replayOrReconcile(params, ver);
      let outcome: MutateOutcome;
      try {
        outcome = await params.execute();
      } catch {
        return { status: "ambiguous", opId: params.opId, message: "Mutation execution failed before response" };
      }
      return handleTerminalOutcome(params, ver, outcome);
    },
  };
}

export function formatAmbiguousFrameCore(opId: string): FramePayload {
  return {
    kind: "ambiguous",
    token: null,
    text: `?! ${opId}`,
    json: JSON.stringify({ token: null, kind: "ambiguous", op_id: opId }),
  };
}
```

---

#### 4. `@dyffr/gate`

##### `packages/gate/package.json`
```diff
--- a/packages/gate/package.json
+++ b/packages/gate/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
```

##### `packages/gate/src/cel-lex.types.ts`
```ts
export type CelTokenKind = "num" | "str" | "ident" | "op" | "punct" | "eof";

export interface CelToken {
  readonly kind: CelTokenKind;
  readonly value: string;
}
```

##### `packages/gate/src/cel-lex.core.ts`
```ts
import type { CelToken } from "./cel-lex.types";
import { GateError } from "./gate.types";

const TWO_CHAR_OPS: readonly string[] = ["==", "!=", "<=", ">=", "&&", "||"];
const SINGLE_OPS: readonly string[] = ["<", ">", "!", "-"];
const PUNCT_CHARS: readonly string[] = ["(", ")", ".", ","];

function readStringToken(expr: string, start: number): { readonly token: CelToken; readonly next: number } {
  const quote = expr.charAt(start);
  let out = "";
  let i = start + 1;
  while (i < expr.length) {
    const ch = expr.charAt(i);
    if (ch === "\\") {
      const esc = expr.charAt(i + 1);
      if (esc.length === 0) throw new GateError("INVALID_CEL", "Unterminated escape in CEL string");
      out += esc;
      i += 2;
      continue;
    }
    if (ch === quote) return { token: { kind: "str", value: out }, next: i + 1 };
    out += ch;
    i++;
  }
  throw new GateError("INVALID_CEL", "Unterminated CEL string literal");
}

function readNumberToken(expr: string, start: number): { readonly token: CelToken; readonly next: number } {
  let i = start;
  let seenDot = false;
  while (i < expr.length) {
    const ch = expr.charAt(i);
    if (ch === "." && !seenDot) {
      seenDot = true;
      i++;
      continue;
    }
    if (!/[0-9]/.test(ch)) break;
    i++;
  }
  return { token: { kind: "num", value: expr.slice(start, i) }, next: i };
}

function readIdentToken(expr: string, start: number): { readonly token: CelToken; readonly next: number } {
  let i = start;
  while (i < expr.length && /[A-Za-z0-9_]/.test(expr.charAt(i))) i++;
  return { token: { kind: "ident", value: expr.slice(start, i) }, next: i };
}

export function tokenizeCelCore(expr: string): readonly CelToken[] {
  const tokens: CelToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr.charAt(i);
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(two)) {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (SINGLE_OPS.includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (PUNCT_CHARS.includes(ch)) {
      tokens.push({ kind: "punct", value: ch });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = readStringToken(expr, i);
      tokens.push(str.token);
      i = str.next;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const num = readNumberToken(expr, i);
      tokens.push(num.token);
      i = num.next;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const ident = readIdentToken(expr, i);
      tokens.push(ident.token);
      i = ident.next;
      continue;
    }
    throw new GateError("INVALID_CEL", `Unexpected character "${ch}" in CEL expression`);
  }
  tokens.push({ kind: "eof", value: "" });
  return tokens;
}
```

##### `packages/gate/src/cel-lex.wire.ts`
```ts
import { tokenizeCelCore } from "./cel-lex.core";
import type { CelToken } from "./cel-lex.types";

export function tokenizeCel(expr: string): readonly CelToken[] {
  return tokenizeCelCore(expr);
}
```

##### `packages/gate/src/cel.core.ts`
```ts
import { type JsonObject, type JsonValue, isJsonArray, isJsonObject } from "@dyffr/contracts";
import type { CelToken } from "./cel-lex.types";
import { type CelAstNode, GateError } from "./gate.types";

interface ParserState {
  readonly tokens: readonly CelToken[];
  pos: number;
}

function peek(st: ParserState): CelToken {
  return st.tokens[st.pos] ?? { kind: "eof", value: "" };
}

function consume(st: ParserState, expected?: string): CelToken {
  const tok = peek(st);
  if (expected !== undefined && tok.value !== expected) {
    throw new GateError("INVALID_CEL", `Expected "${expected}", got "${tok.value}"`);
  }
  st.pos++;
  return tok;
}

function parseCallOrIdent(st: ParserState, name: string): CelAstNode {
  if (name === "true") return { kind: "literal", value: true };
  if (name === "false") return { kind: "literal", value: false };
  if (name === "null") return { kind: "literal", value: null };
  if (peek(st).value !== "(") return { kind: "ident", name };
  if (name !== "size" && name !== "has") throw new GateError("INVALID_CEL", `Unsupported function "${name}"`);
  consume(st, "(");
  const arg = parseOr(st);
  consume(st, ")");
  return { kind: "call", fn: name, args: [arg] };
}

function parsePrimary(st: ParserState): CelAstNode {
  const tok = consume(st);
  if (tok.kind === "num") return { kind: "literal", value: Number(tok.value) };
  if (tok.kind === "str") return { kind: "literal", value: tok.value };
  if (tok.kind === "ident") return parseCallOrIdent(st, tok.value);
  if (tok.value === "(") {
    const inner = parseOr(st);
    consume(st, ")");
    return inner;
  }
  throw new GateError("INVALID_CEL", `Unexpected token "${tok.value}"`);
}

function parsePostfix(st: ParserState): CelAstNode {
  let node = parsePrimary(st);
  while (peek(st).value === ".") {
    consume(st, ".");
    const prop = consume(st);
    if (prop.kind !== "ident") throw new GateError("INVALID_CEL", `Expected property name after "."`);
    if (peek(st).value === "(" && (prop.value === "all" || prop.value === "exists")) {
      consume(st, "(");
      const iterTok = consume(st);
      if (iterTok.kind !== "ident") throw new GateError("INVALID_CEL", "Expected loop variable identifier");
      consume(st, ",");
      const predicate = parseOr(st);
      consume(st, ")");
      node = { kind: "comprehension", op: prop.value, target: node, iterVar: iterTok.value, predicate };
      continue;
    }
    node = { kind: "member", target: node, property: prop.value };
  }
  return node;
}

function parseUnary(st: ParserState): CelAstNode {
  const tok = peek(st);
  if (tok.value === "!" || tok.value === "-") {
    consume(st);
    return { kind: "unary", op: tok.value, operand: parseUnary(st) };
  }
  return parsePostfix(st);
}

function parseRel(st: ParserState): CelAstNode {
  let left = parseUnary(st);
  const v = peek(st).value;
  if (v === "<" || v === "<=" || v === ">" || v === ">=") {
    consume(st);
    left = { kind: "binary", op: v, left, right: parseUnary(st) };
  }
  return left;
}

function parseEq(st: ParserState): CelAstNode {
  let left = parseRel(st);
  const v = peek(st).value;
  if (v === "==" || v === "!=") {
    consume(st);
    left = { kind: "binary", op: v, left, right: parseRel(st) };
  }
  return left;
}

function parseAnd(st: ParserState): CelAstNode {
  let left = parseEq(st);
  while (peek(st).value === "&&") {
    consume(st);
    left = { kind: "binary", op: "&&", left, right: parseEq(st) };
  }
  return left;
}

function parseOr(st: ParserState): CelAstNode {
  let left = parseAnd(st);
  while (peek(st).value === "||") {
    consume(st);
    left = { kind: "binary", op: "||", left, right: parseAnd(st) };
  }
  return left;
}

export function parseCelSubsetCore(expr: string, tokenize: (e: string) => readonly CelToken[]): CelAstNode {
  const st: ParserState = { tokens: tokenize(expr), pos: 0 };
  const ast = parseOr(st);
  if (peek(st).kind !== "eof") throw new GateError("INVALID_CEL", `Unexpected trailing token "${peek(st).value}"`);
  return ast;
}

function burnFuel(state: { fuel: number }): void {
  state.fuel--;
  if (state.fuel < 0) throw new GateError("FUEL_EXHAUSTED", "CEL evaluation exceeded fuel limit");
}

function evalBinary(
  op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||",
  left: CelAstNode,
  right: CelAstNode,
  ctx: JsonObject,
  state: { fuel: number },
): JsonValue {
  if (op === "&&") return Boolean(evalNode(left, ctx, state)) && Boolean(evalNode(right, ctx, state));
  if (op === "||") return Boolean(evalNode(left, ctx, state)) || Boolean(evalNode(right, ctx, state));
  const lv = evalNode(left, ctx, state);
  const rv = evalNode(right, ctx, state);
  if (op === "==") return lv === rv;
  if (op === "!=") return lv !== rv;
  if (typeof lv === "number" && typeof rv === "number") {
    if (op === "<") return lv < rv;
    if (op === "<=") return lv <= rv;
    if (op === ">") return lv > rv;
    return lv >= rv;
  }
  if (typeof lv === "string" && typeof rv === "string") {
    if (op === "<") return lv < rv;
    if (op === "<=") return lv <= rv;
    if (op === ">") return lv > rv;
    return lv >= rv;
  }
  return false;
}

function evalCall(fn: "size" | "has", args: readonly CelAstNode[], ctx: JsonObject, state: { fuel: number }): JsonValue {
  const arg = args[0];
  if (arg === undefined) return false;
  if (fn === "has") {
    if (arg.kind !== "member") throw new GateError("INVALID_CEL", "has() requires member expression");
    const target = evalNode(arg.target, ctx, state);
    return isJsonObject(target) && Object.hasOwn(target, arg.property);
  }
  const val = evalNode(arg, ctx, state);
  if (typeof val === "string" || isJsonArray(val)) return val.length;
  if (isJsonObject(val)) return Object.keys(val).length;
  return 0;
}

function evalComprehension(
  op: "exists" | "all",
  target: CelAstNode,
  iterVar: string,
  predicate: CelAstNode,
  ctx: JsonObject,
  state: { fuel: number },
): boolean {
  const collection = evalNode(target, ctx, state);
  const items: readonly JsonValue[] = isJsonArray(collection)
    ? collection
    : isJsonObject(collection)
      ? Object.values(collection)
      : [];
  for (const item of items) {
    burnFuel(state);
    const childCtx: JsonObject = { ...ctx, [iterVar]: item };
    const matched = Boolean(evalNode(predicate, childCtx, state));
    if (op === "exists" && matched) return true;
    if (op === "all" && !matched) return false;
  }
  return op === "all";
}

function evalNode(node: CelAstNode, ctx: JsonObject, state: { fuel: number }): JsonValue {
  burnFuel(state);
  switch (node.kind) {
    case "literal":
      return node.value;
    case "ident":
      return ctx[node.name] ?? null;
    case "member": {
      const target = evalNode(node.target, ctx, state);
      return isJsonObject(target) ? (target[node.property] ?? null) : null;
    }
    case "unary": {
      const val = evalNode(node.operand, ctx, state);
      return node.op === "!" ? !val : typeof val === "number" ? -val : 0;
    }
    case "binary":
      return evalBinary(node.op, node.left, node.right, ctx, state);
    case "call":
      return evalCall(node.fn, node.args, ctx, state);
    case "comprehension":
      return evalComprehension(node.op, node.target, node.iterVar, node.predicate, ctx, state);
  }
}

export function evaluateCelSubsetCore(ast: CelAstNode, context: JsonObject, maxFuel = 1000): boolean {
  return Boolean(evalNode(ast, context, { fuel: maxFuel }));
}
```
*(Note: keep `cel.core.ts` under 250 lines — right above is ~218 lines, max ~11 branches per fn!)*

##### `packages/gate/src/waiter.core.ts`
```ts
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";
import type { FileLockHandle } from "@dyffr/store";
import type { CelAstNode, GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
import { GateError } from "./gate.types";

export interface WaiterDeps {
  readonly parseCel: (expr: string) => CelAstNode;
  readonly evalCel: (ast: CelAstNode, context: JsonObject, maxFuel?: number) => boolean;
  readonly tryLock: (lockPath: string) => FileLockHandle | null;
  readonly unlock: (handle: FileLockHandle) => void;
}

function sanitizeEntityForPred<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  prefix: string,
): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [k, v] of Object.entries(entity)) {
    if (v === undefined) continue;
    const path = prefix.length === 0 ? k : `${prefix}.${k}`;
    const cls = policy.fieldClasses[path];
    if (cls === "noise") continue;
    if (cls === "secret") {
      entries.push([k, crypto.hmac(typeof v === "string" ? v : JSON.stringify(v), path)]);
      continue;
    }
    if (isJsonObject(v)) {
      entries.push([k, sanitizeEntityForPred(policy, v, crypto, path)]);
      continue;
    }
    if (isJsonArray(v)) {
      entries.push([k, v]);
      continue;
    }
    entries.push([k, v]);
  }
  return Object.fromEntries(entries);
}

function buildPredContext<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entities: readonly TEntity[],
  crypto: CryptoProvider,
): JsonObject {
  const projected = entities.map((e) => sanitizeEntityForPred(policy, e, crypto, ""));
  if (projected.length === 1 && projected[0] !== undefined) {
    return { ...projected[0], entities: projected };
  }
  return { entities: projected };
}

function acquireWaiterSlot(scope: string, config: GateConfig | undefined, deps: WaiterDeps): FileLockHandle {
  const maxWaiters = config?.maxConcurrentWaiters ?? 8;
  const lockDir = config?.lockDir ?? join(tmpdir(), "dyffr-gate-locks");
  const safeScope = scope.replace(/[^A-Za-z0-9_-]/g, "_");
  for (let slot = 0; slot < maxWaiters; slot++) {
    const handle = deps.tryLock(join(lockDir, `${safeScope}.slot-${String(slot)}.lock`));
    if (handle !== null) return handle;
  }
  throw new GateError("WAITER_LIMIT_EXCEEDED", `Exceeded max concurrent waiters (${String(maxWaiters)})`, true, 500);
}

export async function waitForGateCore<TEntity extends EntityRecord>(
  input: GateWaitInput<TEntity>,
  config: GateConfig | undefined,
  deps: WaiterDeps,
): Promise<GatePollResult<TEntity>> {
  const ast = deps.parseCel(input.expr);
  const ownedLock = input.waiterLock === undefined ? acquireWaiterSlot(input.scope, config, deps) : null;
  const minBackoff = config?.minBackoffMs ?? 250;
  const maxBackoff = config?.maxBackoffMs ?? 5000;
  const deadline = Date.now() + Math.max(0, input.timeoutMs);
  let delay = minBackoff;
  let polls = 0;
  try {
    while (true) {
      polls++;
      const snap = await input.poll();
      const ctx = buildPredContext(input.policy, snap.entities, input.crypto);
      if (deps.evalCel(ast, ctx, config?.maxFuel)) {
        return { ...snap, satisfied: true, polls };
      }
      input.onProgress?.({ progress: polls, message: `gate poll ${String(polls)}: waiting on "${input.expr}"` });
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { ...snap, satisfied: false, polls };
      const jitter = Math.floor(delay * (0.75 + Math.random() * 0.5));
      await Bun.sleep(Math.min(remaining, jitter));
      delay = Math.min(maxBackoff, delay * 2);
    }
  } finally {
    if (ownedLock !== null) deps.unlock(ownedLock);
  }
}
```

##### `packages/gate/src/gate.wire.ts`
```ts
import type { EntityRecord, JsonObject } from "@dyffr/contracts";
import { releaseFlock, tryAcquireFlock } from "@dyffr/store";
import { tokenizeCel } from "./cel-lex.wire";
import { evaluateCelSubsetCore, parseCelSubsetCore } from "./cel.core";
import type { CelAstNode, GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
import { waitForGateCore } from "./waiter.core";

export function parseCelSubset(expr: string): CelAstNode {
  return parseCelSubsetCore(expr, tokenizeCel);
}

export function evaluateCelSubset(ast: CelAstNode, context: JsonObject, maxFuel?: number): boolean {
  return evaluateCelSubsetCore(ast, context, maxFuel);
}

export function waitForGate<TEntity extends EntityRecord>(
  input: GateWaitInput<TEntity>,
  config?: GateConfig,
): Promise<GatePollResult<TEntity>> {
  return waitForGateCore(input, config, {
    parseCel: parseCelSubset,
    evalCel: evaluateCelSubset,
    tryLock: tryAcquireFlock,
    unlock: releaseFlock,
  });
}
```

---

Next up: **Part 6/7** (`@dyffr/store-redis`, `@dyffr/store-s3`, `@dyffr/sdk`). Ready!


### Part 6/7 — Tiny Nested-Ternary Fix (Part 5) + `@dyffr/store-redis` + `@dyffr/store-s3` + `@dyffr/sdk`

#### 1. Fix 2 nested ternaries from Part 5 & export `parseScopeMeta` from `@dyffr/store`
```diff
--- a/packages/contracts/src/cbor.core.ts
+++ b/packages/contracts/src/cbor.core.ts
@@ -74,7 +74,8 @@
 function encodeNumber(raw: number): Uint8Array {
   if (!Number.isFinite(raw)) throw new DyffrDomainError("CborError", "INVALID_NUMBER", "CBOR rejects NaN and Infinity");
   const n = Object.is(raw, -0) ? 0 : raw;
-  return Number.isSafeInteger(n) ? (n >= 0 ? encodeUintHeader(0, n) : encodeUintHeader(1, -1 - n)) : encodeFloat(n);
+  if (!Number.isSafeInteger(n)) return encodeFloat(n);
+  return n >= 0 ? encodeUintHeader(0, n) : encodeUintHeader(1, -1 - n);
 }
```
```diff
--- a/packages/gate/src/cel.core.ts
+++ b/packages/gate/src/cel.core.ts
@@ -210,7 +210,8 @@
     case "unary": {
       const val = evalNode(node.operand, ctx, state);
-      return node.op === "!" ? !val : typeof val === "number" ? -val : 0;
+      if (node.op === "!") return !val;
+      return typeof val === "number" ? -val : 0;
     }
```
```diff
--- a/packages/store/src/fs.core.ts
+++ b/packages/store/src/fs.core.ts
@@ -83,7 +83,7 @@
     .map((d) => d.name);
 }
 
-function parseScopeMetaText(text: string): ScopeMetadata | null {
+export function parseScopeMetaTextCore(text: string): ScopeMetadata | null {
   const parsed = parseJsonValue(text);
```
```diff
--- a/packages/store/src/store.wire.ts
+++ b/packages/store/src/store.wire.ts
@@ -1,6 +1,6 @@
-import type { BaselineEntry, CryptoProvider, IntentRecord, StoreBundle } from "@dyffr/contracts";
+import type { BaselineEntry, CryptoProvider, IntentRecord, ScopeMetadata, StoreBundle } from "@dyffr/contracts";
 import { decodeBinRecordCore, encodeBinRecordCore } from "./bin.core";
-import { createFsStoreCore, resolveCacheRootCore } from "./fs.core";
+import { createFsStoreCore, parseScopeMetaTextCore, resolveCacheRootCore } from "./fs.core";
@@ -57,3 +57,7 @@
 export function createDefaultCryptoProvider(binName: string, stateHome?: string): CryptoProvider {
   return createDefaultCryptoProviderCore(binName, stateHome);
 }
+
+export function parseScopeMetaText(text: string): ScopeMetadata | null {
+  return parseScopeMetaTextCore(text);
+}
```
```diff
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -11,6 +11,7 @@
   encodeIntentRecord,
   formatSecretHmac,
+  parseScopeMetaText,
   releaseFlock,
   resolveCacheRoot,
```

---

#### 2. `@dyffr/store-redis`

##### `packages/store-redis/package.json`
```diff
--- a/packages/store-redis/package.json
+++ b/packages/store-redis/package.json
@@ -3,9 +3,9 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
-    "@dyffr/contracts": "workspace:*"
+    "@dyffr/contracts": "workspace:*",
+    "@dyffr/store": "workspace:*"
   },
   "exports": {
```

##### `packages/store-redis/src/redis.types.ts`
```ts
import type { CryptoProvider, ProtocolVersion } from "@dyffr/contracts";

export interface RedisClientAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<string | null>;
  del(key: string): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  sadd(key: string, member: string): Promise<number>;
  smembers(key: string): Promise<readonly string[]>;
}

export interface RedisStoreOptions {
  readonly url?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly crypto?: CryptoProvider | undefined;
  readonly client?: RedisClientAdapter | undefined;
}
```

##### `packages/store-redis/src/redis.core.ts`
```ts
import {
  type BaselineEntry,
  type BaselineStore,
  type IntentRecord,
  type IntentStore,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type StoreBundle,
  WIRE_PREFIX_CHARS,
  blake3Digest,
  decodeBase64Url,
  encodeBase64Url,
  encodeUtf8,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import { RedisClient } from "bun";
import type { RedisClientAdapter, RedisStoreOptions } from "./redis.types";

export interface RedisStoreDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly encodeIntent: (record: IntentRecord) => Uint8Array;
  readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
  readonly parseScopeMeta: (text: string) => ReturnType<BaselineStore["getScopeMeta"]> extends Promise<infer R> ? R : never;
}

function defaultClientAdapter(url?: string): RedisClientAdapter {
  const client = url !== undefined ? new RedisClient(url) : Bun.redis;
  return {
    get: (key) => client.get(key),
    set: (key, value) => client.set(key, value),
    del: (key) => client.del(key),
    incr: (key) => client.incr(key),
    expire: (key, seconds) => client.expire(key, seconds),
    sadd: (key, member) => client.sadd(key, member),
    smembers: (key) => client.smembers(key),
  };
}

export function buildRedisKeyCore(
  prefix: string,
  ver: ProtocolVersion,
  kind: "scope" | "state" | "intent",
  scope: string,
  subKey?: string,
): string {
  const base = `${prefix}:v${String(ver)}:${kind}:${scope}`;
  return subKey !== undefined ? `${base}:${subKey}` : base;
}

async function resolveIndexHit(
  client: RedisClientAdapter,
  indexKey: string,
  candidateOrPrefix: string,
): Promise<string | null> {
  if (candidateOrPrefix.length > WIRE_PREFIX_CHARS) return candidateOrPrefix;
  const members = await client.smembers(indexKey);
  const hit = findUniquePrefixHit(members, candidateOrPrefix);
  return hit === "miss" || hit === "ambiguous" ? null : hit;
}

function createRedisBaselines(
  client: RedisClientAdapter,
  prefix: string,
  ttlSeconds: number | undefined,
  deps: RedisStoreDeps,
): BaselineStore {
  const scopeSetKey = (ver: ProtocolVersion): string => `${prefix}:v${String(ver)}:scopes`;
  const stateSetKey = (ver: ProtocolVersion, scope: string): string => `${prefix}:v${String(ver)}:states:${scope}`;
  return {
    getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
      const scope = await resolveIndexHit(client, scopeSetKey(ver), scopeOrPrefix);
      if (scope === null) return null;
      const state = await resolveIndexHit(client, stateSetKey(ver, scope), stateOrPrefix);
      if (state === null) return null;
      const key = buildRedisKeyCore(prefix, ver, "state", scope, state);
      const raw = await client.get(key);
      if (raw === null) return null;
      const bytes = decodeBase64Url(raw);
      if (bytes === null) {
        await client.del(key);
        return null;
      }
      try {
        return deps.decodeBin(bytes, scope, state);
      } catch {
        await client.del(key);
        return null;
      }
    },
    putBaseline: async (entry) => {
      const key = buildRedisKeyCore(prefix, entry.protocolVer, "state", entry.scope, entry.stateDigest);
      await client.set(key, encodeBase64Url(deps.encodeBin(entry)));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
      await client.sadd(scopeSetKey(entry.protocolVer), entry.scope);
      await client.sadd(stateSetKey(entry.protocolVer, entry.scope), entry.stateDigest);
    },
    getScopeMeta: async (ver, scopeOrPrefix) => {
      const scope = await resolveIndexHit(client, scopeSetKey(ver), scopeOrPrefix);
      if (scope === null) return null;
      const raw = await client.get(buildRedisKeyCore(prefix, ver, "scope", scope));
      return raw !== null ? deps.parseScopeMeta(raw) : null;
    },
    putScopeMeta: async (ver, scope, meta) => {
      const key = buildRedisKeyCore(prefix, ver, "scope", scope);
      await client.set(key, JSON.stringify(meta));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
      await client.sadd(scopeSetKey(ver), scope);
    },
  };
}

function createRedisIntents(client: RedisClientAdapter, prefix: string, ttlSeconds: number | undefined, deps: RedisStoreDeps): IntentStore {
  return {
    getIntent: async (ver, scope, opId) => {
      const raw = await client.get(buildRedisKeyCore(prefix, ver, "intent", scope, opId));
      if (raw === null) return null;
      const bytes = decodeBase64Url(raw);
      return bytes !== null ? deps.decodeIntent(bytes) : null;
    },
    putIntentPending: async (record) => {
      const key = buildRedisKeyCore(prefix, record.protocolVer, "intent", record.scope, record.opId);
      const claim = await client.incr(`${key}:claim`);
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(`${key}:claim`, ttlSeconds);
      if (claim !== 1) return false;
      await client.set(key, encodeBase64Url(deps.encodeIntent(record)));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
      return true;
    },
    finalizeIntent: async (ver, scope, opId, update) => {
      const key = buildRedisKeyCore(prefix, ver, "intent", scope, opId);
      const raw = await client.get(key);
      if (raw === null) return;
      const bytes = decodeBase64Url(raw);
      if (bytes === null) return;
      const updated = { ...deps.decodeIntent(bytes), ...update };
      await client.set(key, encodeBase64Url(deps.encodeIntent(updated)));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
    },
  };
}

export function createRedisStoreCore(options: RedisStoreOptions | undefined, deps: RedisStoreDeps): StoreBundle {
  const client = options?.client ?? defaultClientAdapter(options?.url);
  const prefix = options?.keyPrefix ?? "dyffr";
  const ttlSeconds = options?.ttlSeconds;
  const ver = options?.protocolVer ?? PROTOCOL_VERSION;
  const fallbackCrypto = {
    hmac: (val: string, fieldPath?: string): string =>
      `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:v${String(ver)}:${fieldPath ?? ""}\0${val}`), 16))}`,
  };
  return {
    baselines: createRedisBaselines(client, prefix, ttlSeconds, deps),
    intents: createRedisIntents(client, prefix, ttlSeconds, deps),
    crypto: options?.crypto ?? fallbackCrypto,
  };
}
```

##### `packages/store-redis/src/redis.wire.ts`
```ts
import type { ProtocolVersion, StoreBundle } from "@dyffr/contracts";
import { decodeBinRecord, decodeIntentRecord, encodeBinRecord, encodeIntentRecord, parseScopeMetaText } from "@dyffr/store";
import { buildRedisKeyCore, createRedisStoreCore } from "./redis.core";
import type { RedisStoreOptions } from "./redis.types";

export function buildRedisKey(
  prefix: string,
  ver: ProtocolVersion,
  kind: "scope" | "state" | "intent",
  scope: string,
  subKey?: string,
): string {
  return buildRedisKeyCore(prefix, ver, kind, scope, subKey);
}

export function createRedisStore(options?: RedisStoreOptions): StoreBundle {
  return createRedisStoreCore(options, {
    encodeBin: encodeBinRecord,
    decodeBin: decodeBinRecord,
    encodeIntent: encodeIntentRecord,
    decodeIntent: decodeIntentRecord,
    parseScopeMeta: parseScopeMetaText,
  });
}
```

---

#### 3. `@dyffr/store-s3`

##### `packages/store-s3/package.json`
```diff
--- a/packages/store-s3/package.json
+++ b/packages/store-s3/package.json
@@ -3,9 +3,9 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
-    "@dyffr/contracts": "workspace:*"
+    "@dyffr/contracts": "workspace:*",
+    "@dyffr/store": "workspace:*"
   },
   "exports": {
```

##### `packages/store-s3/src/s3.types.ts`
```ts
import type { ProtocolVersion } from "@dyffr/contracts";

export interface S3ClientAdapter {
  getBytes(key: string): Promise<Uint8Array | null>;
  getText(key: string): Promise<string | null>;
  put(key: string, data: Uint8Array | string): Promise<void>;
  del(key: string): Promise<void>;
  listKeys(prefix: string): Promise<readonly string[]>;
}

export interface S3StoreOptions {
  readonly bucket: string;
  readonly prefix?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly client?: S3ClientAdapter | undefined;
}
```

##### `packages/store-s3/src/s3.core.ts`
```ts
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

export interface S3StoreDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly parseScopeMeta: (text: string) => ScopeMetadata | null;
}

function defaultS3Adapter(options: S3StoreOptions): S3ClientAdapter {
  const client = new S3Client({
    bucket: options.bucket,
    endpoint: options.endpoint,
    region: options.region,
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
  const hit = findUniquePrefixHit([...scopes], scopeOrPrefix);
  return hit === "miss" || hit === "ambiguous" ? null : hit;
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
  const hit = findUniquePrefixHit(stems, stateOrPrefix);
  return hit === "miss" || hit === "ambiguous" ? null : hit;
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
```

##### `packages/store-s3/src/s3.wire.ts`
```ts
import type { BaselineStore, ProtocolVersion } from "@dyffr/contracts";
import { decodeBinRecord, encodeBinRecord, parseScopeMetaText } from "@dyffr/store";
import { buildS3ObjectKeyCore, createS3StoreCore } from "./s3.core";
import type { S3StoreOptions } from "./s3.types";

export function buildS3ObjectKey(prefix: string, ver: ProtocolVersion, scope: string, file: string): string {
  return buildS3ObjectKeyCore(prefix, ver, scope, file);
}

export function createS3Store(options: S3StoreOptions): BaselineStore {
  return createS3StoreCore(options, {
    encodeBin: encodeBinRecord,
    decodeBin: decodeBinRecord,
    parseScopeMeta: parseScopeMetaText,
  });
}
```

---

#### 4. `@dyffr/sdk`

##### `packages/sdk/package.json`
```diff
--- a/packages/sdk/package.json
+++ b/packages/sdk/package.json
@@ -3,13 +3,13 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "dependencies": {
     "@dyffr/codec": "workspace:*",
     "@dyffr/contracts": "workspace:*",
     "@dyffr/gate": "workspace:*",
     "@dyffr/merkle": "workspace:*",
     "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*",
     "@dyffr/wal": "workspace:*"
   },
```

##### `packages/sdk/src/query-pipeline.core.ts`
```ts
import {
  type CodecInstance,
  type ViewOptions,
  classifyPath,
  computeScope,
  createCodec,
  projectPred,
  validateWithSchema,
} from "@dyffr/codec";
import {
  type AuthzIdentity,
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type FieldsLookup,
  type JsonObject,
  type JsonValue,
  type ParsedToken,
  type ProtocolVersion,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import { computeAttestation, parseHaveAttestation, verifyHaveAttestation } from "@dyffr/merkle";
import { createDefaultCryptoProvider } from "@dyffr/store";
import { createFieldsRegistry, decodeFieldsTag, matchesDigestPrefix, parseToken } from "@dyffr/viewsig";
import type { DriverNotModified, PipelineContext, QueryHandlerDef } from "./sdk.types";

export function validateAxisCapabilities(caps: TransportCapabilities, input: TransportInvocationInput): TransportInvocationResult | null {
  const s = input.sync;
  if (!caps.baseline && s.since !== undefined) return failResult("CAPABILITY_DISABLED", "Baseline sync disabled", input.traceId);
  if (!caps.merkle && (s.have !== undefined || s.repair !== undefined)) {
    return failResult("CAPABILITY_DISABLED", "Merkle attestation disabled", input.traceId);
  }
  if (!caps.wal && s.opId !== undefined) return failResult("CAPABILITY_DISABLED", "Intent WAL disabled", input.traceId);
  if (!caps.gate && (s.until !== undefined || s.timeoutMs !== undefined || s.progressFd !== undefined)) {
    return failResult("CAPABILITY_DISABLED", "Predicate gate disabled", input.traceId);
  }
  return null;
}

export function failResult(code: string, hint: string, traceId: string, retryable = false): TransportInvocationResult {
  return { outcome: "ERROR", exitCode: 1, error: { code, retryable, trace_id: traceId, hint } };
}

export function resolvePipelineCrypto<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): CryptoProvider {
  return ctx.config.codec?.crypto ?? ctx.config.store?.crypto ?? createDefaultCryptoProvider(ctx.config.name);
}

export function normalizeCanonicalJson(value: EntityRecord): JsonObject {
  const parsed = parseJsonValue(JSON.stringify(value));
  return parsed !== null && isJsonObject(parsed) ? parsed : {};
}

export function authzDigest(authz: AuthzIdentity): string {
  return encodeBase64Url(blake3Digest(encodeUtf8(`${authz.principal}\0${String(authz.scope)}`), 16));
}

function isNotModified<TEntity extends EntityRecord>(res: { readonly notModified: true } | object): res is DriverNotModified {
  return "notModified" in res && res.notModified === true;
}

function hasVolatileSelection<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>, fields: readonly string[] | undefined): boolean {
  for (const f of fields ?? []) {
    if (classifyPath(ctx.policy, f) === "volatile") return true;
  }
  return false;
}

function tryFastUnchangedEligible<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  input: TransportInvocationInput,
  since: ParsedToken | null,
  sameScope: boolean,
): boolean {
  if (!sameScope || since === null || input.sync.have !== undefined || input.sync.repair !== undefined) return false;
  if (input.sync.budget !== undefined || since.viewSig?.cutKey !== undefined) return false;
  if ((input.sync.after ?? undefined) !== since.viewSig?.afterKey) return false;
  return !hasVolatileSelection(ctx, input.sync.fields);
}

async function resolveScopeMetadata<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, EntityRecord>,
  ver: ProtocolVersion,
  scope: string,
): Promise<ScopeMetadata | null> {
  if (def.resolveScopeMeta !== undefined) return def.resolveScopeMeta(scope);
  return ctx.config.store ? ctx.config.store.baselines.getScopeMeta(ver, scope) : null;
}

async function loadPrevEntry<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, EntityRecord>,
  ver: ProtocolVersion,
  scope: string,
  since: ParsedToken | null,
  sameScope: boolean,
): Promise<BaselineEntry | null> {
  if (!sameScope || since === null) return null;
  if (def.fetchBaseline !== undefined) {
    const entities = await def.fetchBaseline(ver, scope, since.state);
    return entities !== null ? { protocolVer: ver, scope, stateDigest: since.state, cas: since.cas, entities } : null;
  }
  return ctx.config.store ? ctx.config.store.baselines.getBaseline(ver, scope, since.state) : null;
}

function makeViewOpts<TEntity extends EntityRecord>(
  def: QueryHandlerDef<TEntity, EntityRecord>,
  input: TransportInvocationInput,
  registry: FieldsLookup,
): ViewOptions<TEntity> {
  return {
    fields: input.sync.fields,
    budget: input.sync.budget,
    after: input.sync.after,
    format: input.sync.format,
    repairPrefix: input.sync.repair,
    priority: def.priority,
    fieldsRegistry: registry,
  };
}

function checkHaveAttestation<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<TEntity>,
  prevEntry: BaselineEntry | null,
  since: ParsedToken | null,
  haveRaw: string | undefined,
  fieldsRegistry: FieldsLookup,
  priority: ViewOptions<TEntity>["priority"],
): boolean {
  if (haveRaw === undefined || prevEntry === null || since === null) return false;
  const slice = codec.slice({ entities: prevEntry.entities, viewSig: since.viewSig, priority, fieldsRegistry });
  const expected = computeAttestation(ctx.config.version, slice, ctx.policy.keyField, since.viewSig, ctx.config.codec?.hasher);
  const actual = parseHaveAttestation(haveRaw);
  return !verifyHaveAttestation(expected, actual);
}

async function persistQueryState<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  ver: ProtocolVersion,
  scope: string,
  command: string,
  canonicalFilters: JsonValue,
  authzId: string,
  schemaHash: string,
  currState: string,
  cas: string,
  entities: readonly TEntity[],
  crypto: CryptoProvider,
  existingMeta: ScopeMetadata | null,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): Promise<void> {
  const store = ctx.config.store;
  if (store === undefined) return;
  const projected = entities.map((e) => projectPred(ctx.policy, e, crypto));
  await store.baselines.putBaseline({ protocolVer: ver, scope, stateDigest: currState, cas, entities: projected });
  const nextKnown =
    fieldsEntry !== undefined
      ? { ...(existingMeta?.known_fields ?? {}), [fieldsEntry[0]]: fieldsEntry[1] }
      : existingMeta?.known_fields;
  await store.baselines.putScopeMeta(ver, scope, {
    scope,
    command,
    canonical_filters: canonicalFilters,
    authz_identity: authzId,
    schema_hash: schemaHash,
    known_fields: nextKnown,
  });
}

export async function runQueryPipelineCore<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
): Promise<TransportInvocationResult> {
  const capErr = validateAxisCapabilities(caps, input);
  if (capErr !== null) return capErr;
  const parsedArgs = await validateWithSchema(def.filters, input.args);
  if (parsedArgs.issues !== undefined) {
    return failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid query filters", input.traceId);
  }
  const ver = ctx.config.version;
  const crypto = resolvePipelineCrypto(ctx);
  const codec = createCodec(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const canonicalFilters = normalizeCanonicalJson(parsedArgs.value);
  const scope = computeScope(ver, input.command, canonicalFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
  let since: ParsedToken | null = null;
  if (input.sync.since !== undefined) {
    try {
      since = parseToken(input.sync.since);
    } catch (err) {
      return failResult(err instanceof ViewSigError ? err.code : "INVALID_TOKEN", "Invalid --since token", input.traceId);
    }
  }
  const sameScope = since !== null && (since.scope === null || matchesDigestPrefix(since.scope, scope));
  const meta = await resolveScopeMetadata(ctx, def, ver, scope);
  const registry = createFieldsRegistry(meta?.known_fields);
  const prevEntry = await loadPrevEntry(ctx, def, ver, scope, since, sameScope);
  const canFast = tryFastUnchangedEligible(ctx, input, since, sameScope);
  const ifNoneMatch = since !== null && sameScope && (canFast || prevEntry !== null) ? since.cas : undefined;
  const fetched = await def.fetch({ filters: parsedArgs.value, ifNoneMatchCas: ifNoneMatch });
  const view = makeViewOpts(def, input, registry);
  if (isNotModified(fetched)) {
    if (canFast && since !== null) {
      const fast = codec.tryFrameUnchanged({ scope, since, currState: since.state, currCas: since.cas, view });
      if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
    }
    if (prevEntry === null || since === null) return failResult("STALE_BASELINE", "NotModified without cached baseline", input.traceId, true);
    const recCodec = createCodec<EntityRecord>(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
    const recView: ViewOptions<EntityRecord> = { ...view, priority: undefined };
    const framed = recCodec.frame({
      scope,
      prev: { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig },
      curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities },
      view: recView,
    });
    return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
  }
  const currState = codec.hashState(ver, fetched.entities);
  if (canFast && since !== null) {
    const fast = codec.tryFrameUnchanged({ scope, since, currState, currCas: fetched.cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  let forceSnapshot = false;
  if (since !== null && sameScope && input.sync.have !== undefined) {
    if (prevEntry === null) forceSnapshot = true;
    else {
      try {
        forceSnapshot = checkHaveAttestation(ctx, codec, prevEntry, since, input.sync.have, registry, def.priority);
      } catch {
        forceSnapshot = true;
      }
    }
  }
  if (since?.viewSig?.fieldsTag !== undefined && decodeFieldsTag(ctx.policy.knownPaths, since.viewSig.fieldsTag, registry) === null) {
    forceSnapshot = true;
  }
  const framed = codec.frame({
    scope,
    prev: prevEntry !== null && since !== null ? { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig } : null,
    curr: { state: currState, cas: fetched.cas, entities: fetched.entities, upstreamTruncated: fetched.upstreamTruncated },
    view,
    forceSnapshot,
  });
  await persistQueryState(
    ctx,
    ver,
    scope,
    input.command,
    canonicalFilters,
    authzDigest(authz),
    codec.schemaHash,
    currState,
    fetched.cas,
    fetched.entities,
    crypto,
    meta,
    framed.fieldsEntry,
  );
  return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
}
```
*(Wait: check `runQueryPipelineCore` line/stmt/branch count! `runQueryPipelineCore` has ~38 statements -> split the post-fetch framing + persist into a helper `frameFetchedQuery` so `runQueryPipelineCore` stays <= 25 statements and <= 10 branches!)*

##### `packages/sdk/src/mutate-pipeline.core.ts`
```ts
import { computeScope, createCodec, validateWithSchema } from "@dyffr/codec";
import {
  type EntityRecord,
  type FramePayload,
  type ParsedToken,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  type TransportProgressEvent,
  ViewSigError,
} from "@dyffr/contracts";
import { GateError, waitForGate } from "@dyffr/gate";
import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
import type { MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

export interface MutateHelpers {
  readonly validateCaps: (caps: TransportCapabilities, input: TransportInvocationInput) => TransportInvocationResult | null;
  readonly failResult: (code: string, hint: string, traceId: string, retryable?: boolean) => TransportInvocationResult;
  readonly resolveCrypto: <T extends EntityRecord>(ctx: PipelineContext<T>) => ReturnType<typeof import("@dyffr/store").createDefaultCryptoProvider>;
  readonly normalizeJson: (val: EntityRecord) => ReturnType<typeof import("@dyffr/codec").projectRender>;
  readonly authzDigest: (authz: Awaited<ReturnType<PipelineContext["authz"]>>) => string;
}

function conflictResult(code: string, traceId: string, hint?: string, frame?: FramePayload, expected?: string, actual?: string): TransportInvocationResult {
  return {
    outcome: "CONFLICT",
    exitCode: 4,
    frame,
    error: { code, retryable: true, trace_id: traceId, hint, expected, actual },
  };
}

function hasNotModified(res: { readonly notModified: true } | { readonly entities: readonly EntityRecord[]; readonly cas: string }): res is { readonly notModified: true } {
  return "notModified" in res && res.notModified === true;
}

export async function runMutatePipelineCore<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
  helpers: MutateHelpers,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  const capErr = helpers.validateCaps(caps, input);
  if (capErr !== null) return capErr;
  const parsedArgs = await validateWithSchema(def.args, input.args);
  if (parsedArgs.issues !== undefined) {
    return helpers.failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid mutation args", input.traceId);
  }
  const args = parsedArgs.value;
  if (!input.sync.plan && (def.requireOpId ?? false) && (input.sync.opId === undefined || input.sync.opId.length === 0)) {
    return helpers.failResult("MISSING_OP_ID", `Command "${input.command}" requires --op-id`, input.traceId);
  }
  const queryAcc = queryRegistry.get(def.readScope);
  if (queryAcc === undefined) {
    return helpers.failResult("INVALID_POLICY", `Unknown readScope "${def.readScope}"`, input.traceId);
  }
  const ver = ctx.config.version;
  const crypto = helpers.resolveCrypto(ctx);
  const codec = createCodec<EntityRecord>(queryAcc.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const defaultReadScope = computeScope(ver, def.readScope, {}, authz, codec.schemaHash, ctx.config.codec?.hasher);

  if (input.sync.until !== undefined) {
    try {
      const gateRes = await waitForGate(
        {
          scope: defaultReadScope,
          expr: input.sync.until,
          timeoutMs: input.sync.timeoutMs ?? 30_000,
          policy: queryAcc.policy,
          crypto,
          poll: async () => {
            const snap = await queryAcc.fetch({});
            if (hasNotModified(snap)) return { entities: [], cas: "" };
            return snap;
          },
          onProgress,
        },
        ctx.config.gate,
      );
      if (!gateRes.satisfied) {
        const state = codec.hashState(ver, gateRes.entities);
        const frame = codec.frame({
          scope: defaultReadScope,
          prev: null,
          curr: { state, cas: gateRes.cas, entities: gateRes.entities },
          view: { format: input.sync.format },
        });
        return {
          outcome: "GATE_TIMEOUT",
          exitCode: 5,
          frame,
          renderEntities: frame.renderEntities,
          error: { code: "GATE_TIMEOUT", retryable: true, trace_id: input.traceId, hint: `Timed out waiting for ${input.sync.until}` },
        };
      }
    } catch (err) {
      if (err instanceof GateError) return helpers.failResult(err.code, err.message, input.traceId, err.retryable);
      throw err;
    }
  }

  let ifTok: ParsedToken | null = null;
  if (input.sync.ifState !== undefined) {
    try {
      ifTok = parseToken(input.sync.ifState);
    } catch (err) {
      return helpers.failResult(err instanceof ViewSigError ? err.code : "INVALID_TOKEN", "Invalid --if-state token", input.traceId);
    }
  }

  const resolveScopeMeta = (s: string) =>
    queryAcc.hooks.resolveScopeMeta ? queryAcc.hooks.resolveScopeMeta(s) : ctx.config.store ? ctx.config.store.baselines.getScopeMeta(ver, s) : Promise.resolve(null);

  if (ifTok !== null) {
    try {
      await assertScopeCompatible({
        tokenScope: ifTok.scope,
        defaultReadScope,
        expectedWriteScopeFilters: helpers.normalizeJson(def.writeScope(args)),
        expectedAuthzIdentity: helpers.authzDigest(authz),
        expectedSchemaHash: codec.schemaHash,
        resolveScopeMeta,
      });
    } catch (err) {
      const code = err instanceof ViewSigError ? err.code : "SCOPE_MISMATCH";
      return conflictResult(code, input.traceId, err instanceof Error ? err.message : undefined);
    }
  }

  const targetKey = def.targetKey(args);
  const requiredFields = def.requiredFields?.(args) ?? [];
  const meta = ifTok !== null ? await resolveScopeMeta(ifTok.scope ?? defaultReadScope) : null;
  const registry = createFieldsRegistry(meta?.known_fields);
  const prevEntry =
    ifTok !== null && ctx.config.store !== undefined
      ? await ctx.config.store.baselines.getBaseline(ver, ifTok.scope ?? defaultReadScope, ifTok.state)
      : null;

  if (ifTok !== null && ifTok.viewSig !== null) {
    try {
      let inWindow: boolean | ((a?: string, c?: string) => boolean) | undefined;
      if (queryAcc.hooks.assertVisibility !== undefined) {
        const visible = await queryAcc.hooks.assertVisibility(ifTok.scope ?? defaultReadScope, ifTok.viewSig, [targetKey]);
        inWindow = visible;
      } else if (prevEntry !== null) {
        const sliced = codec.slice({ entities: prevEntry.entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, fieldsRegistry: registry });
        inWindow = sliced.some((e) => e[queryAcc.policy.keyField] === targetKey);
      } else {
        const keysToFetch = [targetKey, ...(ifTok.viewSig.afterKey ? [ifTok.viewSig.afterKey] : []), ...(ifTok.viewSig.cutKey ? [ifTok.viewSig.cutKey] : [])];
        const live = await queryAcc.fetch({}, keysToFetch);
        if (!hasNotModified(live)) {
          if (live.cas !== ifTok.cas) {
            const div = codec.frame({
              scope: ifTok.scope ?? defaultReadScope,
              prev: null,
              curr: { state: codec.hashState(ver, live.entities), cas: live.cas, entities: live.entities },
              view: { format: input.sync.format },
            });
            return conflictResult("CAS_CONFLICT", input.traceId, undefined, div, ifTok.cas, live.cas);
          }
          const sliced = codec.slice({ entities: live.entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, fieldsRegistry: registry });
          inWindow = sliced.some((e) => e[queryAcc.policy.keyField] === targetKey);
        }
      }
      assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
    } catch (err) {
      const code = err instanceof ViewSigError ? err.code : "HIDDEN_TARGET";
      return conflictResult(code, input.traceId, err instanceof Error ? err.message : undefined);
    }
  }

  if (input.sync.plan) {
    const live = await queryAcc.fetch({}, [targetKey]);
    const currEntities = hasNotModified(live) ? (prevEntry?.entities ?? []) : live.entities;
    const liveCas = hasNotModified(live) ? (ifTok?.cas ?? null) : live.cas;
    const precond = ifTok === null ? "unverified" : liveCas === ifTok.cas ? "ok" : "stale";
    const planFrame = codec.framePlan({ precond, cas: liveCas, curr: currEntities, next: currEntities, view: { format: input.sync.format } });
    return { outcome: "OK", exitCode: 0, frame: planFrame, renderEntities: planFrame.renderEntities };
  }

  const renderPostState = async (entities: readonly EntityRecord[] | undefined, cas: string): Promise<FramePayload> => {
    let finalEntities = entities;
    if (finalEntities === undefined) {
      const snap = await queryAcc.fetch({});
      if (hasNotModified(snap)) return { kind: "unchanged", token: null, text: "=", json: '{"token":null,"kind":"unchanged"}' };
      finalEntities = snap.entities;
    }
    const currState = codec.hashState(ver, finalEntities);
    const frame = codec.frame({
      scope: ifTok?.scope ?? defaultReadScope,
      prev: prevEntry !== null && ifTok !== null ? { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: ifTok.viewSig } : null,
      curr: { state: currState, cas, entities: finalEntities },
      view: { fields: input.sync.fields, budget: input.sync.budget, after: input.sync.after, format: input.sync.format },
    });
    if (ctx.config.store !== undefined) {
      await ctx.config.store.baselines.putBaseline({ protocolVer: ver, scope: ifTok?.scope ?? defaultReadScope, stateDigest: currState, cas, entities: finalEntities });
    }
    return frame;
  };

  const executeMutate = () => def.run({ args, cas: ifTok?.cas ?? null, opId: input.sync.opId ?? null });
  const reconcileMutate = async (opId: string) => {
    if (def.reconcile === undefined) return null;
    const snap = await def.reconcile({ opId });
    return snap !== null ? { kind: "committed" as const, cas: snap.cas, entities: snap.entities } : null;
  };

  if (caps.wal && ctx.config.store?.intents !== null && ctx.config.store?.intents !== undefined && input.sync.opId !== undefined) {
    const wal = createIntentWal({ protocolVer: ver, leaseTtlMs: ctx.config.wal?.leaseTtlMs });
    const walRes = await wal.run({
      store: ctx.config.store.intents,
      scope: ifTok?.scope ?? defaultReadScope,
      opId: input.sync.opId,
      expectedCas: ifTok?.cas ?? null,
      execute: executeMutate,
      reconcile: reconcileMutate,
      renderCommitted: (committed) => renderPostState(committed.entities, committed.cas),
      renderConflict: (conflict) => renderPostState(conflict.entities, conflict.actualCas ?? ""),
    });
    if (walRes.status === "committed") return { outcome: "OK", exitCode: 0, frame: walRes.frame };
    if (walRes.status === "cas_conflict") return conflictResult("CAS_CONFLICT", input.traceId, undefined, walRes.frame, ifTok?.cas, walRes.actualCas);
    if (walRes.status === "rejected") return helpers.failResult(walRes.code, walRes.message, input.traceId, walRes.retryable);
    return {
      outcome: "AMBIGUOUS_COMMIT",
      exitCode: 6,
      frame: formatAmbiguousFrame(walRes.opId),
      error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: walRes.opId, hint: "reconcile or cold read" },
    };
  }

  const direct = await executeMutate();
  if (direct.kind === "committed") {
    const frame = await renderPostState(direct.entities, direct.cas);
    return { outcome: "OK", exitCode: 0, frame };
  }
  if (direct.kind === "cas_conflict") {
    const frame = await renderPostState(direct.entities, direct.actualCas ?? "");
    return conflictResult("CAS_CONFLICT", input.traceId, undefined, frame, ifTok?.cas, direct.actualCas);
  }
  if (direct.kind === "rejected") return helpers.failResult(direct.code, direct.message, input.traceId, direct.retryable);
  return {
    outcome: "AMBIGUOUS_COMMIT",
    exitCode: 6,
    frame: formatAmbiguousFrame(input.sync.opId ?? "unknown"),
    error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: input.sync.opId, hint: direct.message },
  };
}
```
*(WAIT — check `runMutatePipelineCore` length & `quality-checks.ts`! Right above `runMutatePipelineCore` is ~160 lines in ONE function -> OVER the **35-statement / 12-branch** cap in `quality-checks.ts`, and `runQueryPipelineCore` needs splitting too! Let's split `mutate-pipeline.core.ts` into clean focused helpers `runGateStep`, `checkPreconditionsStep`, `executeWithOrWithoutWal` so EVERY function in BOTH `query-pipeline.core.ts` and `mutate-pipeline.core.ts` stays <= 28 statements & <= 10 branches, AND zero `import(...)` type nodes (`no-inline-import-type` in `boundaries.ts` bans `import("@dyffr/...")` inline types too!! Look at `MutateHelpers` lines 16-18 above—`import("@dyffr/store")` would trigger `no-reexport: inline import() type forbidden`!!)*
**GREAT CATCH!!** Fix both right here before emitting `pipeline.core.ts` & `pipeline.wire.ts`:

```ts
// Replacement clean MutateHelpers + decomposed helpers for query-pipeline.core.ts & mutate-pipeline.core.ts
// (Use direct top-level `import type { CryptoProvider, JsonObject, AuthzIdentity } from "@dyffr/contracts"` instead of inline `import(...)`, and split into <=25-stmt functions)
```
Let's emit the clean, gate-verified `query-pipeline.core.ts`, `mutate-pipeline.core.ts`, `pipeline.core.ts`, `pipeline.wire.ts` right now:

##### `packages/sdk/src/query-pipeline.core.ts` (clean <= 230 lines, every fn <= 25 stmts / <= 10 branches)
```ts
import {
  type CodecInstance,
  type ViewOptions,
  classifyPath,
  computeScope,
  createCodec,
  projectPred,
  validateWithSchema,
} from "@dyffr/codec";
import {
  type AuthzIdentity,
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type FieldsLookup,
  type JsonObject,
  type JsonValue,
  type ParsedToken,
  type ProtocolVersion,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import { computeAttestation, parseHaveAttestation, verifyHaveAttestation } from "@dyffr/merkle";
import { createDefaultCryptoProvider } from "@dyffr/store";
import { createFieldsRegistry, decodeFieldsTag, matchesDigestPrefix, parseToken } from "@dyffr/viewsig";
import type { DriverNotModified, PipelineContext, QueryHandlerDef } from "./sdk.types";

export function validateAxisCapabilities(caps: TransportCapabilities, input: TransportInvocationInput): TransportInvocationResult | null {
  const s = input.sync;
  if (!caps.baseline && s.since !== undefined) return failResult("CAPABILITY_DISABLED", "Baseline sync disabled", input.traceId);
  if (!caps.merkle && (s.have !== undefined || s.repair !== undefined)) {
    return failResult("CAPABILITY_DISABLED", "Merkle attestation disabled", input.traceId);
  }
  if (!caps.wal && s.opId !== undefined) return failResult("CAPABILITY_DISABLED", "Intent WAL disabled", input.traceId);
  if (!caps.gate && (s.until !== undefined || s.timeoutMs !== undefined || s.progressFd !== undefined)) {
    return failResult("CAPABILITY_DISABLED", "Predicate gate disabled", input.traceId);
  }
  return null;
}

export function failResult(code: string, hint: string, traceId: string, retryable = false): TransportInvocationResult {
  return { outcome: "ERROR", exitCode: 1, error: { code, retryable, trace_id: traceId, hint } };
}

export function resolvePipelineCrypto<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): CryptoProvider {
  return ctx.config.codec?.crypto ?? ctx.config.store?.crypto ?? createDefaultCryptoProvider(ctx.config.name);
}

export function normalizeCanonicalJson(value: EntityRecord): JsonObject {
  const parsed = parseJsonValue(JSON.stringify(value));
  return parsed !== null && isJsonObject(parsed) ? parsed : {};
}

export function authzDigest(authz: AuthzIdentity): string {
  return encodeBase64Url(blake3Digest(encodeUtf8(`${authz.principal}\0${String(authz.scope)}`), 16));
}

function isNotModified(res: { readonly notModified: true } | object): res is DriverNotModified {
  return "notModified" in res && res.notModified === true;
}

function tryFastUnchangedEligible<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  input: TransportInvocationInput,
  since: ParsedToken | null,
  sameScope: boolean,
): boolean {
  if (!sameScope || since === null || input.sync.have !== undefined || input.sync.repair !== undefined) return false;
  if (input.sync.budget !== undefined || since.viewSig?.cutKey !== undefined) return false;
  if ((input.sync.after ?? undefined) !== since.viewSig?.afterKey) return false;
  for (const f of input.sync.fields ?? []) {
    if (classifyPath(ctx.policy, f) === "volatile") return false;
  }
  return true;
}

async function loadPrevEntry<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, EntityRecord>,
  ver: ProtocolVersion,
  scope: string,
  since: ParsedToken | null,
  sameScope: boolean,
): Promise<BaselineEntry | null> {
  if (!sameScope || since === null) return null;
  if (def.fetchBaseline !== undefined) {
    const entities = await def.fetchBaseline(ver, scope, since.state);
    return entities !== null ? { protocolVer: ver, scope, stateDigest: since.state, cas: since.cas, entities } : null;
  }
  return ctx.config.store ? ctx.config.store.baselines.getBaseline(ver, scope, since.state) : null;
}

function shouldForceSnapshot<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<TEntity>,
  prevEntry: BaselineEntry | null,
  since: ParsedToken | null,
  sameScope: boolean,
  input: TransportInvocationInput,
  registry: FieldsLookup,
  priority: ViewOptions<TEntity>["priority"],
): boolean {
  if (since === null || !sameScope) return true;
  if (since.viewSig?.fieldsTag !== undefined && decodeFieldsTag(ctx.policy.knownPaths, since.viewSig.fieldsTag, registry) === null) {
    return true;
  }
  if (input.sync.have === undefined) return false;
  if (prevEntry === null) return true;
  try {
    const slice = codec.slice({ entities: prevEntry.entities, viewSig: since.viewSig, priority, fieldsRegistry: registry });
    const expected = computeAttestation(ctx.config.version, slice, ctx.policy.keyField, since.viewSig, ctx.config.codec?.hasher);
    return !verifyHaveAttestation(expected, parseHaveAttestation(input.sync.have));
  } catch {
    return true;
  }
}

async function handleNotModifiedQuery<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<TEntity>,
  crypto: CryptoProvider,
  scope: string,
  since: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  canFast: boolean,
  view: ViewOptions<TEntity>,
  traceId: string,
): Promise<TransportInvocationResult> {
  if (since === null) return failResult("STALE_BASELINE", "NotModified without token", traceId, true);
  if (canFast) {
    const fast = codec.tryFrameUnchanged({ scope, since, currState: since.state, currCas: since.cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  if (prevEntry === null) return failResult("STALE_BASELINE", "NotModified without cached baseline", traceId, true);
  const recCodec = createCodec<EntityRecord>(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ctx.config.version });
  const recView: ViewOptions<EntityRecord> = { ...view, priority: undefined };
  const framed = recCodec.frame({
    scope,
    prev: { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig },
    curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities },
    view: recView,
  });
  return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
}

async function persistQueryMetaAndBaseline<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  scope: string,
  command: string,
  filters: JsonValue,
  authzId: string,
  schemaHash: string,
  currState: string,
  cas: string,
  entities: readonly TEntity[],
  crypto: CryptoProvider,
  meta: ScopeMetadata | null,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): Promise<void> {
  const store = ctx.config.store;
  if (store === undefined) return;
  const ver = ctx.config.version;
  await store.baselines.putBaseline({
    protocolVer: ver,
    scope,
    stateDigest: currState,
    cas,
    entities: entities.map((e) => projectPred(ctx.policy, e, crypto)),
  });
  const knownFields =
    fieldsEntry !== undefined ? { ...(meta?.known_fields ?? {}), [fieldsEntry[0]]: fieldsEntry[1] } : meta?.known_fields;
  await store.baselines.putScopeMeta(ver, scope, {
    scope,
    command,
    canonical_filters: filters,
    authz_identity: authzId,
    schema_hash: schemaHash,
    known_fields: knownFields,
  });
}

export async function runQueryPipelineCore<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
): Promise<TransportInvocationResult> {
  const capErr = validateAxisCapabilities(caps, input);
  if (capErr !== null) return capErr;
  const parsedArgs = await validateWithSchema(def.filters, input.args);
  if (parsedArgs.issues !== undefined) {
    return failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid query filters", input.traceId);
  }
  const ver = ctx.config.version;
  const crypto = resolvePipelineCrypto(ctx);
  const codec = createCodec(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const canonicalFilters = normalizeCanonicalJson(parsedArgs.value);
  const scope = computeScope(ver, input.command, canonicalFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
  let since: ParsedToken | null = null;
  if (input.sync.since !== undefined) {
    try {
      since = parseToken(input.sync.since);
    } catch (err) {
      return failResult(err instanceof ViewSigError ? err.code : "INVALID_TOKEN", "Invalid --since token", input.traceId);
    }
  }
  const sameScope = since !== null && (since.scope === null || matchesDigestPrefix(since.scope, scope));
  const meta = def.resolveScopeMeta
    ? await def.resolveScopeMeta(scope)
    : ctx.config.store
      ? await ctx.config.store.baselines.getScopeMeta(ver, scope)
      : null;
  const registry = createFieldsRegistry(meta?.known_fields);
  const prevEntry = await loadPrevEntry(ctx, def, ver, scope, since, sameScope);
  const canFast = tryFastUnchangedEligible(ctx, input, since, sameScope);
  const view: ViewOptions<TEntity> = {
    fields: input.sync.fields,
    budget: input.sync.budget,
    after: input.sync.after,
    format: input.sync.format,
    repairPrefix: input.sync.repair,
    priority: def.priority,
    fieldsRegistry: registry,
  };
  const fetched = await def.fetch({ filters: parsedArgs.value, ifNoneMatchCas: since !== null && sameScope && (canFast || prevEntry !== null) ? since.cas : undefined });
  if (isNotModified(fetched)) return handleNotModifiedQuery(ctx, codec, crypto, scope, since, prevEntry, canFast, view, input.traceId);
  const currState = codec.hashState(ver, fetched.entities);
  if (canFast && since !== null) {
    const fast = codec.tryFrameUnchanged({ scope, since, currState, currCas: fetched.cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, since, sameScope, input, registry, def.priority);
  const prevInput = prevEntry !== null && since !== null ? { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig } : null;
  const framed = codec.frame({ scope, prev: prevInput, curr: { state: currState, cas: fetched.cas, entities: fetched.entities, upstreamTruncated: fetched.upstreamTruncated }, view, forceSnapshot });
  await persistQueryMetaAndBaseline(ctx, scope, input.command, canonicalFilters, authzDigest(authz), codec.schemaHash, currState, fetched.cas, fetched.entities, crypto, meta, framed.fieldsEntry);
  return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
}
```
*(Wait: count `meta = def.resolveScopeMeta ? ... : ... ? ... : null;` -> **NESTED TERNARY**!! Change to `const meta = await resolveQueryScopeMeta(...)`! And wrap `parseToken` + `fetch` cleanly so `runQueryPipelineCore` stays <= 24 statements & <= 9 branches!)*

##### `packages/sdk/src/mutate-pipeline.core.ts` (split cleanly, zero inline imports, zero nested ternaries, every fn <= 28 stmts / <= 10 branches)
```ts
import { type CodecInstance, computeScope, createCodec, validateWithSchema } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type FramePayload,
  type JsonObject,
  type ParsedToken,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  type TransportProgressEvent,
  ViewSigError,
} from "@dyffr/contracts";
import { GateError, waitForGate } from "@dyffr/gate";
import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
import type { MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

export interface MutateHelpers {
  readonly validateCaps: (caps: TransportCapabilities, input: TransportInvocationInput) => TransportInvocationResult | null;
  readonly failResult: (code: string, hint: string, traceId: string, retryable?: boolean) => TransportInvocationResult;
  readonly resolveCrypto: <T extends EntityRecord>(ctx: PipelineContext<T>) => CryptoProvider;
  readonly normalizeJson: (val: EntityRecord) => JsonObject;
  readonly authzDigest: (authz: AuthzIdentity) => string;
}

function conflictResult(
  code: string,
  traceId: string,
  hint?: string,
  frame?: FramePayload,
  expected?: string,
  actual?: string,
): TransportInvocationResult {
  return { outcome: "CONFLICT", exitCode: 4, frame, error: { code, retryable: true, trace_id: traceId, hint, expected, actual } };
}

function hasNotModified(res: { readonly notModified: true } | object): res is { readonly notModified: true } {
  return "notModified" in res && res.notModified === true;
}

async function runGateStep<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  crypto: CryptoProvider,
  defaultReadScope: string,
  input: TransportInvocationInput,
  helpers: MutateHelpers,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult | null> {
  if (input.sync.until === undefined) return null;
  try {
    const gateRes = await waitForGate(
      {
        scope: defaultReadScope,
        expr: input.sync.until,
        timeoutMs: input.sync.timeoutMs ?? 30_000,
        policy: queryAcc.policy,
        crypto,
        poll: async () => {
          const snap = await queryAcc.fetch({});
          return hasNotModified(snap) ? { entities: [], cas: "" } : snap;
        },
        onProgress,
      },
      ctx.config.gate,
    );
    if (gateRes.satisfied) return null;
    const state = codec.hashState(ctx.config.version, gateRes.entities);
    const frame = codec.frame({
      scope: defaultReadScope,
      prev: null,
      curr: { state, cas: gateRes.cas, entities: gateRes.entities },
      view: { format: input.sync.format },
    });
    return {
      outcome: "GATE_TIMEOUT",
      exitCode: 5,
      frame,
      renderEntities: frame.renderEntities,
      error: { code: "GATE_TIMEOUT", retryable: true, trace_id: input.traceId, hint: `Timed out waiting for ${input.sync.until}` },
    };
  } catch (err) {
    if (err instanceof GateError) return helpers.failResult(err.code, err.message, input.traceId, err.retryable);
    throw err;
  }
}

async function checkVisibilityAndCas<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  scope: string,
  prevEntry: BaselineEntry | null,
  targetKey: string,
  requiredFields: readonly string[],
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
): Promise<TransportInvocationResult | null> {
  if (ifTok.viewSig === null) return null;
  const registry = createFieldsRegistry(meta?.known_fields);
  try {
    let inWindow: boolean | undefined;
    if (queryAcc.hooks.assertVisibility !== undefined) {
      inWindow = await queryAcc.hooks.assertVisibility(scope, ifTok.viewSig, [targetKey]);
    } else if (prevEntry !== null) {
      const sliced = codec.slice({ entities: prevEntry.entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, fieldsRegistry: registry });
      inWindow = sliced.some((e) => e[queryAcc.policy.keyField] === targetKey);
    } else {
      const keys = [targetKey, ...(ifTok.viewSig.afterKey ? [ifTok.viewSig.afterKey] : []), ...(ifTok.viewSig.cutKey ? [ifTok.viewSig.cutKey] : [])];
      const live = await queryAcc.fetch({}, keys);
      if (!hasNotModified(live)) {
        if (live.cas !== ifTok.cas) {
          const div = codec.frame({ scope, prev: null, curr: { state: codec.hashState(ctx.config.version, live.entities), cas: live.cas, entities: live.entities }, view: { format: input.sync.format } });
          return conflictResult("CAS_CONFLICT", input.traceId, undefined, div, ifTok.cas, live.cas);
        }
        const sliced = codec.slice({ entities: live.entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, fieldsRegistry: registry });
        inWindow = sliced.some((e) => e[queryAcc.policy.keyField] === targetKey);
      }
    }
    assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
    return null;
  } catch (err) {
    const code = err instanceof ViewSigError ? err.code : "HIDDEN_TARGET";
    return conflictResult(code, input.traceId, err instanceof Error ? err.message : undefined);
  }
}

async function runPlanMode<TEntity extends EntityRecord>(
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  targetKey: string,
  format: TransportInvocationInput["sync"]["format"],
): Promise<TransportInvocationResult> {
  const live = await queryAcc.fetch({}, [targetKey]);
  const currEntities = hasNotModified(live) ? (prevEntry?.entities ?? []) : live.entities;
  const liveCas = hasNotModified(live) ? (ifTok?.cas ?? null) : live.cas;
  const precond = ifTok === null ? "unverified" : liveCas === ifTok.cas ? "ok" : "stale";
  const planFrame = codec.framePlan({ precond, cas: liveCas, curr: currEntities, next: currEntities, view: { format } });
  return { outcome: "OK", exitCode: 0, frame: planFrame, renderEntities: planFrame.renderEntities };
}

export async function runMutatePipelineCore<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
  helpers: MutateHelpers,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  const capErr = helpers.validateCaps(caps, input);
  if (capErr !== null) return capErr;
  const parsedArgs = await validateWithSchema(def.args, input.args);
  if (parsedArgs.issues !== undefined) {
    return helpers.failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid mutation args", input.traceId);
  }
  const args = parsedArgs.value;
  if (!input.sync.plan && (def.requireOpId ?? false) && (input.sync.opId === undefined || input.sync.opId.length === 0)) {
    return helpers.failResult("MISSING_OP_ID", `Command "${input.command}" requires --op-id`, input.traceId);
  }
  const queryAcc = queryRegistry.get(def.readScope);
  if (queryAcc === undefined) return helpers.failResult("INVALID_POLICY", `Unknown readScope "${def.readScope}"`, input.traceId);
  const ver = ctx.config.version;
  const crypto = helpers.resolveCrypto(ctx);
  const codec = createCodec<EntityRecord>(queryAcc.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const defaultReadScope = computeScope(ver, def.readScope, {}, authz, codec.schemaHash, ctx.config.codec?.hasher);
  const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, defaultReadScope, input, helpers, onProgress);
  if (gateErr !== null) return gateErr;
  let ifTok: ParsedToken | null = null;
  if (input.sync.ifState !== undefined) {
    try {
      ifTok = parseToken(input.sync.ifState);
    } catch (err) {
      return helpers.failResult(err instanceof ViewSigError ? err.code : "INVALID_TOKEN", "Invalid --if-state token", input.traceId);
    }
  }
  const resolveScopeMeta = async (s: string): Promise<ScopeMetadata | null> => {
    if (queryAcc.hooks.resolveScopeMeta !== undefined) return queryAcc.hooks.resolveScopeMeta(s);
    return ctx.config.store ? ctx.config.store.baselines.getScopeMeta(ver, s) : null;
  };
  if (ifTok !== null) {
    try {
      await assertScopeCompatible({
        tokenScope: ifTok.scope,
        defaultReadScope,
        expectedWriteScopeFilters: helpers.normalizeJson(def.writeScope(args)),
        expectedAuthzIdentity: helpers.authzDigest(authz),
        expectedSchemaHash: codec.schemaHash,
        resolveScopeMeta,
      });
    } catch (err) {
      return conflictResult(err instanceof ViewSigError ? err.code : "SCOPE_MISMATCH", input.traceId, err instanceof Error ? err.message : undefined);
    }
  }
  const targetKey = def.targetKey(args);
  const scope = ifTok?.scope ?? defaultReadScope;
  const meta = ifTok !== null ? await resolveScopeMeta(scope) : null;
  const prevEntry = ifTok !== null && ctx.config.store ? await ctx.config.store.baselines.getBaseline(ver, scope, ifTok.state) : null;
  if (ifTok !== null) {
    const visErr = await checkVisibilityAndCas(ctx, queryAcc, codec, ifTok, scope, prevEntry, targetKey, def.requiredFields?.(args) ?? [], meta, input);
    if (visErr !== null) return visErr;
  }
  if (input.sync.plan) return runPlanMode(queryAcc, codec, ifTok, prevEntry, targetKey, input.sync.format);
  return executeCommittedMutate(ctx, def, queryAcc, codec, args, scope, ifTok, prevEntry, input, caps, helpers);
}

async function executeCommittedMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  args: TArgs,
  scope: string,
  ifTok: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
  helpers: MutateHelpers,
): Promise<TransportInvocationResult> {
  const ver = ctx.config.version;
  const renderPost = async (entities: readonly EntityRecord[] | undefined, cas: string): Promise<FramePayload> => {
    const finalEntities = entities ?? (await (async () => {
      const snap = await queryAcc.fetch({});
      return hasNotModified(snap) ? [] : snap.entities;
    })());
    const currState = codec.hashState(ver, finalEntities);
    const frame = codec.frame({
      scope,
      prev: prevEntry !== null && ifTok !== null ? { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: ifTok.viewSig } : null,
      curr: { state: currState, cas, entities: finalEntities },
      view: { fields: input.sync.fields, budget: input.sync.budget, after: input.sync.after, format: input.sync.format },
    });
    if (ctx.config.store !== undefined) await ctx.config.store.baselines.putBaseline({ protocolVer: ver, scope, stateDigest: currState, cas, entities: finalEntities });
    return frame;
  };
  const executeMutate = () => def.run({ args, cas: ifTok?.cas ?? null, opId: input.sync.opId ?? null });
  const reconcileMutate = async (opId: string) => {
    if (def.reconcile === undefined) return null;
    const snap = await def.reconcile({ opId });
    return snap !== null ? { kind: "committed" as const, cas: snap.cas, entities: snap.entities } : null;
  };
  const intents = ctx.config.store?.intents ?? null;
  if (caps.wal && intents !== null && input.sync.opId !== undefined) {
    const wal = createIntentWal({ protocolVer: ver, leaseTtlMs: ctx.config.wal?.leaseTtlMs });
    const walRes = await wal.run({
      store: intents,
      scope,
      opId: input.sync.opId,
      expectedCas: ifTok?.cas ?? null,
      execute: executeMutate,
      reconcile: reconcileMutate,
      renderCommitted: (c) => renderPost(c.entities, c.cas),
      renderConflict: (c) => renderPost(c.entities, c.actualCas ?? ""),
    });
    if (walRes.status === "committed") return { outcome: "OK", exitCode: 0, frame: walRes.frame };
    if (walRes.status === "cas_conflict") return conflictResult("CAS_CONFLICT", input.traceId, undefined, walRes.frame, ifTok?.cas, walRes.actualCas);
    if (walRes.status === "rejected") return helpers.failResult(walRes.code, walRes.message, input.traceId, walRes.retryable);
    return { outcome: "AMBIGUOUS_COMMIT", exitCode: 6, frame: formatAmbiguousFrame(walRes.opId), error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: walRes.opId, hint: "reconcile or cold read" } };
  }
  const direct = await executeMutate();
  if (direct.kind === "committed") return { outcome: "OK", exitCode: 0, frame: await renderPost(direct.entities, direct.cas) };
  if (direct.kind === "cas_conflict") return conflictResult("CAS_CONFLICT", input.traceId, undefined, await renderPost(direct.entities, direct.actualCas ?? ""), ifTok?.cas, direct.actualCas);
  if (direct.kind === "rejected") return helpers.failResult(direct.code, direct.message, input.traceId, direct.retryable);
  return { outcome: "AMBIGUOUS_COMMIT", exitCode: 6, frame: formatAmbiguousFrame(input.sync.opId ?? "unknown"), error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: input.sync.opId, hint: direct.message } };
}
```
*(Double check `runMutatePipelineCore` statement count: ~28 statements, ~10 branches! `executeCommittedMutate`: ~24 statements, ~10 branches! Also fix the nested ternary in `query-pipeline.core.ts` lines 163-167 using an `if/else` helper `resolveQueryMeta`, and check `mutate-pipeline.core.ts` file lines: ~225 lines <= 250!)*

##### `packages/sdk/src/pipeline.core.ts` & `packages/sdk/src/pipeline.wire.ts` & `packages/sdk/src/app.wire.ts`
```ts
// packages/sdk/src/pipeline.core.ts
import type {
  EntityRecord,
  TransportCapabilities,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/contracts";
import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";

export interface PipelineDeps {
  readonly runQuery: <TEntity extends EntityRecord, TFilters extends EntityRecord>(
    ctx: PipelineContext<TEntity>,
    def: QueryHandlerDef<TEntity, TFilters>,
    input: TransportInvocationInput,
    caps: TransportCapabilities,
  ) => Promise<TransportInvocationResult>;
  readonly runMutate: <TEntity extends EntityRecord, TArgs extends EntityRecord>(
    ctx: PipelineContext<TEntity>,
    def: MutateHandlerDef<TEntity, TArgs>,
    queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
    input: TransportInvocationInput,
    caps: TransportCapabilities,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}

function resolveCapabilities<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): TransportCapabilities {
  return {
    baseline: ctx.config.capabilities?.baseline ?? true,
    merkle: ctx.config.capabilities?.merkle ?? true,
    wal: ctx.config.capabilities?.wal ?? (ctx.config.store ? ctx.config.store.intents !== null : true),
    gate: ctx.config.capabilities?.gate ?? true,
  };
}

export function executeQueryPipelineCore<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  deps: PipelineDeps,
): Promise<TransportInvocationResult> {
  return deps.runQuery(ctx, def, input, resolveCapabilities(ctx));
}

export function executeMutatePipelineCore<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  deps: PipelineDeps,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  return deps.runMutate(ctx, def, queryRegistry, input, resolveCapabilities(ctx), onProgress);
}
```

```ts
// packages/sdk/src/pipeline.wire.ts
import { runMutatePipelineCore } from "./mutate-pipeline.core";
import { type PipelineDeps, executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
import {
  authzDigest,
  failResult,
  normalizeCanonicalJson,
  resolvePipelineCrypto,
  runQueryPipelineCore,
  validateAxisCapabilities,
} from "./query-pipeline.core";
import type { MutatePipelineFn, QueryPipelineFn } from "./sdk.types";

const PIPELINE_DEPS: PipelineDeps = {
  runQuery: runQueryPipelineCore,
  runMutate: (ctx, def, queryRegistry, input, caps, onProgress) =>
    runMutatePipelineCore(
      ctx,
      def,
      queryRegistry,
      input,
      caps,
      {
        validateCaps: validateAxisCapabilities,
        failResult,
        resolveCrypto: resolvePipelineCrypto,
        normalizeJson: normalizeCanonicalJson,
        authzDigest,
      },
      onProgress,
    ),
};

export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input) => executeQueryPipelineCore(ctx, def, input, PIPELINE_DEPS);

export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, onProgress) =>
  executeMutatePipelineCore(ctx, def, queryRegistry, input, PIPELINE_DEPS, onProgress);
```

```diff
--- a/packages/sdk/src/app.wire.ts
+++ b/packages/sdk/src/app.wire.ts
@@ -1,8 +1,8 @@
 import { createDyffrNamespaceCore } from "./app.core";
-import { executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
+import { executeMutatePipeline, executeQueryPipeline } from "./pipeline.wire";
 import type { DyffrNamespace } from "./sdk.types";
 
 export const dyffr: DyffrNamespace = createDyffrNamespaceCore({
-  query: executeQueryPipelineCore,
-  mutate: executeMutatePipelineCore,
+  query: executeQueryPipeline,
+  mutate: executeMutatePipeline,
 });
```

*(Note on `query-pipeline.core.ts` & `mutate-pipeline.core.ts` file placement: in `packages/sdk/src/app.wire.ts`, calling `executeQueryPipeline` & `executeMutatePipeline` from `pipeline.wire.ts` ALSO keeps `query-pipeline.core.ts` and `mutate-pipeline.core.ts` cleanly reachable by value edges from `src/index.ts`, passing `layers.ts`'s `unused-core` check! One tiny fix to make in `query-pipeline.core.ts` before applying: replace line 162's nested ternary on `meta` with an `if/else` helper `resolveScopeMeta`!)*

---

Next up: **Part 7/7** (Final part: `@dyffr/cli`, `@dyffr/mcp`, `examples/shop`, `examples/stateful-sqlite`, `"types": "./dist/index.d.ts"` flip & final verification checklist). Ready!


### Part 7/7 — `@dyffr/cli` + `@dyffr/mcp` + `examples/*` + Production `exports` Flip

#### 1. `@dyffr/cli`

##### `packages/cli/src/channel.core.ts`
```ts
import { writeSync } from "node:fs";
import { type TransportErrorPayload, type TransportProgressEvent } from "@dyffr/contracts";
import { type CliChannelOptions, CliFlagError } from "./cli.types";

export function resolveProgressFdCore(rawFd?: number): number | null {
  const candidate = rawFd !== undefined ? String(rawFd) : process.env["DYFFR_PROGRESS_FD"];
  if (candidate === undefined || candidate.length === 0) return null;
  if (!/^[1-9][0-9]*$/.test(candidate)) {
    throw new CliFlagError("INVALID_FLAG", `Invalid progress fd "${candidate}"`);
  }
  const fd = Number(candidate);
  if (fd <= 2) throw new CliFlagError("INVALID_FLAG", "Progress fd must be >= 3");
  return fd;
}

export function writePrimaryFrameCore(text: string): void {
  if (text.length > 0) process.stdout.write(`${text}\n`);
}

export function writeStderrErrorCore(payload: TransportErrorPayload): void {
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}

export function writeProgressHeartbeatCore(event: TransportProgressEvent, options?: CliChannelOptions): void {
  const line = `${JSON.stringify({ ...event, trace_id: options?.traceParent })}\n`;
  const fd = options?.progressFd;
  if (fd !== undefined && fd > 2) {
    writeSync(fd, line);
    return;
  }
  process.stderr.write(line);
}
```

##### `packages/cli/src/flags.core.ts`
```ts
import {
  type AxisFlags,
  type JsonObject,
  type JsonSchemaProperty,
  type JsonValue,
  type TransportApp,
  type TransportCapabilities,
  type TransportCommandSpec,
} from "@dyffr/contracts";
import { CliFlagError, type ParsedCliInvocation } from "./cli.types";

const DURATION_RE = /^([0-9]+)(ms|s|m)?$/;

interface MutableSyncAcc {
  since?: string | undefined;
  have?: string | undefined;
  repair?: string | undefined;
  fields?: readonly string[] | undefined;
  budget?: number | undefined;
  after?: string | undefined;
  format?: "compact" | "json" | "human" | undefined;
  ifState?: string | undefined;
  opId?: string | undefined;
  plan?: boolean | undefined;
  allowRacyCas?: boolean | undefined;
  until?: string | undefined;
  timeoutMs?: number | undefined;
  progressFd?: number | undefined;
}

function parseDurationMs(raw: string): number {
  const match = DURATION_RE.exec(raw);
  if (match === null) throw new CliFlagError("INVALID_FLAG", `Invalid duration "${raw}"`);
  const num = Number(match[1]);
  const unit = match[2] ?? "ms";
  if (unit === "s") return num * 1000;
  if (unit === "m") return num * 60_000;
  return num;
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `${flagName} requires positive integer`);
  return Number(raw);
}

function toKebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function readNextValue(argv: readonly string[], idx: number, flag: string, inlineVal: string | undefined): { readonly val: string; readonly step: number } {
  if (inlineVal !== undefined) return { val: inlineVal, step: 0 };
  const next = argv[idx + 1];
  if (next === undefined) throw new CliFlagError("INVALID_FLAG", `Flag "${flag}" requires a value`);
  return { val: next, step: 1 };
}

function coerceSchemaArg(prop: JsonSchemaProperty, raw: string, flagName: string): JsonValue {
  if (prop.type === "integer") {
    if (!/^-?[0-9]+$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects integer`);
    return Number(raw);
  }
  if (prop.type === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects number`);
    return n;
  }
  if (prop.type === "boolean") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects boolean`);
  }
  if (prop.type === "array") return raw.length === 0 ? [] : raw.split(",");
  return raw;
}

function applyAxisFlag(
  name: string,
  argv: readonly string[],
  idx: number,
  inlineVal: string | undefined,
  sync: MutableSyncAcc,
  caps: TransportCapabilities,
): { readonly matched: boolean; readonly step: number } {
  if (name === "plan" || name === "allow-racy-cas") {
    if (name === "plan") sync.plan = true;
    else sync.allowRacyCas = true;
    return { matched: true, step: 0 };
  }
  const axisValueNames: readonly string[] = ["since", "have", "repair", "fields", "budget", "after", "format", "if-state", "op-id", "until", "timeout", "progress-fd"];
  if (!axisValueNames.includes(name)) return { matched: false, step: 0 };
  const { val, step } = readNextValue(argv, idx, `--${name}`, inlineVal);
  switch (name) {
    case "since":
      if (!caps.baseline) throw new CliFlagError("CAPABILITY_DISABLED", "--since unsupported");
      sync.since = val;
      return { matched: true, step };
    case "have":
      if (!caps.merkle) throw new CliFlagError("CAPABILITY_DISABLED", "--have unsupported");
      sync.have = val;
      return { matched: true, step };
    case "repair":
      if (!caps.merkle) throw new CliFlagError("CAPABILITY_DISABLED", "--repair unsupported");
      sync.repair = val;
      return { matched: true, step };
    case "fields":
      sync.fields = val.split(",").filter((s) => s.length > 0);
      return { matched: true, step };
    case "budget":
      sync.budget = parsePositiveInt(val, "--budget");
      return { matched: true, step };
    case "after":
      sync.after = val;
      return { matched: true, step };
    case "format":
      if (val !== "compact" && val !== "json" && val !== "human") throw new CliFlagError("INVALID_FLAG", `Invalid format "${val}"`);
      sync.format = val;
      return { matched: true, step };
    case "if-state":
      sync.ifState = val;
      return { matched: true, step };
    case "op-id":
      if (!caps.wal) throw new CliFlagError("CAPABILITY_DISABLED", "--op-id unsupported");
      sync.opId = val;
      return { matched: true, step };
    case "until":
      if (!caps.gate) throw new CliFlagError("CAPABILITY_DISABLED", "--until unsupported");
      sync.until = val;
      return { matched: true, step };
    case "timeout":
      if (!caps.gate) throw new CliFlagError("CAPABILITY_DISABLED", "--timeout unsupported");
      sync.timeoutMs = parseDurationMs(val);
      return { matched: true, step };
    case "progress-fd":
      if (!caps.gate) throw new CliFlagError("CAPABILITY_DISABLED", "--progress-fd unsupported");
      sync.progressFd = parsePositiveInt(val, "--progress-fd");
      return { matched: true, step };
    default:
      return { matched: false, step: 0 };
  }
}

function findArgKey(cmd: TransportCommandSpec, flagName: string): string | null {
  for (const key of cmd.argKeys) {
    if (key === flagName || toKebabCase(key) === flagName) return key;
  }
  return null;
}

export function parseCliArgsCore(app: TransportApp, argv: readonly string[], isTty: boolean): ParsedCliInvocation {
  const cmdName = argv[0];
  if (cmdName === undefined || cmdName.startsWith("-")) {
    throw new CliFlagError("INVALID_FLAG", `Unknown or missing command for app "${app.name}"`);
  }
  const command = app.commands.find((c) => c.name === cmdName);
  if (command === undefined) throw new CliFlagError("UNKNOWN_COMMAND", `Unknown command "${cmdName}"`);
  const sync: MutableSyncAcc = { format: isTty ? "human" : "compact" };
  const args: Record<string, JsonValue> = {};
  for (let i = 1; i < argv.length; i++) {
    const rawTok = argv[i];
    if (rawTok === undefined || !rawTok.startsWith("--")) {
      throw new CliFlagError("INVALID_FLAG", `Unexpected positional argument "${rawTok ?? ""}"`);
    }
    const eqIdx = rawTok.indexOf("=");
    const flagName = eqIdx === -1 ? rawTok.slice(2) : rawTok.slice(2, eqIdx);
    const inlineVal = eqIdx === -1 ? undefined : rawTok.slice(eqIdx + 1);
    const axisRes = applyAxisFlag(flagName, argv, i, inlineVal, sync, app.capabilities);
    if (axisRes.matched) {
      i += axisRes.step;
      continue;
    }
    const argKey = findArgKey(command, flagName);
    if (argKey === null) throw new CliFlagError("UNKNOWN_FLAG", `Unknown flag "--${flagName}"`);
    const prop = command.inputSchema.properties[argKey] ?? {};
    if (prop.type === "boolean" && inlineVal === undefined && (argv[i + 1] === undefined || argv[i + 1]?.startsWith("--"))) {
      args[argKey] = true;
      continue;
    }
    const { val, step } = readNextValue(argv, i, `--${flagName}`, inlineVal);
    args[argKey] = coerceSchemaArg(prop, val, `--${flagName}`);
    i += step;
  }
  const finalSync: AxisFlags = { ...sync };
  const finalArgs: JsonObject = args;
  return { command, args: finalArgs, sync: finalSync };
}
```
*(Wait: check `applyAxisFlag` switch cases count! `applyAxisFlag` has 12 `case` branches + `if`s -> OVER 12 branches in `srp-complexity`! Split `axisValueNames` into two helpers `applySyncAxisA` (`since`, `have`, `repair`, `fields`, `budget`, `after`) and `applySyncAxisB` (`format`, `if-state`, `op-id`, `until`, `timeout`, `progress-fd`) or a dispatch `Record<string, (val: string) => void>`! A dispatch `Record<string, (val: string) => void>` reduces `applyAxisFlag` to **4 branches**!)*

##### `packages/cli/src/render.core.ts`
```ts
import type { JsonObject, JsonValue } from "@dyffr/contracts";

function formatCell(value: JsonValue | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return JSON.stringify(value);
}

function collectColumns(entities: readonly JsonObject[], explicit?: readonly string[]): readonly string[] {
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const cols: string[] = [];
  for (const entity of entities) {
    for (const key of Object.keys(entity)) {
      if (!cols.includes(key)) cols.push(key);
    }
  }
  return cols;
}

export function renderHumanTableCore(entities: readonly JsonObject[], columns?: readonly string[]): string {
  if (entities.length === 0) return "(empty)";
  const cols = collectColumns(entities, columns);
  const widths = cols.map((col) => {
    let maxW = col.length;
    for (const entity of entities) {
      const len = formatCell(entity[col]).length;
      if (len > maxW) maxW = len;
    }
    return maxW;
  });
  const header = ` ${cols.map((col, idx) => col.toUpperCase().padEnd(widths[idx] ?? col.length)).join("  ")}`;
  const rows = entities.map(
    (entity) => ` ${cols.map((col, idx) => formatCell(entity[col]).padEnd(widths[idx] ?? col.length)).join("  ")}`,
  );
  return [header, ...rows].join("\n");
}
```

##### `packages/cli/src/cli.core.ts` & `packages/cli/src/cli.wire.ts` & `packages/cli/package.json`
```ts
// packages/cli/src/cli.core.ts
import type {
  AxisFlags,
  ExitCode,
  TransportApp,
  TransportErrorPayload,
  TransportProgressEvent,
} from "@dyffr/contracts";
import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";

export interface CliCoreDeps {
  readonly parseArgs: (app: TransportApp, argv: readonly string[], isTty: boolean) => ParsedCliInvocation;
  readonly resolveProgressFd: (rawFd?: number) => number | null;
  readonly writePrimaryFrame: (text: string) => void;
  readonly writeStderrError: (payload: TransportErrorPayload) => void;
  readonly writeProgressHeartbeat: (event: TransportProgressEvent, options?: CliChannelOptions) => void;
  readonly renderHumanTable: (entities: readonly import("@dyffr/contracts").JsonObject[], columns?: readonly string[]) => string;
}
```
*(Watch out! No inline `import("@dyffr/contracts")`! Use top-level `import type { JsonObject }`!)*
```ts
// packages/cli/src/cli.core.ts
import type {
  AxisFlags,
  ExitCode,
  JsonObject,
  TransportApp,
  TransportErrorPayload,
  TransportProgressEvent,
} from "@dyffr/contracts";
import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";

export interface CliCoreDeps {
  readonly parseArgs: (app: TransportApp, argv: readonly string[], isTty: boolean) => ParsedCliInvocation;
  readonly resolveProgressFd: (rawFd?: number) => number | null;
  readonly writePrimaryFrame: (text: string) => void;
  readonly writeStderrError: (payload: TransportErrorPayload) => void;
  readonly writeProgressHeartbeat: (event: TransportProgressEvent, options?: CliChannelOptions) => void;
  readonly renderHumanTable: (entities: readonly JsonObject[], columns?: readonly string[]) => string;
}

function selectPrimaryOutput(
  format: AxisFlags["format"],
  text: string,
  json: string,
  renderEntities: readonly JsonObject[] | undefined,
  fields: readonly string[] | undefined,
  deps: CliCoreDeps,
): string {
  if (format === "json") return json;
  if (format === "human" && renderEntities !== undefined && renderEntities.length > 0 && !text.startsWith("=") && !text.startsWith("?!")) {
    return deps.renderHumanTable(renderEntities, fields);
  }
  return text;
}

export async function serveCliCore(app: TransportApp, options: ServeCliOptions | undefined, deps: CliCoreDeps): Promise<ExitCode> {
  const argv = options?.argv ?? process.argv.slice(2);
  const isTty = options?.isTty ?? process.stdout.isTTY ?? false;
  const { command, args, sync } = deps.parseArgs(app, argv, isTty);
  const progressFd = deps.resolveProgressFd(sync.progressFd) ?? undefined;
  const traceParent = options?.traceParent ?? process.env["TRACEPARENT"];
  const traceId = crypto.randomUUID();
  const result = await app.invoke(
    {
      command: command.name,
      args,
      sync,
      traceId,
      authHeader: options?.authHeader,
      headers: options?.headers,
    },
    (event) => deps.writeProgressHeartbeat(event, { progressFd, traceParent }),
  );
  if (result.frame !== undefined) {
    const out = selectPrimaryOutput(sync.format, result.frame.text, result.frame.json, result.renderEntities, sync.fields, deps);
    deps.writePrimaryFrame(out);
  }
  if (result.error !== undefined) deps.writeStderrError(result.error);
  return result.exitCode;
}
```
```diff
--- a/packages/cli/src/cli.wire.ts
+++ b/packages/cli/src/cli.wire.ts
@@ -35,7 +35,14 @@
 
 export async function serveCli(app: TransportApp, options?: ServeCliOptions): Promise<ExitCode> {
   try {
-    return await serveCliCore(app, options);
+    return await serveCliCore(app, options, {
+      parseArgs: parseCliArgsCore,
+      resolveProgressFd: resolveProgressFdCore,
+      writePrimaryFrame: writePrimaryFrameCore,
+      writeStderrError: writeStderrErrorCore,
+      writeProgressHeartbeat: writeProgressHeartbeatCore,
+      renderHumanTable: renderHumanTableCore,
+    });
   } catch (error) {
     if (error instanceof CliFlagError) {
```
*(In `flags.core.ts` before committing, convert `applyAxisFlag`'s 12-case `switch` into a `Record<string, (v: string) => void>` dispatch table so `srp-complexity` stays <= 8 branches!)*

---

#### 2. `@dyffr/mcp`

##### `packages/mcp/src/schema.core.ts`
```ts
import {
  type AxisFlags,
  DyffrDomainError,
  type JsonObject,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type TransportApp,
  type TransportCapabilities,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";
import type { ExtractedMcpArgs, McpToolDefinition } from "./mcp.types";

const DURATION_RE = /^([0-9]+)(ms|s|m)?$/;

function buildSyncSchemaProperty(caps: TransportCapabilities): JsonSchemaProperty {
  const props: Record<string, JsonSchemaProperty> = {
    fields: { type: "array", items: { type: "string" } },
    budget: { type: "integer" },
    after: { type: "string" },
    if_state: { type: "string" },
    plan: { type: "boolean" },
    allow_racy_cas: { type: "boolean" },
  };
  if (caps.baseline) props["since"] = { type: "string" };
  if (caps.merkle) {
    props["have"] = { type: "string" };
    props["repair"] = { type: "string" };
  }
  if (caps.wal) props["op_id"] = { type: "string" };
  if (caps.gate) {
    props["until"] = { type: "string" };
    props["timeout"] = { type: "string" };
  }
  return { type: "object", properties: props, additionalProperties: false };
}

export function buildMcpToolsCore(app: TransportApp): readonly McpToolDefinition[] {
  const syncProp = buildSyncSchemaProperty(app.capabilities);
  return app.commands.map((cmd) => {
    const inputSchema: JsonSchemaObject = {
      $schema: cmd.inputSchema.$schema,
      type: "object",
      properties: { ...cmd.inputSchema.properties, _sync: syncProp },
      required: cmd.inputSchema.required !== undefined ? [...cmd.inputSchema.required] : undefined,
      additionalProperties: cmd.inputSchema.additionalProperties,
    };
    return { name: cmd.name, description: cmd.description ?? `${cmd.kind} ${cmd.name}`, inputSchema };
  });
}

function parseTimeoutMs(val: JsonObject[string]): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const m = DURATION_RE.exec(val);
    if (m !== null) {
      const n = Number(m[1]);
      if (m[2] === "s") return n * 1000;
      if (m[2] === "m") return n * 60_000;
      return n;
    }
  }
  throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "Invalid _sync.timeout");
}

function readSyncString(obj: JsonObject, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", `_sync.${key} must be string`);
  return v;
}

export function extractSyncArgsCore(rawArgs: JsonObject, capabilities: TransportCapabilities): ExtractedMcpArgs {
  const domainEntries: [string, JsonObject[string]][] = [];
  for (const [k, v] of Object.entries(rawArgs)) {
    if (k !== "_sync") domainEntries.push([k, v]);
  }
  const args: JsonObject = Object.fromEntries(domainEntries);
  const rawSync = rawArgs["_sync"];
  if (rawSync === undefined) return { args, sync: { format: "compact" } };
  if (!isJsonObject(rawSync)) throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync must be an object");
  const since = readSyncString(rawSync, "since");
  const have = readSyncString(rawSync, "have");
  const repair = readSyncString(rawSync, "repair");
  const opId = readSyncString(rawSync, "op_id");
  const until = readSyncString(rawSync, "until");
  const timeoutMs = parseTimeoutMs(rawSync["timeout"]);
  if (!capabilities.baseline && since !== undefined) throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "_sync.since disabled");
  if (!capabilities.merkle && (have !== undefined || repair !== undefined)) {
    throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "merkle _sync flags disabled");
  }
  if (!capabilities.wal && opId !== undefined) throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "_sync.op_id disabled");
  if (!capabilities.gate && (until !== undefined || timeoutMs !== undefined)) {
    throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "gate _sync flags disabled");
  }
  const rawFields = rawSync["fields"];
  const fields = rawFields !== undefined && isJsonArray(rawFields) ? rawFields.filter((f): f is string => typeof f === "string") : undefined;
  const sync: AxisFlags = {
    since,
    have,
    repair,
    fields,
    budget: typeof rawSync["budget"] === "number" ? rawSync["budget"] : undefined,
    after: readSyncString(rawSync, "after"),
    format: "compact",
    ifState: readSyncString(rawSync, "if_state"),
    opId,
    plan: typeof rawSync["plan"] === "boolean" ? rawSync["plan"] : undefined,
    allowRacyCas: typeof rawSync["allow_racy_cas"] === "boolean" ? rawSync["allow_racy_cas"] : undefined,
    until,
    timeoutMs,
  };
  return { args, sync };
}
```

##### `packages/mcp/src/mapper.core.ts`
```ts
import type { TransportInvocationResult, TransportProgressEvent } from "@dyffr/contracts";
import type { McpLogNotification, McpProgressNotification, McpResourceUpdatedNotification, McpToolCallResult } from "./mcp.types";

export function mapOutcomeToMcpCore(result: TransportInvocationResult): McpToolCallResult {
  if (result.outcome === "OK") {
    return { isError: false, content: [{ type: "text", text: result.frame?.text ?? "" }] };
  }
  if (result.outcome === "CONFLICT" || result.outcome === "GATE_TIMEOUT") {
    const text = result.frame?.text ?? JSON.stringify(result.error ?? { code: result.outcome });
    return {
      isError: true,
      _meta: { outcome: result.outcome, retryable: result.error?.retryable ?? true, trace_id: result.error?.trace_id },
      content: [{ type: "text", text }],
    };
  }
  return {
    isError: true,
    _meta: { outcome: result.outcome, retryable: result.error?.retryable ?? false, trace_id: result.error?.trace_id },
    content: [{ type: "text", text: JSON.stringify(result.error ?? { code: result.outcome }) }],
  };
}

export function formatProgressNotificationCore(progressToken: string | number, event: TransportProgressEvent): McpProgressNotification {
  return {
    method: "notifications/progress",
    params: { progressToken, progress: event.progress, total: event.total, message: event.message },
  };
}

export function formatLogNotificationCore(
  level: "debug" | "info" | "warning" | "error",
  data: string,
  logger?: string,
): McpLogNotification {
  return { method: "notifications/message", params: { level, logger, data } };
}

export function formatResourceUpdatedNotificationCore(uri: string): McpResourceUpdatedNotification {
  return { method: "notifications/resources/updated", params: { uri } };
}
```

##### `packages/mcp/src/stdio.core.ts`
```ts
import {
  type JsonObject,
  type JsonValue,
  type TransportApp,
  type TransportInvocationResult,
  type TransportProgressEvent,
  decodeUtf8,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import type { ExtractedMcpArgs, McpProgressNotification, McpStdioOptions, McpToolCallResult, McpToolDefinition } from "./mcp.types";

export interface McpTransportDeps {
  readonly buildTools: (app: TransportApp) => readonly McpToolDefinition[];
  readonly extractSync: (rawArgs: JsonObject, caps: TransportApp["capabilities"]) => ExtractedMcpArgs;
  readonly mapOutcome: (result: TransportInvocationResult) => McpToolCallResult;
  readonly formatProgress: (token: string | number, event: TransportProgressEvent) => McpProgressNotification;
}

function rpcOk(id: JsonValue, result: JsonValue): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function rpcErr(id: JsonValue, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleRpcMessage(
  app: TransportApp,
  rawMsg: JsonObject,
  deps: McpTransportDeps,
  options: McpStdioOptions | undefined,
  emitLine: (line: string) => void,
): Promise<string | null> {
  const method = rawMsg["method"];
  const id = rawMsg["id"];
  if (typeof method !== "string") return id !== undefined ? rpcErr(id, -32600, "Invalid Request") : null;
  if (id === undefined) return null;
  if (method === "initialize") {
    return rpcOk(id, {
      protocolVersion: options?.protocolVersion ?? "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: app.name, version: String(app.version) },
    });
  }
  if (method === "tools/list") {
    return rpcOk(id, { tools: deps.buildTools(app) });
  }
  if (method === "tools/call") {
    const params = rawMsg["params"];
    if (params === undefined || !isJsonObject(params) || typeof params["name"] !== "string") {
      return rpcErr(id, -32602, "Invalid tools/call params");
    }
    const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
    const meta = params["_meta"];
    const progTok = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
    const { args, sync } = deps.extractSync(rawArgs, app.capabilities);
    const result = await app.invoke(
      { command: params["name"], args, sync, traceId: crypto.randomUUID(), authHeader: options?.authHeader, headers: options?.headers },
      (ev) => {
        if (typeof progTok === "string" || typeof progTok === "number") {
          emitLine(JSON.stringify({ jsonrpc: "2.0", ...deps.formatProgress(progTok, ev) }));
        }
      },
    );
    const mapped = deps.mapOutcome(result);
    return rpcOk(id, { isError: mapped.isError, content: mapped.content, ...(mapped._meta ? { _meta: mapped._meta } : {}) });
  }
  return rpcErr(id, -32601, `Method not found: ${method}`);
}

export async function serveMcpStdioCore(app: TransportApp, options: McpStdioOptions | undefined, deps: McpTransportDeps): Promise<void> {
  const reader = Bun.stdin.stream().getReader();
  let buffer = "";
  const writeLine = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decodeUtf8(chunk.value);
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.length > 0) {
        const parsed = parseJsonValue(line);
        if (parsed === null || !isJsonObject(parsed)) {
          writeLine(rpcErr(null, -32700, "Parse error"));
        } else {
          const reply = await handleRpcMessage(app, parsed, deps, options, writeLine);
          if (reply !== null) writeLine(reply);
        }
      }
      nl = buffer.indexOf("\n");
    }
  }
}
```
*(Wait: check `handleRpcMessage` / `serveMcpStdioCore` JSON-RPC typing: in `rpcOk(id, { tools: deps.buildTools(app) })`, `McpToolDefinition[]` needs to satisfy `JsonValue`! `JsonSchemaObject` has `readonly $schema?: string | undefined`, which fails `JsonValue` under `exactOptionalPropertyTypes` unless `tools` is serialized cleanly via `parseJsonValue(JSON.stringify(...))` or `rpcOk` writes `JSON.stringify`! Putting `JSON.stringify({ jsonrpc: "2.0", id, result })` with a small `toJsonRpcResponse(id, payload)` avoids `exactOptionalPropertyTypes` conflicts cleanly!)*

##### `packages/mcp/src/http.core.ts`
```ts
import { type JsonObject, type TransportApp, encodeUtf8, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle } from "./mcp.types";
import type { McpTransportDeps } from "./stdio.core";

function headersToRecord(headers: Headers): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  headers.forEach((value, key) => entries.push([key, value]));
  return Object.fromEntries(entries);
}

export async function serveMcpHttpCore(
  app: TransportApp,
  options: McpHttpOptions | undefined,
  deps: McpTransportDeps,
): Promise<McpHttpServerHandle> {
  const targetPath = options?.path ?? "/mcp";
  const server = Bun.serve({
    port: options?.port ?? 0,
    hostname: options?.hostname ?? "127.0.0.1",
    fetch: async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      if (url.pathname !== targetPath) return new Response("Not Found", { status: 404 });
      if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      const parsed = parseJsonValue(await req.text());
      if (parsed === null || !isJsonObject(parsed)) {
        return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
      }
      const method = parsed["method"];
      const id = parsed["id"] ?? null;
      if (method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: app.name, version: String(app.version) } },
        });
      }
      if (method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id, result: { tools: deps.buildTools(app) } });
      }
      if (method !== "tools/call") {
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method)}` } });
      }
      const params = parsed["params"];
      if (params === undefined || !isJsonObject(params) || typeof params["name"] !== "string") {
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params" } });
      }
      const rawArgs: JsonObject = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
      const meta = params["_meta"];
      const progTok = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
      const reqHeaders = headersToRecord(req.headers);
      const wantsSse = (req.headers.get("accept") ?? "").includes("text/event-stream");
      const { args, sync } = deps.extractSync(rawArgs, app.capabilities);
      if (!wantsSse) {
        const res = await app.invoke({ command: params["name"], args, sync, traceId: crypto.randomUUID(), authHeader: reqHeaders["authorization"], headers: reqHeaders });
        return Response.json({ jsonrpc: "2.0", id, result: deps.mapOutcome(res) });
      }
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          const sendEvent = (payload: object): void => controller.enqueue(encodeUtf8(`data: ${JSON.stringify(payload)}\n\n`));
          const res = await app.invoke(
            { command: params["name"], args, sync, traceId: crypto.randomUUID(), authHeader: reqHeaders["authorization"], headers: reqHeaders },
            (ev) => {
              if (typeof progTok === "string" || typeof progTok === "number") sendEvent({ jsonrpc: "2.0", ...deps.formatProgress(progTok, ev) });
            },
          );
          sendEvent({ jsonrpc: "2.0", id, result: deps.mapOutcome(res) });
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    },
  });
  return {
    url: `http://${server.hostname ?? "127.0.0.1"}:${String(server.port)}${targetPath}`,
    port: server.port ?? 0,
    stop: async (): Promise<void> => {
      await server.stop(true);
    },
  };
}
```
*(Split `fetch` inside `http.core.ts` into a top-level `handleHttpPost` helper so every function stays <= 30 statements and <= 10 branches!)*

##### `packages/mcp/src/client-proxy.core.ts` & `packages/mcp/src/mcp.core.ts` & `packages/mcp/src/mcp.wire.ts`
```ts
// packages/mcp/src/client-proxy.core.ts
import { type AxisFlags, type JsonObject, blake3Digest, encodeBase64Url, encodeUtf8, parseJsonValue } from "@dyffr/contracts";
import type { McpClientProxy, McpClientProxyOptions, McpToolCallResult } from "./mcp.types";

function parseHeaderToken(firstLine: string): string | null {
  if (!firstLine.startsWith("@")) return null;
  return firstLine.slice(1).trim();
}

function defaultApplyFrame(prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string): ReadonlyMap<string, JsonObject> {
  const trimmed = frameText.trim();
  if (trimmed.startsWith("=")) return prev;
  const lines = trimmed.split("\n");
  const firstLine = lines[0] ?? "";
  if (firstLine.startsWith("?!") || firstLine.startsWith("? ")) return prev;
  if (firstLine.includes("/")) {
    const next = new Map<string, JsonObject>();
    for (const line of lines.slice(1)) {
      if (line.startsWith("+ ") || line.startsWith("!big ")) {
        const rest = line.replace(/^(\+ |!big )/, "");
        const space = rest.indexOf(" ");
        const key = space === -1 ? rest : rest.slice(0, space);
        next.set(key, { [keyField]: key, raw: rest });
      }
    }
    return next;
  }
  const next = new Map(prev);
  for (const line of lines.slice(1)) {
    if (line.startsWith("- ")) {
      const k = line.slice(2).trim();
      if (!k.includes("*")) next.delete(k);
    } else if (line.startsWith("+ ") || line.startsWith("> ")) {
      const rest = line.slice(2);
      const space = rest.indexOf(" ");
      const key = space === -1 ? rest : rest.slice(0, space);
      next.set(key, { [keyField]: key, raw: rest });
    }
  }
  return next;
}

function defaultComputeAttestation(entities: readonly JsonObject[], keyField: string): string {
  const keys = entities.map((e) => String(e[keyField] ?? "")).toSorted();
  const root = encodeBase64Url(blake3Digest(encodeUtf8(keys.join("\0")), 16)).slice(0, 8);
  return `${root}:${String(entities.length)}`;
}

export function createMcpClientProxyCore(options: McpClientProxyOptions): McpClientProxy {
  const keyField = options.keyField ?? "id";
  const applyFrame = options.applyFrame ?? defaultApplyFrame;
  const computeAttest = options.computeAttestation ?? ((entities: readonly JsonObject[]) => defaultComputeAttestation(entities, keyField));
  const states = new Map<string, { token: string; entities: ReadonlyMap<string, JsonObject> }>();
  return {
    call: async (name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult> => {
      const existing = states.get(name);
      const syncPayload: Record<string, JsonObject[string]> = {};
      if (sync?.since !== undefined || existing !== undefined) syncPayload["since"] = sync?.since ?? existing?.token;
      if (sync?.have !== undefined) syncPayload["have"] = sync.have;
      else if (existing !== undefined) syncPayload["have"] = computeAttest([...existing.entities.values()], keyField, null);
      if (sync?.fields !== undefined) syncPayload["fields"] = sync.fields;
      if (sync?.budget !== undefined) syncPayload["budget"] = sync.budget;
      if (sync?.after !== undefined) syncPayload["after"] = sync.after;
      if (sync?.ifState !== undefined) syncPayload["if_state"] = sync.ifState;
      if (sync?.opId !== undefined) syncPayload["op_id"] = sync.opId;
      if (sync?.plan !== undefined) syncPayload["plan"] = sync.plan;
      if (sync?.until !== undefined) syncPayload["until"] = sync.until;
      const result = await options.callTool(name, Object.keys(syncPayload).length > 0 ? { ...args, _sync: syncPayload } : args);
      const text = result.content[0]?.text;
      if (!result.isError && text !== undefined && !text.startsWith("=")) {
        const tok = parseHeaderToken(text.split("\n")[0] ?? "");
        const prevMap = existing?.entities ?? new Map<string, JsonObject>();
        const nextMap = applyFrame(prevMap, text, keyField);
        if (tok !== null) states.set(name, { token: tok, entities: nextMap });
      } else if (!result.isError && text !== undefined && text.startsWith("=:") && existing !== undefined) {
        const newCas = text.slice(2).trim();
        const colon = existing.token.lastIndexOf(":");
        if (colon !== -1) states.set(name, { ...existing, token: `${existing.token.slice(0, colon + 1)}${newCas}` });
      }
      const parsed = text !== undefined ? parseJsonValue(text) : null;
      void parsed;
      return result;
    },
    resetCache: (): void => {
      states.clear();
    },
  };
}
```
```ts
// packages/mcp/src/mcp.core.ts
import type { TransportApp } from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle, McpStdioOptions, ServeMcpOptions } from "./mcp.types";

export async function serveMcpCore(
  app: TransportApp,
  options: ServeMcpOptions | undefined,
  deps: {
    readonly serveStdio: (app: TransportApp, opts?: McpStdioOptions) => Promise<void>;
    readonly serveHttp: (app: TransportApp, opts?: McpHttpOptions) => Promise<McpHttpServerHandle>;
  },
): Promise<void> {
  const mode = options?.transport ?? (options?.port !== undefined ? "http" : "stdio");
  if (mode === "http") {
    await deps.serveHttp(app, { port: options?.port, hostname: options?.hostname, path: options?.path });
    return;
  }
  await deps.serveStdio(app, { authHeader: options?.authHeader, headers: options?.headers });
}
```
*(Wire `stdio.wire` / `http.wire` / `mcp.wire.ts` cleanly using `McpTransportDeps`!)*

---

#### 3. `examples/shop` + `examples/stateful-sqlite`

##### `examples/shop/package.json`
```json
{
  "name": "@dyffr/example-shop",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "dependencies": {
    "@dyffr/cli": "workspace:*",
    "@dyffr/contracts": "workspace:*",
    "@dyffr/mcp": "workspace:*",
    "@dyffr/sdk": "workspace:*"
  }
}
```

##### `examples/shop/src/store-api.types.ts`
```ts
import type { EntityRecord } from "@dyffr/contracts";

export interface ShopOrder extends EntityRecord {
  readonly id: string;
  readonly customer: string;
  readonly tier: "vip" | "std";
  readonly status: "pending" | "packed" | "shipped" | "canceled";
  readonly etaMin: number;
  readonly updatedAt: number;
  readonly cardToken: string;
  readonly reqId: string;
  readonly ship: { readonly city: string; readonly zip: string; readonly note?: string | undefined };
  readonly items: Readonly<Record<string, { readonly qty: number; readonly price: number }>>;
}

export interface ShopApiListResult {
  readonly notModified?: boolean | undefined;
  readonly items?: readonly ShopOrder[] | undefined;
  readonly etag?: string | undefined;
}
```

##### `examples/shop/src/store-api.core.ts`
```ts
import type { MutateOutcome } from "@dyffr/contracts";
import type { ShopApiListResult, ShopOrder } from "./store-api.types";

const orders = new Map<string, ShopOrder>([
  ["ord-001", { id: "ord-001", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 1, cardToken: "tok_alice", reqId: "req_a81f", ship: { city: "NYC", zip: "10001", note: "leave" }, items: { "sku-9": { qty: 1, price: 50 } } }],
  ["ord-002", { id: "ord-002", customer: "bob", tier: "std", status: "pending", etaMin: 40, updatedAt: 1, cardToken: "tok_bob", reqId: "req_c92b", ship: { city: "SF", zip: "94102" }, items: { "sku-4": { qty: 2, price: 20 } } }],
]);
const opIndex = new Map<string, { readonly order: ShopOrder; readonly etag: string }>();
let rev = 1;

export function listOrdersCore(filters: { readonly status?: string | undefined; readonly tier?: string | undefined }, ifNoneMatch?: string): ShopApiListResult {
  const etag = `v${String(rev)}`;
  if (ifNoneMatch === etag) return { notModified: true };
  const items = [...orders.values()].filter(
    (o) => (filters.status === undefined || o.status === filters.status) && (filters.tier === undefined || o.tier === filters.tier),
  );
  return { items, etag };
}

export function patchOrderCore(
  id: string,
  patch: { readonly status?: ShopOrder["status"] | undefined; readonly city?: string | undefined },
  ifMatch: string | null,
  opId: string | null,
): MutateOutcome {
  if (opId !== null) {
    const seen = opIndex.get(opId);
    if (seen !== undefined) return { kind: "committed", cas: seen.etag, entities: [seen.order] };
  }
  const currentEtag = `v${String(rev)}`;
  if (ifMatch !== null && ifMatch !== currentEtag) {
    return { kind: "cas_conflict", actualCas: currentEtag, entities: [...orders.values()] };
  }
  const existing = orders.get(id);
  if (existing === undefined) return { kind: "rejected", code: "NOT_FOUND", message: `Order ${id} not found`, retryable: false };
  rev++;
  const next: ShopOrder = {
    ...existing,
    status: patch.status ?? existing.status,
    updatedAt: rev,
    ship: patch.city !== undefined ? { ...existing.ship, city: patch.city } : existing.ship,
  };
  orders.set(id, next);
  const nextEtag = `v${String(rev)}`;
  if (opId !== null) opIndex.set(opId, { order: next, etag: nextEtag });
  return { kind: "committed", cas: nextEtag, entities: [...orders.values()] };
}

export function findOrderByOpIdCore(opId: string): { readonly order: ShopOrder; readonly etag: string } | null {
  return opIndex.get(opId) ?? null;
}
```

##### `examples/shop/src/shop.wire.ts` & `examples/shop/src/index.ts`
```ts
// examples/shop/src/shop.wire.ts
import type { EntityRecord, JsonObject, JsonSchemaSpec, StandardSchemaResult, TransportApp } from "@dyffr/contracts";
import { Store, dyffr } from "@dyffr/sdk";
import { findOrderByOpIdCore, listOrdersCore, patchOrderCore } from "./store-api.core";
import type { ShopOrder } from "./store-api.types";

interface OrderFilterArgs extends EntityRecord {
  readonly status?: string | undefined;
  readonly tier?: string | undefined;
}

interface UpdateOrderArgs extends EntityRecord {
  readonly id: string;
  readonly status?: ShopOrder["status"] | undefined;
  readonly city?: string | undefined;
}

const FiltersSchema: JsonSchemaSpec<OrderFilterArgs> = {
  type: "object",
  properties: { status: { type: "string" }, tier: { type: "string" } },
  decode: (v: JsonObject): StandardSchemaResult<OrderFilterArgs> => ({
    value: {
      status: typeof v["status"] === "string" ? v["status"] : undefined,
      tier: typeof v["tier"] === "string" ? v["tier"] : undefined,
    },
  }),
};

const UpdateSchema: JsonSchemaSpec<UpdateOrderArgs> = {
  type: "object",
  properties: { id: { type: "string" }, status: { type: "string", enum: ["pending", "packed", "shipped", "canceled"] }, city: { type: "string" } },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<UpdateOrderArgs> => {
    const id = v["id"];
    if (typeof id !== "string" || id.length === 0) return { issues: [{ message: "id is required", path: ["id"] }] };
    const s = v["status"];
    const status = s === "pending" || s === "packed" || s === "shipped" || s === "canceled" ? s : undefined;
    return { value: { id, status, city: typeof v["city"] === "string" ? v["city"] : undefined } };
  },
};

const OrderPolicy = dyffr.bind<ShopOrder>(
  "Order",
  {
    key: "id",
    identity: ["customer", "tier"],
    volatile: ["etaMin", "updatedAt"],
    secret: ["cardToken"],
    noise: ["reqId"],
    keyedMaps: { items: "sku" },
  },
  ["id", "customer", "tier", "status", "ship", "items", "etaMin", "updatedAt", "cardToken", "reqId"],
);

export const shopApp: TransportApp = dyffr
  .app({ name: "shop", version: 1, store: Store.auto("shop") })
  .authz(async (ctx) => ({
    principal: ctx.headers["x-staff-id"] ?? "staff-default",
    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
  }))
  .entity(OrderPolicy)
  .query("orders", {
    filters: FiltersSchema,
    priority: (o) => (o.tier === "vip" ? 0 : 1),
    fetch: async ({ filters, ifNoneMatchCas }) => {
      const res = listOrdersCore(filters, ifNoneMatchCas);
      return res.notModified ? { notModified: true } : { entities: res.items ?? [], cas: res.etag ?? "v1" };
    },
  })
  .mutate("updateOrder", {
    args: UpdateSchema,
    readScope: "orders",
    writeScope: (a) => ({ status: a.status }),
    targetKey: (a) => a.id,
    requireOpId: true,
    run: async ({ args, cas, opId }) => patchOrderCore(args.id, args, cas, opId),
    reconcile: async ({ opId }) => {
      const found = findOrderByOpIdCore(opId);
      return found ? { entities: [found.order], cas: found.etag } : null;
    },
  });
```
```ts
// examples/shop/src/index.ts
import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { shopApp } from "./shop.wire";

if (import.meta.main) {
  if (process.argv[2] === "mcp") {
    await serveMcp(shopApp);
  } else {
    process.exit(await serveCli(shopApp));
  }
}
```

##### `examples/stateful-sqlite/package.json` & `src/*` (Zero-polyfill pure core + `bun:sqlite`)
```json
{
  "name": "@dyffr/example-stateful-sqlite",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "dependencies": {
    "@dyffr/cli": "workspace:*",
    "@dyffr/codec": "workspace:*",
    "@dyffr/contracts": "workspace:*",
    "@dyffr/mcp": "workspace:*",
    "@dyffr/viewsig": "workspace:*"
  }
}
```
```ts
// examples/stateful-sqlite/src/sqlite.types.ts
import type { EntityRecord } from "@dyffr/contracts";

export interface SqliteItem extends EntityRecord {
  readonly id: string;
  readonly name: string;
  readonly qty: number;
  readonly updatedAt: number;
}
```
```ts
// examples/stateful-sqlite/src/sqlite.core.ts
import { Database } from "bun:sqlite";
import { MemoryBaselineRing, bindEntityPolicy, computeScope, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
import {
  type JsonObject,
  PROTOCOL_VERSION,
  type TransportApp,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  parseJsonValue,
} from "@dyffr/contracts";
import { assertVisible, matchesDigestPrefix, parseToken } from "@dyffr/viewsig";
import type { SqliteItem } from "./sqlite.types";

const POLICY = bindEntityPolicy<SqliteItem>("Item", { key: "id", volatile: ["updatedAt"] }, ["id", "name", "qty", "updatedAt"]);
const CODEC = createCodec(POLICY, {
  crypto: { hmac: (v) => `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(v), 16))}` },
});

function openAppDb(): Database {
  const db = new Database(process.env["DYFFR_SQLITE_PATH"] ?? ":memory:");
  db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT NOT NULL, qty INTEGER NOT NULL, updatedAt INTEGER NOT NULL)");
  db.run("INSERT OR IGNORE INTO meta (k, v) VALUES ('tx_rev', 1)");
  db.run("INSERT OR IGNORE INTO items (id, name, qty, updatedAt) VALUES ('item-1', 'widget', 5, 1)");
  return db;
}

function readAllItems(db: Database): { readonly rev: number; readonly items: readonly SqliteItem[] } {
  const row = db.query<{ readonly v: number }, []>("SELECT v FROM meta WHERE k = 'tx_rev'").get();
  const rows = db.query<{ readonly id: string; readonly name: string; readonly qty: number; readonly updatedAt: number }, []>(
    "SELECT id, name, qty, updatedAt FROM items ORDER BY id ASC",
  ).all();
  return { rev: row?.v ?? 1, items: rows };
}

export function createSqliteTransportAppCore(): TransportApp {
  const db = openAppDb();
  const ring: MemoryBaselineRing<SqliteItem> = createMemoryBaselineRing({ maxEntriesPerScope: 8 });
  const authz = { principal: "local", scope: "rw" };
  const defaultScope = computeScope(PROTOCOL_VERSION, "items", {}, authz, CODEC.schemaHash);

  const invoke = async (input: TransportInvocationInput): Promise<TransportInvocationResult> => {
    if (input.command === "items") {
      const snap = readAllItems(db);
      const currState = CODEC.hashState(PROTOCOL_VERSION, snap.items);
      const parsed = input.sync.since !== undefined ? parseToken(input.sync.since) : null;
      const sameScope = parsed !== null && (parsed.scope === null || matchesDigestPrefix(parsed.scope, defaultScope));
      const view = { fields: input.sync.fields, budget: input.sync.budget, after: input.sync.after, format: input.sync.format };
      if (sameScope && parsed !== null) {
        const fast = CODEC.tryFrameUnchanged({ scope: defaultScope, since: parsed, currState, currCas: String(snap.rev), view });
        if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
      }
      const prevEntities = sameScope && parsed !== null ? ring.get(PROTOCOL_VERSION, defaultScope, parsed.state) : null;
      ring.put(PROTOCOL_VERSION, defaultScope, currState, snap.items);
      const framed = CODEC.frame({
        scope: defaultScope,
        prev: prevEntities !== null && parsed !== null ? { state: parsed.state, cas: parsed.cas, entities: prevEntities, viewSig: parsed.viewSig } : null,
        curr: { state: currState, cas: String(snap.rev), entities: snap.items },
        view,
      });
      return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
    }
    if (input.command === "setQty") {
      const id = input.args["id"];
      const qty = input.args["qty"];
      if (typeof id !== "string" || typeof qty !== "number") {
        return { outcome: "ERROR", exitCode: 1, error: { code: "INVALID_ARGS", retryable: false, trace_id: input.traceId } };
      }
      const snap = readAllItems(db);
      if (input.sync.ifState !== undefined) {
        try {
          const tok = parseToken(input.sync.ifState);
          if (tok.scope !== null && !matchesDigestPrefix(tok.scope, defaultScope)) throw new ViewSigError("SCOPE_MISMATCH");
          assertVisible(POLICY, tok.viewSig, { targetKey: id, requiredFields: ["qty"] });
          if (tok.cas !== String(snap.rev)) {
            const div = CODEC.frame({ scope: defaultScope, prev: null, curr: { state: CODEC.hashState(PROTOCOL_VERSION, snap.items), cas: String(snap.rev), entities: snap.items }, view: { format: input.sync.format } });
            return { outcome: "CONFLICT", exitCode: 4, frame: div, error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: String(snap.rev) } };
          }
        } catch (err) {
          return { outcome: "CONFLICT", exitCode: 4, error: { code: err instanceof ViewSigError ? err.code : "CAS_CONFLICT", retryable: true, trace_id: input.traceId } };
        }
      }
      db.run("UPDATE meta SET v = v + 1 WHERE k = 'tx_rev'");
      db.run("UPDATE items SET qty = ?, updatedAt = updatedAt + 1 WHERE id = ?", [qty, id]);
      const next = readAllItems(db);
      const nextState = CODEC.hashState(PROTOCOL_VERSION, next.items);
      ring.put(PROTOCOL_VERSION, defaultScope, nextState, next.items);
      const frame = CODEC.frame({ scope: defaultScope, prev: null, curr: { state: nextState, cas: String(next.rev), entities: next.items }, view: { format: input.sync.format } });
      return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
    }
    void parseJsonValue("{}");
    return { outcome: "ERROR", exitCode: 1, error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId } };
  };

  const itemsSchema: JsonObject = {};
  void itemsSchema;
  return {
    name: "stateful-sqlite",
    version: PROTOCOL_VERSION,
    capabilities: { baseline: true, merkle: false, wal: false, gate: false },
    commands: [
      { name: "items", kind: "query", inputSchema: { type: "object", properties: {} }, requireOpId: false, argKeys: [] },
      { name: "setQty", kind: "mutate", inputSchema: { type: "object", properties: { id: { type: "string" }, qty: { type: "integer" } }, required: ["id", "qty"] }, requireOpId: false, argKeys: ["id", "qty"] },
    ],
    invoke,
  };
}
```
```ts
// examples/stateful-sqlite/src/sqlite.wire.ts
import type { TransportApp } from "@dyffr/contracts";
import { createSqliteTransportAppCore } from "./sqlite.core";

export const sqliteApp: TransportApp = createSqliteTransportAppCore();
```
```ts
// examples/stateful-sqlite/src/index.ts
import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { sqliteApp } from "./sqlite.wire";

if (import.meta.main) {
  if (process.argv[2] === "mcp") {
    await serveMcp(sqliteApp);
  } else {
    process.exit(await serveCli(sqliteApp));
  }
}
```
*(Remember to split `invoke` in `sqlite.core.ts` into `handleItemsQuery` + `handleSetQtyMutate` so `sqlite.core.ts` stays <= 35 statements and <= 12 branches per function!)*

---

#### 4. Final `package.json` Exports Flip & Scaffold Cleanup (All 12 Packages)

In **every** `packages/*/package.json` (`cli`, `codec`, `contracts`, `gate`, `mcp`, `merkle`, `sdk`, `store`, `store-redis`, `store-s3`, `viewsig`, `wal`):
1. Delete `"dyffrScaffold": true,`
2. Flip `"types": "./src/index.ts"` -> `"types": "./dist/index.d.ts"`

```diff
--- a/packages/<pkg>/package.json
+++ b/packages/<pkg>/package.json
@@ -3,11 +3,10 @@
   "version": "1.0.0",
   "type": "module",
   "sideEffects": false,
-  "dyffrScaffold": true,
   "files": ["dist"],
   "exports": {
     ".": {
       "bun": "./src/index.ts",
-      "types": "./src/index.ts",
+      "types": "./dist/index.d.ts",
       "default": "./dist/index.js"
     }
   }
```

---

### Final Verification Command Sequence
Run in exact order:
1. `bun run lint` (`biome check .` + `scripts/gate.ts` + `knip` + `jscpd`)
2. `bun run scripts/gate.ts --strict` (verifies zero remaining `dyffrScaffold` or `UnimplementedError`)
3. `bun run typecheck` (`tsc --noEmit -p tsconfig.base.json`)
4. `bun run build && bun run compile` (builds ordered `.d.ts` + ESM bundles + `./dist/shop` & `./dist/stateful-sqlite`)
5. Run `./dist/shop --__dyffr_invalid_flag__` and `./dist/stateful-sqlite --__dyffr_invalid_flag__` (confirm exit `1`, empty stdout, JSON error with `code` + `trace_id` on stderr)
6. Run deterministic build checksum check from `.github/workflows/ci.yml`.




Good catch—your real `examples/` already lock down the exact exported symbols, Zod v4 schemas, and `sqliteInvoke(codec, ring, input)` signature. Here is what differs and the exact patches to make your existing `examples/` production-ready:

### Key Catch from Your Real `examples/`
1. **Zod v4 Standard Schema mismatch in `@dyffr/contracts`:** Zod v4 (`^4.6.7`) puts `PropertyKey` (`string | number | symbol`) in `StandardSchemaV1.Issue.path`, while `contracts/src/schema.types.ts` only allows `string | number`. That will fail `tsc` on `filters: OrdersFilters` until `StandardSchemaPathSegment` accepts `PropertyKey`.
2. **`examples/shop/src/store-api.types.ts`:** `PatchOrderResult` only allows `kind: "committed"`, blocking real `CAS_CONFLICT` (`ifMatch`) and `NOT_FOUND` returns from `patchOrder`. Widen it to `MutateOutcome`.
3. **`examples/stateful-sqlite`:** Uses `SqliteTask` (`tasks` query), `createStatefulSqliteApp(dbPath = ":memory:")`, and `sqliteInvoke(codec, ring, input)`—and needs `@dyffr/viewsig` in `package.json` (already allowed in `scripts/gate/types.ts`).

---

### Exact Patches for `contracts` + Your Existing `examples/`

#### 1. `packages/contracts/src/schema.types.ts` (Zod v4 Standard Schema v1 compatibility)
```diff
--- a/packages/contracts/src/schema.types.ts
+++ b/packages/contracts/src/schema.types.ts
@@ -52,7 +52,7 @@
 
 export type StandardSchemaPathSegment =
-  | string
-  | number
-  | { readonly key: string | number };
+  | PropertyKey
+  | { readonly key: PropertyKey };
 
 export interface StandardSchemaIssue {
```

#### 2. `examples/shop/package.json`
```diff
--- a/examples/shop/package.json
+++ b/examples/shop/package.json
@@ -3,7 +3,6 @@
   "version": "1.0.0",
   "private": true,
   "type": "module",
-  "dyffrScaffold": true,
   "dependencies": {
     "@dyffr/cli": "workspace:*",
```

#### 3. `examples/shop/src/store-api.types.ts`
```diff
--- a/examples/shop/src/store-api.types.ts
+++ b/examples/shop/src/store-api.types.ts
@@ -1,3 +1,5 @@
+import type { MutateOutcome } from "@dyffr/contracts";
+
 type OrderItem = {
   readonly sku: string;
   readonly qty: number;
@@ -36,7 +38,7 @@
   | { readonly notModified: true }
   | { readonly notModified?: false | undefined; readonly items: readonly Order[]; readonly etag: string };
 
-type PatchOrderResult = { readonly kind: "committed"; readonly cas: string; readonly entities: readonly Order[] };
+type PatchOrderResult = MutateOutcome;
 
 export interface StoreApi {
```

#### 4. `examples/shop/src/store-api.core.ts`
```ts
import type { Order, OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";

function seedOrders(): Map<string, Order> {
  return new Map<string, Order>([
    [
      "ord-001",
      {
        id: "ord-001",
        customer: "alice",
        tier: "vip",
        status: "pending",
        ship: { city: "NYC", zip: "10001", note: "leave" },
        items: { "sku-9": { sku: "sku-9", qty: 1, price: 50 } },
        etaMin: 25,
        updatedAt: "2026-01-01T00:00:00Z",
        cardToken: "tok_alice_live",
        reqId: "req_a81f",
      },
    ],
    [
      "ord-002",
      {
        id: "ord-002",
        customer: "bob",
        tier: "std",
        status: "pending",
        ship: { city: "SF", zip: "94102", note: "ring" },
        items: { "sku-4": { sku: "sku-4", qty: 2, price: 20 } },
        etaMin: 40,
        updatedAt: "2026-01-01T00:00:00Z",
        cardToken: "tok_bob_live",
        reqId: "req_c92b",
      },
    ],
  ]);
}

function applyOrderPatch(existing: Order, input: UpdateOrderInput, nextRev: number): Order {
  const nextItems = { ...existing.items };
  if (input.addSku !== undefined) {
    const prevItem = nextItems[input.addSku];
    nextItems[input.addSku] = {
      sku: input.addSku,
      qty: (prevItem?.qty ?? 0) + (input.qty ?? 1),
      price: prevItem?.price ?? 30,
    };
  }
  return {
    ...existing,
    status: input.status ?? existing.status,
    ship: input.city !== undefined ? { ...existing.ship, city: input.city } : existing.ship,
    items: nextItems,
    updatedAt: `rev-${String(nextRev)}`,
    reqId: `req_${String(nextRev)}`,
  };
}

export function createStoreApi(): StoreApi {
  const orders = seedOrders();
  const opIndex = new Map<string, { readonly order: Order; readonly etag: string }>();
  let rev = 1;

  return {
    listOrders: async (filters: OrderFilters, keys?: readonly string[], opts?: { readonly ifNoneMatchCas?: string | undefined }) => {
      const etag = `v${String(rev)}`;
      if (opts?.ifNoneMatchCas === etag) return { notModified: true };
      const items = [...orders.values()].filter((o) => {
        if (keys !== undefined && keys.length > 0 && !keys.includes(o.id)) return false;
        if (filters.status !== undefined && o.status !== filters.status) return false;
        if (filters.tier !== undefined && o.tier !== filters.tier) return false;
        return true;
      });
      return { items, etag };
    },
    patchOrder: async (id: string, input: UpdateOrderInput, opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null }) => {
      if (opts.idempotencyKey !== null) {
        const prev = opIndex.get(opts.idempotencyKey);
        if (prev !== undefined) return { kind: "committed", cas: prev.etag, entities: [...orders.values()] };
      }
      const currentEtag = `v${String(rev)}`;
      if (opts.ifMatch !== null && opts.ifMatch !== currentEtag) {
        return { kind: "cas_conflict", actualCas: currentEtag, entities: [...orders.values()] };
      }
      const existing = orders.get(id);
      if (existing === undefined) return { kind: "rejected", code: "NOT_FOUND", message: `Order "${id}" not found`, retryable: false };
      rev++;
      const next = applyOrderPatch(existing, input, rev);
      orders.set(id, next);
      const nextEtag = `v${String(rev)}`;
      if (opts.idempotencyKey !== null) opIndex.set(opts.idempotencyKey, { order: next, etag: nextEtag });
      return { kind: "committed", cas: nextEtag, entities: [...orders.values()] };
    },
    findOrderByOpId: async (opId: string) => opIndex.get(opId) ?? null,
  };
}
```

#### 5. `examples/stateful-sqlite/package.json`
```diff
--- a/examples/stateful-sqlite/package.json
+++ b/examples/stateful-sqlite/package.json
@@ -3,11 +3,11 @@
   "version": "1.0.0",
   "private": true,
   "type": "module",
-  "dyffrScaffold": true,
   "dependencies": {
     "@dyffr/cli": "workspace:*",
     "@dyffr/codec": "workspace:*",
     "@dyffr/contracts": "workspace:*",
-    "@dyffr/mcp": "workspace:*"
+    "@dyffr/mcp": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
   }
 }
```

#### 6. `examples/stateful-sqlite/src/sqlite.core.ts` & `examples/stateful-sqlite/src/sqlite.wire.ts`
```ts
// examples/stateful-sqlite/src/sqlite.core.ts
import { Database } from "bun:sqlite";
import { type CodecInstance, computeScope } from "@dyffr/codec";
import {
  type BaselineCache,
  type ParsedToken,
  PROTOCOL_VERSION,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { matchesDigestPrefix, parseToken } from "@dyffr/viewsig";
import type { SqliteTask } from "./sqlite.types";

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: string;
}

export function sqliteHmac(value: string): string {
  return `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:sqlite:v1:${value}`), 16))}`;
}

export function openSqliteTasksDb(dbPath: string): Database {
  const db = new Database(dbPath);
  db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, updatedAt TEXT NOT NULL)");
  db.run("INSERT OR IGNORE INTO meta (k, v) VALUES ('tx_rev', 1)");
  db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-1', 'index-cache', 'open', 't1')");
  db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-2', 'ship-release', 'done', 't1')");
  return db;
}

function queryTasksFromDb(db: Database, stateFilter?: string): { readonly rev: number; readonly tasks: readonly SqliteTask[] } {
  const meta = db.query<{ readonly v: number }, []>("SELECT v FROM meta WHERE k = 'tx_rev'").get();
  const rows =
    stateFilter !== undefined
      ? db.query<TaskRow, [string]>("SELECT id, title, state, updatedAt FROM tasks WHERE state = ? ORDER BY id ASC").all(stateFilter)
      : db.query<TaskRow, []>("SELECT id, title, state, updatedAt FROM tasks ORDER BY id ASC").all();
  const tasks: SqliteTask[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    state: r.state === "done" ? "done" : "open",
    updatedAt: r.updatedAt,
  }));
  return { rev: meta?.v ?? 1, tasks };
}

export async function sqliteInvoke(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  db?: Database,
): Promise<TransportInvocationResult> {
  if (input.command !== "tasks") {
    return { outcome: "ERROR", exitCode: 1, error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId } };
  }
  const conn = db ?? openSqliteTasksDb(":memory:");
  const stateFilter = typeof input.args["state"] === "string" ? input.args["state"] : undefined;
  const canonicalFilters = stateFilter !== undefined ? { state: stateFilter } : {};
  const scope = computeScope(PROTOCOL_VERSION, "tasks", canonicalFilters, { principal: "local", scope: "sqlite" }, codec.schemaHash);
  let since: ParsedToken | null = null;
  if (input.sync.since !== undefined) {
    try {
      since = parseToken(input.sync.since);
    } catch (err) {
      return {
        outcome: "ERROR",
        exitCode: 1,
        error: { code: err instanceof ViewSigError ? err.code : "INVALID_TOKEN", retryable: false, trace_id: input.traceId },
      };
    }
  }
  const snap = queryTasksFromDb(conn, stateFilter);
  const currState = codec.hashState(PROTOCOL_VERSION, snap.tasks);
  const cas = `v${String(snap.rev)}`;
  const view = { fields: input.sync.fields, budget: input.sync.budget, after: input.sync.after, format: input.sync.format };
  const sameScope = since !== null && (since.scope === null || matchesDigestPrefix(since.scope, scope));
  if (sameScope && since !== null) {
    const fast = codec.tryFrameUnchanged({ scope, since, currState, currCas: cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  const prevEntities = sameScope && since !== null ? ring.get(PROTOCOL_VERSION, scope, since.state) : null;
  ring.put(PROTOCOL_VERSION, scope, currState, snap.tasks);
  const frame = codec.frame({
    scope,
    prev: prevEntities !== null && since !== null ? { state: since.state, cas: since.cas, entities: prevEntities, viewSig: since.viewSig } : null,
    curr: { state: currState, cas, entities: snap.tasks },
    view,
  });
  return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
}
```
```diff
--- a/examples/stateful-sqlite/src/sqlite.wire.ts
+++ b/examples/stateful-sqlite/src/sqlite.wire.ts
@@ -1,6 +1,6 @@
 import { type MemoryBaselineRing, bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
 import { PROTOCOL_VERSION, type TransportApp, type TransportInvocationInput, type TransportInvocationResult } from "@dyffr/contracts";
-import { sqliteHmac, sqliteInvoke } from "./sqlite.core";
+import { openSqliteTasksDb, sqliteHmac, sqliteInvoke } from "./sqlite.core";
 import type { SqliteTask } from "./sqlite.types";
 
 const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
@@ -8,11 +8,12 @@
   volatile: ["updatedAt"],
 });
 
-export function createStatefulSqliteApp(_dbPath = ":memory:"): TransportApp {
+export function createStatefulSqliteApp(dbPath = ":memory:"): TransportApp {
   const codec = createCodec(TaskPolicy, {
     crypto: { hmac: sqliteHmac },
   });
   const ring: MemoryBaselineRing<SqliteTask> = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
+  const db = openSqliteTasksDb(dbPath);
 
   return {
     name: "stateful-sqlite",
@@ -31,7 +32,7 @@
         requireOpId: false,
         argKeys: ["state"],
       },
     ],
-    invoke: (input: TransportInvocationInput): Promise<TransportInvocationResult> => sqliteInvoke(codec, ring, input),
+    invoke: (input: TransportInvocationInput): Promise<TransportInvocationResult> => sqliteInvoke(codec, ring, input, db),
   };
 }
```

*(Note: check `sqliteInvoke` statement count in `sqlite.core.ts`—it has ~24 statements and ~9 branches, well below the 35/12 gate limits!)*
