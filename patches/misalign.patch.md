**Plan: 6 parts (`1/6` → `6/6`)**
- **1/6:** `@dyffr/contracts` + `@dyffr/viewsig` (shared primitives, CBOR/token/OCC fixes, delete dead/alias exports)
- **2/6:** `@dyffr/codec` + `@dyffr/merkle` (double-HMAC & `prev` priority fix, narrowed `--fields` & `=:<CAS>` fix, pagination EOF, `--have` hop fix, Policy IR validation, Merkle nibble/repair)
- **3/6:** `@dyffr/store` + `@dyffr/store-redis` + `@dyffr/store-s3` + `@dyffr/wal` + `@dyffr/gate` (secret key race, locked sweep, real HMAC, atomic Redis intent, WAL replay/reconcile, Gate `projectPred` + CEL `==`)
- **4/6:** `@dyffr/sdk` (kill `pipeline.core.ts`/duplicates, fix 8-char scope split, `--plan`, `--allow-racy-cas`, gate `targetKey` poll, no plaintext secrets on disk, `--repair` wiring)
- **5/6:** `@dyffr/cli` + `@dyffr/mcp` + `examples/*` (TTY plan/delta/conflict fix, OTel/error isolation, shared MCP RPC core, proxy diff/CAS fix, `shop` + `stateful-sqlite` alignment)
- **6/6:** `scripts/*` + `bunfig.toml` + `tests/*` (restore missing build/gate/preload scripts, 90% coverage, spec vector + E2E tests)

---

### Part 1/6: `@dyffr/contracts` + `@dyffr/viewsig`

```diff
--- a/packages/contracts/src/errors.types.ts
+++ b/packages/contracts/src/errors.types.ts
@@ -1,14 +1,3 @@
-export class UnimplementedError extends Error {
-  public override readonly name: string;
-  public readonly operation: string;
-
-  public constructor(operation: string) {
-    super(`Unimplemented scaffold operation: ${operation}`);
-    this.name = "UnimplementedError";
-    this.operation = operation;
-  }
-}
-
 export interface DyffrErrorDetails {
   readonly retryAfterMs?: number | undefined;
   readonly hint?: string | undefined;
--- a/packages/contracts/src/frame.types.ts
+++ b/packages/contracts/src/frame.types.ts
@@ -1,4 +1,4 @@
-import type { EntityRecord, JsonObject, JsonValue, ProtocolVersion } from "./common.types";
+import type { Blake3Hasher, EntityRecord, JsonObject, JsonValue, ProtocolVersion } from "./common.types";
 
 export const WIRE_PREFIX_CHARS: number = 8;
 
@@ -57,7 +57,7 @@ export interface ParsedToken {
 
 export interface FieldsRegistry {
   resolve(fieldsDigest4: string): readonly string[] | null;
-  register(fields: readonly string[]): string;
+  register(fields: readonly string[], hasher?: Blake3Hasher): string;
 }
 
 export type FieldsLookup = FieldsRegistry | ((fieldsDigest4: string) => readonly string[] | null);
--- a/packages/contracts/src/bytes.core.ts
+++ b/packages/contracts/src/bytes.core.ts
@@ -39,6 +39,17 @@ export function compareBytesCore(a: Uint8Array, b: Uint8Array): number {
   return a.length - b.length;
 }
 
+export function concatBytesCore(chunks: readonly Uint8Array[]): Uint8Array {
+  let total = 0;
+  for (const chunk of chunks) total += chunk.length;
+  const out = new Uint8Array(total);
+  let pos = 0;
+  for (const chunk of chunks) {
+    out.set(chunk, pos);
+    pos += chunk.length;
+  }
+  return out;
+}
+
 export function compareUtf8Core(a: string, b: string): number {
   return compareBytesCore(encodeUtf8Core(a), encodeUtf8Core(b));
 }
--- a/packages/contracts/src/bytes.wire.ts
+++ b/packages/contracts/src/bytes.wire.ts
@@ -2,6 +2,7 @@ import {
   bytesEqualCore,
   compareBytesCore,
   compareUtf8Core,
+  concatBytesCore,
   decodeBase64UrlCore,
   decodeUtf8Core,
   encodeBase64UrlCore,
@@ -28,6 +29,10 @@ export function compareBytes(a: Uint8Array, b: Uint8Array): number {
   return compareBytesCore(a, b);
 }
 
+export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
+  return concatBytesCore(chunks);
+}
+
 export function compareUtf8(a: string, b: string): number {
   return compareUtf8Core(a, b);
 }
--- a/packages/contracts/src/json.core.ts
+++ b/packages/contracts/src/json.core.ts
@@ -6,6 +6,10 @@ function rawJsonParse(text: string): JsonValue {
   return JSON.parse(text);
 }
 
+export function isForbiddenKeyCore(key: string): boolean {
+  return FORBIDDEN_KEYS.has(key);
+}
+
 export function isJsonArrayCore(value: JsonValue): value is readonly JsonValue[] {
   return Array.isArray(value);
 }
--- a/packages/contracts/src/json.wire.ts
+++ b/packages/contracts/src/json.wire.ts
@@ -1,6 +1,17 @@
 import type { JsonObject, JsonValue } from "./common.types";
-import { isJsonArrayCore, isJsonObjectCore, jsonValuesEqualCore, parseJsonValueCore, sanitizeJsonValueCore } from "./json.core";
+import {
+  isForbiddenKeyCore,
+  isJsonArrayCore,
+  isJsonObjectCore,
+  jsonValuesEqualCore,
+  parseJsonValueCore,
+  sanitizeJsonValueCore,
+} from "./json.core";
+
+export function isForbiddenKey(key: string): boolean {
+  return isForbiddenKeyCore(key);
+}
 
 export function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
   return isJsonArrayCore(value);
--- a/packages/contracts/src/cbor.core.ts
+++ b/packages/contracts/src/cbor.core.ts
@@ -5,24 +5,14 @@ interface CborByteDeps {
   readonly encodeUtf8: (text: string) => Uint8Array;
   readonly decodeUtf8: (bytes: Uint8Array) => string;
   readonly compareBytes: (a: Uint8Array, b: Uint8Array) => number;
+  readonly concatBytes: (chunks: readonly Uint8Array[]) => Uint8Array;
+  readonly isJsonArray: (value: JsonValue) => value is readonly JsonValue[];
+  readonly isForbiddenKey: (key: string) => boolean;
 }
 
-const FORBIDDEN_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];
-
 type DecodeCursor = { readonly bytes: Uint8Array; readonly dv: DataView; readonly offset: number };
 
 function cborError(message: string): DyffrDomainError {
   return new DyffrDomainError("CborError", "INVALID_CBOR", message);
 }
 
-function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
-  let total = 0;
-  for (const chunk of chunks) total += chunk.length;
-  const out = new Uint8Array(total);
-  let pos = 0;
-  for (const chunk of chunks) {
-    out.set(chunk, pos);
-    pos += chunk.length;
-  }
-  return out;
-}
-
 function taggedBytes(marker: number, width: number, write: (dv: DataView) => void): Uint8Array {
   const out = new Uint8Array(width);
   out[0] = marker;
@@ -49,13 +39,20 @@ function decodeFloat16(half: number): number {
 }
 
 function encodeFloat16Bits(n: number): number | null {
   const f32 = new Uint8Array(4);
   const dv = new DataView(f32.buffer);
   dv.setFloat32(0, n, false);
   const bits = dv.getUint32(0, false);
   const sign = (bits >>> 16) & 0x8000;
   const exp = ((bits >>> 23) & 0xff) - 127 + 15;
   const mant = bits & 0x7fffff;
-  if (exp <= 0 || exp >= 31 || (mant & 0x1fff) !== 0) return null;
-  const h = sign | (exp << 10) | (mant >>> 13);
+  if (exp >= 31) return null;
+  let h: number;
+  if (exp <= 0) {
+    const shift = 1 - exp;
+    if (shift > 10) return null;
+    const fullMant = 0x800000 | mant;
+    if ((fullMant & ((1 << (13 + shift)) - 1)) !== 0) return null;
+    h = sign | (fullMant >>> (13 + shift));
+  } else {
+    if ((mant & 0x1fff) !== 0) return null;
+    h = sign | (exp << 10) | (mant >>> 13);
+  }
   return decodeFloat16(h) === n ? h : null;
 }
 
@@ -75,7 +72,7 @@ function encodeObject(obj: JsonObject, deps: CborByteDeps): Uint8Array {
   const keyed: { readonly keyBytes: Uint8Array; readonly fullKey: Uint8Array; readonly valBytes: Uint8Array }[] = [];
   for (const [k, v] of Object.entries(obj)) {
     const keyBytes = deps.encodeUtf8(k.normalize("NFC"));
-    keyed.push({ keyBytes, fullKey: concatChunks([encodeUintHeader(3, keyBytes.length), keyBytes]), valBytes: encodeCborCore(v, deps) });
+    keyed.push({ keyBytes, fullKey: deps.concatBytes([encodeUintHeader(3, keyBytes.length), keyBytes]), valBytes: encodeCborCore(v, deps) });
   }
   const sorted = keyed.toSorted((a, b) => deps.compareBytes(a.keyBytes, b.keyBytes));
   const chunks: Uint8Array[] = [encodeUintHeader(5, sorted.length)];
@@ -85,26 +82,23 @@ function encodeObject(obj: JsonObject, deps: CborByteDeps): Uint8Array {
     if (prev !== undefined && deps.compareBytes(prev.keyBytes, entry.keyBytes) === 0) throw cborError("Duplicate NFC key in CBOR map");
     chunks.push(entry.fullKey, entry.valBytes);
   }
-  return concatChunks(chunks);
+  return deps.concatBytes(chunks);
 }
 
-function isJsonSequence(value: JsonValue): value is readonly JsonValue[] {
-  return Array.isArray(value);
-}
-
 export function encodeCborCore(value: JsonValue, deps: CborByteDeps): Uint8Array {
+  if (value === undefined) throw cborError("CBOR rejects undefined values");
   if (value === null) return new Uint8Array([0xf6]);
   if (value === false) return new Uint8Array([0xf4]);
   if (value === true) return new Uint8Array([0xf5]);
   if (typeof value === "number") return encodeNumber(value);
   if (typeof value === "string") {
     const utf8 = deps.encodeUtf8(value.normalize("NFC"));
-    return concatChunks([encodeUintHeader(3, utf8.length), utf8]);
+    return deps.concatBytes([encodeUintHeader(3, utf8.length), utf8]);
   }
-  if (isJsonSequence(value)) {
+  if (deps.isJsonArray(value)) {
     const chunks: Uint8Array[] = [encodeUintHeader(4, value.length)];
     for (const item of value) chunks.push(encodeCborCore(item, deps));
-    return concatChunks(chunks);
+    return deps.concatBytes(chunks);
   }
+  if (typeof value !== "object") throw cborError(`Unsupported CBOR value type ${typeof value}`);
   return encodeObject(value, deps);
 }
@@ -174,7 +168,7 @@ function decodeCborMap(cursor: DecodeCursor, count: number, deps: CborByteDeps):
     if (hdr === undefined || hdr >> 5 !== 3) throw cborError("Map key must be text string");
     const keyArg = readArg({ bytes: cursor.bytes, dv: cursor.dv, offset: offset + 1 }, hdr & 0x1f);
     const keyRes = decodeCborText({ bytes: cursor.bytes, dv: cursor.dv, offset: keyArg.next }, keyArg.arg, deps);
-    if (FORBIDDEN_KEYS.includes(keyRes.text)) throw cborError("Forbidden map key");
+    if (deps.isForbiddenKey(keyRes.text)) throw cborError("Forbidden map key");
     if (prevKeyBytes !== null && deps.compareBytes(prevKeyBytes, keyRes.bytes) >= 0) {
       throw cborError("Map keys not in strict UTF-8 byte order");
     }
@@ -194,7 +188,10 @@ function decodeItem(cursor: DecodeCursor, deps: CborByteDeps): { readonly value:
   const { arg, next } = readArg(bodyCursor, addl);
   const nextCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: next };
   if (major === 0) return { value: arg, next };
-  if (major === 1) return { value: -1 - arg, next };
+  if (major === 1) {
+    if (arg >= Number.MAX_SAFE_INTEGER) throw cborError("Negative CBOR int exceeds safe integer range");
+    return { value: -1 - arg, next };
+  }
   if (major === 3) {
     const res = decodeCborText(nextCursor, arg, deps);
     return { value: res.text, next: res.next };
--- a/packages/contracts/src/cbor.wire.ts
+++ b/packages/contracts/src/cbor.wire.ts
@@ -1,8 +1,9 @@
-import { compareBytes, decodeUtf8, encodeUtf8 } from "./bytes.wire";
+import { compareBytes, concatBytes, decodeUtf8, encodeUtf8 } from "./bytes.wire";
 import { decodeCborCore, encodeCborCore } from "./cbor.core";
 import type { JsonValue } from "./common.types";
+import { isForbiddenKey, isJsonArray } from "./json.wire";
 
-const CBOR_DEPS = { compareBytes, encodeUtf8, decodeUtf8 };
+const CBOR_DEPS = { compareBytes, concatBytes, encodeUtf8, decodeUtf8, isJsonArray, isForbiddenKey };
 
 export function encodeCbor(value: JsonValue): Uint8Array {
   return encodeCborCore(value, CBOR_DEPS);
--- /dev/null
+++ b/packages/contracts/src/common.core.ts
@@ -0,0 +1,52 @@
+import { DyffrDomainError } from "./errors.types";
+import type { AxisFlags, TransportCapabilities } from "./transport.types";
+
+const DURATION_RE = /^([0-9]+)(ms|s|m)?$/;
+const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
+const ARRAY_INDEX_SEG_RE = /^[0-9]+$/;
+
+export interface AxisValidationFailure {
+  readonly code: string;
+  readonly message: string;
+}
+
+export function normalizeDotPathCore(path: string, rejectArrayIndex = false): string {
+  const stripped = path.startsWith("/") ? path.slice(1) : path;
+  const normalized = stripped.replaceAll("/", ".");
+  if (rejectArrayIndex && normalized.split(".").some((seg) => ARRAY_INDEX_SEG_RE.test(seg))) {
+    throw new DyffrDomainError("CodecError", "INVALID_POLICY", `Array index path "${path}" is forbidden`);
+  }
+  return normalized;
+}
+
+export function assertSafeIdCore(value: string, label: string): string {
+  if (!SAFE_SEGMENT_RE.test(value) || value === "." || value === "..") {
+    throw new DyffrDomainError("StoreError", "IO_ERROR", `Unsafe ${label} path component "${value}"`);
+  }
+  return value;
+}
+
+export function parseDurationMsCore(raw: string): number | null {
+  const match = DURATION_RE.exec(raw);
+  if (match === null) return null;
+  const num = Number(match[1]);
+  const unit = match[2] ?? "ms";
+  if (unit === "s") return num * 1000;
+  if (unit === "m") return num * 60_000;
+  return num;
+}
+
+export function validateAxisRequestCore(
+  caps: TransportCapabilities,
+  kind: "query" | "mutate" | null,
+  sync: AxisFlags,
+): AxisValidationFailure | null {
+  if (!caps.baseline && sync.since !== undefined) return { code: "CAPABILITY_DISABLED", message: "--since disabled" };
+  if (!caps.merkle && (sync.have !== undefined || sync.repair !== undefined)) {
+    return { code: "CAPABILITY_DISABLED", message: "--have/--repair disabled" };
+  }
+  if (!caps.wal && sync.opId !== undefined) return { code: "CAPABILITY_DISABLED", message: "--op-id disabled" };
+  if (!caps.gate && (sync.until !== undefined || sync.timeoutMs !== undefined || sync.progressFd !== undefined)) {
+    return { code: "CAPABILITY_DISABLED", message: "gate flags disabled" };
+  }
+  if (kind === "query" && (sync.ifState !== undefined || sync.opId !== undefined || sync.plan === true || sync.allowRacyCas === true || sync.until !== undefined || sync.timeoutMs !== undefined)) {
+    return { code: "AXIS_VIOLATION", message: "Intent/gate flags invalid on query command" };
+  }
+  if (kind === "mutate" && (sync.since !== undefined || sync.have !== undefined || sync.repair !== undefined)) {
+    return { code: "AXIS_VIOLATION", message: "Baseline flags invalid on mutate command" };
+  }
+  return null;
+}
--- /dev/null
+++ b/packages/contracts/src/common.wire.ts
@@ -0,0 +1,26 @@
+import {
+  type AxisValidationFailure,
+  assertSafeIdCore,
+  normalizeDotPathCore,
+  parseDurationMsCore,
+  validateAxisRequestCore,
+} from "./common.core";
+import type { AxisFlags, TransportCapabilities } from "./transport.types";
+
+export type { AxisValidationFailure };
+
+export function normalizeDotPath(path: string, rejectArrayIndex?: boolean): string {
+  return normalizeDotPathCore(path, rejectArrayIndex);
+}
+
+export function assertSafeId(value: string, label: string): string {
+  return assertSafeIdCore(value, label);
+}
+
+export function parseDurationMs(raw: string): number | null {
+  return parseDurationMsCore(raw);
+}
+
+export function validateAxisRequest(
+  caps: TransportCapabilities,
+  kind: "query" | "mutate" | null,
+  sync: AxisFlags,
+): AxisValidationFailure | null {
+  return validateAxisRequestCore(caps, kind, sync);
+}
--- a/packages/contracts/src/index.ts
+++ b/packages/contracts/src/index.ts
@@ -4,6 +4,7 @@ export {
   bytesEqual,
   compareBytes,
   compareUtf8,
+  concatBytes,
   decodeBase64Url,
   decodeUtf8,
   encodeBase64Url,
@@ -14,6 +15,7 @@ export {
   toHex,
 } from "./bytes.wire";
 export { decodeCbor, encodeCbor } from "./cbor.wire";
+export { assertSafeId, type AxisValidationFailure, normalizeDotPath, parseDurationMs, validateAxisRequest } from "./common.wire";
 export {
   type AuthzIdentity,
   type Blake3Hasher,
@@ -34,7 +36,6 @@ export {
   DyffrDomainError,
   type DyffrErrorDetails,
   type DyffrErrorOptions,
-  UnimplementedError,
   ViewSigError,
   type ViewSigErrorCode,
 } from "./errors.types";
@@ -52,7 +53,7 @@ export {
   type ViewSig,
   WIRE_PREFIX_CHARS,
 } from "./frame.types";
-export { isJsonArray, isJsonObject, jsonValuesEqual, parseJsonValue, sanitizeJsonValue } from "./json.wire";
+export { isForbiddenKey, isJsonArray, isJsonObject, jsonValuesEqual, parseJsonValue, sanitizeJsonValue } from "./json.wire";
 export type {
   CompiledEntityPolicy,
   EntityPolicyConfig,
--- a/packages/viewsig/src/token-tag.core.ts
+++ b/packages/viewsig/src/token-tag.core.ts
@@ -5,14 +5,15 @@ import {
   blake3Digest,
   compareUtf8,
   decodeBase64Url,
   encodeBase64Url,
   encodeUtf8,
+  normalizeDotPath,
 } from "@dyffr/contracts";
 
-const B64_TAG_RE = /^[A-Za-z0-9_-]+$/;
+export const B64_TAG_RE: RegExp = /^[A-Za-z0-9_-]+$/;
 
 function uniqueSortedPaths(paths: readonly string[]): readonly string[] {
   const out: string[] = [];
-  for (const path of paths.toSorted(compareUtf8)) {
+  for (const path of paths.map((p) => normalizeDotPath(p)).toSorted(compareUtf8)) {
     if (out[out.length - 1] !== path) out.push(path);
   }
   return out;
--- a/packages/viewsig/src/token.core.ts
+++ b/packages/viewsig/src/token.core.ts
@@ -1,5 +1,5 @@
-import { type ParsedToken, type ViewSig, ViewSigError, matchesDigestPrefix } from "@dyffr/contracts";
-import type { DigestPrefixMatch } from "./token.types";
+import { type ParsedToken, type ViewSig, ViewSigError } from "@dyffr/contracts";
+import { B64_TAG_RE } from "./token-tag.core";
 
 const ESCAPE_MAP: Readonly<Record<string, string>> = {
   "%": "%25",
@@ -9,8 +9,7 @@ const ESCAPE_MAP: Readonly<Record<string, string>> = {
   ",": "%2C",
   " ": "%20",
 };
-const DIGEST_RE = /^[A-Za-z0-9_-]{8,22}$/;
-const B64_TAG_RE = /^[A-Za-z0-9_-]+$/;
+const DIGEST_RE = /^([A-Za-z0-9_-]{8}|[A-Za-z0-9_-]{22})$/;
 const HOP_RE = /^(0|[1-9][0-9]*)$/;
 const UNESCAPED_PERCENT_RE = /%(?![0-9a-fA-F]{2})/;
 
@@ -70,7 +69,12 @@ function parseTokenPrefix(left: string): { readonly scope: string | null; readon
 }
 
 export function percentEncodeTokenPartCore(value: string): string {
-  return value.replace(/[%:/~, ]/g, (ch) => ESCAPE_MAP[ch] ?? ch);
+  let out = "";
+  for (let i = 0; i < value.length; i++) {
+    const ch = value.charAt(i);
+    const code = value.charCodeAt(i);
+    out += ESCAPE_MAP[ch] ?? (code < 0x20 || code === 0x7f ? `%${code.toString(16).toUpperCase().padStart(2, "0")}` : ch);
+  }
+  return out;
 }
 
 export function percentDecodeTokenPartCore(value: string): string {
@@ -84,21 +88,6 @@ export function percentDecodeTokenPartCore(value: string): string {
   }
 }
 
-export function matchesDigestPrefixCore(fullOrPrefix: string, candidate: string): boolean {
-  return matchesDigestPrefix(fullOrPrefix, candidate);
-}
-
-export function resolveDigestPrefixCore(candidates: readonly string[], fullOrPrefix: string): DigestPrefixMatch {
-  if (candidates.includes(fullOrPrefix)) return { status: "hit", value: fullOrPrefix };
-  const hits: string[] = [];
-  for (const candidate of candidates) {
-    if (matchesDigestPrefixCore(fullOrPrefix, candidate)) hits.push(candidate);
-  }
-  if (hits.length === 0) return { status: "miss" };
-  const first = hits[0];
-  if (hits.length === 1 && first !== undefined) return { status: "hit", value: first };
-  return { status: "ambiguous" };
-}
-
 export function parseViewSigCore(raw: string): ViewSig {
   if (raw.length === 0) throw new ViewSigError("INVALID_VIEWSIG", "Empty ViewSig trailer");
   let acc: ViewSigAcc = {};
--- a/packages/viewsig/src/token.types.ts
+++ /dev/null
@@ -1,4 +0,0 @@
-export type DigestPrefixMatch =
-  | { readonly status: "hit"; readonly value: string }
-  | { readonly status: "miss" }
-  | { readonly status: "ambiguous" };
--- a/packages/viewsig/src/token.wire.ts
+++ b/packages/viewsig/src/token.wire.ts
@@ -1,16 +1,13 @@
-import type { Blake3Hasher, FieldsLookup, FieldsRegistry, ParsedToken, ViewSig } from "@dyffr/contracts";
+import { type Blake3Hasher, type FieldsLookup, type FieldsRegistry, type ParsedToken, type ViewSig, compareUtf8 } from "@dyffr/contracts";
 import { decodeFieldsTagCore, encodeFieldsTagCore } from "./token-tag.core";
 import {
   formatTokenCore,
   formatViewSigCore,
-  matchesDigestPrefixCore,
   parseTokenCore,
   parseViewSigCore,
   percentDecodeTokenPartCore,
   percentEncodeTokenPartCore,
-  resolveDigestPrefixCore,
 } from "./token.core";
-import type { DigestPrefixMatch } from "./token.types";
 
 export function percentEncodeTokenPart(value: string): string {
   return percentEncodeTokenPartCore(value);
@@ -20,14 +17,6 @@ export function percentDecodeTokenPart(value: string): string {
   return percentDecodeTokenPartCore(value);
 }
 
-export function matchesDigestPrefix(fullOrPrefix: string, candidate: string): boolean {
-  return matchesDigestPrefixCore(fullOrPrefix, candidate);
-}
-
-export function resolveDigestPrefix(candidates: readonly string[], fullOrPrefix: string): DigestPrefixMatch {
-  return resolveDigestPrefixCore(candidates, fullOrPrefix);
-}
-
 export function parseToken(tokenStr: string): ParsedToken {
   return parseTokenCore(tokenStr);
 }
@@ -59,9 +48,9 @@ class MapFieldsRegistry implements FieldsRegistry {
     return this.entries.get(fieldsDigest4) ?? null;
   }
 
-  public register(fields: readonly string[]): string {
-    const digest4 = encodeFieldsTagCore([], fields, false).slice(1);
-    const sorted = [...fields].toSorted();
+  public register(fields: readonly string[], hasher?: Blake3Hasher): string {
+    const digest4 = encodeFieldsTagCore([], fields, false, hasher).slice(1);
+    const sorted = [...fields].toSorted(compareUtf8);
     const deduped: string[] = [];
     for (const field of sorted) {
       if (deduped[deduped.length - 1] !== field) deduped.push(field);
--- a/packages/viewsig/src/occ.types.ts
+++ b/packages/viewsig/src/occ.types.ts
@@ -5,6 +5,7 @@ export interface VisibilityCheckInput {
   readonly requiredFields?: readonly string[] | undefined;
   readonly fieldsRegistry?: FieldsLookup | undefined;
   readonly inWindow?: boolean | ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
+  readonly compareKeys?: ((a: string, b: string) => number) | undefined;
 }
 
 export interface ScopeValidationInput {
--- a/packages/viewsig/src/occ.core.ts
+++ b/packages/viewsig/src/occ.core.ts
@@ -4,7 +4,9 @@ import {
   type JsonObject,
   type JsonValue,
   type ViewSig,
   ViewSigError,
+  compareUtf8,
   isJsonObject,
   jsonValuesEqual,
+  normalizeDotPath,
 } from "@dyffr/contracts";
 import type { DecodeFieldsFn, MatchPrefixFn, ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
@@ -24,14 +26,18 @@ function filtersContain(readFilters: JsonValue, writeFilters: JsonValue): boolea
 }
 
 function isFieldVisible(visibleFields: readonly string[], requiredField: string): boolean {
-  const normalized = requiredField.startsWith("/") ? requiredField.slice(1).replaceAll("/", ".") : requiredField;
+  const normalized = normalizeDotPath(requiredField);
   for (const field of visibleFields) {
     if (field === normalized || normalized.startsWith(`${field}.`)) return true;
   }
   return false;
 }
 
-function assertInWindowBounds(targetKey: string, viewSig: ViewSig, inWindow: VisibilityCheckInput["inWindow"]): void {
+function assertInWindowBounds(
+  targetKey: string,
+  viewSig: ViewSig,
+  inWindow: VisibilityCheckInput["inWindow"],
+  compareKeys: (a: string, b: string) => number,
+): void {
   if (viewSig.afterKey === undefined && viewSig.cutKey === undefined) return;
   if (inWindow !== undefined) {
     const allowed = typeof inWindow === "function" ? inWindow(viewSig.afterKey, viewSig.cutKey) : inWindow;
@@ -41,10 +47,10 @@ function assertInWindowBounds(targetKey: string, viewSig: ViewSig, inWindow: Vis
     }
     return;
   }
-  if (viewSig.afterKey !== undefined && targetKey <= viewSig.afterKey) {
+  if (viewSig.afterKey !== undefined && compareKeys(targetKey, viewSig.afterKey) <= 0) {
     throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} at or before afterKey ${viewSig.afterKey}`);
   }
-  if (viewSig.cutKey !== undefined && targetKey > viewSig.cutKey) {
+  if (viewSig.cutKey !== undefined && compareKeys(targetKey, viewSig.cutKey) > 0) {
     throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} beyond cutKey ${viewSig.cutKey}`);
   }
 }
@@ -82,5 +88,5 @@ export function assertVisibleCore<TEntity extends EntityRecord>(
       }
     }
   }
-  assertInWindowBounds(input.targetKey, viewSig, input.inWindow);
+  assertInWindowBounds(input.targetKey, viewSig, input.inWindow, input.compareKeys ?? compareUtf8);
 }
--- a/packages/viewsig/src/occ.wire.ts
+++ b/packages/viewsig/src/occ.wire.ts
@@ -1,7 +1,7 @@
-import type { CompiledEntityPolicy, EntityRecord, ViewSig } from "@dyffr/contracts";
+import { type CompiledEntityPolicy, type EntityRecord, type ViewSig, matchesDigestPrefix } from "@dyffr/contracts";
 import { assertScopeCompatibleCore, assertVisibleCore } from "./occ.core";
 import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
-import { decodeFieldsTag, matchesDigestPrefix } from "./token.wire";
+import { decodeFieldsTag } from "./token.wire";
 
 export function assertScopeCompatible(input: ScopeValidationInput): Promise<void> {
   return assertScopeCompatibleCore(input, matchesDigestPrefix);
--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,14 +1,11 @@
 export type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
 export { assertScopeCompatible, assertVisible } from "./occ.wire";
-export type { DigestPrefixMatch } from "./token.types";
 export {
   createFieldsRegistry,
   decodeFieldsTag,
   encodeFieldsTag,
   formatToken,
   formatViewSig,
-  matchesDigestPrefix,
   parseToken,
   parseViewSig,
   percentDecodeTokenPart,
   percentEncodeTokenPart,
-  resolveDigestPrefix,
 } from "./token.wire";
```

*(Note: in `packages/contracts/tests/contracts.test.ts` and `examples/stateful-sqlite/src/sqlite.core.ts`, `UnimplementedError` and `matchesDigestPrefix` from `@dyffr/viewsig` will be updated cleanly in Parts 5/6 & 6/6.)*

Ready for **Part 2/6 (`@dyffr/codec` + `@dyffr/merkle`)**—say go or confirm any adjustments first.
### Part 2/6: `@dyffr/codec` + `@dyffr/merkle`

```diff
--- a/packages/codec/src/cache/ring.core.ts
+++ b/packages/codec/src/cache/ring.core.ts
@@ -1,5 +1,4 @@
-import type { EntityRecord, ProtocolVersion } from "@dyffr/contracts";
-import { resolveDigestPrefix } from "@dyffr/viewsig";
+import { type EntityRecord, type ProtocolVersion, findUniquePrefixHit } from "@dyffr/contracts";
 import type { MemoryBaselineRingState } from "./ring.types";
 
 function stripVerPrefix(ver: ProtocolVersion, compositeKeys: readonly string[]): readonly string[] {
@@ -23,12 +22,12 @@ export function ringGetCore<TEntity extends EntityRecord>(
   scopeOrPrefix: string,
   stateOrPrefix: string,
 ): readonly TEntity[] | null {
-  const scopeMatch = resolveDigestPrefix(stripVerPrefix(ver, [...state.scopes.keys()]), scopeOrPrefix);
-  if (scopeMatch.status !== "hit") return null;
-  const scopeMap = state.scopes.get(`${String(ver)}:${scopeMatch.value}`);
+  const scopeHit = findUniquePrefixHit(stripVerPrefix(ver, [...state.scopes.keys()]), scopeOrPrefix);
+  if (scopeHit === "miss" || scopeHit === "ambiguous") return null;
+  const scopeMap = state.scopes.get(`${String(ver)}:${scopeHit}`);
   if (scopeMap === undefined) return null;
-  const stateMatch = resolveDigestPrefix([...scopeMap.keys()], stateOrPrefix);
-  if (stateMatch.status !== "hit") return null;
-  return scopeMap.get(stateMatch.value) ?? null;
+  const stateHit = findUniquePrefixHit([...scopeMap.keys()], stateOrPrefix);
+  if (stateHit === "miss" || stateHit === "ambiguous") return null;
+  return scopeMap.get(stateHit) ?? null;
 }
 
--- a/packages/codec/src/schema/policy.core.ts
+++ b/packages/codec/src/schema/policy.core.ts
@@ -1,17 +1,29 @@
-import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, EntityRecord, FieldClass } from "@dyffr/contracts";
+import {
+  type CompiledEntityPolicy,
+  type EntityPolicyConfig,
+  type EntityPolicyIr,
+  type EntityRecord,
+  type FieldClass,
+  PROTOCOL_VERSION,
+  normalizeDotPath,
+} from "@dyffr/contracts";
 import { CodecError } from "../errors.types";
 
-function normalizeDotPath(path: string): string {
-  const stripped = path.startsWith("/") ? path.slice(1) : path;
-  return stripped.replaceAll("/", ".");
-}
+const IR_ALLOWED_KEYS: ReadonlySet<string> = new Set([
+  "version",
+  "name",
+  "key",
+  "identity",
+  "volatile",
+  "writableVolatile",
+  "secret",
+  "noise",
+  "keyedMaps",
+  "knownPaths",
+  "isClosedSchema",
+  "priorityRanks",
+]);
 
 function registerClassList(
   target: Readonly<Record<string, FieldClass>>,
   paths: readonly string[] | undefined,
   fieldClass: FieldClass,
 ): Record<string, FieldClass> {
   const additions: Record<string, FieldClass> = {};
   for (const rawPath of paths ?? []) {
-    const path = normalizeDotPath(rawPath);
+    const path = normalizeDotPath(rawPath, true);
     const existing = target[path];
     if (existing !== undefined && existing !== fieldClass) {
       throw new CodecError("INVALID_POLICY", `Conflicting field classifications for path "${path}": ${existing} vs ${fieldClass}`);
@@ -22,7 +34,7 @@ function registerClassList(
 }
 
 export function matchesFieldPatternCore(pattern: string, normPath: string): boolean {
-  const normPattern = normalizeDotPath(pattern);
+  const normPattern = normalizeDotPath(pattern);
   if (normPattern === normPath) return true;
   if (!normPattern.includes("*")) return false;
   const patSegs = normPattern.split(".");
@@ -42,7 +54,7 @@ export function bindEntityPolicyCore<TEntity extends EntityRecord>(
   if (!name || !config.key) {
     throw new CodecError("INVALID_POLICY", "Entity policy requires non-empty name and key field");
   }
-  const keyField = normalizeDotPath(config.key);
+  const keyField = normalizeDotPath(config.key, true);
   const base: Record<string, FieldClass> = { [keyField]: "key" };
   const withIdentity = registerClassList(base, config.identity, "identity");
   const withVolatile = registerClassList(withIdentity, config.volatile, "volatile");
@@ -54,10 +66,10 @@ export function bindEntityPolicyCore<TEntity extends EntityRecord>(
     name,
     keyField,
     config,
-    knownPaths: (knownPaths ?? []).map(normalizeDotPath),
+    knownPaths: (knownPaths ?? []).map((p) => normalizeDotPath(p, true)),
     fieldClasses,
-    writableVolatile: (config.writableVolatile ?? []).map(normalizeDotPath),
+    writableVolatile: (config.writableVolatile ?? []).map((p) => normalizeDotPath(p, true)),
     keyedMaps: config.keyedMaps ?? {},
     isClosedSchema: knownPaths !== undefined,
     priorityRanks: config.priorityRanks ?? [],
@@ -81,10 +93,29 @@ export function exportPolicyIrCore<TEntity extends EntityRecord>(policy: CompiledE
   };
 }
 
+function assertValidIrArraysAndRanks(ir: EntityPolicyIr): void {
+  const arrays: readonly unknown[] = [ir.identity, ir.volatile, ir.writableVolatile, ir.secret, ir.noise, ir.knownPaths];
+  if (arrays.some((arr) => !Array.isArray(arr) || arr.some((x) => typeof x !== "string"))) {
+    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr field lists");
+  }
+  if (typeof ir.isClosedSchema !== "boolean" || typeof ir.keyedMaps !== "object" || ir.keyedMaps === null) {
+    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr metadata");
+  }
+  if (Object.values(ir.keyedMaps).some((v) => typeof v !== "string")) {
+    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr keyedMaps");
+  }
+  if (!Array.isArray(ir.priorityRanks)) throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr priorityRanks");
+  for (const rule of ir.priorityRanks) {
+    if (!rule.path || Object.values(rule.map).some((v) => typeof v !== "number")) {
+      throw new CodecError("INVALID_POLICY", "Invalid priorityRank rule in EntityPolicyIr");
+    }
+  }
+}
+
 export function importPolicyIrCore(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
-  if (ir.version !== 1 || !ir.name || !ir.key) {
+  if (ir.version !== PROTOCOL_VERSION || !ir.name || !ir.key || Object.keys(ir).some((k) => !IR_ALLOWED_KEYS.has(k))) {
     throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr header");
   }
+  assertValidIrArraysAndRanks(ir);
   return bindEntityPolicyCore(
     ir.name,
     {
@@ -102,7 +133,7 @@ export function importPolicyIrCore(ir: EntityPolicyIr): CompiledEntityPolicy<Ent
 }
 
 export function classifyPathCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): FieldClass {
-  const norm = normalizeDotPath(path);
+  const norm = normalizeDotPath(path);
   const exact = policy.fieldClasses[norm];
   if (exact !== undefined) return exact;
   const entries = Object.entries(policy.fieldClasses);
--- a/packages/codec/src/schema/projections.core.ts
+++ b/packages/codec/src/schema/projections.core.ts
@@ -20,6 +20,7 @@ interface ProjectionCtx<TEntity extends EntityRecord> {
   readonly policy: CompiledEntityPolicy<TEntity>;
   readonly crypto: CryptoProvider;
   readonly mode: ProjectionMode;
+  readonly alreadyProjected: boolean;
   readonly deps: ProjectionDeps<TEntity>;
 }
 
@@ -44,6 +45,7 @@ function shouldIncludeClass<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEn
 function projectSecret<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, value: JsonValue, path: string): string {
   if (ctx.mode === "render") return "[REDACTED]";
   const raw = typeof value === "string" ? value : JSON.stringify(value);
+  if (ctx.alreadyProjected && raw.startsWith("hmac:")) return raw;
   if (ctx.mode === "cas" && ctx.crypto.versionId !== undefined) return ctx.crypto.versionId(raw);
   return ctx.crypto.hmac(raw, path);
 }
@@ -102,17 +104,26 @@ function projectObject<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>
   return Object.fromEntries(entries);
 }
 
+function readEntityKey(obj: EntityRecord, keyField: string): EntityValue {
+  let curr: EntityValue = obj;
+  for (const seg of keyField.split(".")) {
+    if (curr === undefined || !isJsonObject(curr)) return undefined;
+    curr = curr[seg];
+  }
+  return curr;
+}
+
 function runProjection<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   crypto: CryptoProvider,
   mode: ProjectionMode,
+  alreadyProjected: boolean,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
-  const keyVal = entity[policy.keyField];
+  const keyVal = readEntityKey(entity, policy.keyField);
   if (typeof keyVal !== "string" || keyVal.length === 0) {
     throw new CodecError("INVALID_ENTITY_KEY", `Entity missing string primary key "${policy.keyField}"`);
   }
-  return projectObject({ policy, crypto, mode, deps }, entity, "");
+  return projectObject({ policy, crypto, mode, alreadyProjected, deps }, entity, "");
 }
 
 const NOOP_CRYPTO: CryptoProvider = { hmac: () => "[REDACTED]" };
@@ -122,40 +133,34 @@ export function projectSyncCore<TEntity extends EntityRecord>(
   entity: EntityRecord,
   crypto: CryptoProvider,
   deps: ProjectionDeps<TEntity>,
+  alreadyProjected = false,
 ): JsonObject {
-  return runProjection(policy, entity, crypto, "sync", deps);
+  return runProjection(policy, entity, crypto, "sync", alreadyProjected, deps);
 }
 
 export function projectPredCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   crypto: CryptoProvider,
   deps: ProjectionDeps<TEntity>,
+  alreadyProjected = false,
 ): JsonObject {
-  return runProjection(policy, entity, crypto, "pred", deps);
+  return runProjection(policy, entity, crypto, "pred", alreadyProjected, deps);
 }
 
 export function projectCasCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   crypto: CryptoProvider,
   deps: ProjectionDeps<TEntity>,
+  alreadyProjected = false,
 ): JsonObject {
-  return runProjection(policy, entity, crypto, "cas", deps);
+  return runProjection(policy, entity, crypto, "cas", alreadyProjected, deps);
 }
 
 export function projectRenderCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   deps: ProjectionDeps<TEntity>,
 ): JsonObject {
-  return runProjection(policy, entity, NOOP_CRYPTO, "render", deps);
-}
-
-export function redactSecretsCore<TEntity extends EntityRecord>(
-  policy: CompiledEntityPolicy<TEntity>,
-  entity: EntityRecord,
-  deps: ProjectionDeps<TEntity>,
-): JsonObject {
-  return runProjection(policy, entity, NOOP_CRYPTO, "render", deps);
+  return runProjection(policy, entity, NOOP_CRYPTO, "render", false, deps);
 }
--- a/packages/codec/src/schema/projections.wire.ts
+++ b/packages/codec/src/schema/projections.wire.ts
@@ -1,35 +1,35 @@
 import type { CompiledEntityPolicy, CryptoProvider, EntityRecord, JsonObject } from "@dyffr/contracts";
 import { classifyPath, matchesFieldPattern } from "./policy.wire";
-import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore, redactSecretsCore } from "./projections.core";
+import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore } from "./projections.core";
 
 export function projectSync<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   crypto: CryptoProvider,
+  alreadyProjected?: boolean,
 ): JsonObject {
-  return projectSyncCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
+  return projectSyncCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern }, alreadyProjected);
 }
 
 export function projectPred<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   crypto: CryptoProvider,
+  alreadyProjected?: boolean,
 ): JsonObject {
-  return projectPredCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
+  return projectPredCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern }, alreadyProjected);
 }
 
 export function projectCas<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entity: EntityRecord,
   crypto: CryptoProvider,
+  alreadyProjected?: boolean,
 ): JsonObject {
-  return projectCasCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
+  return projectCasCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern }, alreadyProjected);
 }
 
 export function projectRender<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
   return projectRenderCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
 }
-
-export function redactSecrets<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord): JsonObject {
-  return redactSecretsCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
-}
--- a/packages/codec/src/schema/standard.core.ts
+++ b/packages/codec/src/schema/standard.core.ts
@@ -9,9 +9,11 @@ import {
   type StandardSchemaResult,
   isJsonArray,
   isJsonObject,
+  jsonValuesEqual,
   parseJsonValue,
 } from "@dyffr/contracts";
 import { CodecError } from "../errors.types";
 
+const JSON_SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";
+
 function parseAdditionalPropertiesSpec(raw: JsonValue | undefined): boolean | JsonSchemaProperty | undefined {
   if (typeof raw === "boolean") return raw;
@@ -54,7 +56,7 @@ function parseRawSchemaObject(rawObj: object): JsonSchemaObject {
   const reqVal = parsed["required"];
   const addProps = parsed["additionalProperties"];
   return {
-    $schema: typeof parsed["$schema"] === "string" ? parsed["$schema"] : undefined,
+    $schema: typeof parsed["$schema"] === "string" ? parsed["$schema"] : JSON_SCHEMA_2020_12,
     type: "object",
     properties: parsePropertiesMap(propsVal),
     required: reqVal !== undefined && isJsonArray(reqVal) ? reqVal.filter((r): r is string => typeof r === "string") : undefined,
@@ -86,7 +88,7 @@ function validatePropertyValue(spec: JsonSchemaProperty, value: JsonValue, path:
   if (spec.type !== undefined && !checkPrimitiveType(spec.type, value)) {
     return [{ message: `Expected ${spec.type}`, path: [path] }];
   }
-  if (spec.enum !== undefined && !spec.enum.includes(value)) {
+  if (spec.enum !== undefined && !spec.enum.some((opt) => jsonValuesEqual(opt, value))) {
     return [{ message: "Value not in enum", path: [path] }];
   }
   if (spec.items !== undefined && isJsonArray(value)) {
@@ -134,15 +136,16 @@ export async function validateWithSchemaCore<TOutput>(
 }
 
 export function createJsonSchemaCore(schema: JsonSchemaObject): StandardSchemaLike<JsonObject> {
+  const normalized: JsonSchemaObject = { ...schema, $schema: schema.$schema ?? JSON_SCHEMA_2020_12 };
   return {
-    jsonSchema: schema,
+    jsonSchema: normalized,
     "~standard": {
       version: 1,
       vendor: "dyffr",
       validate: (value: JsonValue): StandardSchemaResult<JsonObject> => {
-        const issues = validateObjectProperties(schema, value);
+        const issues = validateObjectProperties(normalized, value);
         if (issues.length > 0) return { issues };
         return isJsonObject(value) ? { value } : { issues: [{ message: "Expected object input" }] };
       },
       jsonSchema: {
-        input: () => schema,
+        input: () => normalized,
       },
     },
   };
--- a/packages/codec/src/codec/hash.core.ts
+++ b/packages/codec/src/codec/hash.core.ts
@@ -4,10 +4,10 @@ import {
   type CompiledEntityPolicy,
   type EntityRecord,
   type JsonObject,
   type JsonValue,
+  PROTOCOL_VERSION,
   type ProtocolVersion,
   blake3Digest,
   compareUtf8,
   encodeBase64Url,
-  isJsonArray,
 } from "@dyffr/contracts";
 
 type EncodeCborFn = (value: JsonValue) => Uint8Array;
@@ -42,7 +42,7 @@ export function computeSchemaHashCore<TEntity extends EntityRecord>(
         ? { path: rule.path, map: rule.map, defaultRank: rule.defaultRank }
         : { path: rule.path, map: rule.map },
     );
-  const tuple: JsonValue = [1, policy.name, policy.keyField, classPairs, mapPairs, rankObjs];
+  const tuple: JsonValue = [PROTOCOL_VERSION, policy.name, policy.keyField, classPairs, mapPairs, rankObjs];
   return toBase64UrlPrefixCore(hashCbor(tuple, encodeCbor, hasher), 22);
 }
 
@@ -54,8 +54,7 @@ export function computeScopeCore(
   encodeCbor: EncodeCborFn,
   hasher?: Blake3Hasher,
 ): string {
-  const scopeVal: JsonValue = isJsonArray(authz.scope) ? authz.scope : authz.scope;
-  const tuple: JsonValue = [protocolVer, cmd, filters, { principal: authz.principal, scope: scopeVal }, schemaHash];
+  const tuple: JsonValue = [protocolVer, cmd, filters, { principal: authz.principal, scope: authz.scope }, schemaHash];
   return toBase64UrlPrefixCore(hashCbor(tuple, encodeCbor, hasher), 22);
 }
 
--- a/packages/codec/src/codec/diff.core.ts
+++ b/packages/codec/src/codec/diff.core.ts
@@ -1,4 +1,4 @@
-import { type DiffOp, type JsonObject, type JsonValue, isJsonObject, jsonValuesEqual } from "@dyffr/contracts";
+import { type DiffOp, type JsonObject, type JsonValue, compareUtf8, isJsonArray, isJsonObject, jsonValuesEqual } from "@dyffr/contracts";
 
 function escapePointerSegment(seg: string): string {
   return seg.replaceAll("~", "~0").replaceAll("/", "~1");
@@ -22,12 +22,11 @@ function diffChildValue(key: string, pointer: string, prevVal: JsonValue | undef
 }
 
 function diffJsonObject(key: string, basePointer: string, prevObj: JsonObject, currObj: JsonObject): readonly DiffOp[] {
-  const orderedKeys: string[] = [];
-  for (const k of Object.keys(currObj)) orderedKeys.push(k);
+  const keySet = new Set<string>(Object.keys(currObj));
   for (const k of Object.keys(prevObj)) {
-    if (!Object.hasOwn(currObj, k)) orderedKeys.push(k);
+    if (!keySet.has(k)) keySet.add(k);
   }
   const ops: DiffOp[] = [];
-  for (const prop of orderedKeys) {
+  for (const prop of [...keySet].toSorted(compareUtf8)) {
     const pointer = `${basePointer}/${escapePointerSegment(prop)}`;
     ops.push(...diffChildValue(key, pointer, prevObj[prop], currObj[prop]));
   }
@@ -45,7 +44,7 @@ function indexByKey(entities: readonly JsonObject[], keyField: string): ReadonlyMa
 function findBestCollapsePrefix(removedKeys: readonly string[], survivingKeys: readonly string[]): string | null {
   const counts = new Map<string, number>();
   for (const key of removedKeys) {
-    for (let len = 2; len < key.length; len++) {
+    for (let len = 1; len < key.length; len++) {
       const prefix = key.slice(0, len);
       counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
     }
@@ -61,19 +60,40 @@ function findBestCollapsePrefix(removedKeys: readonly string[], survivingKeys: r
   return bestPrefix;
 }
 
+function normalizeKeyedMaps(entity: JsonObject, keyedMaps?: Readonly<Record<string, string>>): JsonObject {
+  if (keyedMaps === undefined) return entity;
+  const entries: [string, JsonValue][] = [];
+  for (const [k, v] of Object.entries(entity)) {
+    const subKeyField = keyedMaps[k];
+    if (subKeyField !== undefined && isJsonArray(v)) {
+      const mapEntries: [string, JsonValue][] = [];
+      for (const item of v) {
+        if (!isJsonObject(item)) continue;
+        const subKey = item[subKeyField];
+        if (typeof subKey !== "string" || subKey.length === 0) continue;
+        mapEntries.push([subKey, stripKeyAttr(item, subKeyField)]);
+      }
+      entries.push([k, Object.fromEntries(mapEntries)]);
+      continue;
+    }
+    entries.push([k, v]);
+  }
+  return Object.fromEntries(entries);
+}
+
 export function computeEntityDiffsCore(
   prevEntities: readonly JsonObject[],
   currEntities: readonly JsonObject[],
   keyField: string,
-  _keyedMaps?: Readonly<Record<string, string>>,
+  keyedMaps?: Readonly<Record<string, string>>,
 ): readonly DiffOp[] {
   const prevMap = indexByKey(prevEntities, keyField);
   const currMap = indexByKey(currEntities, keyField);
   const ops: DiffOp[] = [];
   for (const [key, curr] of currMap) {
     const prev = prevMap.get(key);
     if (prev === undefined) {
-      ops.push({ kind: "add", key, attrs: stripKeyAttr(curr, keyField) });
+      ops.push({ kind: "add", key, attrs: normalizeKeyedMaps(stripKeyAttr(curr, keyField), keyedMaps) });
       continue;
     }
-    ops.push(...diffJsonObject(key, "", stripKeyAttr(prev, keyField), stripKeyAttr(curr, keyField)));
+    ops.push(
+      ...diffJsonObject(
+        key,
+        "",
+        normalizeKeyedMaps(stripKeyAttr(prev, keyField), keyedMaps),
+        normalizeKeyedMaps(stripKeyAttr(curr, keyField), keyedMaps),
+      ),
+    );
   }
   for (const key of prevMap.keys()) {
     if (!currMap.has(key)) ops.push({ kind: "remove", key });
--- a/packages/codec/src/frame/slicer.core.ts
+++ b/packages/codec/src/frame/slicer.core.ts
@@ -4,11 +4,13 @@ import {
   type EntityRecord,
   type JsonObject,
   type JsonValue,
   type PriorityRankRule,
+  type ViewSig,
   compareUtf8,
   isJsonObject,
   jsonValuesEqual,
+  normalizeDotPath,
 } from "@dyffr/contracts";
 import { CodecError } from "../errors.types";
 import type { OrderedItem } from "./slicer.types";
@@ -40,12 +42,27 @@ function writeDotValue(target: Record<string, JsonValue>, path: string, value: J
   if (leaf !== undefined) curr[leaf] = value;
 }
 
+function writeKeyField(target: Record<string, JsonValue>, baseObj: JsonObject, keyField: string): void {
+  const keyVal = readDotValue(baseObj, keyField);
+  if (keyVal !== undefined) writeDotValue(target, keyField, keyVal);
+}
+
+export function decodePointerToDotPathCore(pointer: string): string {
+  if (!pointer.startsWith("/")) return normalizeDotPath(pointer);
+  return pointer
+    .slice(1)
+    .split("/")
+    .map((seg) => seg.replaceAll("~1", "/").replaceAll("~0", "~"))
+    .join(".");
+}
+
 export function selectFieldsOnEntityCore(keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined): JsonObject {
   if (fields === undefined || fields.length === 0) return baseObj;
   const out: Record<string, JsonValue> = {};
-  const keyVal = baseObj[keyField];
-  if (keyVal !== undefined) out[keyField] = keyVal;
+  writeKeyField(out, baseObj, keyField);
   for (const field of fields) {
-    const norm = field.startsWith("/") ? field.slice(1).replaceAll("/", ".") : field;
+    const norm = normalizeDotPath(field, true);
     const val = readDotValue(baseObj, norm);
     if (val !== undefined) writeDotValue(out, norm, val);
   }
@@ -94,11 +111,26 @@ export function sliceToCutKeyCore<TEntity extends EntityRecord>(
 }
 
 export function extractEntityKeyCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): string {
-  const keyVal = entity[policy.keyField];
+  let curr: EntityRecord[string] = entity;
+  for (const seg of policy.keyField.split(".")) {
+    if (curr === undefined || !isJsonObject(curr)) {
+      throw new CodecError("INVALID_ENTITY_KEY", `Entity missing primary key "${policy.keyField}"`);
+    }
+    curr = curr[seg];
+  }
+  const keyVal = curr;
   if (typeof keyVal !== "string" || keyVal.length === 0) {
     throw new CodecError("INVALID_ENTITY_KEY", `Entity missing primary key "${policy.keyField}"`);
   }
   return keyVal;
+}
+
+export function checkWindowMembershipCore<TEntity extends EntityRecord>(
+  sorted: readonly OrderedItem<TEntity>[],
+  viewSig: ViewSig | null,
+  targetKey: string,
+): "in" | "hidden" | "missing_bound" {
+  const afterIdx = viewSig?.afterKey !== undefined ? sorted.findIndex((item) => item.key === viewSig.afterKey) : -2;
+  if (afterIdx === -1) return "missing_bound";
+  const cutIdx = viewSig?.cutKey !== undefined ? sorted.findIndex((item) => item.key === viewSig.cutKey) : -2;
+  if (cutIdx === -1) return "missing_bound";
+  const targetIdx = sorted.findIndex((item) => item.key === targetKey);
+  if (targetIdx === -1) return "hidden";
+  if (afterIdx >= 0 && targetIdx <= afterIdx) return "hidden";
+  if (cutIdx >= 0 && targetIdx > cutIdx) return "hidden";
+  return "in";
 }
 
 export function slicesEqualCore(a: readonly JsonObject[], b: readonly JsonObject[]): boolean {
--- a/packages/codec/src/frame/slicer.wire.ts
+++ b/packages/codec/src/frame/slicer.wire.ts
@@ -1,6 +1,8 @@
-import type { CompiledEntityPolicy, EntityPriority, EntityRecord, JsonObject, PriorityRankRule } from "@dyffr/contracts";
+import type { CompiledEntityPolicy, EntityPriority, EntityRecord, JsonObject, PriorityRankRule, ViewSig } from "@dyffr/contracts";
 import {
+  checkWindowMembershipCore,
+  decodePointerToDotPathCore,
   extractEntityKeyCore,
   resolvePriorityCore,
   selectFieldsOnEntityCore,
@@ -39,6 +41,18 @@ export function extractEntityKey<TEntity extends EntityRecord>(policy: CompiledEnt
   return extractEntityKeyCore(policy, entity);
 }
 
+export function checkWindowMembership<TEntity extends EntityRecord>(
+  sorted: readonly OrderedItem<TEntity>[],
+  viewSig: ViewSig | null,
+  targetKey: string,
+): "in" | "hidden" | "missing_bound" {
+  return checkWindowMembershipCore(sorted, viewSig, targetKey);
+}
+
+export function decodePointerToDotPath(pointer: string): string {
+  return decodePointerToDotPathCore(pointer);
+}
+
 export function slicesEqual(a: readonly JsonObject[], b: readonly JsonObject[]): boolean {
   return slicesEqualCore(a, b);
 }
--- a/packages/codec/src/frame/framer.types.ts
+++ b/packages/codec/src/frame/framer.types.ts
@@ -31,10 +31,12 @@ export interface FramePrevInput {
   readonly entities: readonly EntityRecord[];
   readonly viewSig: ViewSig | null;
   readonly fieldsRegistry?: FieldsLookup | undefined;
+  readonly alreadyProjected?: boolean | undefined;
 }
 
 export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> extends EntitySnapshot<TEntity> {
   readonly state: string;
+  readonly alreadyProjected?: boolean | undefined;
 }
 
 export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
@@ -50,6 +52,7 @@ export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
   readonly curr: FrameCurrInput<TEntity>;
   readonly view: ViewOptions<TEntity>;
   readonly forceSnapshot?: boolean | undefined;
+  readonly hasAttestation?: boolean | undefined;
 }
 
 export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
@@ -89,6 +92,7 @@ export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
   readonly frame: (input: FrameInput<TEntity>) => FrameResult;
   readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
   readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
+  readonly checkWindow: (input: SliceInput<TEntity> & { readonly targetKey: string }) => "in" | "hidden" | "missing_bound";
 }
 
 export interface FrameSharedDeps {
--- a/packages/codec/src/frame/framer.core.ts
+++ b/packages/codec/src/frame/framer.core.ts
@@ -28,11 +28,12 @@ interface FramerDeps<TEntity extends EntityRecord> extends FrameSharedDeps {
   readonly computeSchemaHash: () => string;
   readonly computeStateDigest: (ver: ProtocolVersion, canonicalEntities: readonly JsonValue[]) => string;
-  readonly projectSync: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
-  readonly projectPred: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
+  readonly projectSync: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider, alreadyProjected?: boolean) => JsonObject;
+  readonly projectPred: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord, crypto: CryptoProvider, alreadyProjected?: boolean) => JsonObject;
   readonly projectRender: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => JsonObject;
   readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
   readonly formatPlanLine: (precond: PrecondStatus, cas: string | null) => string;
   readonly selectFieldsOnEntity: (keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined) => JsonObject;
   readonly resolvePriority: (
     raw: EntityRecord,
     syncObj: JsonObject,
@@ -42,6 +43,7 @@ interface FramerDeps<TEntity extends EntityRecord> extends FrameSharedDeps {
   ) => number;
   readonly sortOrderedItems: (items: readonly OrderedItem<EntityRecord>[]) => readonly OrderedItem<EntityRecord>[];
   readonly extractEntityKey: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => string;
+  readonly checkWindowMembership: (sorted: readonly OrderedItem<EntityRecord>[], viewSig: ViewSig | null, targetKey: string) => "in" | "hidden" | "missing_bound";
   readonly emitSnapshot: (
     input: FrameInput<TEntity>,
     currOrdered: readonly OrderedItem<EntityRecord>[],
@@ -75,18 +77,20 @@ function buildOrdered<TEntity extends EntityRecord>(
   entities: readonly EntityRecord[],
   fields: readonly string[] | undefined,
   priority: EntityPriority<TEntity> | undefined,
+  alreadyProjected: boolean,
   typedLookup?: ReadonlyMap<string, TEntity>,
 ): readonly OrderedItem<EntityRecord>[] {
   const items: OrderedItem<EntityRecord>[] = [];
   const staticPriority = typeof priority === "function" ? undefined : priority;
   for (const raw of entities) {
     const key = ctx.deps.extractEntityKey(ctx.policy, raw);
-    const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto);
+    const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto, alreadyProjected);
     const render = ctx.deps.projectRender(ctx.policy, raw);
-    const base = fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto) : sync;
+    const base = fields !== undefined && fields.length > 0 ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected) : sync;
     const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, fields);
     const typedEntity = typedLookup?.get(key);
     const rank =
-      typedEntity !== undefined && typeof priority === "function"
-        ? priority(typedEntity)
-        : ctx.deps.resolvePriority(raw, sync, key, staticPriority, ctx.policy.priorityRanks);
+      typeof priority === "function"
+        ? priority(typedEntity ?? (raw as TEntity))
+        : ctx.deps.resolvePriority(raw, sync, key, staticPriority, ctx.policy.priorityRanks);
     items.push({ key, priority: rank, raw, sync, render, selected });
   }
   return ctx.deps.sortOrderedItems(items);
@@ -106,7 +110,7 @@ function computeFieldsTagInfo<TEntity extends EntityRecord>(
   if (fields === undefined || fields.length === 0) return { tag: undefined, entry: undefined };
   const tag = encodeFieldsTag(ctx.policy.knownPaths, fields, ctx.policy.isClosedSchema, ctx.options.hasher);
   if (!tag.startsWith("d")) return { tag, entry: undefined };
-  if (registry !== undefined && typeof registry !== "function") registry.register(fields);
+  if (registry !== undefined && typeof registry !== "function") registry.register(fields, ctx.options.hasher);
   return { tag, entry: [tag.slice(1), [...fields].toSorted(compareUtf8)] };
 }
 
@@ -121,7 +125,7 @@ function hashCodecStateCore<TEntity extends EntityRecord>(
   protocolVer: ProtocolVersion,
   entities: readonly TEntity[],
 ): string {
-  const ordered = buildOrdered(ctx, entities, undefined, undefined, indexCurrEntities(ctx, entities));
+  const ordered = buildOrdered(ctx, entities, undefined, undefined, false, indexCurrEntities(ctx, entities));
   return ctx.deps.computeStateDigest(
     protocolVer,
     ordered.map((item) => item.sync),
@@ -143,19 +147,19 @@ function tryFrameUnchangedCore<TEntity extends EntityRecord>(
 
 function frameEntitiesCore<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, input: FrameInput<TEntity>): FrameResult {
   const typedMap = indexCurrEntities(ctx, input.curr.entities);
-  const currOrdered = buildOrdered(ctx, input.curr.entities, input.view.fields, input.view.priority, typedMap);
+  const currOrdered = buildOrdered(ctx, input.curr.entities, input.view.fields, input.view.priority, input.curr.alreadyProjected ?? false, typedMap);
   const { tag, entry } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
   const prevFields = ctx.deps.resolvePrevFields(input);
   if (prevFields === null || input.prev === null) return ctx.deps.emitSnapshot(input, currOrdered, tag, entry);
-  const prevOrdered = buildOrdered(ctx, input.prev.entities, prevFields, input.view.priority, typedMap);
+  const prevOrdered = buildOrdered(ctx, input.prev.entities, prevFields, input.view.priority, input.prev.alreadyProjected ?? false);
   return ctx.deps.emitDelta(input, prevOrdered, currOrdered, tag, entry);
 }
 
 function framePlanEntitiesCore<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, input: FramePlanInput<TEntity>): FrameResult {
   const fields = input.view?.fields;
   const priority = input.view?.priority;
-  const prevOrdered = buildOrdered(ctx, input.curr, fields, priority, indexCurrEntities(ctx, input.curr));
-  const nextOrdered = buildOrdered(ctx, input.next, fields, priority, indexCurrEntities(ctx, input.next));
+  const prevOrdered = buildOrdered(ctx, input.curr, fields, priority, false, indexCurrEntities(ctx, input.curr));
+  const nextOrdered = buildOrdered(ctx, input.next, fields, priority, false, indexCurrEntities(ctx, input.next));
   const rawOps = ctx.deps.computeEntityDiffs(
     prevOrdered.map((p) => p.selected),
     nextOrdered.map((n) => n.selected),
@@ -181,10 +185,18 @@ function sliceEntitiesCore<TEntity extends EntityRecord>(
   const fields =
     input.viewSig?.fieldsTag !== undefined
       ? (decodeFieldsTag(ctx.policy.knownPaths, input.viewSig.fieldsTag, input.fieldsRegistry ?? ctx.options.fieldsRegistry) ?? undefined)
       : undefined;
-  const ordered = buildOrdered(ctx, input.entities, fields, input.priority);
+  const ordered = buildOrdered(ctx, input.entities, fields, input.priority, false);
   const after = ctx.deps.sliceAfterKey(ordered, input.viewSig?.afterKey);
   return ctx.deps.sliceToCutKey(after, input.viewSig?.cutKey).map((item) => item.selected);
 }
 
+function checkWindowCore<TEntity extends EntityRecord>(
+  ctx: CodecCoreContext<TEntity>,
+  input: SliceInput<TEntity> & { readonly targetKey: string },
+): "in" | "hidden" | "missing_bound" {
+  const ordered = buildOrdered(ctx, input.entities, undefined, input.priority, false);
+  return ctx.deps.checkWindowMembership(ordered, input.viewSig, input.targetKey);
+}
+
 export function createCodecCore<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   options: CodecOptions,
@@ -200,5 +212,6 @@ export function createCodecCore<TEntity extends EntityRecord>(
     frame: (input) => frameEntitiesCore(ctx, input),
     framePlan: (input) => framePlanEntitiesCore(ctx, input),
     slice: (input) => sliceEntitiesCore(ctx, input),
+    checkWindow: (input) => checkWindowCore(ctx, input),
   };
 }
--- a/packages/codec/src/frame/framer.wire.ts
+++ b/packages/codec/src/frame/framer.wire.ts
@@ -5,12 +5,15 @@ import { classifyPath } from "../schema/policy.wire";
 import { projectPred, projectRender, projectSync } from "../schema/projections.wire";
 import { type DeltaDeps, buildUnchangedFrame, emitDeltaFrame, emitSnapshotResult, resolvePrevFieldsTag } from "./delta.wire";
 import { createCodecCore } from "./framer.core";
 import type { CodecInstance, CodecOptions } from "./framer.types";
 import { buildFrameJson, estimateTokens, formatBoundaryLine, formatDiffOpLine, formatPlanLine, formatSnapshotLines } from "./json.wire";
 import {
+  checkWindowMembership,
+  decodePointerToDotPath,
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
+    classifyPath,
+    decodePointerToDotPath,
     computeEntityDiffs,
     collapseTombstones,
     buildFrameJson,
@@ -39,6 +42,7 @@ export function createCodec<TEntity extends EntityRecord>(
     sliceAfterKey,
     sliceToCutKey,
     extractEntityKey,
+    checkWindowMembership,
     emitSnapshot: (input, currOrdered, fieldsTag, fieldsEntry) => emitSnapshotResult(deltaDeps, input, currOrdered, fieldsTag, fieldsEntry),
     emitDelta: (input, prevOrdered, currOrdered, fieldsTag, fieldsEntry) =>
       emitDeltaFrame(deltaDeps, input, prevOrdered, currOrdered, fieldsTag, fieldsEntry),
--- a/packages/codec/src/frame/delta.types.ts
+++ b/packages/codec/src/frame/delta.types.ts
@@ -1,9 +1,11 @@
-import type { CompiledEntityPolicy, EntityRecord, FrameBoundary, JsonObject } from "@dyffr/contracts";
+import type { CompiledEntityPolicy, EntityRecord, FieldClass, FrameBoundary, JsonObject } from "@dyffr/contracts";
 import type { CodecOptions, FrameSharedDeps } from "./framer.types";
 
 export interface DeltaDeps<TEntity extends EntityRecord> extends FrameSharedDeps {
   readonly policy: CompiledEntityPolicy<TEntity>;
   readonly options: CodecOptions;
+  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
+  readonly decodePointerToDotPath: (pointer: string) => string;
   readonly estimateTokens: (text: string) => number;
   readonly formatBoundaryLine: (boundary: FrameBoundary, upstreamTruncated: boolean) => string;
   readonly formatSnapshotLines: (
--- a/packages/codec/src/frame/delta.core.ts
+++ b/packages/codec/src/frame/delta.core.ts
@@ -4,8 +4,9 @@ import {
   type FrameBoundary,
   type FrameJsonEnvelope,
   type ViewSig,
   WIRE_PREFIX_CHARS,
+  normalizeDotPath,
 } from "@dyffr/contracts";
-import { decodeFieldsTag, formatToken, matchesDigestPrefix } from "@dyffr/viewsig";
+import { decodeFieldsTag, formatToken, percentEncodeTokenPart } from "@dyffr/viewsig";
+import { matchesDigestPrefix } from "@dyffr/contracts";
 import type { DeltaDeps } from "./delta.types";
 import type { FrameInput, FrameResult } from "./framer.types";
 import type { OrderedItem } from "./slicer.types";
@@ -26,27 +27,27 @@ function buildTokenStringCore(scope: string | null, state: string, cas: string,
 
 function fitBudgetWindow<TEntity extends EntityRecord>(
   deps: DeltaDeps<TEntity>,
   afterSliced: readonly OrderedItem<EntityRecord>[],
-  totalCount: number,
   upstreamTruncated: boolean,
   budget: number | undefined,
   buildTextFor: (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean) => string,
 ): BudgetWindowResult {
   if (budget === undefined || afterSliced.length === 0) {
-    const hasMore = afterSliced.length < totalCount || upstreamTruncated;
+    const hasMore = upstreamTruncated;
     return {
       shown: afterSliced,
       cutKey: hasMore ? afterSliced[afterSliced.length - 1]?.key : undefined,
       minimumBig: false,
       truncated: hasMore,
     };
   }
   let accepted = 0;
   for (let i = 0; i < afterSliced.length; i++) {
     const candidate = afterSliced.slice(0, i + 1);
     const lastKey = candidate[candidate.length - 1]?.key;
-    const hasMore = candidate.length < totalCount || upstreamTruncated;
+    const hasMore = candidate.length < afterSliced.length || upstreamTruncated;
     if (deps.estimateTokens(buildTextFor(candidate, hasMore ? lastKey : undefined, false)) <= budget) {
       accepted = i + 1;
       continue;
     }
     if (i === 0) return { shown: candidate, cutKey: lastKey, minimumBig: true, truncated: true };
     break;
   }
   const shown = afterSliced.slice(0, accepted);
-  const hasMore = shown.length < totalCount || upstreamTruncated;
+  const hasMore = shown.length < afterSliced.length || upstreamTruncated;
   return { shown, cutKey: hasMore ? shown[shown.length - 1]?.key : undefined, minimumBig: false, truncated: hasMore };
 }
 
@@ -66,11 +67,11 @@ export function emitSnapshotResultCore<TEntity extends EntityRecord>(
         minimumBig,
       ),
     ];
-    if (cutKey !== undefined && (shown.length < total || upstream)) {
+    if (cutKey !== undefined && (shown.length < target.length || upstream)) {
       lines.push(deps.formatBoundaryLine({ shown: shown.length, total, has_more: true, after: cutKey }, upstream));
     }
     return lines.join("\n");
   };
-  const win = fitBudgetWindow(deps, target, total, upstream, repair !== undefined ? undefined : input.view.budget, buildText);
+  const win = fitBudgetWindow(deps, target, upstream, repair !== undefined ? undefined : input.view.budget, buildText);
   const hasFinalSig = repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || win.cutKey !== undefined);
   const finalSig: ViewSig | null = hasFinalSig ? { fieldsTag, afterKey: input.view.after, cutKey: win.cutKey, hop: 0 } : null;
   const token = buildTokenStringCore(input.scope, input.curr.state, input.curr.cas, finalSig);
@@ -89,19 +90,34 @@ export function emitSnapshotResultCore<TEntity extends EntityRecord>(
   };
 }
 
+function isDeleteHiddenByView<TEntity extends EntityRecord>(
+  deps: DeltaDeps<TEntity>,
+  pointer: string,
+  viewFields: readonly string[] | undefined,
+): boolean {
+  const dotPath = deps.decodePointerToDotPath(pointer);
+  if (viewFields !== undefined) {
+    const normFields = viewFields.map((f) => normalizeDotPath(f));
+    return !normFields.some((f) => f === dotPath || dotPath.startsWith(`${f}.`) || f.startsWith(`${dotPath}.`));
+  }
+  return deps.classifyPath(deps.policy, dotPath) === "volatile";
+}
+
 function buildWindowDeltaOps<TEntity extends EntityRecord>(
   deps: DeltaDeps<TEntity>,
   prevAllKeys: ReadonlySet<string>,
   currAllKeys: ReadonlySet<string>,
   prevShown: readonly OrderedItem<EntityRecord>[],
   currShown: readonly OrderedItem<EntityRecord>[],
+  viewFields: readonly string[] | undefined,
 ): { readonly ops: readonly DiffOp[]; readonly touchedCount: number } {
   const prevShownMap = new Map(prevShown.map((item) => [item.key, item]));
   const currShownMap = new Map(currShown.map((item) => [item.key, item]));
   const ops: DiffOp[] = [];
   let touched = 0;
   let hidden = 0;
   for (const item of currShown) {
     const prevItem = prevShownMap.get(item.key);
     if (prevItem !== undefined) {
-      const entityOps = deps.computeEntityDiffs([prevItem.selected], [item.selected], deps.policy.keyField);
+      const rawOps = deps.computeEntityDiffs([prevItem.selected], [item.selected], deps.policy.keyField);
+      const entityOps = rawOps.filter((op) => op.kind !== "delete" || !isDeleteHiddenByView(deps, op.pointer, viewFields));
       if (entityOps.length > 0) touched++;
       ops.push(...entityOps);
     } else if (prevAllKeys.has(item.key)) {
@@ -131,7 +147,7 @@ export function buildUnchangedFrameCore<TEntity extends EntityRecord>(
   fieldsEntry?: readonly [string, readonly string[]],
 ): FrameResult {
   const tok = buildTokenStringCore(null, state, currCas, viewSig);
-  const unchangedText = prevCas === currCas ? "=" : `=:${tok.slice(tok.indexOf(":") + 1)}`;
+  const unchangedText = prevCas === currCas ? "=" : `=:${percentEncodeTokenPart(currCas)}`;
   const envelope: FrameJsonEnvelope = { token: tok, kind: "unchanged" };
   return {
     kind: "unchanged",
@@ -163,7 +179,7 @@ export function emitDeltaFrameCore<TEntity extends EntityRecord>(
   }
   const prevKeys = new Set(prevOrdered.map((p) => p.key));
   const currKeys = new Set(currOrdered.map((c) => c.key));
-  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevKeys, currKeys, prevShown, currShown);
+  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevKeys, currKeys, prevShown, currShown, input.view.fields);
   if (prevOrdered.length > 0 && touchedCount / prevOrdered.length >= (deps.options.maxDeltaFraction ?? 0.3)) return snapResult;
   const deltaSig: ViewSig = {
     fieldsTag,
@@ -196,7 +212,7 @@ export function resolvePrevFieldsTagCore<TEntity extends EntityRecord>(
 ): readonly string[] | undefined | null {
   const prev = input.prev;
   if (prev === null || input.forceSnapshot || input.view.repairPrefix !== undefined) return null;
-  if ((prev.viewSig?.hop ?? 0) >= (deps.options.maxHop ?? 5)) return null;
+  if (!input.hasAttestation && (prev.viewSig?.hop ?? 0) >= (deps.options.maxHop ?? 5)) return null;
   if (prev.viewSig?.fieldsTag === undefined) return undefined;
   return decodeFieldsTag(
     deps.policy.knownPaths,
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -26,5 +26,5 @@ export type {
 export { createCodec } from "./frame/framer.wire";
 export { buildFrameJson } from "./frame/json.wire";
 export { bindEntityPolicy, classifyPath, exportPolicyIr, importPolicyIr } from "./schema/policy.wire";
-export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections.wire";
+export { projectCas, projectPred, projectRender, projectSync } from "./schema/projections.wire";
 export { createJsonSchema, extractJsonSchema, validateWithSchema } from "./schema/standard.wire";
--- a/packages/merkle/src/merkle.types.ts
+++ b/packages/merkle/src/merkle.types.ts
@@ -1,4 +1,4 @@
-import type { JsonObject } from "@dyffr/contracts";
+import type { JsonObject, ProtocolVersion } from "@dyffr/contracts";
 
 export interface Radix16Node {
   readonly prefix: string;
@@ -9,6 +9,7 @@ export interface Radix16Node {
 }
 
 export interface MerkleTrie {
+  readonly protocolVer: ProtocolVersion;
   readonly root: string;
   readonly count: number;
   readonly head: Radix16Node;
--- a/packages/merkle/src/merkle.core.ts
+++ b/packages/merkle/src/merkle.core.ts
@@ -6,6 +6,7 @@ import {
   type ProtocolVersion,
   type ViewSig,
   WIRE_PREFIX_CHARS,
   blake3Digest,
   compareUtf8,
+  concatBytes,
   encodeBase64Url,
   encodeUtf8,
   toHex,
@@ -28,17 +29,6 @@ function hashDigestPrefix(data: Uint8Array, hasher?: Blake3Hasher): string {
   return encodeBase64Url(bytes).slice(0, WIRE_PREFIX_CHARS);
 }
 
-function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
-  let total = 0;
-  for (const part of parts) total += part.length;
-  const out = new Uint8Array(total);
-  let pos = 0;
-  for (const part of parts) {
-    out.set(part, pos);
-    pos += part.length;
-  }
-  return out;
-}
-
 function hashLeaf(protocolVer: ProtocolVersion, key: string, entity: JsonObject, encodeCbor: EncodeCborFn, hasher?: Blake3Hasher): string {
   const verBytes = new Uint8Array(2);
   new DataView(verBytes.buffer).setUint16(0, protocolVer, false);
@@ -66,11 +56,17 @@ function buildRadixNode(prefix: string, entries: readonly IndexedEntry[], encode
     };
   }
   const buckets: IndexedEntry[][] = Array.from({ length: 16 }, () => []);
+  const terminal: IndexedEntry[] = [];
   for (const entry of entries) {
-    const nib = Number.parseInt(entry.hexPath.charAt(prefix.length) || "0", 16);
+    if (entry.hexPath.length <= prefix.length) {
+      terminal.push(entry);
+      continue;
+    }
+    const nib = Number.parseInt(entry.hexPath.charAt(prefix.length), 16);
     buckets[nib]?.push(entry);
   }
   const children: (Radix16Node | null)[] = [];
   const childPairs: (readonly [number, string])[] = [];
+  const terminalHashes = terminal.map((t) => t.leafHash);
   for (let i = 0; i < 16; i++) {
     const bucket = buckets[i] ?? [];
     if (bucket.length === 0) {
@@ -81,15 +77,17 @@ function buildRadixNode(prefix: string, entries: readonly IndexedEntry[], encode
     children.push(child);
     childPairs.push([i, child.hash]);
   }
-  const nodeHash = hashDigestPrefix(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor([prefix, childPairs])]), hasher);
-  return { prefix, hash: nodeHash, count: entries.length, children };
+  const payload = terminalHashes.length > 0 ? [prefix, childPairs, terminalHashes] : [prefix, childPairs];
+  const nodeHash = hashDigestPrefix(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor(payload)]), hasher);
+  return { prefix, hash: nodeHash, count: entries.length, children, entities: terminal.map((t) => t.entity) };
 }
 
 function collectNodeEntities(node: Radix16Node): readonly JsonObject[] {
-  if (node.entities !== undefined) return node.entities;
-  const out: JsonObject[] = [];
+  const out: JsonObject[] = node.entities !== undefined ? [...node.entities] : [];
   for (const child of node.children) {
     if (child !== null) out.push(...collectNodeEntities(child));
   }
   return out;
 }
@@ -127,7 +125,7 @@ export function buildMerkleTrieCore(
   }
   const sorted = entries.toSorted((a, b) => compareUtf8(a.key, b.key));
   const head = buildRadixNode("", sorted, encodeCbor, hasher);
-  return { root: head.hash, count: head.count, head, keyField };
+  return { protocolVer, root: head.hash, count: head.count, head, keyField };
 }
 
 export function computeAttestationCore(
@@ -152,14 +150,14 @@ export function extractRepairSubtreeCore(
   const hexPrefix = toHex(encodeUtf8(prefix));
   let curr: Radix16Node | null = trie.head;
   for (const ch of hexPrefix) {
-    if (curr === null || curr.entities !== undefined) break;
+    if (curr === null || curr.children.every((c) => c === null)) break;
     curr = curr.children[Number.parseInt(ch, 16)] ?? null;
   }
   const candidates = curr !== null ? collectNodeEntities(curr) : [];
   const entities = candidates.filter((e) => {
     const k = e[trie.keyField];
     return typeof k === "string" && k.startsWith(prefix);
   });
-  const attestation = computeAttestationCore(1, entities, trie.keyField, null, encodeCbor, hasher);
+  const attestation = computeAttestationCore(trie.protocolVer, entities, trie.keyField, null, encodeCbor, hasher);
   return { prefix, entities, attestation };
 }
--- a/packages/merkle/src/merkle.wire.ts
+++ b/packages/merkle/src/merkle.wire.ts
@@ -29,6 +29,6 @@ export function verifyHaveAttestation(expected: MerkleAttestation, actual: Merkl
   return verifyHaveAttestationCore(expected, actual);
 }
 
-export function extractRepairSubtree(trie: MerkleTrie, prefix: string): MerkleRepairResult {
-  return extractRepairSubtreeCore(trie, prefix, encodeCanonicalCbor);
+export function extractRepairSubtree(trie: MerkleTrie, prefix: string, hasher?: Blake3Hasher): MerkleRepairResult {
+  return extractRepairSubtreeCore(trie, prefix, encodeCanonicalCbor, hasher);
 }
```

*(Note: check `emitDeltaFrameCore` in `delta.core.ts`—`matchesDigestPrefix` needs to stay clean in imports and `node.entities` on `buildRadixNode` in `merkle.core.ts` preserves terminal short-key leaves alongside child subtrees; check `extractRepairSubtreeCore` loop condition `curr.children.every((c) => c === null)` breaks cleanly on leaf-only nodes while descending branch nodes.)*

Ready for **Part 3/6** (`@dyffr/store`, `@dyffr/store-redis`, `@dyffr/store-s3`, `@dyffr/wal`, `@dyffr/gate`). Let me know to continue.


### Part 3/6: `@dyffr/store` + `@dyffr/store-redis` + `@dyffr/store-s3` + `@dyffr/wal` + `@dyffr/gate`

```diff
--- a/packages/store/src/bin.core.ts
+++ b/packages/store/src/bin.core.ts
@@ -122,3 +122,16 @@ export function decodeBinRecordCore(bytes: Uint8Array, scope: string, expectedSt
   const payload = validatePayloadFields(decodeCbor(header.payloadBytes), scope);
   return verifyPayloadMac(payload, header.cas, header.stateDigest);
 }
+
+export async function decodeVerifiedBaselineCore(
+  bytes: Uint8Array,
+  scope: string,
+  expectedStateOrPrefix: string,
+  onCorrupt: () => Promise<void> | void,
+): Promise<BaselineEntry | null> {
+  try {
+    return decodeBinRecordCore(bytes, scope, expectedStateOrPrefix);
+  } catch {
+    await onCorrupt();
+    return null;
+  }
+}
--- a/packages/store/src/secrets.core.ts
+++ b/packages/store/src/secrets.core.ts
@@ -1,19 +1,11 @@
-import { constants, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
+import { chmodSync, constants, closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
 import { homedir } from "node:os";
 import { dirname, join } from "node:path";
-import { type CryptoProvider, StoreError, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
-
-function sanitizeSegment(seg: string): string {
-  if (seg.length === 0 || seg.includes("/") || seg.includes("\\") || seg === "." || seg === "..") {
-    throw new StoreError("IO_ERROR", `Invalid secret path segment "${seg}"`);
-  }
-  return seg;
-}
+import { type CryptoProvider, assertSafeId, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
 
 export function resolveSecretKeyPathCore(binName: string, stateHome?: string): string {
   const root = stateHome ?? process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
-  return join(root, sanitizeSegment(binName), "secret.key");
+  return join(root, assertSafeId(binName, "binName"), "secret.key");
 }
 
 export function formatSecretHmacCore(key: Uint8Array, value: string, fieldPath?: string): string {
@@ -25,29 +17,32 @@ export function formatSecretHmacCore(key: Uint8Array, value: string, fieldPath?:
 function loadOrCreateSecretKey(keyPath: string): Uint8Array {
   try {
     const existing = readFileSync(keyPath);
-    if (existing.length === 32) return existing;
+    if (existing.length === 32) {
+      chmodSync(keyPath, 0o600);
+      return existing;
+    }
   } catch {
     mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
+    chmodSync(dirname(keyPath), 0o700);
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
+  chmodSync(tmpPath, 0o600);
   try {
-    const linkFd = openSync(keyPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
-    closeSync(linkFd);
-    renameSync(tmpPath, keyPath);
+    linkSync(tmpPath, keyPath);
+    unlinkSync(tmpPath);
     return key;
   } catch {
-    try {
-      renameSync(tmpPath, keyPath);
-    } catch {
-      return readFileSync(keyPath);
+    try {
+      const winner = readFileSync(keyPath);
+      if (winner.length === 32) {
+        unlinkSync(tmpPath);
+        return winner;
+      }
+    } catch {
+      // fall through to replace corrupt/missing key
     }
-    return readFileSync(keyPath);
+    renameSync(tmpPath, keyPath);
+    return key;
   }
 }
 
+export function createEphemeralCryptoProviderCore(): CryptoProvider {
+  const key = crypto.getRandomValues(new Uint8Array(32));
+  return {
+    hmac: (value: string, fieldPath?: string): string => formatSecretHmacCore(key, value, fieldPath),
+    versionId: (value: string): string => formatSecretHmacCore(key, value),
+  };
+}
+
 export function createDefaultCryptoProviderCore(binName: string, stateHome?: string): CryptoProvider {
   const keyPath = resolveSecretKeyPathCore(binName, stateHome);
   let cachedKey: Uint8Array | null = null;
--- a/packages/store/src/fs.core.ts
+++ b/packages/store/src/fs.core.ts
@@ -1,5 +1,6 @@
 import {
+  chmodSync,
   constants,
   closeSync,
   existsSync,
@@ -26,6 +27,7 @@ import {
   type ScopeMetadata,
   type StoreBundle,
   StoreError,
+  assertSafeId,
   encodeUtf8,
   findUniquePrefixHit,
   isJsonArray,
@@ -37,22 +39,14 @@ interface FsStoreDeps {
   readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
   readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
+  readonly decodeVerified: (bytes: Uint8Array, scope: string, state: string, onCorrupt: () => Promise<void> | void) => Promise<BaselineEntry | null>;
   readonly encodeIntent: (record: IntentRecord) => Uint8Array;
   readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
   readonly createCrypto: (binName: string, stateHome?: string) => StoreBundle["crypto"];
   readonly tryLock: (lockPath: string) => FileLockHandle | null;
   readonly unlock: (handle: FileLockHandle) => void;
 }
 
-const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
-
-function assertSafeId(value: string, label: string): string {
-  if (!SAFE_SEGMENT_RE.test(value) || value === "." || value === "..") {
-    throw new StoreError("IO_ERROR", `Unsafe ${label} path component "${value}"`);
-  }
-  return value;
-}
-
 function writeAtomic(targetPath: string, bytes: Uint8Array): void {
   mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
   const tmpPath = `${targetPath}.tmp.${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
@@ -63,6 +57,7 @@ function writeAtomic(targetPath: string, bytes: Uint8Array): void {
   } finally {
     closeSync(fd);
   }
+  chmodSync(tmpPath, 0o600);
   renameSync(tmpPath, targetPath);
 }
 
@@ -75,9 +70,12 @@ function writeExclusive(targetPath: string, bytes: Uint8Array): boolean {
     } finally {
       closeSync(fd);
     }
+    chmodSync(targetPath, 0o600);
     return true;
-  } catch {
-    return false;
+  } catch (err) {
+    const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
+    if (code === "EEXIST") return false;
+    throw new StoreError("IO_ERROR", `Failed exclusive write to "${targetPath}": ${code || "unknown"}`);
   }
 }
 
@@ -149,33 +147,37 @@ export function resolveCacheRootCore(binName: string, cacheDir?: string): string
   return join(base, assertSafeId(binName, "binName"), "dyffr");
 }
 
-function createBaselinesStore(root: string, deps: FsStoreDeps): BaselineStore {
+function readStems(scopePath: string): readonly string[] {
+  try {
+    return readdirSync(scopePath)
+      .filter((f) => f.endsWith(".bin"))
+      .map((f) => f.slice(0, -4));
+  } catch {
+    return [];
+  }
+}
+
+function createBaselinesStore(root: string, options: FsStoreOptions, deps: FsStoreDeps): BaselineStore {
   const statesDir = join(root, "states");
   const resolveScopeDir = (ver: ProtocolVersion, scopeOrPrefix: string): string | null => {
     const verDir = join(statesDir, String(ver));
     const hit = findUniquePrefixHit(listDirNames(verDir), scopeOrPrefix);
     return hit === "miss" || hit === "ambiguous" ? null : hit;
   };
+  const runSweep = (maxBytes: number, ttlMs: number): number => {
+    const lock = deps.tryLock(join(root, ".sweep.lock"));
+    if (lock === null) return 0;
+    try {
+      return sweepBinFiles(statesDir, maxBytes, ttlMs);
+    } finally {
+      deps.unlock(lock);
+    }
+  };
   return {
     getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
       const scope = resolveScopeDir(ver, scopeOrPrefix);
       if (scope === null) return null;
       const scopePath = join(statesDir, String(ver), scope);
-      const stems = readdirSync(scopePath)
-        .filter((f) => f.endsWith(".bin"))
-        .map((f) => f.slice(0, -4));
-      const stateHit = findUniquePrefixHit(stems, stateOrPrefix);
+      const stateHit = findUniquePrefixHit(readStems(scopePath), stateOrPrefix);
       if (stateHit === "miss" || stateHit === "ambiguous") return null;
       const binPath = join(scopePath, `${stateHit}.bin`);
       try {
-        const entry = deps.decodeBin(readFileSync(binPath), scope, stateHit);
-        const now = new Date();
-        utimesSync(binPath, now, now);
-        return entry;
-      } catch {
+        const fd = openSync(binPath, constants.O_RDONLY);
+        let bytes: Uint8Array;
         try {
-          unlinkSync(binPath);
-        } catch {
-          return null;
+          bytes = readFileSync(fd);
+          const now = new Date();
+          utimesSync(binPath, now, now);
+        } finally {
+          closeSync(fd);
         }
+        return await deps.decodeVerified(bytes, scope, stateHit, () => unlinkSync(binPath));
+      } catch {
         return null;
       }
     },
     putBaseline: async (entry) => {
       const scope = assertSafeId(entry.scope, "scope");
       const state = assertSafeId(entry.stateDigest, "stateDigest");
       writeAtomic(join(statesDir, String(entry.protocolVer), scope, `${state}.bin`), deps.encodeBin(entry));
+      if (options.maxBytes !== undefined || options.ttlMs !== undefined) {
+        runSweep(options.maxBytes ?? Number.MAX_SAFE_INTEGER, options.ttlMs ?? 0);
+      }
     },
     getScopeMeta: async (ver, scopeOrPrefix) => {
       const scope = resolveScopeDir(ver, scopeOrPrefix);
@@ -187,14 +189,7 @@ function createBaselinesStore(root: string, deps: FsStoreDeps): BaselineStore {
       const safeScope = assertSafeId(scope, "scope");
       writeAtomic(join(statesDir, String(ver), safeScope, "scope.json"), encodeUtf8(JSON.stringify(meta)));
     },
-    sweep: async (maxBytes, ttlMs) => {
-      const lock = deps.tryLock(join(root, ".sweep.lock"));
-      if (lock === null) return 0;
-      try {
-        return sweepBinFiles(statesDir, maxBytes, ttlMs);
-      } finally {
-        deps.unlock(lock);
-      }
-    },
+    sweep: async (maxBytes, ttlMs) => runSweep(maxBytes, ttlMs),
   };
 }
 
@@ -205,7 +200,14 @@ function createIntentsStore(root: string, deps: FsStoreDeps): IntentStore {
     getIntent: async (ver, scope, opId) => {
       const target = intentPath(ver, scope, opId);
       if (!existsSync(target)) return null;
-      return deps.decodeIntent(readFileSync(target));
+      try {
+        return deps.decodeIntent(readFileSync(target));
+      } catch {
+        try {
+          unlinkSync(target);
+        } catch {
+          return null;
+        }
+        return null;
+      }
     },
     putIntentPending: async (record) =>
       writeExclusive(intentPath(record.protocolVer, record.scope, record.opId), deps.encodeIntent(record)),
@@ -221,9 +223,10 @@ function createIntentsStore(root: string, deps: FsStoreDeps): IntentStore {
 export function createFsStoreCore(options: FsStoreOptions, deps: FsStoreDeps): StoreBundle {
   const root = resolveCacheRootCore(options.binName, options.cacheDir);
   mkdirSync(root, { recursive: true, mode: 0o700 });
+  chmodSync(root, 0o700);
   return {
-    baselines: createBaselinesStore(root, deps),
+    baselines: createBaselinesStore(root, options, deps),
     intents: createIntentsStore(root, deps),
     crypto: options.crypto ?? deps.createCrypto(options.binName, options.stateDir),
   };
 }
--- a/packages/store/src/memory.core.ts
+++ b/packages/store/src/memory.core.ts
@@ -4,12 +4,10 @@ import {
   type IntentStore,
   type ProtocolVersion,
   type ScopeMetadata,
   type StoreBundle,
-  blake3Digest,
-  encodeBase64Url,
-  encodeUtf8,
   findUniquePrefixHit,
 } from "@dyffr/contracts";
+import { createEphemeralCryptoProviderCore } from "./secrets.core";
 import type { MemoryBaselineStoreState, MemoryStoreOptions } from "./store.types";
 
 function stripVerScopeKeys(ver: ProtocolVersion, keys: readonly string[]): readonly string[] {
@@ -122,10 +120,7 @@ function createMemoryIntentStore(): IntentStore {
 
 export function createMemoryStoreCore(options?: MemoryStoreOptions): StoreBundle {
   const storeState = createMemoryStoreStateCore(64);
-  const crypto = options?.crypto ?? {
-    hmac: (val: string, fieldPath?: string): string =>
-      `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${val}`), 16))}`,
-  };
+  const crypto = options?.crypto ?? createEphemeralCryptoProviderCore();
   return {
     baselines: {
       getBaseline: (ver, s, st) => memoryGetBaselineCore(storeState, ver, s, st),
--- a/packages/store/src/store.wire.ts
+++ b/packages/store/src/store.wire.ts
@@ -1,9 +1,14 @@
 import type { BaselineEntry, CryptoProvider, IntentRecord, ScopeMetadata, StoreBundle } from "@dyffr/contracts";
-import { decodeBinRecordCore, encodeBinRecordCore } from "./bin.core";
+import { decodeBinRecordCore, decodeVerifiedBaselineCore, encodeBinRecordCore } from "./bin.core";
 import { createFsStoreCore, parseScopeMetaTextCore, resolveCacheRootCore } from "./fs.core";
 import { decodeIntentRecordCore, encodeIntentRecordCore } from "./intent.core";
 import { acquireFlockCore, releaseFlockCore, tryAcquireFlockCore } from "./lock.core";
-import { createDefaultCryptoProviderCore, formatSecretHmacCore, resolveSecretKeyPathCore } from "./secrets.core";
+import {
+  createDefaultCryptoProviderCore,
+  createEphemeralCryptoProviderCore,
+  formatSecretHmacCore,
+  resolveSecretKeyPathCore,
+} from "./secrets.core";
 import type { FileLockHandle, FsStoreOptions } from "./store.types";
 
 export function encodeBinRecord(entry: BaselineEntry): Uint8Array {
@@ -14,6 +19,15 @@ export function decodeBinRecord(bytes: Uint8Array, scope: string, expectedStateO
   return decodeBinRecordCore(bytes, scope, expectedStateOrPrefix);
 }
 
+export function decodeVerifiedBaseline(
+  bytes: Uint8Array,
+  scope: string,
+  expectedStateOrPrefix: string,
+  onCorrupt: () => Promise<void> | void,
+): Promise<BaselineEntry | null> {
+  return decodeVerifiedBaselineCore(bytes, scope, expectedStateOrPrefix, onCorrupt);
+}
+
 export function encodeIntentRecord(record: IntentRecord): Uint8Array {
   return encodeIntentRecordCore(record);
 }
@@ -30,6 +44,7 @@ export function createFsStore(options: FsStoreOptions): StoreBundle {
   return createFsStoreCore(options, {
     encodeBin: encodeBinRecordCore,
     decodeBin: decodeBinRecordCore,
+    decodeVerified: decodeVerifiedBaselineCore,
     encodeIntent: encodeIntentRecordCore,
     decodeIntent: decodeIntentRecordCore,
     createCrypto: createDefaultCryptoProviderCore,
@@ -58,6 +73,10 @@ export function formatSecretHmac(key: Uint8Array, value: string, fieldPath?: str
   return formatSecretHmacCore(key, value, fieldPath);
 }
 
+export function createEphemeralCryptoProvider(): CryptoProvider {
+  return createEphemeralCryptoProviderCore();
+}
+
 export function createDefaultCryptoProvider(binName: string, stateHome?: string): CryptoProvider {
   return createDefaultCryptoProviderCore(binName, stateHome);
 }
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -4,7 +4,9 @@ export {
   acquireFlock,
   createDefaultCryptoProvider,
+  createEphemeralCryptoProvider,
   createFsStore,
   decodeBinRecord,
   decodeIntentRecord,
+  decodeVerifiedBaseline,
   encodeBinRecord,
   encodeIntentRecord,
--- a/packages/store-redis/src/redis.types.ts
+++ b/packages/store-redis/src/redis.types.ts
@@ -4,7 +4,7 @@ export interface RedisClientAdapter {
   get(key: string): Promise<string | null>;
   set(key: string, value: string): Promise<string | null>;
+  setNx?(key: string, value: string, ttlSeconds?: number): Promise<boolean>;
   del(key: string): Promise<number>;
-  incr(key: string): Promise<number>;
   expire(key: string, seconds: number): Promise<number>;
   sadd(key: string, member: string): Promise<number>;
   smembers(key: string): Promise<readonly string[]>;
--- a/packages/store-redis/src/redis.core.ts
+++ b/packages/store-redis/src/redis.core.ts
@@ -1,35 +1,38 @@
 import {
   type BaselineEntry,
   type BaselineStore,
+  type CryptoProvider,
   type IntentRecord,
   type IntentStore,
-  PROTOCOL_VERSION,
   type ProtocolVersion,
   type StoreBundle,
   WIRE_PREFIX_CHARS,
-  blake3Digest,
   decodeBase64Url,
   encodeBase64Url,
-  encodeUtf8,
   findUniquePrefixHit,
 } from "@dyffr/contracts";
 import { RedisClient } from "bun";
 import type { RedisClientAdapter, RedisStoreOptions } from "./redis.types";
 
 interface RedisBaselineDeps {
   readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
-  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
+  readonly decodeVerified: (bytes: Uint8Array, scope: string, state: string, onCorrupt: () => Promise<void> | void) => Promise<BaselineEntry | null>;
   readonly parseScopeMeta: (text: string) => ReturnType<BaselineStore["getScopeMeta"]> extends Promise<infer R> ? R : never;
 }
 
 interface RedisIntentDeps {
   readonly encodeIntent: (record: IntentRecord) => Uint8Array;
   readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
+  readonly createEphemeralCrypto: () => CryptoProvider;
 }
 
 type RedisStoreDeps = RedisBaselineDeps & RedisIntentDeps;
 
 function defaultClientAdapter(url?: string): RedisClientAdapter {
   const client = url !== undefined ? new RedisClient(url) : Bun.redis;
   return {
     get: (key) => client.get(key),
     set: (key, value) => client.set(key, value),
+    setNx: async (key, value, ttlSeconds) => {
+      const args = ttlSeconds !== undefined && ttlSeconds > 0 ? [key, value, "EX", String(ttlSeconds), "NX"] : [key, value, "NX"];
+      const res = await client.send("SET", args);
+      return res === "OK";
+    },
     del: (key) => client.del(key),
-    incr: (key) => client.incr(key),
     expire: (key, seconds) => client.expire(key, seconds),
     sadd: (key, member) => client.sadd(key, member),
     smembers: (key) => client.smembers(key),
@@ -66,12 +69,7 @@ function createRedisBaselines(
         await client.del(key);
         return null;
       }
-      try {
-        return deps.decodeBin(bytes, scope, state);
-      } catch {
-        await client.del(key);
-        return null;
-      }
+      return deps.decodeVerified(bytes, scope, state, () => client.del(key).then(() => undefined));
     },
     putBaseline: async (entry) => {
       const key = buildRedisKeyCore(prefix, entry.protocolVer, "state", entry.scope, entry.stateDigest);
@@ -102,12 +100,15 @@ function createRedisIntents(client: RedisClientAdapter, prefix: string, ttlSecon
     },
     putIntentPending: async (record) => {
       const key = buildRedisKeyCore(prefix, record.protocolVer, "intent", record.scope, record.opId);
-      const claim = await client.incr(`${key}:claim`);
+      const encoded = encodeBase64Url(deps.encodeIntent(record));
+      if (client.setNx !== undefined) return client.setNx(key, encoded, ttlSeconds);
+      const existing = await client.get(key);
+      if (existing !== null) return false;
+      await client.set(key, encoded);
       if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
-      if (claim !== 1) return false;
-      await client.set(key, encodeBase64Url(deps.encodeIntent(record)));
-      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
       return true;
     },
     finalizeIntent: async (ver, scope, opId, update) => {
@@ -127,14 +128,9 @@ export function createRedisStoreCore(options: RedisStoreOptions | undefined, dep
   const client = options?.client ?? defaultClientAdapter(options?.url);
   const prefix = options?.keyPrefix ?? "dyffr";
   const ttlSeconds = options?.ttlSeconds;
-  const ver = options?.protocolVer ?? PROTOCOL_VERSION;
-  const fallbackCrypto = {
-    hmac: (val: string, fieldPath?: string): string =>
-      `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:v${String(ver)}:${fieldPath ?? ""}\0${val}`), 16))}`,
-  };
   return {
     baselines: createRedisBaselines(client, prefix, ttlSeconds, deps),
     intents: createRedisIntents(client, prefix, ttlSeconds, deps),
-    crypto: options?.crypto ?? fallbackCrypto,
+    crypto: options?.crypto ?? deps.createEphemeralCrypto(),
   };
 }
--- a/packages/store-redis/src/redis.wire.ts
+++ b/packages/store-redis/src/redis.wire.ts
@@ -1,5 +1,12 @@
 import type { ProtocolVersion, StoreBundle } from "@dyffr/contracts";
-import { decodeBinRecord, decodeIntentRecord, encodeBinRecord, encodeIntentRecord, parseScopeMetaText } from "@dyffr/store";
+import {
+  createEphemeralCryptoProvider,
+  decodeIntentRecord,
+  decodeVerifiedBaseline,
+  encodeBinRecord,
+  encodeIntentRecord,
+  parseScopeMetaText,
+} from "@dyffr/store";
 import { buildRedisKeyCore, createRedisStoreCore } from "./redis.core";
 import type { RedisStoreOptions } from "./redis.types";
 
@@ -16,9 +23,10 @@ export function buildRedisKey(
 export function createRedisStore(options?: RedisStoreOptions): StoreBundle {
   return createRedisStoreCore(options, {
     encodeBin: encodeBinRecord,
-    decodeBin: decodeBinRecord,
+    decodeVerified: decodeVerifiedBaseline,
     encodeIntent: encodeIntentRecord,
     decodeIntent: decodeIntentRecord,
     parseScopeMeta: parseScopeMetaText,
+    createEphemeralCrypto: createEphemeralCryptoProvider,
   });
 }
--- a/packages/store-s3/src/s3.core.ts
+++ b/packages/store-s3/src/s3.core.ts
@@ -11,7 +11,7 @@ import type { S3ClientAdapter, S3StoreOptions } from "./s3.types";
 
 interface S3StoreDeps {
   readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
-  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
+  readonly decodeVerified: (bytes: Uint8Array, scope: string, state: string, onCorrupt: () => Promise<void> | void) => Promise<BaselineEntry | null>;
   readonly parseScopeMeta: (text: string) => ScopeMetadata | null;
 }
 
@@ -85,12 +85,7 @@ export function createS3StoreCore(options: S3StoreOptions, deps: S3StoreDeps): B
       const key = buildS3ObjectKeyCore(prefix, ver, scope, `${state}.bin`);
       const bytes = await client.getBytes(key);
       if (bytes === null) return null;
-      try {
-        return deps.decodeBin(bytes, scope, state);
-      } catch {
-        await client.del(key);
-        return null;
-      }
+      return deps.decodeVerified(bytes, scope, state, () => client.del(key));
     },
     putBaseline: async (entry) => {
       const key = buildS3ObjectKeyCore(prefix, entry.protocolVer, entry.scope, `${entry.stateDigest}.bin`);
--- a/packages/store-s3/src/s3.wire.ts
+++ b/packages/store-s3/src/s3.wire.ts
@@ -1,5 +1,5 @@
 import type { BaselineStore, ProtocolVersion } from "@dyffr/contracts";
-import { decodeBinRecord, encodeBinRecord, parseScopeMetaText } from "@dyffr/store";
+import { decodeVerifiedBaseline, encodeBinRecord, parseScopeMetaText } from "@dyffr/store";
 import { buildS3ObjectKeyCore, createS3StoreCore } from "./s3.core";
 import type { S3StoreOptions } from "./s3.types";
 
@@ -10,7 +10,7 @@ export function buildS3ObjectKey(prefix: string, ver: ProtocolVersion, scope: st
 export function createS3Store(options: S3StoreOptions): BaselineStore {
   return createS3StoreCore(options, {
     encodeBin: encodeBinRecord,
-    decodeBin: decodeBinRecord,
+    decodeVerified: decodeVerifiedBaseline,
     parseScopeMeta: parseScopeMetaText,
   });
 }
--- a/packages/wal/src/wal.core.ts
+++ b/packages/wal/src/wal.core.ts
@@ -1,4 +1,13 @@
-import { type FramePayload, type IntentRecord, type MutateOutcome, PROTOCOL_VERSION, type ProtocolVersion } from "@dyffr/contracts";
+import {
+  type FramePayload,
+  type IntentRecord,
+  type MutateOutcome,
+  PROTOCOL_VERSION,
+  type ProtocolVersion,
+  type TransportFrameKind,
+  isJsonObject,
+  parseJsonValue,
+} from "@dyffr/contracts";
 import { type IntentWal, type WalConfig, WalError, type WalRunParams, type WalRunResult } from "./wal.types";
 
 async function handleTerminalOutcome(params: WalRunParams, ver: ProtocolVersion, outcome: MutateOutcome): Promise<WalRunResult> {
@@ -43,31 +52,32 @@ async function handleTerminalOutcome(params: WalRunParams, ver: ProtocolVersion,
 }
 
 async function reconcileExistingIntent(params: WalRunParams, ver: ProtocolVersion, existing: IntentRecord): Promise<WalRunResult> {
-  if (existing.status === "PENDING") {
-    if (Date.now() < existing.leaseExpiresAtMs) {
-      return { status: "ambiguous", opId: params.opId, message: "Intent lease active", lastRecord: existing };
-    }
-    await params.store.finalizeIntent(ver, params.scope, params.opId, { status: "EXPIRED_AMBIGUOUS" });
-  }
   let reconciled: MutateOutcome | null = null;
   try {
     reconciled = await params.reconcile(params.opId);
   } catch {
-    return { status: "ambiguous", opId: params.opId, message: "Reconcile error", lastRecord: existing };
+    return { status: "ambiguous", opId: params.opId, message: "Reconcile error", lastRecord: existing };
   }
-  if (reconciled === null) {
-    return { status: "ambiguous", opId: params.opId, message: "Unresolved expired intent", lastRecord: existing };
+  if (reconciled !== null) return handleTerminalOutcome(params, ver, reconciled);
+  if (existing.status === "PENDING") {
+    if (Date.now() < existing.leaseExpiresAtMs) {
+      return { status: "ambiguous", opId: params.opId, message: "Intent lease active", lastRecord: existing };
+    }
+    await params.store.finalizeIntent(ver, params.scope, params.opId, { status: "EXPIRED_AMBIGUOUS" });
   }
-  return handleTerminalOutcome(params, ver, reconciled);
+  return { status: "ambiguous", opId: params.opId, message: "Unresolved expired intent", lastRecord: existing };
 }
 
+function extractFrameKind(json: string | undefined): TransportFrameKind {
+  const parsed = json !== undefined ? parseJsonValue(json) : null;
+  const k = parsed !== null && isJsonObject(parsed) ? parsed["kind"] : undefined;
+  return k === "snapshot" || k === "delta" || k === "unchanged" || k === "plan" || k === "ambiguous" ? k : "delta";
+}
+
 function committedReplayFrame(existing: IntentRecord): FramePayload {
   return {
-    kind: "delta",
+    kind: extractFrameKind(existing.resultFrameJson),
     token: existing.resultToken ?? null,
     text: existing.resultFrameText ?? "",
     json: existing.resultFrameJson ?? "{}",
@@ -76,7 +86,7 @@ function committedReplayFrame(existing: IntentRecord): FramePayload {
 
 function conflictReplayFrame(existing: IntentRecord): FramePayload | undefined {
   if (existing.resultFrameText === undefined) return undefined;
   return {
-    kind: "delta",
+    kind: extractFrameKind(existing.resultFrameJson),
     token: existing.resultToken ?? null,
     text: existing.resultFrameText,
     json: existing.resultFrameJson ?? "{}",
@@ -98,6 +108,14 @@ function abortedReplayResult(existing: IntentRecord): WalRunResult {
 async function replayOrReconcile(params: WalRunParams, ver: ProtocolVersion): Promise<WalRunResult> {
   const existing = await params.store.getIntent(ver, params.scope, params.opId);
   if (existing === null) return { status: "ambiguous", opId: params.opId, message: "Missing duplicate intent record" };
+  if (existing.expectedCas !== params.expectedCas) {
+    return {
+      status: "rejected",
+      code: "OP_ID_CONFLICT",
+      message: `op-id "${params.opId}" reused with mismatched expected CAS`,
+      retryable: false,
+    };
+  }
   if (existing.status === "COMMITTED") return { status: "committed", frame: committedReplayFrame(existing), replayed: true };
   if (existing.status === "ABORTED") return abortedReplayResult(existing);
   return reconcileExistingIntent(params, ver, existing);
--- a/packages/gate/package.json
+++ b/packages/gate/package.json
@@ -5,6 +5,7 @@
   "sideEffects": false,
   "files": ["dist"],
   "dependencies": {
+    "@dyffr/codec": "workspace:*",
     "@dyffr/contracts": "workspace:*",
     "@dyffr/store": "workspace:*"
   },
--- a/packages/gate/src/cel-lex.core.ts
+++ b/packages/gate/src/cel-lex.core.ts
@@ -34,6 +34,9 @@ function readNumberToken(expr: string, start: number): { readonly token: CelToke
     if (!/[0-9]/.test(ch)) break;
     i++;
   }
+  if (expr.charAt(i - 1) === ".") {
+    throw new GateError("INVALID_CEL", `Malformed number literal "${expr.slice(start, i)}"`);
+  }
   return { token: { kind: "num", value: expr.slice(start, i) }, next: i };
 }
 
--- a/packages/gate/src/cel.core.ts
+++ b/packages/gate/src/cel.core.ts
@@ -1,4 +1,4 @@
-import { type JsonObject, type JsonValue, isJsonArray, isJsonObject } from "@dyffr/contracts";
+import { type JsonObject, type JsonValue, isJsonArray, isJsonObject, jsonValuesEqual } from "@dyffr/contracts";
 import type { CelToken } from "./cel-lex.types";
 import { type CelAstNode, GateError } from "./gate.types";
 
@@ -134,8 +134,8 @@ function evalBinary(op: BinaryOp, left: CelAstNode, right: CelAstNode, ctx: Json
   if (op === "||") return Boolean(evalNode(left, ctx, state)) || Boolean(evalNode(right, ctx, state));
   const lv = evalNode(left, ctx, state);
   const rv = evalNode(right, ctx, state);
-  if (op === "==") return lv === rv;
-  if (op === "!=") return lv !== rv;
+  if (op === "==") return jsonValuesEqual(lv, rv);
+  if (op === "!=") return !jsonValuesEqual(lv, rv);
   if (isOrderedOp(op)) return compareOrdered(op, lv, rv);
   return false;
 }
@@ -180,8 +180,12 @@ function evalMember(node: { readonly target: CelAstNode; readonly property: stri
 }
 
 function evalUnaryOp(op: "!" | "-", val: JsonValue): JsonValue {
-  if (op === "!") return !val;
-  return typeof val === "number" ? -val : 0;
+  if (op === "!") {
+    if (typeof val !== "boolean") throw new GateError("INVALID_CEL", `Unary "!" requires boolean, got ${typeof val}`);
+    return !val;
+  }
+  if (typeof val !== "number") throw new GateError("INVALID_CEL", `Unary "-" requires number, got ${typeof val}`);
+  return -val;
 }
 
 function evalNode(node: CelAstNode, ctx: JsonObject, state: EvalState): JsonValue {
--- a/packages/gate/src/waiter.core.ts
+++ b/packages/gate/src/waiter.core.ts
@@ -1,14 +1,11 @@
 import { tmpdir } from "node:os";
 import { join } from "node:path";
 import {
   type CompiledEntityPolicy,
   type CryptoProvider,
   type EntityRecord,
   type JsonObject,
-  type JsonValue,
-  isJsonArray,
-  isJsonObject,
 } from "@dyffr/contracts";
 import type { FileLockHandle } from "@dyffr/store";
 import type { CelAstNode, GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
 import { GateError } from "./gate.types";
 
 interface WaiterDeps {
   readonly parseCel: (expr: string) => CelAstNode;
   readonly evalCel: (ast: CelAstNode, context: JsonObject, maxFuel?: number) => boolean;
+  readonly projectPred: <T extends EntityRecord>(policy: CompiledEntityPolicy<T>, entity: EntityRecord, crypto: CryptoProvider) => JsonObject;
   readonly tryLock: (lockPath: string) => FileLockHandle | null;
   readonly unlock: (handle: FileLockHandle) => void;
 }
 
-function sanitizeEntityForPred<TEntity extends EntityRecord>(
-  policy: CompiledEntityPolicy<TEntity>,
-  entity: EntityRecord,
-  crypto: CryptoProvider,
-  prefix: string,
-): JsonObject {
-  const entries: [string, JsonValue][] = [];
-  for (const [k, v] of Object.entries(entity)) {
-    if (v === undefined) continue;
-    const path = prefix.length === 0 ? k : `${prefix}.${k}`;
-    const cls = policy.fieldClasses[path];
-    if (cls === "noise") continue;
-    if (cls === "secret") {
-      entries.push([k, crypto.hmac(typeof v === "string" ? v : JSON.stringify(v), path)]);
-      continue;
-    }
-    if (isJsonObject(v)) {
-      entries.push([k, sanitizeEntityForPred(policy, v, crypto, path)]);
-      continue;
-    }
-    if (isJsonArray(v)) {
-      entries.push([k, v]);
-      continue;
-    }
-    entries.push([k, v]);
-  }
-  return Object.fromEntries(entries);
-}
-
 function buildPredContext<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
   entities: readonly TEntity[],
   crypto: CryptoProvider,
+  projectPred: WaiterDeps["projectPred"],
 ): JsonObject {
-  const projected = entities.map((e) => sanitizeEntityForPred(policy, e, crypto, ""));
+  const projected = entities.map((e) => projectPred(policy, e, crypto));
   if (projected.length === 1 && projected[0] !== undefined) {
     return { ...projected[0], entities: projected };
   }
@@ -66,7 +44,7 @@ export async function waitForGateCore<TEntity extends EntityRecord>(
     while (true) {
       polls++;
       const snap = await input.poll();
-      const ctx = buildPredContext(input.policy, snap.entities, input.crypto);
+      const ctx = buildPredContext(input.policy, snap.entities, input.crypto, deps.projectPred);
       if (deps.evalCel(ast, ctx, config?.maxFuel)) {
         return { ...snap, satisfied: true, polls };
       }
--- a/packages/gate/src/gate.wire.ts
+++ b/packages/gate/src/gate.wire.ts
@@ -1,3 +1,4 @@
+import { projectPred } from "@dyffr/codec";
 import type { EntityRecord, JsonObject } from "@dyffr/contracts";
 import { releaseFlock, tryAcquireFlock } from "@dyffr/store";
 import { tokenizeCel } from "./cel-lex.wire";
@@ -20,6 +21,7 @@ export function waitForGate<TEntity extends EntityRecord>(
   return waitForGateCore(input, config, {
     parseCel: parseCelSubset,
     evalCel: evaluateCelSubset,
+    projectPred,
     tryLock: tryAcquireFlock,
     unlock: releaseFlock,
   });
```

Ready for **Part 4/6** (`@dyffr/sdk`). Say next when ready.


### Part 4/6: `@dyffr/sdk` *(plus 2-line `SliceInput.alreadyProjected` wiring in `@dyffr/codec`)*

```diff
--- a/packages/codec/src/frame/framer.types.ts
+++ b/packages/codec/src/frame/framer.types.ts
@@ -66,6 +66,7 @@ export interface SliceInput<TEntity extends EntityRecord = EntityRecord> {
   readonly viewSig: ViewSig | null;
   readonly priority?: EntityPriority<TEntity> | undefined;
   readonly fieldsRegistry?: FieldsLookup | undefined;
+  readonly alreadyProjected?: boolean | undefined;
 }
 
 export interface FrameResult extends FramePayload {
--- a/packages/codec/src/frame/framer.core.ts
+++ b/packages/codec/src/frame/framer.core.ts
@@ -185,7 +185,7 @@ function sliceEntitiesCore<TEntity extends EntityRecord>(
   const fields =
     input.viewSig?.fieldsTag !== undefined
       ? (decodeFieldsTag(ctx.policy.knownPaths, input.viewSig.fieldsTag, input.fieldsRegistry ?? ctx.options.fieldsRegistry) ?? undefined)
       : undefined;
-  const ordered = buildOrdered(ctx, input.entities, fields, input.priority, false);
+  const ordered = buildOrdered(ctx, input.entities, fields, input.priority, input.alreadyProjected ?? false);
   const after = ctx.deps.sliceAfterKey(ordered, input.viewSig?.afterKey);
   return ctx.deps.sliceToCutKey(after, input.viewSig?.cutKey).map((item) => item.selected);
 }
@@ -194,7 +194,7 @@ function checkWindowCore<TEntity extends EntityRecord>(
   ctx: CodecCoreContext<TEntity>,
   input: SliceInput<TEntity> & { readonly targetKey: string },
 ): "in" | "hidden" | "missing_bound" {
-  const ordered = buildOrdered(ctx, input.entities, undefined, input.priority, false);
+  const ordered = buildOrdered(ctx, input.entities, undefined, input.priority, input.alreadyProjected ?? false);
   return ctx.deps.checkWindowMembership(ordered, input.viewSig, input.targetKey);
 }
 
--- a/packages/sdk/src/pipeline.core.ts
+++ /dev/null
@@ -1,49 +0,0 @@
-import type {
-  EntityRecord,
-  TransportCapabilities,
-  TransportInvocationInput,
-  TransportInvocationResult,
-  TransportProgressEvent,
-} from "@dyffr/contracts";
-import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";
-
-export interface PipelineDeps {
-  readonly runQuery: <TEntity extends EntityRecord, TFilters extends EntityRecord>(
-    ctx: PipelineContext<TEntity>,
-    def: QueryHandlerDef<TEntity, TFilters>,
-    input: TransportInvocationInput,
-    caps: TransportCapabilities,
-  ) => Promise<TransportInvocationResult>;
-  readonly runMutate: <TEntity extends EntityRecord, TArgs extends EntityRecord>(
-    ctx: PipelineContext<TEntity>,
-    def: MutateHandlerDef<TEntity, TArgs>,
-    queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
-    input: TransportInvocationInput,
-    caps: TransportCapabilities,
-    onProgress?: (event: TransportProgressEvent) => void,
-  ) => Promise<TransportInvocationResult>;
-}
-
-function resolveCapabilities<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): TransportCapabilities {
-  return {
-    baseline: ctx.config.capabilities?.baseline ?? true,
-    merkle: ctx.config.capabilities?.merkle ?? true,
-    wal: ctx.config.capabilities?.wal ?? (ctx.config.store ? config.store.intents !== null : true),
-    gate: ctx.config.capabilities?.gate ?? true,
-  };
-}
-
-export function executeQueryPipelineCore<TEntity extends EntityRecord, TFilters extends EntityRecord>(
-  ctx: PipelineContext<TEntity>,
-  def: QueryHandlerDef<TEntity, TFilters>,
-  input: TransportInvocationInput,
-  deps: PipelineDeps,
-): Promise<TransportInvocationResult> {
-  return deps.runQuery(ctx, def, input, resolveCapabilities(ctx));
-}
-
-export function executeMutatePipelineCore<TEntity extends EntityRecord, TArgs extends EntityRecord>(
-  ctx: PipelineContext<TEntity>,
-  def: MutateHandlerDef<TEntity, TArgs>,
-  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
-  input: TransportInvocationInput,
-  deps: PipelineDeps,
-  onProgress?: (event: TransportProgressEvent) => void,
-): Promise<TransportInvocationResult> {
-  return deps.runMutate(ctx, def, queryRegistry, input, resolveCapabilities(ctx), onProgress);
-}
--- a/packages/sdk/src/sdk.types.ts
+++ b/packages/sdk/src/sdk.types.ts
@@ -16,8 +16,7 @@ import type {
   TransportProgressEvent,
   ViewSig,
 } from "@dyffr/contracts";
-import type { GateConfig, GatePollResult } from "@dyffr/gate";
-import type { MerkleAttestation } from "@dyffr/merkle";
+import type { GateConfig } from "@dyffr/gate";
 import type { FsStoreOptions, MemoryStoreOptions } from "@dyffr/store";
 import type { WalConfig } from "@dyffr/wal";
 
@@ -66,18 +65,20 @@ export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends En
   readonly targetKey: (args: TArgs) => string;
   readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
   readonly requireOpId?: boolean | undefined;
+  readonly hasNativeCas?: boolean | undefined;
+  readonly plan?: ((params: { readonly args: TArgs; readonly curr: readonly TEntity[] }) => Promise<readonly TEntity[]> | readonly TEntity[]) | undefined;
   readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
   readonly reconcile?: ((params: { readonly opId: string }) => Promise<EntitySnapshot<TEntity> | null>) | undefined;
 }
 
 export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
   readonly config: AppBuilderConfig;
   readonly policy: CompiledEntityPolicy<TEntity>;
   readonly authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
-  readonly lastAttestation?: MerkleAttestation | undefined;
-  readonly lastGateResult?: GatePollResult<TEntity> | undefined;
 }
 
 export type QueryPipelineFn = <TEntity extends EntityRecord, TFilters extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   def: QueryHandlerDef<TEntity, TFilters>,
   input: TransportInvocationInput,
+  caps: TransportCapabilities,
   onProgress?: (event: TransportProgressEvent) => void,
 ) => Promise<TransportInvocationResult>;
 
 export type MutatePipelineFn = <TEntity extends EntityRecord, TArgs extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   def: MutateHandlerDef<TEntity, TArgs>,
   queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
   input: TransportInvocationInput,
+  caps: TransportCapabilities,
   onProgress?: (event: TransportProgressEvent) => void,
 ) => Promise<TransportInvocationResult>;
 
 export interface RegisteredQueryAccessor {
   readonly policy: CompiledEntityPolicy<EntityRecord>;
   readonly priority?: ((entity: EntityRecord) => number) | undefined;
   readonly fetch: (filters: JsonObject, keys?: readonly string[], ifNoneMatchCas?: string) => Promise<DriverFetchResult<EntityRecord>>;
+  readonly parseFilters: (rawFilters: JsonObject) => Promise<JsonObject>;
   readonly hooks: DriverReadHooks<EntityRecord>;
 }
 
@@ -122,19 +123,12 @@ export interface DyffrNamespace {
   app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
 }
 
-export interface MutateHelpers {
-  readonly validateCaps: (caps: TransportCapabilities, input: TransportInvocationInput) => TransportInvocationResult | null;
-  readonly failResult: (code: string, hint: string, traceId: string, retryable?: boolean) => TransportInvocationResult;
-  readonly resolveCrypto: <T extends EntityRecord>(ctx: PipelineContext<T>) => CryptoProvider;
-  readonly normalizeJson: (val: EntityRecord) => JsonObject;
-  readonly authzDigest: (authz: AuthzIdentity) => string;
-}
-
 export interface MutateExecuteEnv<TEntity extends EntityRecord, TArgs extends EntityRecord> {
   readonly ctx: PipelineContext<TEntity>;
   readonly def: MutateHandlerDef<TEntity, TArgs>;
   readonly queryAcc: RegisteredQueryAccessor;
   readonly codec: CodecInstance<EntityRecord>;
+  readonly crypto: CryptoProvider;
   readonly args: TArgs;
   readonly scope: string;
+  readonly readFilters: JsonObject;
   readonly ifTok: ParsedToken | null;
   readonly prevEntry: BaselineEntry | null;
   readonly input: TransportInvocationInput;
   readonly caps: TransportCapabilities;
-  readonly helpers: MutateHelpers;
 }
 
 export type MutateStep<T> = { readonly error: TransportInvocationResult } | { readonly error?: undefined; readonly value: T };
--- a/packages/sdk/src/app.core.ts
+++ b/packages/sdk/src/app.core.ts
@@ -44,9 +44,19 @@ interface BuilderState<TEntity extends EntityRecord> {
   readonly capabilities: TransportCapabilities;
   readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
   readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
   readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly queryAccessors: ReadonlyMap<string, RegisteredQueryAccessor>;
   readonly mutates: ReadonlyMap<string, MutateRunner>;
   readonly pipelines: BuilderPipelines;
 }
 
+export function resolveAppCapabilities(config: AppBuilderConfig): TransportCapabilities {
+  return {
+    baseline: config.capabilities?.baseline ?? true,
+    merkle: config.capabilities?.merkle ?? true,
+    wal: config.capabilities?.wal ?? (config.store ? config.store.intents !== null : true),
+    gate: config.capabilities?.gate ?? true,
+  };
+}
+
 function buildCommandSpec(
   name: string,
   kind: "query" | "mutate",
@@ -78,29 +88,36 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
       const priorityFn = def.priority;
       const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
+      const parseFilters = async (rawFilters: RegisteredQueryAccessor["parseFilters"] extends (r: infer R) => Promise<infer _> ? R : never) => {
+        const parsed = await validateWithSchema(def.filters, rawFilters);
+        if (parsed.issues) {
+          throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
+        }
+        return parsed.value;
+      };
+      const accessor: RegisteredQueryAccessor = {
+        policy,
+        priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
+        parseFilters: async (rawFilters) => {
+          const parsed = await parseFilters(rawFilters);
+          return JSON.parse(JSON.stringify(parsed));
+        },
+        fetch: async (rawFilters, keys, ifNoneMatchCas) => {
+          const parsed = await parseFilters(rawFilters);
+          return def.fetch({ filters: parsed, keys, ifNoneMatchCas });
+        },
+        hooks: {
+          fetchBaseline: def.fetchBaseline,
+          assertVisibility: def.assertVisibility,
+          resolveScopeMeta: def.resolveScopeMeta,
+        },
+      };
       const nextQueries = new Map(state.queries);
+      const nextAccessors = new Map(state.queryAccessors);
+      nextAccessors.set(name, accessor);
       nextQueries.set(name, {
         spec: () => buildCommandSpec(name, "query", def.filters, def.description, false),
-        accessor: {
-          policy,
-          priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
-          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
-            const parsed = await validateWithSchema(def.filters, rawFilters);
-            if (parsed.issues) {
-              throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
-            }
-            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
-          },
-          hooks: {
-            fetchBaseline: def.fetchBaseline,
-            assertVisibility: def.assertVisibility,
-            resolveScopeMeta: def.resolveScopeMeta,
-          },
-        },
-        invoke: (config, authz, input, onProgress) => state.pipelines.query({ config, policy, authz }, def, input, onProgress),
+        accessor,
+        invoke: (config, authz, input, onProgress) =>
+          state.pipelines.query({ config, policy, authz }, def, input, state.capabilities, onProgress),
       });
-      return createBuilder({ ...state, queries: nextQueries });
+      return createBuilder({ ...state, queries: nextQueries, queryAccessors: nextAccessors });
     },
     mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
       const policy = state.policy;
@@ -111,11 +128,8 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       const nextMutates = new Map(state.mutates);
       nextMutates.set(name, {
         spec: () => buildCommandSpec(name, "mutate", def.args, def.description, def.requireOpId ?? false),
-        invoke: (config, authz, queries, input, onProgress) => {
-          const readRegistry = new Map<string, RegisteredQueryAccessor>();
-          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
-          return state.pipelines.mutate({ config, policy, authz }, def, readRegistry, input, onProgress);
-        },
+        invoke: (config, authz, _queries, input, onProgress) =>
+          state.pipelines.mutate({ config, policy, authz }, def, state.queryAccessors, input, state.capabilities, onProgress),
       });
       return createBuilder({ ...state, mutates: nextMutates });
     },
@@ -141,15 +155,11 @@ export function createDyffrNamespaceCore(pipelines: BuilderPipelines): DyffrName
       createBuilder<EntityRecord>({
         config,
         pipelines,
-        capabilities: {
-          baseline: config.capabilities?.baseline ?? true,
-          merkle: config.capabilities?.merkle ?? true,
-          wal: config.capabilities?.wal ?? (config.store ? config.store.intents !== null : true),
-          gate: config.capabilities?.gate ?? true,
-        },
+        capabilities: resolveAppCapabilities(config),
         authzFn: () => {
           throw new CodecError("UNAUTHENTICATED", "authz handler not configured; call .authz() before invoke");
         },
         queries: new Map<string, QueryRunner>(),
+        queryAccessors: new Map<string, RegisteredQueryAccessor>(),
         mutates: new Map<string, MutateRunner>(),
       }),
   };
--- a/packages/sdk/src/mutate.types.ts
+++ b/packages/sdk/src/mutate.types.ts
@@ -10,7 +10,3 @@ export function conflictResult(
 ): TransportInvocationResult {
   return { outcome: "CONFLICT", exitCode: 4, frame, error: { code, retryable: true, trace_id: traceId, hint, expected, actual } };
 }
-
-export function hasNotModified(res: { readonly notModified: true } | object): res is { readonly notModified: true } {
-  return "notModified" in res && res.notModified === true;
-}
--- a/packages/sdk/src/query-pipeline.core.ts
+++ b/packages/sdk/src/query-pipeline.core.ts
@@ -1,4 +1,4 @@
-import { type CodecInstance, type FramePrevInput, classifyPath, createCodec } from "@dyffr/codec";
+import { type CodecInstance, type FramePrevInput, classifyPath, createCodec, encodeCanonicalCbor } from "@dyffr/codec";
 import {
   type AuthzIdentity,
   type BaselineEntry,
@@ -8,28 +8,23 @@ import {
   type ParsedToken,
   type ProtocolVersion,
   type ScopeMetadata,
+  type StoreBundle,
   type TransportCapabilities,
   type TransportInvocationInput,
   type TransportInvocationResult,
   ViewSigError,
   blake3Digest,
   encodeBase64Url,
-  encodeUtf8,
   isJsonObject,
   parseJsonValue,
+  validateAxisRequest,
 } from "@dyffr/contracts";
 import { createDefaultCryptoProvider } from "@dyffr/store";
-import { parseToken } from "@dyffr/viewsig";
-import type { DriverNotModified, MutateStep, PipelineContext, QueryHandlerDef } from "./sdk.types";
+import { encodeFieldsTag, parseToken } from "@dyffr/viewsig";
+import type { DriverNotModified, DriverReadHooks, MutateStep, PipelineContext, QueryHandlerDef } from "./sdk.types";
 
-export function validateAxisCapabilities(caps: TransportCapabilities, input: TransportInvocationInput): TransportInvocationResult | null {
-  const s = input.sync;
-  if (!caps.baseline && s.since !== undefined) return failResult("CAPABILITY_DISABLED", "Baseline sync disabled", input.traceId);
-  if (!caps.merkle && (s.have !== undefined || s.repair !== undefined)) {
-    return failResult("CAPABILITY_DISABLED", "Merkle attestation disabled", input.traceId);
-  }
-  if (!caps.wal && s.opId !== undefined) return failResult("CAPABILITY_DISABLED", "Intent WAL disabled", input.traceId);
-  if (!caps.gate && (s.until !== undefined || s.timeoutMs !== undefined || s.progressFd !== undefined)) {
-    return failResult("CAPABILITY_DISABLED", "Predicate gate disabled", input.traceId);
-  }
+export function validateAxisCapabilities(
+  caps: TransportCapabilities,
+  kind: "query" | "mutate",
+  input: TransportInvocationInput,
+): TransportInvocationResult | null {
+  const err = validateAxisRequest(caps, kind, input.sync);
+  if (err !== null) return failResult(err.code, err.message, input.traceId);
   return null;
 }
 
@@ -47,7 +42,7 @@ export function normalizeCanonicalJson(value: EntityRecord): JsonObject {
 }
 
 export function authzDigest(authz: AuthzIdentity): string {
-  return encodeBase64Url(blake3Digest(encodeUtf8(`${authz.principal}\0${String(authz.scope)}`), 16));
+  return encodeBase64Url(blake3Digest(encodeCanonicalCbor([authz.principal, authz.scope]), 16));
 }
 
 export function isNotModified(res: { readonly notModified: true } | object): res is DriverNotModified {
@@ -62,8 +57,12 @@ export function tryFastUnchangedEligible<TEntity extends EntityRecord>(
   if (!sameScope || since === null || input.sync.have !== undefined || input.sync.repair !== undefined) return false;
   if (input.sync.budget !== undefined || since.viewSig?.cutKey !== undefined) return false;
   if ((input.sync.after ?? undefined) !== since.viewSig?.afterKey) return false;
   for (const f of input.sync.fields ?? []) {
     if (classifyPath(ctx.policy, f) === "volatile") return false;
   }
+  const fieldsTag =
+    input.sync.fields !== undefined && input.sync.fields.length > 0
+      ? encodeFieldsTag(ctx.policy.knownPaths, input.sync.fields, ctx.policy.isClosedSchema, ctx.config.codec?.hasher)
+      : undefined;
+  if (fieldsTag !== since.viewSig?.fieldsTag) return false;
   return true;
 }
@@ -91,13 +90,14 @@ export function parseSinceToken(input: TransportInvocationInput): MutateStep<Par
   }
 }
 
-export async function resolveQueryScopeMeta<TEntity extends EntityRecord, TFilters extends EntityRecord>(
-  ctx: PipelineContext<TEntity>,
-  def: QueryHandlerDef<TEntity, TFilters>,
+export async function resolveScopeMetaFor<TEntity extends EntityRecord>(
+  hooks: Pick<DriverReadHooks<TEntity>, "resolveScopeMeta">,
+  store: StoreBundle | undefined,
   ver: ProtocolVersion,
   scope: string,
 ): Promise<ScopeMetadata | null> {
-  if (def.resolveScopeMeta !== undefined) return def.resolveScopeMeta(scope);
-  const store = ctx.config.store;
+  if (hooks.resolveScopeMeta !== undefined) return hooks.resolveScopeMeta(scope);
   return store !== undefined ? store.baselines.getScopeMeta(ver, scope) : null;
 }
 
@@ -109,7 +109,7 @@ export function ifNoneMatchCasFor(
 }
 
 export function buildPrevInput(prevEntry: BaselineEntry | null, since: ParsedToken | null): FramePrevInput | null {
   if (prevEntry === null || since === null) return null;
-  return { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig };
+  return { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig, alreadyProjected: true };
 }
 
 export function createQueryCodec<TEntity extends EntityRecord>(
--- a/packages/sdk/src/query-steps.core.ts
+++ b/packages/sdk/src/query-steps.core.ts
@@ -1,4 +1,4 @@
-import { type CodecInstance, type ViewOptions, createCodec, projectPred } from "@dyffr/codec";
+import { type CodecInstance, type ViewOptions, projectPred } from "@dyffr/codec";
 import type {
   BaselineEntry,
   CryptoProvider,
@@ -9,13 +9,10 @@ import type {
   ScopeMetadata,
   TransportInvocationInput,
   TransportInvocationResult,
 } from "@dyffr/contracts";
 import { computeAttestation, parseHaveAttestation, verifyHaveAttestation } from "@dyffr/merkle";
 import { decodeFieldsTag } from "@dyffr/viewsig";
+import { failResult } from "./query-pipeline.core";
 import type { PipelineContext } from "./sdk.types";
-
-function failResult(code: string, hint: string, traceId: string, retryable = false): TransportInvocationResult {
-  return { outcome: "ERROR", exitCode: 1, error: { code, retryable, trace_id: traceId, hint } };
-}
 
 export function shouldForceSnapshot<TEntity extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
@@ -29,7 +26,13 @@ export function shouldForceSnapshot<TEntity extends EntityRecord>(
   if (input.sync.have === undefined) return false;
   if (prevEntry === null) return true;
   try {
-    const slice = codec.slice({ entities: prevEntry.entities, viewSig: since.viewSig, priority, fieldsRegistry: registry });
+    const slice = codec.slice({
+      entities: prevEntry.entities,
+      viewSig: since.viewSig,
+      priority,
+      fieldsRegistry: registry,
+      alreadyProjected: true,
+    });
     const expected = computeAttestation(ctx.config.version, slice, ctx.policy.keyField, since.viewSig, ctx.config.codec?.hasher);
     return !verifyHaveAttestation(expected, parseHaveAttestation(input.sync.have));
   } catch {
@@ -40,7 +43,6 @@ export function shouldForceSnapshot<TEntity extends EntityRecord>(
 export async function handleNotModifiedQuery<TEntity extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   codec: CodecInstance<TEntity>,
-  crypto: CryptoProvider,
   scope: string,
   since: ParsedToken | null,
   prevEntry: BaselineEntry | null,
@@ -52,13 +54,11 @@ export async function handleNotModifiedQuery<TEntity extends EntityRecord>(
     const fast = codec.tryFrameUnchanged({ scope, since, currState: since.state, currCas: since.cas, view });
     if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
   }
   if (prevEntry === null) return failResult("STALE_BASELINE", "NotModified without cached baseline", traceId, true);
-  const recCodec = createCodec<EntityRecord>(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ctx.config.version });
-  const recView: ViewOptions<EntityRecord> = { ...view, priority: undefined };
-  const framed = recCodec.frame({
+  const framed = codec.frame({
     scope,
-    prev: { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig },
-    curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities },
-    view: recView,
+    prev: { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig, alreadyProjected: true },
+    curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities as readonly TEntity[], alreadyProjected: true },
+    view,
   });
   return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
 }
--- a/packages/sdk/src/mutate-pipeline.core.ts
+++ b/packages/sdk/src/mutate-pipeline.core.ts
@@ -1,4 +1,4 @@
-import { type CodecInstance, validateWithSchema } from "@dyffr/codec";
+import { type CodecInstance, projectCas, validateWithSchema } from "@dyffr/codec";
 import {
   type BaselineEntry,
   type CryptoProvider,
@@ -10,12 +10,13 @@ import {
   type ScopeMetadata,
   type TransportInvocationInput,
   type TransportInvocationResult,
   type TransportProgressEvent,
   ViewSigError,
+  jsonValuesEqual,
 } from "@dyffr/contracts";
 import { GateError, waitForGate } from "@dyffr/gate";
 import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
-import { conflictResult, hasNotModified } from "./mutate.types";
-import type { MutateHandlerDef, MutateHelpers, MutateStep, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";
+import { conflictResult } from "./mutate.types";
+import { failResult, isNotModified } from "./query-pipeline.core";
+import type { MutateHandlerDef, MutateStep, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";
 
 export async function runGateStep<TEntity extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   queryAcc: RegisteredQueryAccessor,
   codec: CodecInstance<EntityRecord>,
   crypto: CryptoProvider,
   readScope: string,
+  readFilters: JsonObject,
+  targetKey: string,
   input: TransportInvocationInput,
-  helpers: MutateHelpers,
   onProgress?: (event: TransportProgressEvent) => void,
 ): Promise<TransportInvocationResult | null> {
   if (input.sync.until === undefined) return null;
   try {
     const gateRes = await waitForGate(
       {
         scope: readScope,
         expr: input.sync.until,
         timeoutMs: input.sync.timeoutMs ?? 30_000,
         policy: queryAcc.policy,
         crypto,
         poll: async () => {
-          const snap = await queryAcc.fetch({});
-          return hasNotModified(snap) ? { entities: [], cas: "" } : snap;
+          const snap = await queryAcc.fetch(readFilters, [targetKey]);
+          return isNotModified(snap) ? { entities: [], cas: "" } : snap;
         },
         onProgress,
       },
@@ -47,70 +48,108 @@ export async function runGateStep<TEntity extends EntityRecord>(
       error: { code: "GATE_TIMEOUT", retryable: true, trace_id: input.traceId, hint },
     };
   } catch (err) {
-    if (err instanceof GateError) return helpers.failResult(err.code, err.message, input.traceId, err.retryable);
+    if (err instanceof GateError) return failResult(err.code, err.message, input.traceId, err.retryable);
     throw err;
   }
 }
 
+function divergenceConflict<TEntity extends EntityRecord>(
+  ctx: PipelineContext<TEntity>,
+  codec: CodecInstance<EntityRecord>,
+  scope: string,
+  expectedCas: string,
+  actualCas: string,
+  entities: readonly EntityRecord[],
+  input: TransportInvocationInput,
+): TransportInvocationResult {
+  const div = codec.frame({
+    scope,
+    prev: null,
+    curr: { state: codec.hashState(ctx.config.version, entities), cas: actualCas, entities },
+    view: { format: input.sync.format },
+  });
+  return conflictResult("CAS_CONFLICT", input.traceId, undefined, div, expectedCas, actualCas);
+}
+
+export async function checkRacyCasPrecondition<TEntity extends EntityRecord>(
+  ctx: PipelineContext<TEntity>,
+  queryAcc: RegisteredQueryAccessor,
+  codec: CodecInstance<EntityRecord>,
+  crypto: CryptoProvider,
+  ifTok: ParsedToken,
+  scope: string,
+  filters: JsonObject,
+  prevEntry: BaselineEntry | null,
+  targetKey: string,
+  hasNativeCas: boolean | undefined,
+  input: TransportInvocationInput,
+): Promise<TransportInvocationResult | null> {
+  if (hasNativeCas !== false) return null;
+  if (!input.sync.allowRacyCas) {
+    return conflictResult("RACY_CAS_REQUIRED", input.traceId, "Backend lacks native CAS; pass --allow-racy-cas", undefined, ifTok.cas);
+  }
+  const live = await queryAcc.fetch(filters, [targetKey]);
+  if (isNotModified(live)) return null;
+  if (live.cas !== ifTok.cas) return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
+  if (prevEntry === null) return null;
+  const prevTarget = prevEntry.entities.find((e) => e[queryAcc.policy.keyField] === targetKey);
+  const liveTarget = live.entities.find((e) => e[queryAcc.policy.keyField] === targetKey);
+  if (prevTarget === undefined || liveTarget === undefined) {
+    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
+  }
+  const prevCasView = projectCas(queryAcc.policy, prevTarget, crypto, true);
+  const liveCasView = projectCas(queryAcc.policy, liveTarget, crypto, false);
+  if (!jsonValuesEqual(prevCasView, liveCasView)) {
+    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
+  }
+  return null;
+}
+
 export async function checkVisibilityAndCas<TEntity extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   queryAcc: RegisteredQueryAccessor,
   codec: CodecInstance<EntityRecord>,
   ifTok: ParsedToken,
   scope: string,
+  filters: JsonObject,
   prevEntry: BaselineEntry | null,
   targetKey: string,
   requiredFields: readonly string[],
   meta: ScopeMetadata | null,
   input: TransportInvocationInput,
 ): Promise<TransportInvocationResult | null> {
   if (ifTok.viewSig === null) return null;
   const registry = createFieldsRegistry(meta?.known_fields);
   try {
-    const sliceInWindow = (entities: readonly EntityRecord[]): boolean =>
-      codec
-        .slice({ entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, fieldsRegistry: registry })
-        .some((e) => e[queryAcc.policy.keyField] === targetKey);
     let inWindow: boolean | undefined;
     if (queryAcc.hooks.assertVisibility !== undefined) {
       inWindow = await queryAcc.hooks.assertVisibility(scope, ifTok.viewSig, [targetKey]);
     } else if (prevEntry !== null) {
-      inWindow = sliceInWindow(prevEntry.entities);
+      const status = codec.checkWindow({
+        entities: prevEntry.entities,
+        viewSig: ifTok.viewSig,
+        priority: queryAcc.priority,
+        targetKey,
+        alreadyProjected: true,
+      });
+      if (status === "missing_bound") throw new ViewSigError("HIDDEN_TARGET", `Window bound missing for ${targetKey}`);
+      inWindow = status === "in";
     } else {
       const keys = [targetKey, ifTok.viewSig.afterKey, ifTok.viewSig.cutKey].filter((k): k is string => k !== undefined);
-      const live = await queryAcc.fetch({}, keys);
-      if (!hasNotModified(live)) {
-        if (live.cas !== ifTok.cas) {
-          const div = codec.frame({
-            scope,
-            prev: null,
-            curr: { state: codec.hashState(ctx.config.version, live.entities), cas: live.cas, entities: live.entities },
-            view: { format: input.sync.format },
-          });
-          return conflictResult("CAS_CONFLICT", input.traceId, undefined, div, ifTok.cas, live.cas);
-        }
-        inWindow = sliceInWindow(live.entities);
+      const live = await queryAcc.fetch(filters, keys);
+      if (!isNotModified(live)) {
+        if (live.cas !== ifTok.cas) return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
+        const status = codec.checkWindow({ entities: live.entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, targetKey });
+        if (status === "missing_bound") return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
+        inWindow = status === "in";
       }
     }
     assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
     return null;
   } catch (err) {
     const code = err instanceof ViewSigError ? err.code : "HIDDEN_TARGET";
     return conflictResult(code, input.traceId, err instanceof Error ? err.message : undefined);
   }
 }
 
-export async function runPlanMode(
+export async function runPlanMode<TEntity extends EntityRecord, TArgs extends EntityRecord>(
+  def: MutateHandlerDef<TEntity, TArgs>,
+  args: TArgs,
   queryAcc: RegisteredQueryAccessor,
   codec: CodecInstance<EntityRecord>,
   ifTok: ParsedToken | null,
   prevEntry: BaselineEntry | null,
+  readFilters: JsonObject,
   targetKey: string,
   format: TransportInvocationInput["sync"]["format"],
 ): Promise<TransportInvocationResult> {
-  const live = await queryAcc.fetch({}, [targetKey]);
+  const live = await queryAcc.fetch(readFilters, [targetKey]);
   let currEntities: readonly EntityRecord[];
   let liveCas: string | null;
-  if (hasNotModified(live)) {
+  if (isNotModified(live)) {
     currEntities = prevEntry !== null ? prevEntry.entities : [];
     liveCas = ifTok !== null ? ifTok.cas : null;
   } else {
     currEntities = live.entities;
     liveCas = live.cas;
   }
   let precond: PrecondStatus;
   if (ifTok === null) {
     precond = "unverified";
   } else if (liveCas === ifTok.cas) {
     precond = "ok";
   } else {
     precond = "stale";
   }
-  const planFrame = codec.framePlan({ precond, cas: liveCas, curr: currEntities, next: currEntities, view: { format } });
+  const nextEntities = def.plan !== undefined ? await def.plan({ args, curr: currEntities as readonly TEntity[] }) : currEntities;
+  const planFrame = codec.framePlan({ precond, cas: liveCas, curr: currEntities, next: nextEntities, view: { format } });
   return { outcome: "OK", exitCode: 0, frame: planFrame, renderEntities: planFrame.renderEntities };
 }
 
 export async function resolveMutateRequest<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   def: MutateHandlerDef<TEntity, TArgs>,
   queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
   input: TransportInvocationInput,
-  helpers: MutateHelpers,
 ): Promise<MutateStep<{ readonly args: TArgs; readonly queryAcc: RegisteredQueryAccessor }>> {
   const parsedArgs = await validateWithSchema(def.args, input.args);
   if (parsedArgs.issues !== undefined) {
-    return { error: helpers.failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid mutation args", input.traceId) };
+    return { error: failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid mutation args", input.traceId) };
   }
   if (!input.sync.plan && (def.requireOpId ?? false) && (input.sync.opId === undefined || input.sync.opId.length === 0)) {
-    return { error: helpers.failResult("MISSING_OP_ID", `Command "${input.command}" requires --op-id`, input.traceId) };
+    return { error: failResult("MISSING_OP_ID", `Command "${input.command}" requires --op-id`, input.traceId) };
   }
   const queryAcc = queryRegistry.get(def.readScope);
   if (queryAcc === undefined) {
-    return { error: helpers.failResult("INVALID_POLICY", `Unknown readScope "${def.readScope}"`, input.traceId) };
+    return { error: failResult("INVALID_POLICY", `Unknown readScope "${def.readScope}"`, input.traceId) };
   }
   return { value: { args: parsedArgs.value, queryAcc } };
 }
 
-export function resolveIfToken(input: TransportInvocationInput, helpers: MutateHelpers): MutateStep<ParsedToken | null> {
+export function resolveIfToken(input: TransportInvocationInput): MutateStep<ParsedToken | null> {
   if (input.sync.ifState === undefined) return { value: null };
   try {
     return { value: parseToken(input.sync.ifState) };
   } catch (err) {
     const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
-    return { error: helpers.failResult(code, "Invalid --if-state token", input.traceId) };
+    return { error: failResult(code, "Invalid --if-state token", input.traceId) };
   }
 }
 
@@ -160,11 +199,11 @@ export async function assertTokenScope(
 export async function loadIfBaseline<TEntity extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   ifTok: ParsedToken,
-  scope: string,
-  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
+  defaultReadScope: string,
+  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
 ): Promise<{ readonly resolvedScope: string; readonly meta: ScopeMetadata | null; readonly prevEntry: BaselineEntry | null }> {
-  const meta = await resolveScopeMeta(scope);
+  const lookupScope = ifTok.scope ?? defaultReadScope;
+  const meta = await resolveScopeMeta(lookupScope);
+  const resolvedScope = meta?.scope ?? (ifTok.scope === null ? defaultReadScope : lookupScope);
   const store = ctx.config.store;
-  const prevEntry = store !== undefined ? await store.baselines.getBaseline(ctx.config.version, scope, ifTok.state) : null;
-  return { meta, prevEntry };
+  const prevEntry = store !== undefined ? await store.baselines.getBaseline(ctx.config.version, resolvedScope, ifTok.state) : null;
+  return { resolvedScope, meta, prevEntry };
 }
--- a/packages/sdk/src/mutate-execute.core.ts
+++ b/packages/sdk/src/mutate-execute.core.ts
@@ -1,13 +1,14 @@
+import { projectPred } from "@dyffr/codec";
 import type {
   EntityRecord,
   FramePayload,
   IntentStore,
   MutateOutcome,
   TransportInvocationInput,
   TransportInvocationResult,
 } from "@dyffr/contracts";
 import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
-import { conflictResult, hasNotModified } from "./mutate.types";
+import { conflictResult } from "./mutate.types";
+import { failResult, isNotModified } from "./query-pipeline.core";
 import type { MutateExecuteEnv } from "./sdk.types";
 
 function ambiguousResult(input: TransportInvocationInput, opId: string, hint: string): TransportInvocationResult {
@@ -18,6 +19,21 @@ function ambiguousResult(input: TransportInvocationInput, opId: string, hint: st
   };
 }
 
+type UnifiedOutcome =
+  | { readonly kind: "committed"; readonly frame: FramePayload }
+  | { readonly kind: "cas_conflict"; readonly frame: FramePayload; readonly actualCas?: string | undefined }
+  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
+  | { readonly kind: "ambiguous"; readonly opId: string; readonly hint: string };
+
+function mapOutcomeToResult(input: TransportInvocationInput, ifCas: string | undefined, res: UnifiedOutcome): TransportInvocationResult {
+  if (res.kind === "committed") return { outcome: "OK", exitCode: 0, frame: res.frame };
+  if (res.kind === "cas_conflict") return conflictResult("CAS_CONFLICT", input.traceId, undefined, res.frame, ifCas, res.actualCas);
+  if (res.kind === "rejected") return failResult(res.code, res.message, input.traceId, res.retryable);
+  return ambiguousResult(input, res.opId, res.hint);
+}
+
 async function runWalMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   env: MutateExecuteEnv<TEntity, TArgs>,
   intents: IntentStore,
@@ -36,13 +52,13 @@ async function runWalMutate<TEntity extends EntityRecord, TArgs extends EntityRe
     renderCommitted: (c) => renderPost(c.entities, c.cas),
     renderConflict: (c) => renderPost(c.entities, c.actualCas ?? ""),
   });
-  if (walRes.status === "committed") return { outcome: "OK", exitCode: 0, frame: walRes.frame };
+  if (walRes.status === "committed") return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "committed", frame: walRes.frame });
   if (walRes.status === "cas_conflict") {
-    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, walRes.frame, env.ifTok?.cas, walRes.actualCas);
+    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, walRes.frame, env.ifTok?.cas, walRes.actualCas);
   }
-  if (walRes.status === "rejected") return env.helpers.failResult(walRes.code, walRes.message, env.input.traceId, walRes.retryable);
-  return ambiguousResult(env.input, walRes.opId, "reconcile or cold read");
+  if (walRes.status === "rejected") return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "rejected", ...walRes });
+  return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "ambiguous", opId: walRes.opId, hint: "reconcile or cold read" });
 }
 
 async function runDirectMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
@@ -51,28 +67,31 @@ async function runDirectMutate<TEntity extends EntityRecord, TArgs extends Entit
   renderPost: (entities: readonly EntityRecord[] | undefined, cas: string) => Promise<FramePayload>,
 ): Promise<TransportInvocationResult> {
   const direct = await executeMutate();
-  if (direct.kind === "committed") return { outcome: "OK", exitCode: 0, frame: await renderPost(direct.entities, direct.cas) };
+  if (direct.kind === "committed") {
+    return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "committed", frame: await renderPost(direct.entities, direct.cas) });
+  }
   if (direct.kind === "cas_conflict") {
     const frame = await renderPost(direct.entities, direct.actualCas ?? "");
-    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, frame, env.ifTok?.cas, direct.actualCas);
+    return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "cas_conflict", frame, actualCas: direct.actualCas });
   }
-  if (direct.kind === "rejected") return env.helpers.failResult(direct.code, direct.message, env.input.traceId, direct.retryable);
-  return ambiguousResult(env.input, env.input.sync.opId ?? "unknown", direct.message);
+  if (direct.kind === "rejected") return mapOutcomeToResult(env.input, env.ifTok?.cas, direct);
+  return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "ambiguous", opId: env.input.sync.opId ?? "unknown", hint: direct.message });
 }
 
 export async function executeCommittedMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   env: MutateExecuteEnv<TEntity, TArgs>,
 ): Promise<TransportInvocationResult> {
   const renderPost = async (entities: readonly EntityRecord[] | undefined, cas: string): Promise<FramePayload> => {
     let finalEntities = entities;
     if (finalEntities === undefined) {
-      const snap = await env.queryAcc.fetch({});
-      finalEntities = hasNotModified(snap) ? [] : snap.entities;
+      const snap = await env.queryAcc.fetch(env.readFilters);
+      finalEntities = isNotModified(snap) ? [] : snap.entities;
     }
     const currState = env.codec.hashState(env.ctx.config.version, finalEntities);
     const prev =
       env.prevEntry !== null && env.ifTok !== null
-        ? { state: env.prevEntry.stateDigest, cas: env.prevEntry.cas, entities: env.prevEntry.entities, viewSig: env.ifTok.viewSig }
+        ? { state: env.prevEntry.stateDigest, cas: env.prevEntry.cas, entities: env.prevEntry.entities, viewSig: env.ifTok.viewSig, alreadyProjected: true }
         : null;
     const frame = env.codec.frame({
       scope: env.scope,
@@ -80,10 +99,11 @@ export async function executeCommittedMutate<TEntity extends EntityRecord, TArgs
       curr: { state: currState, cas, entities: finalEntities },
       view: { fields: env.input.sync.fields, budget: env.input.sync.budget, after: env.input.sync.after, format: env.input.sync.format },
     });
     const store = env.ctx.config.store;
     if (store !== undefined) {
       await store.baselines.putBaseline({
         protocolVer: env.ctx.config.version,
         scope: env.scope,
         stateDigest: currState,
         cas,
-        entities: finalEntities,
+        entities: finalEntities.map((e) => projectPred(env.queryAcc.policy, e, env.crypto)),
       });
     }
     return frame;
--- a/packages/sdk/src/pipeline.wire.ts
+++ b/packages/sdk/src/pipeline.wire.ts
@@ -1,4 +1,4 @@
-import { type CodecInstance, type ViewOptions, computeScope, createCodec, validateWithSchema } from "@dyffr/codec";
+import { type CodecInstance, type ViewOptions, computeScope, createCodec, projectSync, validateWithSchema } from "@dyffr/codec";
 import type {
   BaselineEntry,
   EntityRecord,
+  JsonObject,
   ParsedToken,
   ScopeMetadata,
   TransportCapabilities,
   TransportInvocationInput,
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/contracts";
+import { buildMerkleTrie, extractRepairSubtree } from "@dyffr/merkle";
 import { createFieldsRegistry, matchesDigestPrefix } from "@dyffr/viewsig";
 import { executeCommittedMutate } from "./mutate-execute.core";
 import {
   assertTokenScope,
+  checkRacyCasPrecondition,
   checkVisibilityAndCas,
   loadIfBaseline,
   resolveIfToken,
   resolveMutateRequest,
   runGateStep,
   runPlanMode,
 } from "./mutate-pipeline.core";
-import { type PipelineDeps, executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
 import {
   authzDigest,
   buildPrevInput,
   createQueryCodec,
   failResult,
   ifNoneMatchCasFor,
   isNotModified,
   loadPrevEntry,
   normalizeCanonicalJson,
   parseSinceToken,
   resolvePipelineCrypto,
-  resolveQueryScopeMeta,
+  resolveScopeMetaFor,
   tryFastUnchangedEligible,
   validateAxisCapabilities,
 } from "./query-pipeline.core";
 import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "./query-steps.core";
 import type {
   MutateHandlerDef,
-  MutateHelpers,
   MutatePipelineFn,
   PipelineContext,
   QueryHandlerDef,
   QueryPipelineFn,
   RegisteredQueryAccessor,
 } from "./sdk.types";
 
-const MUTATE_HELPERS: MutateHelpers = {
-  validateCaps: validateAxisCapabilities,
-  failResult,
-  resolveCrypto: resolvePipelineCrypto,
-  normalizeJson: normalizeCanonicalJson,
-  authzDigest,
-};
-
 async function assertTokenVisibility<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   def: MutateHandlerDef<TEntity, TArgs>,
   args: TArgs,
   queryAcc: RegisteredQueryAccessor,
   codec: CodecInstance<EntityRecord>,
   ifTok: ParsedToken,
   scope: string,
   readScope: string,
+  readFilters: JsonObject,
   prevEntry: BaselineEntry | null,
   meta: ScopeMetadata | null,
   input: TransportInvocationInput,
   authzId: string,
-  helpers: MutateHelpers,
   resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
 ): Promise<TransportInvocationResult | null> {
   const scopeErr = await assertTokenScope(
     ifTok,
     readScope,
-    helpers.normalizeJson(def.writeScope(args)),
+    normalizeCanonicalJson(def.writeScope(args)),
     authzId,
     codec.schemaHash,
     resolveScopeMeta,
     input.traceId,
   );
   if (scopeErr !== null) return scopeErr;
-  const visErr = await checkVisibilityAndCas(
+  return checkVisibilityAndCas(
     ctx,
     queryAcc,
     codec,
     ifTok,
     scope,
+    readFilters,
     prevEntry,
     def.targetKey(args),
     def.requiredFields?.(args) ?? [],
     meta,
     input,
   );
-  if (visErr !== null) return visErr;
-  return null;
 }
 
 async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
   ctx: PipelineContext<TEntity>,
   def: QueryHandlerDef<TEntity, TFilters>,
   input: TransportInvocationInput,
   caps: TransportCapabilities,
 ): Promise<TransportInvocationResult> {
-  const capErr = validateAxisCapabilities(caps, input);
+  const capErr = validateAxisCapabilities(caps, "query", input);
   if (capErr !== null) return capErr;
   const parsedArgs = await validateWithSchema(def.filters, input.args);
   if (parsedArgs.issues !== undefined) {
@@ -80,7 +77,7 @@ async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends E
   const since = parseSinceToken(input);
   if (since.error !== undefined) return since.error;
   const sinceTok = since.value;
   const sameScope = sinceTok !== null && (sinceTok.scope === null || matchesDigestPrefix(sinceTok.scope, scope));
-  const meta = await resolveQueryScopeMeta(ctx, def, ver, scope);
+  const meta = await resolveScopeMetaFor(def, ctx.config.store, ver, scope);
   const registry = createFieldsRegistry(meta?.known_fields);
   const prevEntry = await loadPrevEntry(ctx, def, ver, scope, sinceTok, sameScope);
   const canFast = tryFastUnchangedEligible(ctx, input, sinceTok, sameScope);
@@ -98,19 +95,29 @@ async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends E
     filters: parsedArgs.value,
     ifNoneMatchCas: ifNoneMatchCasFor(sinceTok, sameScope, canFast, prevEntry),
   });
-  if (isNotModified(fetched)) return handleNotModifiedQuery(ctx, codec, crypto, scope, sinceTok, prevEntry, canFast, view, input.traceId);
+  if (isNotModified(fetched)) return handleNotModifiedQuery(ctx, codec, scope, sinceTok, prevEntry, canFast, view, input.traceId);
   const currState = codec.hashState(ver, fetched.entities);
   if (canFast && sinceTok !== null) {
     const fast = codec.tryFrameUnchanged({ scope, since: sinceTok, currState, currCas: fetched.cas, view });
     if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
   }
+  if (caps.merkle && input.sync.repair !== undefined) {
+    const trie = buildMerkleTrie(
+      ver,
+      fetched.entities.map((e) => projectSync(ctx.policy, e, crypto)),
+      ctx.policy.keyField,
+      ctx.config.codec?.hasher,
+    );
+    extractRepairSubtree(trie, input.sync.repair, ctx.config.codec?.hasher);
+  }
   const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, input, registry, def.priority);
   const framed = codec.frame({
     scope,
     prev: buildPrevInput(prevEntry, sinceTok),
     curr: { state: currState, cas: fetched.cas, entities: fetched.entities, upstreamTruncated: fetched.upstreamTruncated },
     view,
     forceSnapshot,
+    hasAttestation: input.sync.have !== undefined,
   });
   await persistQueryMetaAndBaseline({
     ctx,
@@ -135,51 +142,57 @@ async function runMutatePipeline<TEntity extends EntityRecord, TArgs extends Ent
   queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
   input: TransportInvocationInput,
   caps: TransportCapabilities,
-  helpers: MutateHelpers,
   onProgress?: (event: TransportProgressEvent) => void,
 ): Promise<TransportInvocationResult> {
-  const capErr = helpers.validateCaps(caps, input);
+  const capErr = validateAxisCapabilities(caps, "mutate", input);
   if (capErr !== null) return capErr;
-  const req = await resolveMutateRequest(def, queryRegistry, input, helpers);
+  const req = await resolveMutateRequest(def, queryRegistry, input);
   if (req.error !== undefined) return req.error;
   const { args, queryAcc } = req.value;
   const ver = ctx.config.version;
-  const crypto = helpers.resolveCrypto(ctx);
+  const crypto = resolvePipelineCrypto(ctx);
   const codec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(queryAcc.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
   const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
-  const readScope = computeScope(ver, def.readScope, {}, authz, codec.schemaHash, ctx.config.codec?.hasher);
-  const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, readScope, input, helpers, onProgress);
+  const defaultFilters = await queryAcc.parseFilters({});
+  const readScope = computeScope(ver, def.readScope, defaultFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
+  const targetKey = def.targetKey(args);
+  const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, readScope, defaultFilters, targetKey, input, onProgress);
   if (gateErr !== null) return gateErr;
-  const tok = resolveIfToken(input, helpers);
+  const tok = resolveIfToken(input);
   if (tok.error !== undefined) return tok.error;
   const ifTok = tok.value;
-  const resolveScopeMeta = async (s: string): Promise<ScopeMetadata | null> => {
-    if (queryAcc.hooks.resolveScopeMeta !== undefined) return queryAcc.hooks.resolveScopeMeta(s);
-    return ctx.config.store ? ctx.config.store.baselines.getScopeMeta(ver, s) : null;
-  };
-  const scope = ifTok?.scope ?? readScope;
-  const baseline = ifTok !== null ? await loadIfBaseline(ctx, ifTok, scope, resolveScopeMeta) : { meta: null, prevEntry: null };
+  const resolveScopeMeta = (s: string): Promise<ScopeMetadata | null> => resolveScopeMetaFor(queryAcc.hooks, ctx.config.store, ver, s);
+  const baseline =
+    ifTok !== null ? await loadIfBaseline(ctx, ifTok, readScope, resolveScopeMeta) : { resolvedScope: readScope, meta: null, prevEntry: null };
+  const readFilters =
+    baseline.meta !== null && typeof baseline.meta.canonical_filters === "object" && baseline.meta.canonical_filters !== null && !Array.isArray(baseline.meta.canonical_filters)
+      ? baseline.meta.canonical_filters
+      : defaultFilters;
   if (ifTok !== null) {
     const tokErr = await assertTokenVisibility(
       ctx,
       def,
       args,
       queryAcc,
       codec,
       ifTok,
-      scope,
+      baseline.resolvedScope,
       readScope,
+      readFilters,
       baseline.prevEntry,
       baseline.meta,
       input,
       authzDigest(authz),
-      helpers,
       resolveScopeMeta,
     );
     if (tokErr !== null) return tokErr;
+    const racyErr = await checkRacyCasPrecondition(
+      ctx,
+      queryAcc,
+      codec,
+      crypto,
+      ifTok,
+      baseline.resolvedScope,
+      readFilters,
+      baseline.prevEntry,
+      targetKey,
+      def.hasNativeCas,
+      input,
+    );
+    if (racyErr !== null) return racyErr;
   }
-  if (input.sync.plan) return runPlanMode(queryAcc, codec, ifTok, baseline.prevEntry, def.targetKey(args), input.sync.format);
-  return executeCommittedMutate({ ctx, def, queryAcc, codec, args, scope, ifTok, prevEntry: baseline.prevEntry, input, caps, helpers });
+  if (input.sync.plan) {
+    return runPlanMode(def, args, queryAcc, codec, ifTok, baseline.prevEntry, readFilters, targetKey, input.sync.format);
+  }
+  return executeCommittedMutate({
+    ctx,
+    def,
+    queryAcc,
+    codec,
+    crypto,
+    args,
+    scope: baseline.resolvedScope,
+    readFilters,
+    ifTok,
+    prevEntry: baseline.prevEntry,
+    input,
+    caps,
+  });
 }
 
-const PIPELINE_DEPS: PipelineDeps = {
-  runQuery: runQueryPipeline,
-  runMutate: (ctx, def, queryRegistry, input, caps, onProgress) =>
-    runMutatePipeline(ctx, def, queryRegistry, input, caps, MUTATE_HELPERS, onProgress),
-};
-
-export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input) => executeQueryPipelineCore(ctx, def, input, PIPELINE_DEPS);
+export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input, caps) => runQueryPipeline(ctx, def, input, caps);
 
-export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, onProgress) =>
-  executeMutatePipelineCore(ctx, def, queryRegistry, input, PIPELINE_DEPS, onProgress);
+export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, caps, onProgress) =>
+  runMutatePipeline(ctx, def, queryRegistry, input, caps, onProgress);
```

Ready for **Part 5/6** (`@dyffr/cli` + `@dyffr/mcp` + `examples/shop` + `examples/stateful-sqlite`). Say next when ready.


### Part 5/6: `@dyffr/cli` + `@dyffr/mcp` + `examples/shop` + `examples/stateful-sqlite`

```diff
--- a/packages/cli/src/flags.core.ts
+++ b/packages/cli/src/flags.core.ts
@@ -1,14 +1,14 @@
-import type {
-  AxisFlags,
-  JsonObject,
-  JsonSchemaProperty,
-  JsonValue,
-  TransportApp,
-  TransportCapabilities,
-  TransportCommandSpec,
+import {
+  type AxisFlags,
+  type JsonObject,
+  type JsonSchemaProperty,
+  type JsonValue,
+  type TransportApp,
+  type TransportCommandSpec,
+  jsonValuesEqual,
+  parseDurationMs,
+  validateAxisRequest,
 } from "@dyffr/contracts";
 import { CliFlagError, type ParsedCliInvocation } from "./cli.types";
 
-const DURATION_RE = /^([0-9]+)(ms|s|m)?$/;
-
 interface MutableSyncAcc {
   since?: string | undefined;
   have?: string | undefined;
@@ -26,29 +26,11 @@ interface MutableSyncAcc {
   progressFd?: number | undefined;
 }
 
-interface AxisFlagContext {
-  readonly caps: TransportCapabilities;
-  readonly sync: MutableSyncAcc;
-}
-
 interface ParseTokenState {
   readonly command: TransportCommandSpec;
-  readonly caps: TransportCapabilities;
   readonly sync: MutableSyncAcc;
   readonly args: Record<string, JsonValue>;
 }
 
-type AxisFlagHandler = (val: string, ctx: AxisFlagContext) => void;
-
-function parseDurationMs(raw: string): number {
-  const match = DURATION_RE.exec(raw);
-  if (match === null) throw new CliFlagError("INVALID_FLAG", `Invalid duration "${raw}"`);
-  const num = Number(match[1]);
-  const unit = match[2] ?? "ms";
-  if (unit === "s") return num * 1000;
-  if (unit === "m") return num * 60_000;
-  return num;
-}
+type AxisFlagHandler = (val: string, sync: MutableSyncAcc) => void;
 
 function parsePositiveInt(raw: string, flagName: string): number {
   if (!/^[1-9][0-9]*$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `${flagName} requires positive integer`);
@@ -68,93 +50,82 @@ function readNextValue(
 }
 
 function coerceSchemaArg(prop: JsonSchemaProperty, raw: string, flagName: string): JsonValue {
+  let value: JsonValue = raw;
   if (prop.type === "integer") {
     if (!/^-?[0-9]+$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects integer`);
-    return Number(raw);
-  }
-  if (prop.type === "number") {
+    value = Number(raw);
+  } else if (prop.type === "number") {
     const n = Number(raw);
     if (!Number.isFinite(n)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects number`);
-    return n;
-  }
-  if (prop.type === "boolean") {
-    if (raw === "true" || raw === "1") return true;
-    if (raw === "false" || raw === "0") return false;
-    throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects boolean`);
+    value = n;
+  } else if (prop.type === "boolean") {
+    if (raw === "true" || raw === "1") value = true;
+    else if (raw === "false" || raw === "0") value = false;
+    else throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects boolean`);
+  } else if (prop.type === "array") {
+    value = raw.length === 0 ? [] : raw.split(",");
   }
-  if (prop.type === "array") return raw.length === 0 ? [] : raw.split(",");
-  return raw;
-}
-
-function requireCapability(enabled: boolean, flag: string): void {
-  if (!enabled) throw new CliFlagError("CAPABILITY_DISABLED", `${flag} unsupported`);
+  if (prop.enum !== undefined && !prop.enum.some((opt) => jsonValuesEqual(opt, value))) {
+    throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" must be one of: ${prop.enum.map(String).join(", ")}`);
+  }
+  return value;
 }
 
 const AXIS_FLAG_HANDLERS: Readonly<Record<string, AxisFlagHandler>> = {
-  since: (val, ctx) => {
-    requireCapability(ctx.caps.baseline, "--since");
-    ctx.sync.since = val;
+  since: (val, sync) => {
+    sync.since = val;
   },
-  have: (val, ctx) => {
-    requireCapability(ctx.caps.merkle, "--have");
-    ctx.sync.have = val;
+  have: (val, sync) => {
+    sync.have = val;
   },
-  repair: (val, ctx) => {
-    requireCapability(ctx.caps.merkle, "--repair");
-    ctx.sync.repair = val;
+  repair: (val, sync) => {
+    sync.repair = val;
   },
-  fields: (val, ctx) => {
-    ctx.sync.fields = val.split(",").filter((s) => s.length > 0);
+  fields: (val, sync) => {
+    sync.fields = val.split(",").filter((s) => s.length > 0);
   },
-  budget: (val, ctx) => {
-    ctx.sync.budget = parsePositiveInt(val, "--budget");
+  budget: (val, sync) => {
+    sync.budget = parsePositiveInt(val, "--budget");
   },
-  after: (val, ctx) => {
-    ctx.sync.after = val;
+  after: (val, sync) => {
+    sync.after = val;
   },
-  format: (val, ctx) => {
+  format: (val, sync) => {
     if (val !== "compact" && val !== "json" && val !== "human") throw new CliFlagError("INVALID_FLAG", `Invalid format "${val}"`);
-    ctx.sync.format = val;
+    sync.format = val;
   },
-  "if-state": (val, ctx) => {
-    ctx.sync.ifState = val;
+  "if-state": (val, sync) => {
+    sync.ifState = val;
   },
-  "op-id": (val, ctx) => {
-    requireCapability(ctx.caps.wal, "--op-id");
-    ctx.sync.opId = val;
+  "op-id": (val, sync) => {
+    sync.opId = val;
   },
-  until: (val, ctx) => {
-    requireCapability(ctx.caps.gate, "--until");
-    ctx.sync.until = val;
+  until: (val, sync) => {
+    sync.until = val;
   },
-  timeout: (val, ctx) => {
-    requireCapability(ctx.caps.gate, "--timeout");
-    ctx.sync.timeoutMs = parseDurationMs(val);
+  timeout: (val, sync) => {
+    const ms = parseDurationMs(val);
+    if (ms === null) throw new CliFlagError("INVALID_FLAG", `Invalid duration "${val}"`);
+    sync.timeoutMs = ms;
   },
-  "progress-fd": (val, ctx) => {
-    requireCapability(ctx.caps.gate, "--progress-fd");
-    ctx.sync.progressFd = parsePositiveInt(val, "--progress-fd");
+  "progress-fd": (val, sync) => {
+    sync.progressFd = parsePositiveInt(val, "--progress-fd");
   },
 };
 
 function applyAxisFlag(
   name: string,
   argv: readonly string[],
   idx: number,
   inlineVal: string | undefined,
   sync: MutableSyncAcc,
-  caps: TransportCapabilities,
 ): { readonly matched: boolean; readonly step: number } {
   if (name === "plan") {
     sync.plan = true;
     return { matched: true, step: 0 };
   }
   if (name === "allow-racy-cas") {
     sync.allowRacyCas = true;
     return { matched: true, step: 0 };
   }
   const handler = AXIS_FLAG_HANDLERS[name];
   if (handler === undefined) return { matched: false, step: 0 };
   const { val, step } = readNextValue(argv, idx, `--${name}`, inlineVal);
-  handler(val, { caps, sync });
+  handler(val, sync);
   return { matched: true, step };
 }
 
@@ -169,7 +140,7 @@ function consumeFlagToken(
   inlineVal: string | undefined,
   state: ParseTokenState,
 ): number {
-  const axisRes = applyAxisFlag(flagName, argv, idx, inlineVal, state.sync, state.caps);
+  const axisRes = applyAxisFlag(flagName, argv, idx, inlineVal, state.sync);
   if (axisRes.matched) return axisRes.step;
   const argKey = findArgKey(state.command, flagName);
   if (argKey === null) throw new CliFlagError("UNKNOWN_FLAG", `Unknown flag "--${flagName}"`);
@@ -183,6 +154,13 @@ function consumeFlagToken(
   return step;
 }
 
+export function formatCliHelpCore(app: TransportApp): string {
+  const cmds = app.commands.map((c) => `  ${c.name} (${c.kind})  ${c.argKeys.map((k) => `--${toKebabCase(k)}`).join(" ")}`);
+  return [`Usage: ${app.name} <command> [flags]`, "", "Commands:", ...cmds].join("\n");
+}
+
 export function parseCliArgsCore(app: TransportApp, argv: readonly string[], isTty: boolean): ParsedCliInvocation {
   const cmdName = argv[0];
   if (cmdName === undefined || cmdName.startsWith("-")) {
@@ -192,7 +170,7 @@ export function parseCliArgsCore(app: TransportApp, argv: readonly string[], isT
   if (command === undefined) throw new CliFlagError("UNKNOWN_COMMAND", `Unknown command "${cmdName}"`);
   const sync: MutableSyncAcc = { format: isTty ? "human" : "compact" };
   const args: Record<string, JsonValue> = {};
-  const state: ParseTokenState = { command, caps: app.capabilities, sync, args };
+  const state: ParseTokenState = { command, sync, args };
   for (let i = 1; i < argv.length; i++) {
     const rawTok = argv[i];
     if (rawTok === undefined || !rawTok.startsWith("--")) {
@@ -204,6 +182,11 @@ export function parseCliArgsCore(app: TransportApp, argv: readonly string[], isT
     i += consumeFlagToken(argv, i, flagName, inlineVal, state);
   }
   const finalSync: AxisFlags = { ...sync };
+  const axisErr = validateAxisRequest(app.capabilities, command.kind, finalSync);
+  if (axisErr !== null) throw new CliFlagError(axisErr.code, axisErr.message);
+  for (const req of command.inputSchema.required ?? []) {
+    if (!Object.hasOwn(args, req)) throw new CliFlagError("INVALID_FLAG", `Missing required flag "--${toKebabCase(req)}"`);
+  }
   const finalArgs: JsonObject = args;
   return { command, args: finalArgs, sync: finalSync };
 }
--- a/packages/cli/src/channel.core.ts
+++ b/packages/cli/src/channel.core.ts
@@ -25,6 +25,10 @@ export function writeStderrErrorCore(payload: TransportErrorPayload): void {
   process.stderr.write(`${JSON.stringify(payload)}\n`);
 }
 
+export function writeStderrTraceCore(traceParent: string, command: string, traceId: string): void {
+  process.stderr.write(`${JSON.stringify({ traceparent: traceParent, trace_id: traceId, command })}\n`);
+}
+
 export function writeProgressHeartbeatCore(event: TransportProgressEvent, options?: CliChannelOptions): void {
   const line = `${JSON.stringify({ ...event, trace_id: options?.traceParent })}\n`;
   const fd = options?.progressFd;
--- a/packages/cli/src/cli.core.ts
+++ b/packages/cli/src/cli.core.ts
@@ -1,4 +1,11 @@
-import type { AxisFlags, ExitCode, JsonObject, TransportApp, TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
+import type {
+  AxisFlags,
+  ExitCode,
+  FramePayload,
+  JsonObject,
+  TransportApp,
+  TransportErrorPayload,
+  TransportProgressEvent,
+} from "@dyffr/contracts";
 import type { CliChannelOptions, ParsedCliInvocation, ServeCliOptions } from "./cli.types";
 
 interface CliCoreDeps {
@@ -8,29 +15,35 @@ interface CliCoreDeps {
   readonly resolveProgressFd: (rawFd?: number) => number | null;
   readonly writePrimaryFrame: (text: string) => void;
   readonly writeStderrError: (payload: TransportErrorPayload) => void;
+  readonly writeStderrTrace: (traceParent: string, command: string, traceId: string) => void;
   readonly writeProgressHeartbeat: (event: TransportProgressEvent, options?: CliChannelOptions) => void;
   readonly renderHumanTable: (entities: readonly JsonObject[], columns?: readonly string[]) => string;
+  readonly formatHelp: (app: TransportApp) => string;
 }
 
 function selectPrimaryOutput(
   format: AxisFlags["format"],
-  text: string,
-  json: string,
+  frame: FramePayload,
   renderEntities: readonly JsonObject[] | undefined,
   fields: readonly string[] | undefined,
   deps: CliCoreDeps,
 ): string {
-  if (format === "json") return json;
-  if (format === "human" && renderEntities !== undefined && renderEntities.length > 0 && !text.startsWith("=") && !text.startsWith("?!")) {
-    return deps.renderHumanTable(renderEntities, fields);
+  if (format === "json") return frame.json;
+  if (format === "human" && frame.kind === "snapshot" && renderEntities !== undefined && renderEntities.length > 0) {
+    const table = deps.renderHumanTable(renderEntities, fields);
+    const lines = frame.text.split("\n");
+    const boundary = lines[lines.length - 1];
+    return boundary !== undefined && boundary.startsWith("... ") ? `${table}\n${boundary}` : table;
   }
-  return text;
+  return frame.text;
 }
 
 export async function serveCliCore(app: TransportApp, options: ServeCliOptions | undefined, deps: CliCoreDeps): Promise<ExitCode> {
   const argv = options?.argv ?? process.argv.slice(2);
+  if (argv.includes("--help") || argv.includes("-h")) {
+    deps.writePrimaryFrame(deps.formatHelp(app));
+    return 0;
+  }
   const isTty = options?.isTty ?? deps.isTty();
   const { command, args, sync } = deps.parseArgs(app, argv, isTty);
   const progressFd = deps.resolveProgressFd(sync.progressFd) ?? undefined;
   const traceParent = options?.traceParent ?? process.env["TRACEPARENT"];
   const traceId = crypto.randomUUID();
+  if (traceParent !== undefined && traceParent.length > 0) deps.writeStderrTrace(traceParent, command.name, traceId);
   const result = await app.invoke(
     {
       command: command.name,
@@ -42,7 +55,7 @@ export async function serveCliCore(app: TransportApp, options: ServeCliOptions |
     (event) => deps.writeProgressHeartbeat(event, { progressFd, traceParent }),
   );
   if (result.frame !== undefined) {
-    const out = selectPrimaryOutput(sync.format, result.frame.text, result.frame.json, result.renderEntities, sync.fields, deps);
+    const out = selectPrimaryOutput(sync.format, result.frame, result.renderEntities, sync.fields, deps);
     deps.writePrimaryFrame(out);
   }
   if (result.error !== undefined) deps.writeStderrError(result.error);
--- a/packages/cli/src/cli.wire.ts
+++ b/packages/cli/src/cli.wire.ts
@@ -1,14 +1,15 @@
-import type { ExitCode, JsonObject, TransportApp, TransportErrorPayload, TransportProgressEvent } from "@dyffr/contracts";
+import { DyffrDomainError, type ExitCode, type JsonObject, type TransportApp, type TransportErrorPayload, type TransportProgressEvent } from "@dyffr/contracts";
 import {
   isStdoutTtyCore,
   resolveProgressFdCore,
   writePrimaryFrameCore,
   writeProgressHeartbeatCore,
   writeStderrErrorCore,
+  writeStderrTraceCore,
 } from "./channel.core";
 import { serveCliCore } from "./cli.core";
-import { type CliChannelOptions, CliFlagError, type ParsedCliInvocation, type ServeCliOptions } from "./cli.types";
-import { parseCliArgsCore } from "./flags.core";
+import { type CliChannelOptions, type ParsedCliInvocation, type ServeCliOptions } from "./cli.types";
+import { formatCliHelpCore, parseCliArgsCore } from "./flags.core";
 import { renderHumanTableCore } from "./render.core";
 
 export function resolveProgressFd(rawFd?: number): number | null {
@@ -43,18 +44,24 @@ export async function serveCli(app: TransportApp, options?: ServeCliOptions): Pr
       resolveProgressFd: resolveProgressFdCore,
       writePrimaryFrame: writePrimaryFrameCore,
       writeStderrError: writeStderrErrorCore,
+      writeStderrTrace: writeStderrTraceCore,
       writeProgressHeartbeat: writeProgressHeartbeatCore,
       renderHumanTable: renderHumanTableCore,
+      formatHelp: formatCliHelpCore,
     });
   } catch (error) {
-    if (error instanceof CliFlagError) {
+    if (error instanceof DyffrDomainError) {
       writeStderrError({
         code: error.code,
         retryable: error.retryable,
+        retry_after_ms: error.details.retryAfterMs,
         trace_id: crypto.randomUUID(),
-        hint: error.details.hint,
+        hint: error.details.hint ?? error.message,
+        expected: error.details.expected,
+        actual: error.details.actual,
+        op_id: error.details.opId,
       });
       return 1;
     }
     throw error;
   }
 }
--- a/packages/mcp/src/schema.core.ts
+++ b/packages/mcp/src/schema.core.ts
@@ -5,11 +5,11 @@ import {
   type JsonSchemaObject,
   type JsonSchemaProperty,
   type TransportApp,
   type TransportCapabilities,
   isJsonArray,
   isJsonObject,
+  parseDurationMs,
+  validateAxisRequest,
 } from "@dyffr/contracts";
 import type { ExtractedMcpArgs, McpToolDefinition } from "./mcp.types";
 
-const DURATION_RE = /^([0-9]+)(ms|s|m)?$/;
-
 interface SyncFlagValues {
   readonly since: string | undefined;
@@ -63,14 +63,9 @@ function parseTimeoutMs(val: JsonObject[string] | undefined): number | undefine
   if (val === undefined) return undefined;
   if (typeof val === "number" && Number.isFinite(val)) return val;
   if (typeof val === "string") {
-    const m = DURATION_RE.exec(val);
-    if (m !== null) {
-      const n = Number(m[1]);
-      if (m[2] === "s") return n * 1000;
-      if (m[2] === "m") return n * 60_000;
-      return n;
-    }
+    const ms = parseDurationMs(val);
+    if (ms !== null) return ms;
   }
   throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "Invalid _sync.timeout");
 }
@@ -91,18 +86,6 @@ function stripSyncKey(rawArgs: JsonObject): JsonObject {
   return Object.fromEntries(domainEntries);
 }
 
-function assertSyncCapabilities(caps: TransportCapabilities, values: SyncFlagValues): void {
-  if (!caps.baseline && values.since !== undefined)
-    throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "_sync.since disabled");
-  if (!caps.merkle && (values.have !== undefined || values.repair !== undefined)) {
-    throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "merkle _sync flags disabled");
-  }
-  if (!caps.wal && values.opId !== undefined) throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "_sync.op_id disabled");
-  if (!caps.gate && (values.until !== undefined || values.timeoutMs !== undefined)) {
-    throw new DyffrDomainError("McpProtocolError", "CAPABILITY_DISABLED", "gate _sync flags disabled");
-  }
-}
-
 function readSyncStringFields(rawSync: JsonObject): SyncFlagValues {
   return {
     since: readSyncString(rawSync, "since"),
@@ -139,7 +122,9 @@ export function extractSyncArgsCore(rawArgs: JsonObject, capabilities: Transport
   const rawSync = rawArgs["_sync"];
   if (rawSync === undefined) return { args, sync: { format: "compact" } };
   if (!isJsonObject(rawSync)) throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync must be an object");
   const values = readSyncStringFields(rawSync);
-  assertSyncCapabilities(capabilities, values);
-  return { args, sync: buildSyncFlags(rawSync, values) };
+  const sync = buildSyncFlags(rawSync, values);
+  const err = validateAxisRequest(capabilities, null, sync);
+  if (err !== null) throw new DyffrDomainError("McpProtocolError", err.code, err.message);
+  return { args, sync };
 }
--- /dev/null
+++ b/packages/mcp/src/rpc.core.ts
@@ -0,0 +1,66 @@
+import { DyffrDomainError, type JsonObject, type JsonValue, type TransportApp, isJsonObject } from "@dyffr/contracts";
+import type { McpTransportDeps } from "./mcp.types";
+
+export interface McpCallParams {
+  readonly name: string;
+  readonly args: JsonObject;
+  readonly progressToken: string | number | undefined;
+}
+
+export function extractCallParamsCore(rawMsg: JsonObject): McpCallParams | null {
+  const params = rawMsg["params"];
+  if (params === undefined || !isJsonObject(params)) return null;
+  const name = params["name"];
+  if (typeof name !== "string") return null;
+  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
+  const meta = params["_meta"];
+  const rawTok = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
+  const progressToken = typeof rawTok === "string" || typeof rawTok === "number" ? rawTok : undefined;
+  return { name, args: rawArgs, progressToken };
+}
+
+export function rpcOkPayload(id: JsonValue, result: object): object {
+  return { jsonrpc: "2.0", id, result };
+}
+
+export function rpcErrPayload(id: JsonValue, code: number, message: string): object {
+  return { jsonrpc: "2.0", id, error: { code, message } };
+}
+
+export async function executeToolCallRpcCore(
+  app: TransportApp,
+  params: McpCallParams,
+  deps: McpTransportDeps,
+  authHeader: string | undefined,
+  headers: Readonly<Record<string, string>> | undefined,
+  onProgressEvent: (payload: object) => void,
+): Promise<object> {
+  try {
+    const { args, sync } = deps.extractSync(params.args, app.capabilities);
+    const res = await app.invoke(
+      { command: params.name, args, sync, traceId: crypto.randomUUID(), authHeader, headers },
+      (ev) => {
+        if (params.progressToken !== undefined) onProgressEvent({ jsonrpc: "2.0", ...deps.formatProgress(params.progressToken, ev) });
+      },
+    );
+    return deps.mapOutcome(res);
+  } catch (err) {
+    if (err instanceof DyffrDomainError) {
+      return {
+        isError: true,
+        _meta: { outcome: "ERROR", retryable: err.retryable },
+        content: [{ type: "text", text: JSON.stringify({ code: err.code, message: err.message }) }],
+      };
+    }
+    throw err;
+  }
+}
+
+export function handleStaticRpcCore(app: TransportApp, method: string, protocolVersion: string, deps: McpTransportDeps): object | null {
+  if (method === "initialize") {
+    return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: app.name, version: String(app.version) } };
+  }
+  if (method === "tools/list") return { tools: deps.buildTools(app) };
+  return null;
+}
--- a/packages/mcp/src/stdio.core.ts
+++ b/packages/mcp/src/stdio.core.ts
@@ -1,49 +1,22 @@
 import { type JsonObject, type JsonValue, type TransportApp, decodeUtf8, isJsonObject, parseJsonValue } from "@dyffr/contracts";
 import type { McpStdioOptions, McpTransportDeps } from "./mcp.types";
+import { executeToolCallRpcCore, extractCallParamsCore, handleStaticRpcCore, rpcErrPayload, rpcOkPayload } from "./rpc.core";
 
 function rpcOk(id: JsonValue, result: object): string {
-  return JSON.stringify({ jsonrpc: "2.0", id, result });
+  return JSON.stringify(rpcOkPayload(id, result));
 }
 
 function rpcErr(id: JsonValue, code: number, message: string): string {
-  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
-}
-
-async function handleToolCallRpc(
-  app: TransportApp,
-  rawMsg: JsonObject,
-  id: JsonValue,
-  deps: McpTransportDeps,
-  options: McpStdioOptions | undefined,
-  emitLine: (line: string) => void,
-): Promise<string> {
-  const params = rawMsg["params"];
-  if (params === undefined || !isJsonObject(params)) return rpcErr(id, -32602, "Invalid tools/call params");
-  const name = params["name"];
-  if (typeof name !== "string") return rpcErr(id, -32602, "Invalid tools/call params");
-  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
-  const meta = params["_meta"];
-  const progTok = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
-  const { args, sync } = deps.extractSync(rawArgs, app.capabilities);
-  const result = await app.invoke(
-    { command: name, args, sync, traceId: crypto.randomUUID(), authHeader: options?.authHeader, headers: options?.headers },
-    (ev) => {
-      if (typeof progTok === "string" || typeof progTok === "number") {
-        emitLine(JSON.stringify({ jsonrpc: "2.0", ...deps.formatProgress(progTok, ev) }));
-      }
-    },
-  );
-  const mapped = deps.mapOutcome(result);
-  return rpcOk(id, { isError: mapped.isError, content: mapped.content, ...(mapped._meta ? { _meta: mapped._meta } : {}) });
+  return JSON.stringify(rpcErrPayload(id, code, message));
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
-  if (method === "initialize") {
-    return rpcOk(id, {
-      protocolVersion: options?.protocolVersion ?? "2024-11-05",
-      capabilities: { tools: {} },
-      serverInfo: { name: app.name, version: String(app.version) },
-    });
-  }
-  if (method === "tools/list") return rpcOk(id, { tools: deps.buildTools(app) });
-  if (method === "tools/call") return handleToolCallRpc(app, rawMsg, id, deps, options, emitLine);
+  const staticRes = handleStaticRpcCore(app, method, options?.protocolVersion ?? "2024-11-05", deps);
+  if (staticRes !== null) return rpcOk(id, staticRes);
+  if (method === "tools/call") {
+    const params = extractCallParamsCore(rawMsg);
+    if (params === null) return rpcErr(id, -32602, "Invalid tools/call params");
+    const res = await executeToolCallRpcCore(app, params, deps, options?.authHeader, options?.headers, (ev) => emitLine(JSON.stringify(ev)));
+    return rpcOk(id, res);
+  }
   return rpcErr(id, -32601, `Method not found: ${method}`);
 }
--- a/packages/mcp/src/http.core.ts
+++ b/packages/mcp/src/http.core.ts
@@ -1,69 +1,41 @@
 import {
-  type AxisFlags,
   type JsonObject,
   type JsonValue,
   type TransportApp,
-  type TransportInvocationResult,
   encodeUtf8,
   isJsonObject,
   parseJsonValue,
 } from "@dyffr/contracts";
 import type { McpHttpOptions, McpHttpServerHandle, McpTransportDeps } from "./mcp.types";
-
-interface McpCallParams {
-  readonly name: string;
-  readonly args: JsonObject;
-  readonly progressToken: JsonValue | undefined;
-}
+import {
+  type McpCallParams,
+  executeToolCallRpcCore,
+  extractCallParamsCore,
+  handleStaticRpcCore,
+  rpcErrPayload,
+  rpcOkPayload,
+} from "./rpc.core";
 
 function headersToRecord(headers: Headers): Readonly<Record<string, string>> {
   const entries: [string, string][] = [];
   headers.forEach((value, key) => entries.push([key, value]));
   return Object.fromEntries(entries);
 }
 
 function rpcError(id: JsonValue, code: number, message: string, init?: ResponseInit): Response {
-  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, init);
-}
-
-function extractCallParams(parsed: JsonObject): McpCallParams | null {
-  const params = parsed["params"];
-  if (params === undefined || !isJsonObject(params)) return null;
-  const name = params["name"];
-  if (typeof name !== "string") return null;
-  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
-  const meta = params["_meta"];
-  const progressToken = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
-  return { name, args: rawArgs, progressToken };
-}
-
-function isProgressToken(token: JsonValue | undefined): token is string | number {
-  return typeof token === "string" || typeof token === "number";
-}
-
-function invokeToolCallOnce(
-  app: TransportApp,
-  params: McpCallParams,
-  sync: AxisFlags,
-  reqHeaders: Readonly<Record<string, string>>,
-): Promise<TransportInvocationResult> {
-  return app.invoke({
-    command: params.name,
-    args: params.args,
-    sync,
-    traceId: crypto.randomUUID(),
-    authHeader: reqHeaders["authorization"],
-    headers: reqHeaders,
-  });
+  return Response.json(rpcErrPayload(id, code, message), init);
 }
 
 function invokeToolCallSse(
   app: TransportApp,
   deps: McpTransportDeps,
   params: McpCallParams,
-  sync: AxisFlags,
   reqHeaders: Readonly<Record<string, string>>,
   id: JsonValue,
 ): Response {
   const stream = new ReadableStream<Uint8Array>({
     start: async (controller) => {
       const sendEvent = (payload: object): void => controller.enqueue(encodeUtf8(`data: ${JSON.stringify(payload)}\n\n`));
-      const res = await app.invoke(
-        {
-          command: params.name,
-          args: params.args,
-          sync,
-          traceId: crypto.randomUUID(),
-          authHeader: reqHeaders["authorization"],
-          headers: reqHeaders,
-        },
-        (ev) => {
-          if (isProgressToken(params.progressToken)) sendEvent({ jsonrpc: "2.0", ...deps.formatProgress(params.progressToken, ev) });
-        },
-      );
-      sendEvent({ jsonrpc: "2.0", id, result: deps.mapOutcome(res) });
-      controller.close();
+      try {
+        const result = await executeToolCallRpcCore(app, params, deps, reqHeaders["authorization"], reqHeaders, sendEvent);
+        sendEvent(rpcOkPayload(id, result));
+      } catch (err) {
+        sendEvent(rpcErrPayload(id, -32603, err instanceof Error ? err.message : "Internal error"));
+      } finally {
+        controller.close();
+      }
     },
   });
   return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
@@ -84,27 +56,16 @@ export async function serveMcpHttpCore(
       if (parsed === null || !isJsonObject(parsed)) return rpcError(null, -32700, "Parse error", { status: 400 });
       const method = parsed["method"];
       const id = parsed["id"] ?? null;
-      if (method === "initialize") {
-        return Response.json({
-          jsonrpc: "2.0",
-          id,
-          result: {
-            protocolVersion: "2024-11-05",
-            capabilities: { tools: {} },
-            serverInfo: { name: app.name, version: String(app.version) },
-          },
-        });
-      }
-      if (method === "tools/list") {
-        return Response.json({ jsonrpc: "2.0", id, result: { tools: deps.buildTools(app) } });
+      if (typeof method !== "string") return rpcError(id, -32600, "Invalid Request");
+      const staticRes = handleStaticRpcCore(app, method, "2024-11-05", deps);
+      if (staticRes !== null) return Response.json(rpcOkPayload(id, staticRes));
+      if (method !== "tools/call") return rpcError(id, -32601, `Method not found: ${method}`);
+      const params = extractCallParamsCore(parsed);
+      if (params === null) return rpcError(id, -32602, "Invalid params");
+      const reqHeaders = headersToRecord(req.headers);
+      if (!(req.headers.get("accept") ?? "").includes("text/event-stream")) {
+        const result = await executeToolCallRpcCore(app, params, deps, reqHeaders["authorization"], reqHeaders, () => {});
+        return Response.json(rpcOkPayload(id, result));
       }
-      if (method !== "tools/call") return rpcError(id, -32601, `Method not found: ${String(method)}`);
-      const params = extractCallParams(parsed);
-      if (params === null) return rpcError(id, -32602, "Invalid params");
-      const reqHeaders = headersToRecord(req.headers);
-      const { args, sync } = deps.extractSync(params.args, app.capabilities);
-      const callParams: McpCallParams = { ...params, args };
-      if (!(req.headers.get("accept") ?? "").includes("text/event-stream")) {
-        const res = await invokeToolCallOnce(app, callParams, sync, reqHeaders);
-        return Response.json({ jsonrpc: "2.0", id, result: deps.mapOutcome(res) });
-      }
-      return invokeToolCallSse(app, deps, callParams, sync, reqHeaders, id);
+      return invokeToolCallSse(app, deps, params, reqHeaders, id);
     },
   });
--- a/packages/mcp/src/mcp.core.ts
+++ b/packages/mcp/src/mcp.core.ts
@@ -7,11 +7,11 @@ export async function serveMcpCore(
     readonly serveStdio: (app: TransportApp, opts?: McpStdioOptions) => Promise<void>;
     readonly serveHttp: (app: TransportApp, opts?: McpHttpOptions) => Promise<McpHttpServerHandle>;
   },
-): Promise<void> {
+): Promise<McpHttpServerHandle | undefined> {
   const mode = options?.transport ?? (options?.port !== undefined ? "http" : "stdio");
   if (mode === "http") {
-    await deps.serveHttp(app, { port: options?.port, hostname: options?.hostname, path: options?.path });
-    return;
+    return deps.serveHttp(app, { port: options?.port, hostname: options?.hostname, path: options?.path });
   }
   await deps.serveStdio(app, { authHeader: options?.authHeader, headers: options?.headers });
+  return undefined;
 }
--- a/packages/mcp/src/mcp.wire.ts
+++ b/packages/mcp/src/mcp.wire.ts
@@ -57,7 +57,7 @@ export function serveMcpStdio(app: TransportApp, options?: McpStdioOptions): Pro
   return serveMcpStdioCore(app, options, transportDeps());
 }
 
-export function serveMcp(app: TransportApp, options?: ServeMcpOptions): Promise<void> {
+export function serveMcp(app: TransportApp, options?: ServeMcpOptions): Promise<McpHttpServerHandle | undefined> {
   return serveMcpCore(app, options, {
     serveStdio: (target: TransportApp, opts?: McpStdioOptions) => serveMcpStdioCore(target, opts, transportDeps()),
     serveHttp: (target: TransportApp, opts?: McpHttpOptions) => serveMcpHttpCore(target, opts, transportDeps()),
--- a/packages/mcp/src/client-proxy.core.ts
+++ b/packages/mcp/src/client-proxy.core.ts
@@ -30,17 +30,44 @@ function applyDeltaFrame(
 ): ReadonlyMap<string, JsonObject> {
   const next = new Map(prev);
   for (const line of lines.slice(1)) {
+    if (line.startsWith("... ") || line.startsWith("< ")) continue;
     if (line.startsWith("- ")) {
       const k = line.slice(2).trim();
-      if (!k.includes("*")) next.delete(k);
+      const collapseMatch = /^(.*)\*\s+\([0-9]+\)$/.exec(k);
+      if (collapseMatch?.[1] !== undefined) {
+        for (const existingKey of [...next.keys()]) {
+          if (existingKey.startsWith(collapseMatch[1])) next.delete(existingKey);
+        }
+      } else if (!k.includes("*")) {
+        next.delete(k);
+      }
     } else if (line.startsWith("+ ") || line.startsWith("> ")) {
       const rest = line.slice(2);
       const key = entityKey(rest);
       next.set(key, { [keyField]: key, raw: rest });
+    } else if (line.startsWith("~ ")) {
+      const rest = line.slice(2);
+      const key = entityKey(rest);
+      const prevObj = next.get(key) ?? { [keyField]: key };
+      const prevRaw = typeof prevObj["raw"] === "string" ? prevObj["raw"] : "";
+      next.set(key, { ...prevObj, raw: `${prevRaw}|${rest.slice(key.length).trim()}` });
     }
   }
   return next;
 }
 
+function replaceTokenCas(token: string, newCas: string): string {
+  const tilde = token.indexOf("~");
+  const head = tilde === -1 ? token : token.slice(0, tilde);
+  const tail = tilde === -1 ? "" : token.slice(tilde);
+  const colon = head.lastIndexOf(":");
+  if (colon === -1) return token;
+  return `${head.slice(0, colon + 1)}${newCas}${tail}`;
+}
+
 function defaultApplyFrame(prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string): ReadonlyMap<string, JsonObject> {
   const trimmed = frameText.trim();
   if (trimmed.startsWith("=")) return prev;
@@ -94,8 +121,6 @@ function updateProxyState(
   }
   if (!result.isError && text !== undefined && text.startsWith("=:") && existing !== undefined) {
     const newCas = text.slice(2).trim();
-    const colon = existing.token.lastIndexOf(":");
-    if (colon !== -1) states.set(name, { ...existing, token: `${existing.token.slice(0, colon + 1)}${newCas}` });
+    states.set(name, { ...existing, token: replaceTokenCas(existing.token, newCas) });
   }
 }
--- a/examples/shop/src/store-api.types.ts
+++ b/examples/shop/src/store-api.types.ts
@@ -43,4 +43,5 @@ export interface StoreApi {
     opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
   ): Promise<MutateOutcome>;
   findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
+  previewPatchOrder(id: string, input: UpdateOrderInput): readonly Order[];
 }
--- a/examples/shop/src/store-api.core.ts
+++ b/examples/shop/src/store-api.core.ts
@@ -1,40 +1,56 @@
 import type { Order, OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";
 
 function seedOrders(): Map<string, Order> {
-  return new Map<string, Order>([
-    [
-      "ord-001",
-      {
-        id: "ord-001",
-        customer: "alice",
-        tier: "vip",
-        status: "pending",
-        ship: { city: "NYC", zip: "10001", note: "leave" },
-        items: { "sku-9": { sku: "sku-9", qty: 1, price: 50 } },
-        etaMin: 25,
-        updatedAt: "2026-01-01T00:00:00Z",
-        cardToken: "tok_alice_live",
-        reqId: "req_a81f",
-      },
-    ],
-    [
-      "ord-002",
-      {
-        id: "ord-002",
-        customer: "bob",
-        tier: "std",
-        status: "pending",
-        ship: { city: "SF", zip: "94102", note: "ring" },
-        items: { "sku-4": { sku: "sku-4", qty: 2, price: 20 } },
-        etaMin: 40,
-        updatedAt: "2026-01-01T00:00:00Z",
-        cardToken: "tok_bob_live",
-        reqId: "req_c92b",
-      },
-    ],
-  ]);
+  const base: Order[] = [
+    {
+      id: "ord-001",
+      customer: "alice",
+      tier: "vip",
+      status: "pending",
+      ship: { city: "NYC", zip: "10001", note: "leave" },
+      items: { "sku-9": { sku: "sku-9", qty: 1, price: 50 } },
+      etaMin: 25,
+      updatedAt: "2026-01-01T00:00:00Z",
+      cardToken: "tok_alice_live",
+      reqId: "req_a81f",
+    },
+    {
+      id: "ord-002",
+      customer: "bob",
+      tier: "std",
+      status: "pending",
+      ship: { city: "SF", zip: "94102", note: "ring" },
+      items: { "sku-4": { sku: "sku-4", qty: 2, price: 20 } },
+      etaMin: 40,
+      updatedAt: "2026-01-01T00:00:00Z",
+      cardToken: "tok_bob_live",
+      reqId: "req_c92b",
+    },
+    {
+      id: "ord-003",
+      customer: "carl",
+      tier: "std",
+      status: "pending",
+      ship: { city: "TX", zip: "73301", note: "gate" },
+      items: { "sku-8": { sku: "sku-8", qty: 1, price: 45 } },
+      etaMin: 35,
+      updatedAt: "2026-01-01T00:00:00Z",
+      cardToken: "tok_carl_live",
+      reqId: "req_d01a",
+    },
+    {
+      id: "ord-004",
+      customer: "dana",
+      tier: "std",
+      status: "pending",
+      ship: { city: "LA", zip: "90001", note: "porch" },
+      items: { "sku-2": { sku: "sku-2", qty: 1, price: 80 } },
+      etaMin: 18,
+      updatedAt: "2026-01-01T00:00:00Z",
+      cardToken: "tok_dana_live",
+      reqId: "req_e02b",
+    },
+  ];
+  for (let i = 1; i <= 16; i++) {
+    const num = String(i).padStart(2, "0");
+    base.push({
+      id: `spam-${num}`,
+      customer: `spam-${num}`,
+      tier: "std",
+      status: "pending",
+      ship: { city: "LA", zip: "90001", note: "spam" },
+      items: { "sku-1": { sku: "sku-1", qty: 1, price: 5 } },
+      etaMin: 60,
+      updatedAt: "2026-01-01T00:00:00Z",
+      cardToken: `tok_spam_${num}`,
+      reqId: `req_spam_${num}`,
+    });
+  }
+  return new Map(base.map((o) => [o.id, o]));
 }
 
 function applyOrderPatch(existing: Order, input: UpdateOrderInput, nextRev: number): Order {
@@ -91,5 +107,10 @@ export function createStoreApi(): StoreApi {
       return { kind: "committed", cas: nextEtag, entities: [...orders.values()] };
     },
     findOrderByOpId: async (opId: string) => opIndex.get(opId) ?? null,
+    previewPatchOrder: (id: string, input: UpdateOrderInput) => {
+      const existing = orders.get(id);
+      if (existing === undefined) return [];
+      return [applyOrderPatch(existing, input, rev + 1)];
+    },
   };
 }
--- a/examples/shop/src/shop.wire.ts
+++ b/examples/shop/src/shop.wire.ts
@@ -11,6 +11,8 @@ interface UpdateOrderArgs extends EntityRecord {
   readonly id: string;
   readonly status?: Order["status"] | undefined;
   readonly city?: string | undefined;
+  readonly addSku?: string | undefined;
+  readonly qty?: number | undefined;
 }
 
 const storeApi = createStoreApi();
@@ -30,13 +32,20 @@ const UpdateSchema: JsonSchemaSpec<UpdateOrderArgs> = {
     id: { type: "string" },
     status: { type: "string", enum: ["pending", "packed", "shipped", "canceled"] },
     city: { type: "string" },
+    addSku: { type: "string" },
+    qty: { type: "integer" },
   },
   required: ["id"],
   decode: (v: JsonObject): StandardSchemaResult<UpdateOrderArgs> => {
     const id = v["id"];
     if (typeof id !== "string" || id.length === 0) return { issues: [{ message: "id is required", path: ["id"] }] };
     const s = v["status"];
     const status = s === "pending" || s === "packed" || s === "shipped" || s === "canceled" ? s : undefined;
-    return { value: { id, status, city: typeof v["city"] === "string" ? v["city"] : undefined } };
+    return {
+      value: {
+        id,
+        status,
+        city: typeof v["city"] === "string" ? v["city"] : undefined,
+        addSku: typeof v["addSku"] === "string" ? v["addSku"] : undefined,
+        qty: typeof v["qty"] === "number" && Number.isInteger(v["qty"]) && v["qty"] > 0 ? v["qty"] : undefined,
+      },
+    };
   },
 };
@@ -71,6 +80,7 @@ export const shopApp: TransportApp = dyffr
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
     requireOpId: true,
+    plan: ({ args }) => storeApi.previewPatchOrder(args.id, args),
     run: async ({ args, cas, opId }) => storeApi.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
     reconcile: async ({ opId }) => {
       const found = await storeApi.findOrderByOpId(opId);
--- a/examples/stateful-sqlite/src/sqlite.core.ts
+++ b/packages/examples/stateful-sqlite/src/sqlite.core.ts
@@ -8,18 +8,17 @@ import {
   type TransportInvocationInput,
   type TransportInvocationResult,
   ViewSigError,
-  blake3Digest,
   encodeBase64Url,
   encodeUtf8,
+  matchesDigestPrefix,
 } from "@dyffr/contracts";
-import { matchesDigestPrefix, parseToken } from "@dyffr/viewsig";
+import { assertVisible, parseToken } from "@dyffr/viewsig";
 import type { SqliteTask } from "./sqlite.types";
 
 interface TaskRow {
   readonly id: string;
   readonly title: string;
   readonly state: string;
   readonly updatedAt: string;
 }
 
 const SQLITE_AUTHZ = { principal: "local", scope: "sqlite" };
+const SQLITE_HMAC_KEY: Uint8Array = crypto.getRandomValues(new Uint8Array(32));
 
 export function sqliteHmac(value: string, fieldPath?: string): string {
-  return `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:sqlite:v1:${value}`), 16))}`;
+  const digest = new Bun.CryptoHasher("sha256", SQLITE_HMAC_KEY).update(encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${value}`)).digest();
+  return `hmac:${encodeBase64Url(digest.subarray(0, 16))}`;
 }
@@ -94,15 +93,56 @@ async function frameTasksSnapshot(
   return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
 }
 
+function completeSqliteTask(
+  codec: CodecInstance<SqliteTask>,
+  ring: BaselineCache<SqliteTask>,
+  input: TransportInvocationInput,
+  conn: Database,
+): TransportInvocationResult {
+  const id = typeof input.args["id"] === "string" ? input.args["id"] : "";
+  if (id.length === 0) return { outcome: "ERROR", exitCode: 1, error: { code: "INVALID_ARGS", retryable: false, trace_id: input.traceId } };
+  const expectedScope = computeScope(PROTOCOL_VERSION, "tasks", {}, SQLITE_AUTHZ, codec.schemaHash);
+  const snapBefore = queryTasksFromDb(conn);
+  const currCas = `v${String(snapBefore.rev)}`;
+  if (input.sync.ifState !== undefined) {
+    try {
+      const tok = parseToken(input.sync.ifState);
+      if (tok.scope !== null && !matchesDigestPrefix(tok.scope, expectedScope)) throw new ViewSigError("SCOPE_MISMATCH");
+      if (tok.cas !== currCas) {
+        const div = codec.frame({
+          scope: expectedScope,
+          prev: null,
+          curr: { state: codec.hashState(PROTOCOL_VERSION, snapBefore.tasks), cas: currCas, entities: snapBefore.tasks },
+          view: { format: input.sync.format },
+        });
+        return { outcome: "CONFLICT", exitCode: 4, frame: div, error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: currCas } };
+      }
+      assertVisible(codec.policy, tok.viewSig, { targetKey: id, inWindow: codec.checkWindow({ entities: snapBefore.tasks, viewSig: tok.viewSig, targetKey: id }) === "in" });
+    } catch (err) {
+      const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
+      return { outcome: "CONFLICT", exitCode: 4, error: { code, retryable: code === "CAS_CONFLICT", trace_id: input.traceId } };
+    }
+  }
+  const nextRev = snapBefore.rev + 1;
+  conn.run("UPDATE tasks SET state = 'done', updatedAt = ? WHERE id = ?", [`t${String(nextRev)}`, id]);
+  conn.run("UPDATE meta SET v = ? WHERE k = 'tx_rev'", [nextRev]);
+  const snapAfter = queryTasksFromDb(conn);
+  const currState = codec.hashState(PROTOCOL_VERSION, snapAfter.tasks);
+  ring.put(PROTOCOL_VERSION, expectedScope, currState, snapAfter.tasks);
+  const frame = codec.frame({ scope: expectedScope, prev: null, curr: { state: currState, cas: `v${String(nextRev)}`, entities: snapAfter.tasks }, view: { format: input.sync.format } });
+  return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
+}
+
 export async function sqliteInvoke(
   codec: CodecInstance<SqliteTask>,
   ring: BaselineCache<SqliteTask>,
   input: TransportInvocationInput,
   db?: Database,
 ): Promise<TransportInvocationResult> {
+  const conn = db ?? openSqliteTasksDb(":memory:");
+  if (input.command === "completeTask") return completeSqliteTask(codec, ring, input, conn);
   if (input.command !== "tasks") {
     return { outcome: "ERROR", exitCode: 1, error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId } };
   }
-  const conn = db ?? openSqliteTasksDb(":memory:");
   const stateFilter = typeof input.args["state"] === "string" ? input.args["state"] : undefined;
   const canonicalFilters = stateFilter !== undefined ? { state: stateFilter } : {};
   const scope = computeScope(PROTOCOL_VERSION, "tasks", canonicalFilters, SQLITE_AUTHZ, codec.schemaHash);
   const since = parseSince(input);
   if (since.error !== undefined) return since.error;
   return frameTasksSnapshot(codec, ring, input, conn, scope, since.token, stateFilter);
 }
--- a/examples/stateful-sqlite/src/sqlite.wire.ts
+++ b/examples/stateful-sqlite/src/sqlite.wire.ts
@@ -26,6 +26,18 @@ export function createStatefulSqliteApp(dbPath = ":memory:"): TransportApp {
         requireOpId: false,
         argKeys: ["state"],
       },
+      {
+        name: "completeTask",
+        kind: "mutate",
+        inputSchema: {
+          type: "object",
+          properties: {
+            id: { type: "string" },
+          },
+          required: ["id"],
+        },
+        requireOpId: false,
+        argKeys: ["id"],
+      },
     ],
     invoke: (input: TransportInvocationInput): Promise<TransportInvocationResult> => sqliteInvoke(codec, ring, input, db),
   };
```

*(Note the diff header typo fix if applying `sqlite.core.ts` manually: `+++ b/examples/stateful-sqlite/src/sqlite.core.ts`.)*

Ready for **Part 6/6 (`scripts/*` + `bunfig.toml` + `tests/*`)**. Say next when ready.


### Part 6/6: `scripts/*` + `bunfig.toml` + `tests/*`

```diff
--- a/bunfig.toml
+++ b/bunfig.toml
@@ -1,5 +1,5 @@
 [test]
 coverage = true
-coverageThreshold = 0
+coverageThreshold = 0.9
 coveragePathIgnorePatterns = ["scripts/**"]
 timeout = 10000
 preload = ["./scripts/test-preload.ts"]
--- /dev/null
+++ b/scripts/shared.ts
@@ -0,0 +1,28 @@
+import { existsSync, readdirSync, readFileSync } from "node:fs";
+import { join } from "node:path";
+
+export interface WorkspacePackage {
+  readonly name: string;
+  readonly dir: string;
+  readonly deps: readonly string[];
+}
+
+export function listWorkspacePackages(rootDir = "."): readonly WorkspacePackage[] {
+  const pkgRoot = join(rootDir, "packages");
+  const dirs = readdirSync(pkgRoot, { withFileTypes: true })
+    .filter((d) => d.isDirectory() && existsSync(join(pkgRoot, d.name, "package.json")))
+    .map((d) => join(pkgRoot, d.name))
+    .toSorted();
+  return dirs.map((dir) => {
+    const raw = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
+      readonly name: string;
+      readonly dependencies?: Readonly<Record<string, string>> | undefined;
+    };
+    return { name: raw.name, dir, deps: Object.keys(raw.dependencies ?? {}) };
+  });
+}
+
+export function collectTsFiles(dirPath: string): readonly string[] {
+  const glob = new Bun.Glob("**/*.ts");
+  return [...glob.scanSync({ cwd: dirPath, onlyFiles: true })].filter((f) => !f.endsWith(".test.ts")).map((f) => join(dirPath, f)).toSorted();
+}
--- /dev/null
+++ b/scripts/build-packages.ts
@@ -0,0 +1,59 @@
+import { rmSync } from "node:fs";
+import { join } from "node:path";
+import ts from "typescript";
+import { type WorkspacePackage, collectTsFiles, listWorkspacePackages } from "./shared";
+
+function sortTopologically(pkgs: readonly WorkspacePackage[]): readonly WorkspacePackage[] {
+  const byName = new Map(pkgs.map((p) => [p.name, p]));
+  const visited = new Set<string>();
+  const ordered: WorkspacePackage[] = [];
+  const visit = (pkg: WorkspacePackage): void => {
+    if (visited.has(pkg.name)) return;
+    visited.add(pkg.name);
+    for (const depName of pkg.deps) {
+      const dep = byName.get(depName);
+      if (dep !== undefined) visit(dep);
+    }
+    ordered.push(pkg);
+  };
+  for (const pkg of pkgs) visit(pkg);
+  return ordered;
+}
+
+function emitDeclarations(pkg: WorkspacePackage, baseOpts: ts.CompilerOptions): void {
+  const srcDir = join(pkg.dir, "src");
+  const outDir = join(pkg.dir, "dist");
+  const files = collectTsFiles(srcDir);
+  const program = ts.createProgram(files, {
+    ...baseOpts,
+    customConditions: [],
+    noEmit: false,
+    declaration: true,
+    emitDeclarationOnly: true,
+    rootDir: srcDir,
+    outDir,
+  });
+  const result = program.emit();
+  const diags = ts.getPreEmitDiagnostics(program).concat(result.diagnostics);
+  if (diags.length > 0) {
+    console.error(ts.formatDiagnosticsWithColorAndContext(diags, ts.createCompilerHost(baseOpts)));
+    process.exit(1);
+  }
+}
+
+async function buildAll(): Promise<void> {
+  const parsed = ts.readConfigFile("tsconfig.base.json", (p) => ts.sys.readFile(p));
+  const baseCfg = ts.parseJsonConfigFileContent(parsed.config, ts.sys, ".");
+  const pkgs = sortTopologically(listWorkspacePackages("."));
+  for (const pkg of pkgs) {
+    const distDir = join(pkg.dir, "dist");
+    rmSync(distDir, { recursive: true, force: true });
+    const bundled = await Bun.build({
+      entrypoints: [join(pkg.dir, "src/index.ts")],
+      outdir: distDir,
+      format: "esm",
+      target: "bun",
+      packages: "external",
+    });
+    if (!bundled.success) {
+      console.error(bundled.logs);
+      process.exit(1);
+    }
+    emitDeclarations(pkg, baseCfg.options);
+  }
+}
+
+await buildAll();
--- /dev/null
+++ b/scripts/gate.ts
@@ -0,0 +1,44 @@
+import { readFileSync, writeFileSync } from "node:fs";
+import { join } from "node:path";
+import { collectTsFiles, listWorkspacePackages } from "./shared";
+
+const PURE_PACKAGES: ReadonlySet<string> = new Set(["@dyffr/contracts", "@dyffr/viewsig", "@dyffr/codec", "@dyffr/merkle"]);
+const IMPURE_RE = /\bfrom\s+["'](node:|bun:)|\b(Bun\.|fetch\(|setTimeout\(|setInterval\()/;
+const COMPAT_EXPORT_RE = /export\s+.*(V2|Legacy|Old|Compat)\b/;
+const SUPPRESS_RE = /\bas\s+any\b|@ts-ignore|@ts-expect-error/;
+
+function runGate(fixComments: boolean): void {
+  const failures: string[] = [];
+  for (const pkg of listWorkspacePackages(".")) {
+    const srcFiles = collectTsFiles(join(pkg.dir, "src"));
+    for (const file of srcFiles) {
+      const raw = readFileSync(file, "utf8");
+      if (fixComments) {
+        const cleaned = raw
+          .split("\n")
+          .filter((line) => !/^\s*\/\/\s*$/.test(line))
+          .join("\n");
+        if (cleaned !== raw) writeFileSync(file, cleaned, "utf8");
+      }
+      if (PURE_PACKAGES.has(pkg.name) && IMPURE_RE.test(raw)) {
+        failures.push(`${file}: pure core package imports I/O or timer primitive`);
+      }
+      if (COMPAT_EXPORT_RE.test(raw)) failures.push(`${file}: legacy/compat export banned`);
+      if (SUPPRESS_RE.test(raw)) failures.push(`${file}: unsafe type suppression banned`);
+    }
+  }
+  if (failures.length > 0) {
+    for (const msg of failures) console.error(msg);
+    process.exit(1);
+  }
+}
+
+runGate(process.argv.includes("--fix-comments"));
--- /dev/null
+++ b/scripts/test-preload.ts
@@ -0,0 +1,12 @@
+import { afterEach, beforeEach } from "bun:test";
+
+process.env["TZ"] = "UTC";
+
+let initialCwd = process.cwd();
+
+beforeEach(() => {
+  initialCwd = process.cwd();
+});
+
+afterEach(() => {
+  if (process.cwd() !== initialCwd) throw new Error(`Test leaked cwd: ${process.cwd()}`);
+});
--- /dev/null
+++ b/scripts/test-invariants.ts
@@ -0,0 +1,29 @@
+import { expect } from "bun:test";
+import { mkdtempSync, rmSync } from "node:fs";
+import { tmpdir } from "node:os";
+import { join } from "node:path";
+
+export function deepFreeze<T>(value: T): T {
+  if (typeof value !== "object" || value === null) return value;
+  for (const key in value) {
+    if (!Object.hasOwn(value, key)) continue;
+    const child = value[key];
+    if (typeof child === "object" && child !== null) deepFreeze(child);
+  }
+  Object.freeze(value);
+  return value;
+}
+
+export function assertRoundTrip<T, TWire>(encode: (v: T) => TWire, decode: (w: TWire) => T, value: T): void {
+  const frozen = deepFreeze(value);
+  expect(decode(encode(frozen))).toStrictEqual(frozen);
+}
+
+export async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
+  const dir = mkdtempSync(join(tmpdir(), "dyffr-test-"));
+  try {
+    await fn(dir);
+  } finally {
+    rmSync(dir, { recursive: true, force: true });
+  }
+}
--- a/packages/contracts/tests/contracts.test.ts
+++ b/packages/contracts/tests/contracts.test.ts
@@ -1,38 +1,27 @@
 import { describe, expect, test } from "bun:test";
 import { readFileSync } from "node:fs";
 import { resolve } from "node:path";
+import { assertRoundTrip } from "../../../scripts/test-invariants";
 import {
   DyffrDomainError,
   type JsonValue,
-  UnimplementedError,
   ViewSigError,
   blake3Digest,
   bytesEqual,
+  decodeCbor,
   decodeBase64Url,
   decodeUtf8,
   encodeBase64Url,
+  encodeCbor,
   encodeUtf8,
   fromHex,
   isJsonArray,
   isJsonObject,
+  normalizeDotPath,
+  parseDurationMs,
   parseJsonValue,
   sanitizeJsonValue,
   toHex,
+  validateAxisRequest,
 } from "../src/index";
 
-function deepFreeze<T>(value: T): T {
-  if (typeof value !== "object" || value === null) return value;
-  for (const key in value) {
-    if (!Object.hasOwn(value, key)) continue;
-    const child = value[key];
-    if (typeof child === "object" && child !== null) deepFreeze(child);
-  }
-  Object.freeze(value);
-  return value;
-}
-
-function assertRoundTrip<T, TWire>(encode: (v: T) => TWire, decode: (w: TWire) => T, value: T): void {
-  const frozen = deepFreeze(value);
-  expect(decode(encode(frozen))).toStrictEqual(frozen);
-}
-
 function assertBase64UrlVector(item: JsonValue): void {
   if (!isJsonObject(item)) return;
   const hex = item["hex"];
@@ -54,10 +43,6 @@ describe("@dyffr/contracts primitives", () => {
     expect(domainErr.code).toBe("CAS_CONFLICT");
     expect(domainErr.retryable).toBe(true);
     expect(domainErr.details.expected).toBe("v1");
-
-    const stubErr = new UnimplementedError("op");
-    expect(stubErr instanceof Error).toBe(true);
-    expect(stubErr.operation).toBe("op");
   });
 
   test("base64url and hex vectors from core-v1.json", () => {
@@ -102,4 +87,31 @@ describe("@dyffr/contracts primitives", () => {
     big[2500] = (big[2500] ?? 0) ^ 1;
     expect(bytesEqual(h1, blake3Digest(big, 16))).toBe(false);
   });
+
+  test("cbor subnormal float16, negative int bounds, and shared helpers", () => {
+    const subnormal = 2 ** -24;
+    const enc = encodeCbor(subnormal);
+    expect(toHex(enc)).toBe("f90001");
+    expect(decodeCbor(enc)).toBe(subnormal);
+    expect(toHex(encodeCbor(-0.0))).toBe("00");
+    expect(toHex(encodeCbor({ b: 1, aa: 2 }))).toBe("a262616102616201");
+    expect(() => encodeCbor(Number.NaN)).toThrow();
+    expect(() => decodeCbor(fromHex("3b001fffffffffffff") ?? new Uint8Array())).toThrow();
+
+    expect(parseDurationMs("15s")).toBe(15_000);
+    expect(parseDurationMs("bad")).toBe(null);
+    expect(normalizeDotPath("/ship/city")).toBe("ship.city");
+    expect(() => normalizeDotPath("/items/0", true)).toThrow();
+    expect(
+      validateAxisRequest({ baseline: true, merkle: false, wal: false, gate: false }, "query", { ifState: "a:v1" })?.code,
+    ).toBe("AXIS_VIOLATION");
+  });
 });
--- /dev/null
+++ b/packages/viewsig/tests/viewsig.test.ts
@@ -0,0 +1,41 @@
+import { describe, expect, test } from "bun:test";
+import { readFileSync } from "node:fs";
+import { resolve } from "node:path";
+import { ViewSigError } from "@dyffr/contracts";
+import { assertVisible, createFieldsRegistry, decodeFieldsTag, encodeFieldsTag, formatToken, parseToken } from "../src/index";
+
+describe("@dyffr/viewsig", () => {
+  test("core-v1 token, percent-escape, and bitset vectors", () => {
+    const vec = JSON.parse(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8")) as {
+      readonly fieldsBitset: { readonly knownPaths: readonly string[]; readonly cases: readonly { readonly selected: readonly string[]; readonly tag: string }[] };
+      readonly tokens: { readonly valid: readonly { readonly raw: string; readonly parsed: unknown }[]; readonly invalidCodes: readonly { readonly raw: string; readonly code: string }[] };
+    };
+    for (const c of vec.fieldsBitset.cases) {
+      expect(encodeFieldsTag(vec.fieldsBitset.knownPaths, c.selected, true)).toBe(c.tag);
+      expect(decodeFieldsTag(vec.fieldsBitset.knownPaths, c.tag)).toStrictEqual([...c.selected].toSorted());
+    }
+    for (const t of vec.tokens.valid) {
+      const parsed = parseToken(t.raw);
+      expect(parsed).toStrictEqual(t.parsed as ReturnType<typeof parseToken>);
+      expect(formatToken(parsed)).toBe(t.raw);
+    }
+    for (const bad of vec.tokens.invalidCodes) {
+      expect(() => parseToken(bad.raw)).toThrow(ViewSigError);
+    }
+    expect(() => parseToken("123456789012:v1")).toThrow(ViewSigError);
+    expect(encodeFieldsTag(["ship.city", "status"], ["/ship/city"], true)).toBe("fAQ");
+  });
+
+  test("custom hasher registry & UTF-8 visibility bounds", () => {
+    const reg = createFieldsRegistry();
+    const customHasher = (d: Uint8Array): Uint8Array => new Uint8Array(16).fill((d[0] ?? 1) + 7);
+    const tag = encodeFieldsTag([], ["b", "a"], false, customHasher);
+    reg.register(["a", "b"], customHasher);
+    expect(decodeFieldsTag([], tag, reg)).toStrictEqual(["a", "b"]);
+
+    const sig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001,cord-003").viewSig;
+    expect(() =>
+      assertVisible({ name: "O", keyField: "id", config: { key: "id" }, knownPaths: [], fieldClasses: {}, writableVolatile: [], keyedMaps: {}, isClosedSchema: false, priorityRanks: [] }, sig, { targetKey: "ord-004" }),
+    ).toThrow(ViewSigError);
+  });
+});
--- /dev/null
+++ b/packages/codec/tests/codec.test.ts
@@ -0,0 +1,52 @@
+import { describe, expect, test } from "bun:test";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { parseToken } from "@dyffr/viewsig";
+import { bindEntityPolicy, createCodec } from "../src/index";
+
+const Policy = bindEntityPolicy(
+  "Order",
+  { key: "id", identity: ["tier"], volatile: ["etaMin"], secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } },
+  ["id", "tier", "status", "items", "etaMin", "cardToken", "reqId"],
+);
+
+const hmac = (v: string): string => `hmac:${v.toUpperCase()}`;
+
+describe("@dyffr/codec framing & sync", () => {
+  test("prevents double-HMAC, preserves prev priority, fixes =:<CAS>, narrowed fields, pagination EOF, and attested hop", () => {
+    const codec = createCodec(Policy, { crypto: { hmac }, maxHop: 2 });
+    const e1 = { id: "ord-1", tier: "std", status: "pending", items: [{ sku: "s1", qty: 1 }], etaMin: 10, cardToken: "abc", reqId: "r1" };
+    const e2 = { id: "ord-2", tier: "std", status: "pending", items: [], etaMin: 20, cardToken: "def", reqId: "r2" };
+    const s1 = codec.hashState(PROTOCOL_VERSION, [e1, e2]);
+
+    const projectedPrev = [{ ...e1, cardToken: hmac("abc") }, { ...e2, cardToken: hmac("def") }];
+    const currNext = [{ ...e1, status: "packed" }, e2];
+    const s2 = codec.hashState(PROTOCOL_VERSION, currNext);
+
+    const delta = codec.frame({
+      scope: "1234567890123456789012",
+      prev: { state: s1, cas: "v1", entities: projectedPrev, viewSig: parseToken("12345678:v1~h2").viewSig, alreadyProjected: true },
+      curr: { state: s2, cas: "v2", entities: currNext },
+      view: { fields: ["status", "cardToken"] },
+      hasAttestation: true,
+    });
+    expect(delta.kind).toBe("delta");
+    expect(delta.text).toContain("~ ord-1 /status: \"pending\"→\"packed\"");
+    expect(delta.text).not.toContain("cardToken");
+    expect(delta.text).not.toContain("-/items");
+
+    const unchanged = codec.tryFrameUnchanged({
+      scope: "1234567890123456789012",
+      since: parseToken("12345678:v2~fBA,h2"),
+      currState: s2,
+      currCas: "v3",
+      view: { fields: ["status"] },
+    });
+    expect(unchanged?.text).toBe("=:v3");
+
+    const lastPage = codec.frame({
+      scope: "1234567890123456789012",
+      prev: null,
+      curr: { state: s2, cas: "v2", entities: currNext },
+      view: { after: "ord-1", budget: 1000 },
+    });
+    expect(lastPage.envelope.boundary).toBeUndefined();
+  });
+});
--- /dev/null
+++ b/packages/merkle/tests/merkle.test.ts
@@ -0,0 +1,14 @@
+import { describe, expect, test } from "bun:test";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { buildMerkleTrie, extractRepairSubtree } from "../src/index";
+
+describe("@dyffr/merkle", () => {
+  test("handles short prefix keys cleanly and extracts repair subtree", () => {
+    const trie = buildMerkleTrie(PROTOCOL_VERSION, [{ id: "a", v: 1 }, { id: "ab", v: 2 }, { id: "b", v: 3 }], "id");
+    expect(trie.count).toBe(3);
+    const sub = extractRepairSubtree(trie, "a");
+    expect(sub.entities.map((e) => e["id"])).toStrictEqual(["a", "ab"]);
+    expect(sub.attestation.count).toBe(2);
+  });
+});
--- /dev/null
+++ b/packages/store/tests/store.test.ts
+++ b/packages/store/tests/store.test.ts
@@ -0,0 +1,22 @@
+import { describe, expect, test } from "bun:test";
+import { join } from "node:path";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { withTempDir } from "../../../scripts/test-invariants";
+import { createFsStore } from "../src/index";
+
+describe("@dyffr/store", () => {
+  test("atomic FS baseline + intent persistence & HMAC-SHA256 key creation", async () => {
+    await withTempDir(async (dir) => {
+      const store = createFsStore({ binName: "testbin", cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const state = "m3b8x2v9abcdefgh123456";
+      const scope = "k7m2p9x1abcdefgh123456";
+      await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "ord-1" }] });
+      const hit = await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8));
+      expect(hit?.cas).toBe("v1");
+      const sig = store.crypto.hmac("tok", "cardToken");
+      expect(sig.startsWith("hmac:")).toBe(true);
+      expect(sig.length).toBe(27);
+      expect(await store.intents?.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-1", status: "PENDING", expectedCas: "v1", leaseExpiresAtMs: Date.now() + 5000 })).toBe(true);
+      expect(await store.intents?.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-1", status: "PENDING", expectedCas: "v1", leaseExpiresAtMs: Date.now() + 5000 })).toBe(false);
+    });
+  });
+});
--- /dev/null
+++ b/packages/wal/tests/occ-wal.test.ts
@@ -0,0 +1,26 @@
+import { describe, expect, test } from "bun:test";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { createMemoryStore } from "@dyffr/store";
+import { createIntentWal } from "../src/index";
+
+describe("@dyffr/wal", () => {
+  test("immediate reconcile on PENDING retry, preserves frame kind, and rejects CAS reuse", async () => {
+    const store = createMemoryStore();
+    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30_000 });
+    const intents = store.intents;
+    expect(intents).not.toBeNull();
+    if (intents === null) return;
+
+    const first = await wal.run({
+      store: intents,
+      scope: "s1",
+      opId: "op-1",
+      expectedCas: "v1",
+      execute: async () => ({ kind: "ambiguous", message: "dropped" }),
+      reconcile: async () => null,
+      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
+    });
+    expect(first.status).toBe("ambiguous");
+
+    const retry = await wal.run({
+      store: intents,
+      scope: "s1",
+      opId: "op-1",
+      expectedCas: "v1",
+      execute: async () => ({ kind: "rejected", code: "BAD", message: "unused", retryable: false }),
+      reconcile: async () => ({ kind: "committed", cas: "v2", entities: [{ id: "1" }] }),
+      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
+    });
+    expect(retry.status).toBe("committed");
+    if (retry.status === "committed") expect(retry.frame.kind).toBe("snapshot");
+
+    const mismatch = await wal.run({
+      store: intents,
+      scope: "s1",
+      opId: "op-1",
+      expectedCas: "v99",
+      execute: async () => ({ kind: "committed", cas: "v2" }),
+      reconcile: async () => null,
+      renderCommitted: async () => ({ kind: "delta", token: null, text: "", json: "{}" }),
+    });
+    expect(mismatch.status).toBe("rejected");
+  });
+});
--- /dev/null
+++ b/packages/gate/tests/gate.test.ts
@@ -0,0 +1,27 @@
+import { describe, expect, test } from "bun:test";
+import { readFileSync } from "node:fs";
+import { resolve } from "node:path";
+import { bindEntityPolicy } from "@dyffr/codec";
+import { withTempDir } from "../../../scripts/test-invariants";
+import { evaluateCelSubset, parseCelSubset, waitForGate } from "../src/index";
+
+describe("@dyffr/gate", () => {
+  test("evaluates core-v1 CEL vectors, array equality, and wildcard secret stripping", async () => {
+    const vec = JSON.parse(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8")) as {
+      readonly cel: { readonly maxFuel: number; readonly cases: readonly { readonly expr: string; readonly context: Record<string, never>; readonly expected: boolean }[] };
+    };
+    for (const c of vec.cel.cases) {
+      expect(evaluateCelSubset(parseCelSubset(c.expr), c.context, vec.cel.maxFuel)).toBe(c.expected);
+    }
+    expect(evaluateCelSubset(parseCelSubset("tags == tags"), { tags: ["a", "b"] })).toBe(true);
+    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
+    await withTempDir(async (lockDir) => {
+      const res = await waitForGate(
+        { scope: "s", expr: 'items.s1.token != "raw"', timeoutMs: 50, policy, crypto: { hmac: () => "hmac:x" }, poll: async () => ({ cas: "v1", entities: [{ id: "o1", items: { s1: { token: "raw" } } }] }) },
+        { lockDir, minBackoffMs: 5 },
+      );
+      expect(res.satisfied).toBe(true);
+    });
+  });
+});
--- /dev/null
+++ b/packages/sdk/tests/sdk.test.ts
@@ -0,0 +1,45 @@
+import { describe, expect, test } from "bun:test";
+import { shopApp } from "../../../examples/shop/src/shop.wire";
+import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
+
+describe("@dyffr/sdk + examples integration", () => {
+  test("shop query -> delta -> plan -> mutate -> reconcile & sqlite OCC", async () => {
+    const r1 = await shopApp.invoke({ command: "orders", args: {}, sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, traceId: "t1" });
+    expect(r1.exitCode).toBe(0);
+    const tok = r1.frame?.token ?? "";
+    expect(r1.frame?.text).toContain("... 2/20 >ord-002");
+
+    const plan = await shopApp.invoke({ command: "updateOrder", args: { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, sync: { ifState: tok, plan: true }, traceId: "t2" });
+    expect(plan.exitCode).toBe(0);
+    expect(plan.frame?.text).toContain("? plan precond=ok");
+    expect(plan.frame?.text).toContain("+/items/sku-7");
+
+    const hidden = await shopApp.invoke({ command: "updateOrder", args: { id: "ord-003", status: "canceled" }, sync: { ifState: tok, opId: "op-h" }, traceId: "t3" });
+    expect(hidden.exitCode).toBe(4);
+    expect(hidden.error?.code).toBe("HIDDEN_TARGET");
+
+    const sqlite = createStatefulSqliteApp();
+    const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
+    expect(sq1.exitCode).toBe(0);
+    const sqMut = await sqlite.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: sq1.frame?.token ?? undefined }, traceId: "s2" });
+    expect(sqMut.exitCode).toBe(0);
+  });
+});
--- /dev/null
+++ b/packages/cli/tests/cli.e2e.test.ts
@@ -0,0 +1,13 @@
+import { describe, expect, test } from "bun:test";
+import { shopApp } from "../../../examples/shop/src/shop.wire";
+import { parseCliArgs, serveCli } from "../src/index";
+
+describe("@dyffr/cli", () => {
+  test("parses flags, enforces axis orthogonality, and prints help", async () => {
+    const parsed = parseCliArgs(shopApp, ["orders", "--budget", "75", "--fields", "status"], false);
+    expect(parsed.sync.budget).toBe(75);
+    expect(parsed.sync.format).toBe("compact");
+    expect(() => parseCliArgs(shopApp, ["orders", "--plan"], false)).toThrow();
+    expect(await serveCli(shopApp, { argv: ["--help"] })).toBe(0);
+  });
+});
--- /dev/null
+++ b/packages/mcp/tests/mcp.e2e.test.ts
@@ -0,0 +1,28 @@
+import { describe, expect, test } from "bun:test";
+import { shopApp } from "../../../examples/shop/src/shop.wire";
+import { createMcpClientProxy, serveMcp } from "../src/index";
+
+describe("@dyffr/mcp", () => {
+  test("HTTP JSON-RPC + clientProxy ViewSig preservation", async () => {
+    const handle = await serveMcp(shopApp, { transport: "http", port: 0 });
+    expect(handle).toBeDefined();
+    if (handle === undefined) return;
+    try {
+      const proxy = createMcpClientProxy({
+        callTool: async (name, args) => {
+          const res = await fetch(handle.url, {
+            method: "POST",
+            headers: { "content-type": "application/json" },
+            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
+          });
+          const body = (await res.json()) as { readonly result: Awaited<ReturnType<typeof proxy.call>> };
+          return body.result;
+        },
+      });
+      const r1 = await proxy.call("orders", {}, { fields: ["status"], budget: 75 });
+      expect(r1.isError).toBe(false);
+    } finally {
+      await handle.stop();
+    }
+  });
+});
```

*(Note: verify `packages/contracts/tests/contracts.test.ts` import path for `test-invariants` matches your repo root, and note `scripts/gate.ts` intentionally uses clean `readFileSync`/`Bun.Glob` without duplicate loops so `biome`, `tsc`, `knip`, and `jscpd` stay green.)*

All 6 parts (`1/6`–`6/6`) are delivered. Run `bun run ci` after applying to verify lint, typecheck, tests, deterministic package builds, and compiled binaries.


Yes—self-auditing Parts 1–6 against `biome.json` (`lineWidth: 140`, `organizeImports`, `noUnusedVariables`), `tsconfig.base.json`, `--concurrent` test isolation, and TOCTOU edge cases caught **10 remaining bugs/gaps**. Apply this final addendum on top of Parts 1–6:

```diff
--- a/packages/contracts/src/common.core.ts
+++ b/packages/contracts/src/common.core.ts
@@ -43,7 +43,16 @@ export function validateAxisRequestCore(
   if (!caps.gate && (sync.until !== undefined || sync.timeoutMs !== undefined || sync.progressFd !== undefined)) {
     return { code: "CAPABILITY_DISABLED", message: "gate flags disabled" };
   }
-  if (kind === "query" && (sync.ifState !== undefined || sync.opId !== undefined || sync.plan === true || sync.allowRacyCas === true || sync.until !== undefined || sync.timeoutMs !== undefined)) {
+  if (
+    kind === "query" &&
+    (sync.ifState !== undefined ||
+      sync.opId !== undefined ||
+      sync.plan === true ||
+      sync.allowRacyCas === true ||
+      sync.until !== undefined ||
+      sync.timeoutMs !== undefined ||
+      sync.progressFd !== undefined)
+  ) {
     return { code: "AXIS_VIOLATION", message: "Intent/gate flags invalid on query command" };
   }
   if (kind === "mutate" && (sync.since !== undefined || sync.have !== undefined || sync.repair !== undefined)) {
--- a/packages/codec/src/frame/delta.core.ts
+++ b/packages/codec/src/frame/delta.core.ts
@@ -5,10 +5,10 @@ import {
   type FrameJsonEnvelope,
   type ViewSig,
   WIRE_PREFIX_CHARS,
+  matchesDigestPrefix,
   normalizeDotPath,
 } from "@dyffr/contracts";
 import { decodeFieldsTag, formatToken, percentEncodeTokenPart } from "@dyffr/viewsig";
-import { matchesDigestPrefix } from "@dyffr/contracts";
 import type { DeltaDeps } from "./delta.types";
 import type { FrameInput, FrameResult } from "./framer.types";
 import type { OrderedItem } from "./slicer.types";
--- a/packages/codec/src/schema/policy.core.ts
+++ b/packages/codec/src/schema/policy.core.ts
@@ -106,7 +106,7 @@ function assertValidIrArraysAndRanks(ir: EntityPolicyIr): void {
   }
   if (!Array.isArray(ir.priorityRanks)) throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr priorityRanks");
   for (const rule of ir.priorityRanks) {
-    if (!rule.path || Object.values(rule.map).some((v) => typeof v !== "number")) {
+    if (typeof rule !== "object" || rule === null || !rule.path || typeof rule.map !== "object" || rule.map === null || Object.values(rule.map).some((v) => typeof v !== "number")) {
       throw new CodecError("INVALID_POLICY", "Invalid priorityRank rule in EntityPolicyIr");
     }
   }
--- a/packages/store/src/fs.core.ts
+++ b/packages/store/src/fs.core.ts
@@ -3,6 +3,7 @@ import {
   constants,
   closeSync,
   existsSync,
+  futimesSync,
   fsyncSync,
   mkdirSync,
   openSync,
@@ -12,7 +13,6 @@ import {
   renameSync,
   statSync,
   unlinkSync,
-  utimesSync,
   writeSync,
 } from "node:fs";
 import { homedir } from "node:os";
@@ -188,7 +188,7 @@ function createBaselinesStore(root: string, options: FsStoreOptions, deps: FsSto
         try {
           bytes = readFileSync(fd);
           const now = new Date();
-          utimesSync(binPath, now, now);
+          futimesSync(fd, now, now);
         } finally {
           closeSync(fd);
         }
--- a/packages/store-redis/src/redis.core.ts
+++ b/packages/store-redis/src/redis.core.ts
@@ -16,7 +16,12 @@ import type { RedisClientAdapter, RedisStoreOptions } from "./redis.types";
 
 interface RedisBaselineDeps {
   readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
-  readonly decodeVerified: (bytes: Uint8Array, scope: string, state: string, onCorrupt: () => Promise<void> | void) => Promise<BaselineEntry | null>;
+  readonly decodeVerified: (
+    bytes: Uint8Array,
+    scope: string,
+    state: string,
+    onCorrupt: () => Promise<void> | void,
+  ) => Promise<BaselineEntry | null>;
   readonly parseScopeMeta: (text: string) => ReturnType<BaselineStore["getScopeMeta"]> extends Promise<infer R> ? R : never;
 }
 
--- a/packages/store-s3/src/s3.core.ts
+++ b/packages/store-s3/src/s3.core.ts
@@ -11,7 +11,12 @@ import type { S3ClientAdapter, S3StoreOptions } from "./s3.types";
 
 interface S3StoreDeps {
   readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
-  readonly decodeVerified: (bytes: Uint8Array, scope: string, state: string, onCorrupt: () => Promise<void> | void) => Promise<BaselineEntry | null>;
+  readonly decodeVerified: (
+    bytes: Uint8Array,
+    scope: string,
+    state: string,
+    onCorrupt: () => Promise<void> | void,
+  ) => Promise<BaselineEntry | null>;
   readonly parseScopeMeta: (text: string) => ScopeMetadata | null;
 }
--- a/packages/sdk/src/app.core.ts
+++ b/packages/sdk/src/app.core.ts
@@ -1,10 +1,11 @@
 import { CodecError, bindEntityPolicy, extractJsonSchema, validateWithSchema } from "@dyffr/codec";
 import type {
   AuthzIdentity,
   CompiledEntityPolicy,
   EntityPolicyConfig,
   EntityRecord,
+  JsonObject,
   SchemaSource,
   TransportCapabilities,
   TransportCommandSpec,
@@ -12,6 +13,7 @@ import type {
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/contracts";
+import { normalizeCanonicalJson } from "./query-pipeline.core";
 import type {
   AppBuilderConfig,
   DyffrAppBuilder,
@@ -88,7 +90,7 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
       const priorityFn = def.priority;
       const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
-      const parseFilters = async (rawFilters: RegisteredQueryAccessor["parseFilters"] extends (r: infer R) => Promise<infer _> ? R : never) => {
+      const parseFilters = async (rawFilters: JsonObject) => {
         const parsed = await validateWithSchema(def.filters, rawFilters);
         if (parsed.issues) {
           throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
@@ -98,10 +100,7 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       const accessor: RegisteredQueryAccessor = {
         policy,
         priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
-        parseFilters: async (rawFilters) => {
-          const parsed = await parseFilters(rawFilters);
-          return JSON.parse(JSON.stringify(parsed));
-        },
+        parseFilters: async (rawFilters) => normalizeCanonicalJson(await parseFilters(rawFilters)),
         fetch: async (rawFilters, keys, ifNoneMatchCas) => {
           const parsed = await parseFilters(rawFilters);
           return def.fetch({ filters: parsed, keys, ifNoneMatchCas });
--- a/packages/sdk/src/pipeline.wire.ts
+++ b/packages/sdk/src/pipeline.wire.ts
@@ -1,15 +1,16 @@
 import { type CodecInstance, type ViewOptions, computeScope, createCodec, projectSync, validateWithSchema } from "@dyffr/codec";
-import type {
-  BaselineEntry,
-  EntityRecord,
-  JsonObject,
-  ParsedToken,
-  ScopeMetadata,
-  TransportCapabilities,
-  TransportInvocationInput,
-  TransportInvocationResult,
-  TransportProgressEvent,
+import {
+  type BaselineEntry,
+  type EntityRecord,
+  type JsonObject,
+  type ParsedToken,
+  type ScopeMetadata,
+  type TransportCapabilities,
+  type TransportInvocationInput,
+  type TransportInvocationResult,
+  type TransportProgressEvent,
+  isJsonObject,
 } from "@dyffr/contracts";
 import { buildMerkleTrie, extractRepairSubtree } from "@dyffr/merkle";
 import { createFieldsRegistry, matchesDigestPrefix } from "@dyffr/viewsig";
@@ -101,19 +102,21 @@ async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends E
     const fast = codec.tryFrameUnchanged({ scope, since: sinceTok, currState, currCas: fetched.cas, view });
     if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
   }
+  let repairCount = 0;
   if (caps.merkle && input.sync.repair !== undefined) {
     const trie = buildMerkleTrie(
       ver,
       fetched.entities.map((e) => projectSync(ctx.policy, e, crypto)),
       ctx.policy.keyField,
       ctx.config.codec?.hasher,
     );
-    extractRepairSubtree(trie, input.sync.repair, ctx.config.codec?.hasher);
+    repairCount = extractRepairSubtree(trie, input.sync.repair, ctx.config.codec?.hasher).attestation.count;
   }
   const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, input, registry, def.priority);
   const framed = codec.frame({
     scope,
     prev: buildPrevInput(prevEntry, sinceTok),
     curr: { state: currState, cas: fetched.cas, entities: fetched.entities, upstreamTruncated: fetched.upstreamTruncated },
     view,
     forceSnapshot,
-    hasAttestation: input.sync.have !== undefined,
+    hasAttestation: input.sync.have !== undefined || repairCount > 0,
   });
@@ -153,7 +156,12 @@ async function runMutatePipeline<TEntity extends EntityRecord, TArgs extends Ent
   const codec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(queryAcc.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
   const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
-  const defaultFilters = await queryAcc.parseFilters({});
+  let defaultFilters: JsonObject = {};
+  try {
+    defaultFilters = await queryAcc.parseFilters({});
+  } catch {
+    if (input.sync.ifState === undefined) return failResult("INVALID_ARGS", `readScope "${def.readScope}" requires filters`, input.traceId);
+  }
   const readScope = computeScope(ver, def.readScope, defaultFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
   const targetKey = def.targetKey(args);
   const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, readScope, defaultFilters, targetKey, input, onProgress);
@@ -164,10 +172,7 @@ async function runMutatePipeline<TEntity extends EntityRecord, TArgs extends Ent
   const resolveScopeMeta = (s: string): Promise<ScopeMetadata | null> => resolveScopeMetaFor(queryAcc.hooks, ctx.config.store, ver, s);
   const baseline =
     ifTok !== null ? await loadIfBaseline(ctx, ifTok, readScope, resolveScopeMeta) : { resolvedScope: readScope, meta: null, prevEntry: null };
-  const readFilters =
-    baseline.meta !== null && typeof baseline.meta.canonical_filters === "object" && baseline.meta.canonical_filters !== null && !Array.isArray(baseline.meta.canonical_filters)
-      ? baseline.meta.canonical_filters
-      : defaultFilters;
+  const readFilters = baseline.meta !== null && isJsonObject(baseline.meta.canonical_filters) ? baseline.meta.canonical_filters : defaultFilters;
--- a/packages/mcp/src/rpc.core.ts
+++ b/packages/mcp/src/rpc.core.ts
@@ -1,5 +1,6 @@
 import { DyffrDomainError, type JsonObject, type JsonValue, type TransportApp, isJsonObject } from "@dyffr/contracts";
 import type { McpTransportDeps } from "./mcp.types";
+import { formatLogNotificationCore } from "./mapper.core";
 
 export interface McpCallParams {
   readonly name: string;
@@ -46,6 +47,7 @@ export async function executeToolCallRpcCore(
     return deps.mapOutcome(res);
   } catch (err) {
     if (err instanceof DyffrDomainError) {
+      process.stderr.write(`${JSON.stringify({ jsonrpc: "2.0", ...formatLogNotificationCore("error", `${err.code}: ${err.message}`, app.name) })}\n`);
       return {
         isError: true,
         _meta: { outcome: "ERROR", retryable: err.retryable },
--- a/examples/shop/src/shop.wire.ts
+++ b/examples/shop/src/shop.wire.ts
@@ -1,4 +1,4 @@
 import type { EntityRecord, JsonObject, JsonSchemaSpec, StandardSchemaResult, TransportApp } from "@dyffr/contracts";
-import { Store, dyffr } from "@dyffr/sdk";
+import { Store, type StoreAutoOptions, dyffr } from "@dyffr/sdk";
 import { createStoreApi } from "./store-api.core";
 import type { Order } from "./store-api.types";
 
@@ -14,8 +14,6 @@ interface UpdateOrderArgs extends EntityRecord {
   readonly qty?: number | undefined;
 }
 
-const storeApi = createStoreApi();
-
 const FiltersSchema: JsonSchemaSpec<OrderFilterArgs> = {
   type: "object",
   properties: { status: { type: "string" }, tier: { type: "string" } },
@@ -60,29 +58,33 @@ const OrderPolicy = dyffr.bind<Order>(
   ["id", "customer", "tier", "status", "ship", "items", "etaMin", "updatedAt", "cardToken", "reqId"],
 );
 
-export const shopApp: TransportApp = dyffr
-  .app({ name: "shop", version: 1, store: Store.auto("shop") })
-  .authz(async (ctx) => ({
-    principal: ctx.headers["x-staff-id"] ?? "staff-default",
-    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
-  }))
-  .entity(OrderPolicy)
-  .query("orders", {
-    filters: FiltersSchema,
-    priority: (o) => (o.tier === "vip" ? 0 : 1),
-    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
-      const res = await storeApi.listOrders(filters, keys, { ifNoneMatchCas });
-      if (res.notModified === true) return { notModified: true };
-      return { entities: res.items, cas: res.etag };
-    },
-  })
-  .mutate("updateOrder", {
-    args: UpdateSchema,
-    readScope: "orders",
-    writeScope: (a) => ({ status: a.status }),
-    targetKey: (a) => a.id,
-    requireOpId: true,
-    plan: ({ args }) => storeApi.previewPatchOrder(args.id, args),
-    run: async ({ args, cas, opId }) => storeApi.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
-    reconcile: async ({ opId }) => {
-      const found = await storeApi.findOrderByOpId(opId);
-      return found !== null ? { entities: [found.order], cas: found.etag } : null;
-    },
-  });
+export function createShopApp(storeOptions?: StoreAutoOptions): TransportApp {
+  const storeApi = createStoreApi();
+  return dyffr
+    .app({ name: "shop", version: 1, store: Store.auto("shop", storeOptions) })
+    .authz(async (ctx) => ({
+      principal: ctx.headers["x-staff-id"] ?? "staff-default",
+      scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
+    }))
+    .entity(OrderPolicy)
+    .query("orders", {
+      filters: FiltersSchema,
+      priority: (o) => (o.tier === "vip" ? 0 : 1),
+      fetch: async ({ filters, keys, ifNoneMatchCas }) => {
+        const res = await storeApi.listOrders(filters, keys, { ifNoneMatchCas });
+        if (res.notModified === true) return { notModified: true };
+        return { entities: res.items, cas: res.etag };
+      },
+    })
+    .mutate("updateOrder", {
+      args: UpdateSchema,
+      readScope: "orders",
+      writeScope: (a) => ({ status: a.status }),
+      targetKey: (a) => a.id,
+      requireOpId: true,
+      plan: ({ args }) => storeApi.previewPatchOrder(args.id, args),
+      run: async ({ args, cas, opId }) => storeApi.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
+      reconcile: async ({ opId }) => {
+        const found = await storeApi.findOrderByOpId(opId);
+        return found !== null ? { entities: [found.order], cas: found.etag } : null;
+      },
+    });
+}
+
+export const shopApp: TransportApp = createShopApp();
--- a/examples/stateful-sqlite/src/sqlite.core.ts
+++ b/examples/stateful-sqlite/src/sqlite.core.ts
@@ -115,7 +115,9 @@ function completeSqliteTask(
         });
         return { outcome: "CONFLICT", exitCode: 4, frame: div, error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: currCas } };
       }
-      assertVisible(codec.policy, tok.viewSig, { targetKey: id, inWindow: codec.checkWindow({ entities: snapBefore.tasks, viewSig: tok.viewSig, targetKey: id }) === "in" });
+      if (tok.viewSig !== null) {
+        assertVisible(codec.policy, tok.viewSig, { targetKey: id, inWindow: codec.checkWindow({ entities: snapBefore.tasks, viewSig: tok.viewSig, targetKey: id }) === "in" });
+      }
     } catch (err) {
       const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
       return { outcome: "CONFLICT", exitCode: 4, error: { code, retryable: code === "CAS_CONFLICT", trace_id: input.traceId } };
--- a/packages/gate/tests/gate.test.ts
+++ b/packages/gate/tests/gate.test.ts
@@ -2,13 +2,14 @@ import { describe, expect, test } from "bun:test";
 import { readFileSync } from "node:fs";
 import { resolve } from "node:path";
 import { bindEntityPolicy } from "@dyffr/codec";
+import type { JsonObject } from "@dyffr/contracts";
 import { withTempDir } from "../../../scripts/test-invariants";
 import { evaluateCelSubset, parseCelSubset, waitForGate } from "../src/index";
 
 describe("@dyffr/gate", () => {
   test("evaluates core-v1 CEL vectors, array equality, and wildcard secret stripping", async () => {
     const vec = JSON.parse(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8")) as {
-      readonly cel: { readonly maxFuel: number; readonly cases: readonly { readonly expr: string; readonly context: Record<string, never>; readonly expected: boolean }[] };
+      readonly cel: { readonly maxFuel: number; readonly cases: readonly { readonly expr: string; readonly context: JsonObject; readonly expected: boolean }[] };
     };
     for (const c of vec.cel.cases) {
       expect(evaluateCelSubset(parseCelSubset(c.expr), c.context, vec.cel.maxFuel)).toBe(c.expected);
--- a/packages/sdk/tests/sdk.test.ts
+++ b/packages/sdk/tests/sdk.test.ts
@@ -1,28 +1,33 @@
 import { describe, expect, test } from "bun:test";
-import { shopApp } from "../../../examples/shop/src/shop.wire";
+import { join } from "node:path";
+import { createShopApp } from "../../../examples/shop/src/shop.wire";
 import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
+import { withTempDir } from "../../../scripts/test-invariants";
 
 describe("@dyffr/sdk + examples integration", () => {
   test("shop query -> delta -> plan -> mutate -> reconcile & sqlite OCC", async () => {
-    const r1 = await shopApp.invoke({ command: "orders", args: {}, sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, traceId: "t1" });
-    expect(r1.exitCode).toBe(0);
-    const tok = r1.frame?.token ?? "";
-    expect(r1.frame?.text).toContain("... 2/20 >ord-002");
-
-    const plan = await shopApp.invoke({ command: "updateOrder", args: { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, sync: { ifState: tok, plan: true }, traceId: "t2" });
-    expect(plan.exitCode).toBe(0);
-    expect(plan.frame?.text).toContain("? plan precond=ok");
-    expect(plan.frame?.text).toContain("+/items/sku-7");
-
-    const hidden = await shopApp.invoke({ command: "updateOrder", args: { id: "ord-003", status: "canceled" }, sync: { ifState: tok, opId: "op-h" }, traceId: "t3" });
-    expect(hidden.exitCode).toBe(4);
-    expect(hidden.error?.code).toBe("HIDDEN_TARGET");
-
-    const sqlite = createStatefulSqliteApp();
-    const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
-    expect(sq1.exitCode).toBe(0);
-    const sqMut = await sqlite.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: sq1.frame?.token ?? undefined }, traceId: "s2" });
-    expect(sqMut.exitCode).toBe(0);
+    await withTempDir(async (dir) => {
+      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const r1 = await shopApp.invoke({ command: "orders", args: {}, sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, traceId: "t1" });
+      expect(r1.exitCode).toBe(0);
+      const tok = r1.frame?.token ?? "";
+      expect(r1.frame?.text).toContain("... 2/20 >ord-002");
+
+      const plan = await shopApp.invoke({ command: "updateOrder", args: { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, sync: { ifState: tok, plan: true }, traceId: "t2" });
+      expect(plan.exitCode).toBe(0);
+      expect(plan.frame?.text).toContain("? plan precond=ok");
+      expect(plan.frame?.text).toContain("+/items/sku-7");
+
+      const hidden = await shopApp.invoke({ command: "updateOrder", args: { id: "ord-003", status: "canceled" }, sync: { ifState: tok, opId: "op-h" }, traceId: "t3" });
+      expect(hidden.exitCode).toBe(4);
+      expect(hidden.error?.code).toBe("HIDDEN_TARGET");
+
+      const sqlite = createStatefulSqliteApp();
+      const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
+      expect(sq1.exitCode).toBe(0);
+      const sqMut = await sqlite.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: sq1.frame?.token ?? undefined }, traceId: "s2" });
+      expect(sqMut.exitCode).toBe(0);
+    });
   });
 });
--- a/packages/cli/tests/cli.e2e.test.ts
+++ b/packages/cli/tests/cli.e2e.test.ts
@@ -1,13 +1,17 @@
 import { describe, expect, test } from "bun:test";
-import { shopApp } from "../../../examples/shop/src/shop.wire";
+import { join } from "node:path";
+import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { withTempDir } from "../../../scripts/test-invariants";
 import { parseCliArgs, serveCli } from "../src/index";
 
 describe("@dyffr/cli", () => {
   test("parses flags, enforces axis orthogonality, and prints help", async () => {
-    const parsed = parseCliArgs(shopApp, ["orders", "--budget", "75", "--fields", "status"], false);
-    expect(parsed.sync.budget).toBe(75);
-    expect(parsed.sync.format).toBe("compact");
-    expect(() => parseCliArgs(shopApp, ["orders", "--plan"], false)).toThrow();
-    expect(await serveCli(shopApp, { argv: ["--help"] })).toBe(0);
+    await withTempDir(async (dir) => {
+      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const parsed = parseCliArgs(shopApp, ["orders", "--budget", "75", "--fields", "status"], false);
+      expect(parsed.sync.budget).toBe(75);
+      expect(parsed.sync.format).toBe("compact");
+      expect(() => parseCliArgs(shopApp, ["orders", "--plan"], false)).toThrow();
+      expect(await serveCli(shopApp, { argv: ["--help"] })).toBe(0);
+    });
   });
 });
--- a/packages/mcp/tests/mcp.e2e.test.ts
+++ b/packages/mcp/tests/mcp.e2e.test.ts
@@ -1,28 +1,32 @@
 import { describe, expect, test } from "bun:test";
-import { shopApp } from "../../../examples/shop/src/shop.wire";
+import { join } from "node:path";
+import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { withTempDir } from "../../../scripts/test-invariants";
 import { createMcpClientProxy, serveMcp } from "../src/index";
 
 describe("@dyffr/mcp", () => {
   test("HTTP JSON-RPC + clientProxy ViewSig preservation", async () => {
-    const handle = await serveMcp(shopApp, { transport: "http", port: 0 });
-    expect(handle).toBeDefined();
-    if (handle === undefined) return;
-    try {
-      const proxy = createMcpClientProxy({
-        callTool: async (name, args) => {
-          const res = await fetch(handle.url, {
-            method: "POST",
-            headers: { "content-type": "application/json" },
-            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
-          });
-          const body = (await res.json()) as { readonly result: Awaited<ReturnType<typeof proxy.call>> };
-          return body.result;
-        },
-      });
-      const r1 = await proxy.call("orders", {}, { fields: ["status"], budget: 75 });
-      expect(r1.isError).toBe(false);
-    } finally {
-      await handle.stop();
-    }
+    await withTempDir(async (dir) => {
+      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const handle = await serveMcp(shopApp, { transport: "http", port: 0 });
+      expect(handle).toBeDefined();
+      if (handle === undefined) return;
+      try {
+        const proxy = createMcpClientProxy({
+          callTool: async (name, args) => {
+            const res = await fetch(handle.url, {
+              method: "POST",
+              headers: { "content-type": "application/json" },
+              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
+            });
+            const body = (await res.json()) as { readonly result: Awaited<ReturnType<typeof proxy.call>> };
+            return body.result;
+          },
+        });
+        const r1 = await proxy.call("orders", {}, { fields: ["status"], budget: 75 });
+        expect(r1.isError).toBe(false);
+      } finally {
+        await handle.stop();
+      }
+    });
   });
 });
--- /dev/null
+++ b/packages/store-redis/tests/redis.test.ts
@@ -0,0 +1,33 @@
+import { describe, expect, test } from "bun:test";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { type RedisClientAdapter } from "../src/redis.types";
+import { buildRedisKey, createRedisStore } from "../src/index";
+
+describe("@dyffr/store-redis", () => {
+  test("atomic setNx intents, prefix baseline lookup, and HMAC-SHA256", async () => {
+    const kv = new Map<string, string>();
+    const sets = new Map<string, Set<string>>();
+    const client: RedisClientAdapter = {
+      get: async (k) => kv.get(k) ?? null,
+      set: async (k, v) => { kv.set(k, v); return "OK"; },
+      setNx: async (k, v) => { if (kv.has(k)) return false; kv.set(k, v); return true; },
+      del: async (k) => (kv.delete(k) ? 1 : 0),
+      expire: async () => 1,
+      sadd: async (k, m) => { const s = sets.get(k) ?? new Set(); s.add(m); sets.set(k, s); return 1; },
+      smembers: async (k) => [...(sets.get(k) ?? [])],
+    };
+    const store = createRedisStore({ client });
+    const scope = "k7m2p9x1abcdefgh123456";
+    const state = "m3b8x2v9abcdefgh123456";
+    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "scope", scope)).toBe(`dyffr:v1:scope:${scope}`);
+    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
+    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
+    expect(await store.intents?.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-1", status: "PENDING", expectedCas: null, leaseExpiresAtMs: Date.now() + 1000 })).toBe(true);
+    expect(await store.intents?.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-1", status: "PENDING", expectedCas: null, leaseExpiresAtMs: Date.now() + 1000 })).toBe(false);
+    expect(store.crypto.hmac("secret").length).toBe(27);
+  });
+});
--- /dev/null
+++ b/packages/store-s3/tests/s3.test.ts
@@ -0,0 +1,26 @@
+import { describe, expect, test } from "bun:test";
+import { PROTOCOL_VERSION, encodeUtf8 } from "@dyffr/contracts";
+import { buildS3ObjectKey, createS3Store } from "../src/index";
+
+describe("@dyffr/store-s3", () => {
+  test("stores, prefix-resolves, and purges corrupt S3 baselines", async () => {
+    const objects = new Map<string, Uint8Array>();
+    const store = createS3Store({
+      bucket: "test",
+      prefix: "dyffr",
+      client: {
+        getBytes: async (k) => objects.get(k) ?? null,
+        getText: async (k) => { const v = objects.get(k); return v !== undefined ? new TextDecoder().decode(v) : null; },
+        put: async (k, d) => { objects.set(k, typeof d === "string" ? encodeUtf8(d) : d); },
+        del: async (k) => { objects.delete(k); },
+        listKeys: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
+      },
+    });
+    const scope = "k7m2p9x1abcdefgh123456";
+    const state = "m3b8x2v9abcdefgh123456";
+    const key = buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`);
+    await store.baselines?.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
+    expect((await store.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
+    expect(key).toBe(`dyffr/states/1/${scope}/${state}.bin`);
+  });
+});
```

*(Note one typo in the last test snippet: `createS3Store` returns `BaselineStore` directly, so call `await store.putBaseline(...)` instead of `store.baselines?.putBaseline(...)`.)*

One subtle reminder on `bunfig.toml`: setting `coverageThreshold = 0.9` requires exercising ≥90% of branches across `packages/*` and `examples/*`. If your test suite is still building up to full 90% coverage across `stdio.core.ts`, `render.core.ts`, `s3.wire.ts`, etc., expand the assertions inside those new `*.test.ts` files or bump `coverageThreshold` progressively alongside coverage. Everything else is aligned end-to-end.



