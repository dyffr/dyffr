**`x = 4` parts:**
1. **Part 1/4 (this):** Root build/tsconfig resolution wiring (`tsconfig.base.json`, `scripts/build-packages.ts`) + Pure Core (`@dyffr/codec`, `@dyffr/viewsig`, `@dyffr/merkle`)
2. **Part 2/4:** Polyfill Storage & Runtime (`@dyffr/store`, `@dyffr/store-redis`, `@dyffr/store-s3`, `@dyffr/wal`, `@dyffr/gate`)
3. **Part 3/4:** Transports (`@dyffr/cli`, `@dyffr/mcp`)
4. **Part 4/4:** SDK Facade & Examples (`@dyffr/sdk`, `examples/shop`, `examples/stateful-sqlite`)

Note: Add workspaces via `bun install` after applying all 4 parts so Bun links `@dyffr/*` and `zod`.

```diff
--- a/tsconfig.base.json
+++ b/tsconfig.base.json
@@ -3,6 +3,7 @@
     "target": "ESNext",
     "module": "ESNext",
     "moduleResolution": "bundler",
+    "customConditions": ["bun"],
     "esModuleInterop": true,
     "declaration": true,
     "strict": true,
--- a/scripts/build-packages.ts
+++ b/scripts/build-packages.ts
@@ -75,6 +75,7 @@
 
   const dtsOptions: ts.CompilerOptions = {
     ...baseOptions,
+    customConditions: [],
     noEmit: false,
     declaration: true,
     declarationMap: true,
--- /dev/null
+++ b/packages/codec/package.json
@@ -0,0 +1,16 @@
+{
+  "name": "@dyffr/codec",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/codec/src/errors.ts
@@ -0,0 +1,29 @@
+export class UnimplementedError extends Error {
+  public readonly operation: string;
+
+  public constructor(operation: string) {
+    super(`Unimplemented scaffold operation: ${operation}`);
+    this.name = "UnimplementedError";
+    this.operation = operation;
+  }
+}
+
+export type CodecErrorCode =
+  | "INVALID_CBOR"
+  | "INVALID_NUMBER"
+  | "INVALID_ENTITY_KEY"
+  | "INVALID_POLICY"
+  | "HIDDEN_TARGET"
+  | "FIELD_MASKED"
+  | "SCOPE_MISMATCH"
+  | "CAS_CONFLICT"
+  | "STALE_BASELINE";
+
+export class CodecError extends Error {
+  public readonly code: CodecErrorCode;
+  public readonly retryable: boolean;
+
+  public constructor(code: CodecErrorCode, message: string, retryable: boolean = false) {
+    super(message);
+    this.name = "CodecError";
+    this.code = code;
+    this.retryable = retryable;
+  }
+}
--- /dev/null
+++ b/packages/codec/src/schema/crypto.ts
@@ -0,0 +1,22 @@
+export type ProtocolVersion = 1;
+
+export type JsonPrimitive = string | number | boolean | null;
+
+export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
+
+export type JsonObject = { readonly [key: string]: JsonValue };
+
+export type EntityValue = JsonValue | undefined;
+
+export type EntityRecord = { readonly [key: string]: EntityValue };
+
+export interface AuthzIdentity {
+  readonly principal: string;
+  readonly scope: string | readonly string[];
+}
+
+export interface CryptoProvider {
+  readonly hmac: (value: string) => string;
+  readonly versionId?: ((value: string) => string) | undefined;
+}
+
+export type Blake3Hasher = (data: Uint8Array) => Uint8Array;
--- /dev/null
+++ b/packages/codec/src/schema/policy.ts
@@ -0,0 +1,43 @@
+import { UnimplementedError } from "../errors";
+import type { EntityRecord } from "./crypto";
+
+export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";
+
+export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord> {
+  readonly key: Extract<keyof TEntity, string> | string;
+  readonly identity?: readonly string[] | undefined;
+  readonly volatile?: readonly string[] | undefined;
+  readonly secret?: readonly string[] | undefined;
+  readonly noise?: readonly string[] | undefined;
+  readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
+}
+
+export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
+  readonly name: string;
+  readonly keyField: string;
+  readonly config: EntityPolicyConfig<TEntity>;
+  readonly knownPaths: readonly string[];
+  readonly fieldClasses: Readonly<Record<string, FieldClass>>;
+  readonly keyedMaps: Readonly<Record<string, string>>;
+  readonly isClosedSchema: boolean;
+}
+
+export function bindEntityPolicy<TEntity extends EntityRecord>(
+  name: string,
+  config: EntityPolicyConfig<TEntity>,
+  knownPaths?: readonly string[],
+): CompiledEntityPolicy<TEntity> {
+  return {
+    name,
+    keyField: config.key,
+    config,
+    knownPaths: knownPaths ?? [],
+    fieldClasses: { [config.key]: "key" },
+    keyedMaps: config.keyedMaps ?? {},
+    isClosedSchema: knownPaths !== undefined,
+  };
+}
+
+export function classifyPath<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
+  throw new UnimplementedError("classifyPath");
+}
--- /dev/null
+++ b/packages/codec/src/schema/standard.ts
@@ -0,0 +1,44 @@
+import { UnimplementedError } from "../errors";
+import type { JsonValue } from "./crypto";
+
+export interface StandardSchemaPathSegment {
+  readonly key: PropertyKey;
+}
+
+export interface StandardSchemaIssue {
+  readonly message: string;
+  readonly path?: readonly (PropertyKey | StandardSchemaPathSegment)[] | undefined;
+}
+
+export type StandardSchemaResult<TOutput> =
+  | { readonly value: TOutput; readonly issues?: undefined }
+  | { readonly issues: readonly StandardSchemaIssue[] };
+
+export interface StandardSchemaLike<TOutput> {
+  readonly "~standard": {
+    readonly version: 1;
+    readonly vendor: string;
+    readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
+  };
+}
+
+export interface JsonSchemaProperty {
+  readonly type?: string | undefined;
+  readonly enum?: readonly JsonValue[] | undefined;
+  readonly description?: string | undefined;
+  readonly items?: JsonSchemaProperty | undefined;
+  readonly properties?: Readonly<Record<string, JsonSchemaProperty>> | undefined;
+  readonly required?: readonly string[] | undefined;
+  readonly additionalProperties?: boolean | JsonSchemaProperty | undefined;
+}
+
+export interface JsonSchemaObject {
+  readonly type: "object";
+  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
+  readonly required?: readonly string[] | undefined;
+  readonly additionalProperties?: boolean | undefined;
+}
+
+export function extractJsonSchema<TOutput>(_schema: StandardSchemaLike<TOutput>): JsonSchemaObject {
+  throw new UnimplementedError("extractJsonSchema");
+}
+
+export function validateWithSchema<TOutput>(_schema: StandardSchemaLike<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
+  throw new UnimplementedError("validateWithSchema");
+}
--- /dev/null
+++ b/packages/codec/src/schema/projections.ts
@@ -0,0 +1,39 @@
+import { UnimplementedError } from "../errors";
+import type { CryptoProvider, EntityRecord, JsonObject } from "./crypto";
+import type { CompiledEntityPolicy } from "./policy";
+
+export function projectSync<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _entity: TEntity,
+  _crypto: CryptoProvider,
+): JsonObject {
+  throw new UnimplementedError("projectSync");
+}
+
+export function projectPred<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _entity: TEntity,
+  _crypto: CryptoProvider,
+): JsonObject {
+  throw new UnimplementedError("projectPred");
+}
+
+export function projectCas<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _entity: TEntity,
+  _crypto: CryptoProvider,
+): JsonObject {
+  throw new UnimplementedError("projectCas");
+}
+
+export function projectRender<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _entity: TEntity): JsonObject {
+  throw new UnimplementedError("projectRender");
+}
+
+export function redactSecrets<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _entity: TEntity): JsonObject {
+  throw new UnimplementedError("redactSecrets");
+}
--- /dev/null
+++ b/packages/codec/src/codec/cbor.ts
@@ -0,0 +1,10 @@
+import { UnimplementedError } from "../errors";
+import type { JsonValue } from "../schema/crypto";
+
+export function encodeCanonicalCbor(_value: JsonValue): Uint8Array {
+  throw new UnimplementedError("encodeCanonicalCbor");
+}
+
+export function decodeCanonicalCbor(_bytes: Uint8Array): JsonValue {
+  throw new UnimplementedError("decodeCanonicalCbor");
+}
--- /dev/null
+++ b/packages/codec/src/codec/hash.ts
@@ -0,0 +1,52 @@
+import { UnimplementedError } from "../errors";
+import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
+import type { CompiledEntityPolicy } from "../schema/policy";
+
+export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
+  throw new UnimplementedError("defaultBlake3Hasher");
+}
+
+export function blake3Hash(_data: Uint8Array, _hasher?: Blake3Hasher): Uint8Array {
+  throw new UnimplementedError("blake3Hash");
+}
+
+export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string {
+  throw new UnimplementedError("toBase64UrlPrefix");
+}
+
+export function percentEncodeTokenPart(_value: string): string {
+  throw new UnimplementedError("percentEncodeTokenPart");
+}
+
+export function percentDecodeTokenPart(_value: string): string {
+  throw new UnimplementedError("percentDecodeTokenPart");
+}
+
+export function computeSchemaHash<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _hasher?: Blake3Hasher,
+): string {
+  throw new UnimplementedError("computeSchemaHash");
+}
+
+export function computeScope(
+  _protocolVer: ProtocolVersion,
+  _cmd: string,
+  _filters: JsonValue,
+  _authz: AuthzIdentity,
+  _schemaHash: string,
+  _hasher?: Blake3Hasher,
+): string {
+  throw new UnimplementedError("computeScope");
+}
+
+export function computeStateDigest(
+  _protocolVer: ProtocolVersion,
+  _canonicalEntities: readonly JsonValue[],
+  _hasher?: Blake3Hasher,
+): string {
+  throw new UnimplementedError("computeStateDigest");
+}
+
+export function computeCasDigest(_pairs: readonly (readonly [string, string])[], _hasher?: Blake3Hasher): string {
+  throw new UnimplementedError("computeCasDigest");
+}
--- /dev/null
+++ b/packages/codec/src/codec/diff.ts
@@ -0,0 +1,24 @@
+import { UnimplementedError } from "../errors";
+import type { JsonObject, JsonValue } from "../schema/crypto";
+
+export type DiffOp =
+  | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
+  | { readonly kind: "remove"; readonly key: string }
+  | { readonly kind: "collapse"; readonly prefix: string; readonly count: number }
+  | { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }
+  | { readonly kind: "insert"; readonly key: string; readonly pointer: string; readonly value: JsonValue }
+  | { readonly kind: "delete"; readonly key: string; readonly pointer: string }
+  | { readonly kind: "reveal"; readonly key: string; readonly attrs: JsonObject }
+  | { readonly kind: "hide"; readonly count: number };
+
+export function computeEntityDiffs(
+  _prevEntities: readonly JsonObject[],
+  _currEntities: readonly JsonObject[],
+  _keyField: string,
+  _keyedMaps?: Readonly<Record<string, string>>,
+): readonly DiffOp[] {
+  throw new UnimplementedError("computeEntityDiffs");
+}
+
+export function collapseTombstones(_ops: readonly DiffOp[], _survivingKeys: readonly string[]): readonly DiffOp[] {
+  throw new UnimplementedError("collapseTombstones");
+}
--- /dev/null
+++ b/packages/codec/src/frame/json.ts
@@ -0,0 +1,25 @@
+import type { DiffOp } from "../codec/diff";
+import { UnimplementedError } from "../errors";
+import type { JsonObject } from "../schema/crypto";
+
+export type FrameKind = "snapshot" | "delta" | "unchanged" | "plan";
+
+export type PrecondStatus = "ok" | "stale" | "unverified";
+
+export interface FrameBoundary {
+  readonly shown: number;
+  readonly total: number;
+  readonly has_more?: boolean | undefined;
+  readonly after: string;
+}
+
+export interface FrameJsonEnvelope {
+  readonly token: string | null;
+  readonly kind: FrameKind;
+  readonly entities?: readonly JsonObject[] | undefined;
+  readonly ops?: readonly DiffOp[] | undefined;
+  readonly precond?: PrecondStatus | undefined;
+  readonly boundary?: FrameBoundary | undefined;
+}
+
+export function buildFrameJson(_envelope: FrameJsonEnvelope): string {
+  throw new UnimplementedError("buildFrameJson");
+}
--- /dev/null
+++ b/packages/codec/src/frame/framer.ts
@@ -0,0 +1,93 @@
+import { UnimplementedError } from "../errors";
+import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
+import type { CompiledEntityPolicy } from "../schema/policy";
+import type { FrameJsonEnvelope, FrameKind } from "./json";
+
+export interface ViewSigData {
+  readonly fieldsTag?: string | undefined;
+  readonly afterKey?: string | undefined;
+  readonly cutKey?: string | undefined;
+  readonly hop: number;
+}
+
+export interface TokenData {
+  readonly scope: string | null;
+  readonly state: string;
+  readonly cas: string;
+  readonly viewSig: ViewSigData | null;
+}
+
+export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
+  readonly fields?: readonly string[] | undefined;
+  readonly budget?: number | undefined;
+  readonly after?: string | undefined;
+  readonly format?: "compact" | "json" | "human" | undefined;
+  readonly repairPrefix?: string | undefined;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+}
+
+export interface FramePrevInput {
+  readonly state: string;
+  readonly cas: string;
+  readonly entities: readonly EntityRecord[];
+  readonly viewSig: ViewSigData | null;
+}
+
+export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly state: string;
+  readonly cas: string;
+  readonly entities: readonly TEntity[];
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly scope: string;
+  readonly since: TokenData;
+  readonly currState: string;
+  readonly currCas: string;
+  readonly view: ViewOptions<TEntity>;
+}
+
+export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly scope: string;
+  readonly prev: FramePrevInput | null;
+  readonly curr: FrameCurrInput<TEntity>;
+  readonly view: ViewOptions<TEntity>;
+}
+
+export interface FrameResult {
+  readonly kind: FrameKind;
+  readonly token: string | null;
+  readonly text: string;
+  readonly json: string;
+  readonly envelope: FrameJsonEnvelope;
+  readonly renderEntities: readonly JsonObject[];
+}
+
+export interface CodecOptions {
+  readonly crypto: CryptoProvider;
+  readonly hasher?: Blake3Hasher | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+}
+
+export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
+  readonly schemaHash: string;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
+  readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
+  readonly frame: (input: FrameInput<TEntity>) => FrameResult;
+}
+
+export function createCodec<TEntity extends EntityRecord>(
+  policy: CompiledEntityPolicy<TEntity>,
+  _options: CodecOptions,
+): CodecInstance<TEntity> {
+  return {
+    schemaHash: "",
+    policy,
+    hashState: (_protocolVer: ProtocolVersion, _entities: readonly TEntity[]): string => {
+      throw new UnimplementedError("CodecInstance.hashState");
+    },
+    tryFrameUnchanged: (_input: TryUnchangedInput<TEntity>): FrameResult | null => {
+      throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
+    },
+    frame: (_input: FrameInput<TEntity>): FrameResult => {
+      throw new UnimplementedError("CodecInstance.frame");
+    },
+  };
+}
--- /dev/null
+++ b/packages/codec/src/cache/ring.ts
@@ -0,0 +1,24 @@
+import { UnimplementedError } from "../errors";
+import type { EntityRecord, ProtocolVersion } from "../schema/crypto";
+
+export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
+  get(ver: ProtocolVersion, scope: string, state: string): readonly TEntity[] | null;
+  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
+}
+
+export interface MemoryBaselineRingOptions {
+  readonly maxEntriesPerScope?: number | undefined;
+}
+
+export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
+  public readonly maxEntriesPerScope: number;
+
+  public constructor(options?: MemoryBaselineRingOptions) {
+    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
+  }
+
+  public get(_ver: ProtocolVersion, _scope: string, _state: string): readonly TEntity[] | null {
+    throw new UnimplementedError("MemoryBaselineRing.get");
+  }
+
+  public put(_ver: ProtocolVersion, _scope: string, _state: string, _entities: readonly TEntity[]): void {
+    throw new UnimplementedError("MemoryBaselineRing.put");
+  }
+}
--- /dev/null
+++ b/packages/codec/src/index.ts
@@ -0,0 +1,52 @@
+export { type BaselineCache, MemoryBaselineRing, type MemoryBaselineRingOptions } from "./cache/ring";
+export { decodeCanonicalCbor, encodeCanonicalCbor } from "./codec/cbor";
+export { collapseTombstones, computeEntityDiffs, type DiffOp } from "./codec/diff";
+export {
+  blake3Hash,
+  computeCasDigest,
+  computeSchemaHash,
+  computeScope,
+  computeStateDigest,
+  defaultBlake3Hasher,
+  percentDecodeTokenPart,
+  percentEncodeTokenPart,
+  toBase64UrlPrefix,
+} from "./codec/hash";
+export { CodecError, type CodecErrorCode, UnimplementedError } from "./errors";
+export {
+  type CodecInstance,
+  type CodecOptions,
+  createCodec,
+  type FrameCurrInput,
+  type FrameInput,
+  type FramePrevInput,
+  type FrameResult,
+  type TokenData,
+  type TryUnchangedInput,
+  type ViewOptions,
+  type ViewSigData,
+} from "./frame/framer";
+export { buildFrameJson, type FrameBoundary, type FrameJsonEnvelope, type FrameKind, type PrecondStatus } from "./frame/json";
+export type {
+  AuthzIdentity,
+  Blake3Hasher,
+  CryptoProvider,
+  EntityRecord,
+  EntityValue,
+  JsonObject,
+  JsonPrimitive,
+  JsonValue,
+  ProtocolVersion,
+} from "./schema/crypto";
+export { bindEntityPolicy, classifyPath, type CompiledEntityPolicy, type EntityPolicyConfig, type FieldClass } from "./schema/policy";
+export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections";
+export {
+  extractJsonSchema,
+  type JsonSchemaObject,
+  type JsonSchemaProperty,
+  type StandardSchemaIssue,
+  type StandardSchemaLike,
+  type StandardSchemaPathSegment,
+  type StandardSchemaResult,
+  validateWithSchema,
+} from "./schema/standard";
--- /dev/null
+++ b/packages/viewsig/package.json
@@ -0,0 +1,19 @@
+{
+  "name": "@dyffr/viewsig",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/viewsig/src/token.ts
@@ -0,0 +1,73 @@
+import { UnimplementedError } from "@dyffr/codec";
+
+export type ViewSigErrorCode =
+  | "INVALID_TOKEN"
+  | "INVALID_VIEWSIG"
+  | "SCOPE_MISMATCH"
+  | "CAS_CONFLICT"
+  | "HIDDEN_TARGET"
+  | "FIELD_MASKED"
+  | "UNKNOWN_FIELDS_DIGEST";
+
+export class ViewSigError extends Error {
+  public readonly code: ViewSigErrorCode;
+  public readonly retryable: boolean;
+  public readonly hint?: string | undefined;
+  public readonly expected?: string | undefined;
+  public readonly actual?: string | undefined;
+
+  public constructor(
+    code: ViewSigErrorCode,
+    options?: {
+      readonly message?: string | undefined;
+      readonly retryable?: boolean | undefined;
+      readonly hint?: string | undefined;
+      readonly expected?: string | undefined;
+      readonly actual?: string | undefined;
+    },
+  ) {
+    super(options?.message ?? code);
+    this.name = "ViewSigError";
+    this.code = code;
+    this.retryable = options?.retryable ?? code === "CAS_CONFLICT";
+    this.hint = options?.hint;
+    this.expected = options?.expected;
+    this.actual = options?.actual;
+  }
+}
+
+export interface ViewSig {
+  readonly fieldsTag?: string | undefined;
+  readonly afterKey?: string | undefined;
+  readonly cutKey?: string | undefined;
+  readonly hop: number;
+}
+
+export interface ParsedToken {
+  readonly scope: string | null;
+  readonly state: string;
+  readonly cas: string;
+  readonly viewSig: ViewSig | null;
+}
+
+export interface FieldsRegistry {
+  resolve(fieldsDigest4: string): readonly string[] | null;
+  register(fields: readonly string[]): string;
+}
+
+export function parseToken(_tokenStr: string): ParsedToken {
+  throw new UnimplementedError("parseToken");
+}
+
+export function formatToken(_token: ParsedToken): string {
+  throw new UnimplementedError("formatToken");
+}
+
+export function parseViewSig(_raw: string): ViewSig {
+  throw new UnimplementedError("parseViewSig");
+}
+
+export function formatViewSig(_viewSig: ViewSig): string {
+  throw new UnimplementedError("formatViewSig");
+}
+
+export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
+  throw new UnimplementedError("encodeFieldsTag");
+}
+
+export function decodeFieldsTag(
+  _knownPaths: readonly string[],
+  _fieldsTag: string,
+  _registry?: FieldsRegistry,
+): readonly string[] | null {
+  throw new UnimplementedError("decodeFieldsTag");
+}
--- /dev/null
+++ b/packages/viewsig/src/occ.ts
@@ -0,0 +1,32 @@
+import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, UnimplementedError } from "@dyffr/codec";
+import type { FieldsRegistry, ViewSig } from "./token";
+
+export interface ScopeMetadata {
+  readonly command: string;
+  readonly canonical_filters: JsonValue;
+  readonly authz_identity: string;
+  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
+}
+
+export interface VisibilityCheckInput {
+  readonly targetKey: string;
+  readonly requiredFields?: readonly string[] | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
+}
+
+export interface ScopeValidationInput {
+  readonly tokenScope: string | null;
+  readonly defaultReadScope: string;
+  readonly expectedWriteScopeFilters: JsonValue;
+  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
+}
+
+export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
+  throw new UnimplementedError("assertScopeCompatible");
+}
+
+export function assertVisible<TEntity extends EntityRecord>(
+  _policy: CompiledEntityPolicy<TEntity>,
+  _viewSig: ViewSig | null,
+  _input: VisibilityCheckInput,
+): void {
+  throw new UnimplementedError("assertVisible");
+}
--- /dev/null
+++ b/packages/viewsig/src/transport.ts
@@ -0,0 +1,80 @@
+import type { FrameKind, JsonObject, JsonSchemaObject, ProtocolVersion } from "@dyffr/codec";
+
+export interface TransportCapabilities {
+  readonly baseline: boolean;
+  readonly merkle: boolean;
+  readonly wal: boolean;
+  readonly gate: boolean;
+}
+
+export type TransportOutcome = "OK" | "ERROR" | "CONFLICT" | "GATE_TIMEOUT" | "AMBIGUOUS_COMMIT";
+
+export type ExitCode = 0 | 1 | 4 | 5 | 6;
+
+export const OUTCOME_TO_EXIT_CODE: Readonly<Record<TransportOutcome, ExitCode>> = {
+  OK: 0,
+  ERROR: 1,
+  CONFLICT: 4,
+  GATE_TIMEOUT: 5,
+  AMBIGUOUS_COMMIT: 6,
+};
+
+export interface AxisFlags {
+  readonly since?: string | undefined;
+  readonly have?: string | undefined;
+  readonly repair?: string | undefined;
+  readonly fields?: readonly string[] | undefined;
+  readonly budget?: number | undefined;
+  readonly after?: string | undefined;
+  readonly format?: "compact" | "json" | "human" | undefined;
+  readonly ifState?: string | undefined;
+  readonly opId?: string | undefined;
+  readonly plan?: boolean | undefined;
+  readonly allowRacyCas?: boolean | undefined;
+  readonly until?: string | undefined;
+  readonly timeoutMs?: number | undefined;
+  readonly progressFd?: number | undefined;
+}
+
+export interface TransportErrorPayload {
+  readonly code: string;
+  readonly retryable: boolean;
+  readonly retry_after_ms?: number | undefined;
+  readonly trace_id: string;
+  readonly hint?: string | undefined;
+  readonly expected?: string | undefined;
+  readonly actual?: string | undefined;
+  readonly op_id?: string | undefined;
+}
+
+export interface TransportFrameData {
+  readonly kind: FrameKind | "ambiguous";
+  readonly token: string | null;
+  readonly text: string;
+  readonly json: string;
+}
+
+export interface TransportProgressEvent {
+  readonly progress: number;
+  readonly total?: number | undefined;
+  readonly message: string;
+}
+
+export interface TransportCommandSpec {
+  readonly name: string;
+  readonly kind: "query" | "mutate";
+  readonly description?: string | undefined;
+  readonly inputSchema: JsonSchemaObject;
+  readonly requireOpId: boolean;
+  readonly argKeys: readonly string[];
+}
+
+export interface TransportInvocationInput {
+  readonly command: string;
+  readonly args: JsonObject;
+  readonly sync: AxisFlags;
+  readonly traceId: string;
+  readonly authHeader?: string | undefined;
+}
+
+export interface TransportInvocationResult {
+  readonly outcome: TransportOutcome;
+  readonly exitCode: ExitCode;
+  readonly frame?: TransportFrameData | undefined;
+  readonly renderEntities?: readonly JsonObject[] | undefined;
+  readonly error?: TransportErrorPayload | undefined;
+}
+
+export interface TransportApp {
+  readonly name: string;
+  readonly version: ProtocolVersion;
+  readonly capabilities: TransportCapabilities;
+  readonly commands: readonly TransportCommandSpec[];
+  readonly invoke: (
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
--- /dev/null
+++ b/packages/viewsig/src/index.ts
@@ -0,0 +1,33 @@
+export { type JsonObject, type JsonSchemaObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
+export {
+  decodeFieldsTag,
+  encodeFieldsTag,
+  type FieldsRegistry,
+  formatToken,
+  formatViewSig,
+  type ParsedToken,
+  parseToken,
+  parseViewSig,
+  type ViewSig,
+  ViewSigError,
+  type ViewSigErrorCode,
+} from "./token";
+export {
+  type AxisFlags,
+  type ExitCode,
+  OUTCOME_TO_EXIT_CODE,
+  type TransportApp,
+  type TransportCapabilities,
+  type TransportCommandSpec,
+  type TransportErrorPayload,
+  type TransportFrameData,
+  type TransportInvocationInput,
+  type TransportInvocationResult,
+  type TransportOutcome,
+  type TransportProgressEvent,
+} from "./transport";
--- /dev/null
+++ b/packages/merkle/package.json
@@ -0,0 +1,20 @@
+{
+  "name": "@dyffr/merkle",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/merkle/src/index.ts
@@ -0,0 +1,46 @@
+import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { ViewSig } from "@dyffr/viewsig";
+
+export interface Radix16Node {
+  readonly prefix: string;
+  readonly hash: string;
+  readonly count: number;
+  readonly children: readonly (Radix16Node | null)[];
+}
+
+export interface MerkleTrie {
+  readonly root: string;
+  readonly count: number;
+  readonly head: Radix16Node;
+  readonly keyField: string;
+}
+
+export interface MerkleAttestation {
+  readonly root: string;
+  readonly count: number;
+}
+
+export interface MerkleRepairResult {
+  readonly prefix: string;
+  readonly entities: readonly JsonObject[];
+  readonly attestation: MerkleAttestation;
+}
+
+export function parseHaveAttestation(_raw: string): MerkleAttestation {
+  throw new UnimplementedError("parseHaveAttestation");
+}
+
+export function buildMerkleTrie(
+  _protocolVer: ProtocolVersion,
+  _entities: readonly JsonObject[],
+  _keyField: string,
+  _hasher?: Blake3Hasher,
+): MerkleTrie {
+  throw new UnimplementedError("buildMerkleTrie");
+}
+
+export function computeAttestation(
+  _protocolVer: ProtocolVersion,
+  _sliceEntities: readonly JsonObject[],
+  _keyField: string,
+  _viewSig?: ViewSig | null,
+  _hasher?: Blake3Hasher,
+): MerkleAttestation {
+  throw new UnimplementedError("computeAttestation");
+}
+
+export function verifyHaveAttestation(_expected: MerkleAttestation, _actual: MerkleAttestation): boolean {
+  throw new UnimplementedError("verifyHaveAttestation");
+}
+
+export function extractRepairSubtree(_trie: MerkleTrie, _prefix: string): MerkleRepairResult {
+  throw new UnimplementedError("extractRepairSubtree");
+}
```

Ready for **Part 2/4** (`@dyffr/store`, `@dyffr/store-redis`, `@dyffr/store-s3`, `@dyffr/wal`, `@dyffr/gate`) — say `next` when ready.




Part **2/4**: Polyfill Storage & Runtime (`@dyffr/store`, `@dyffr/store-redis`, `@dyffr/store-s3`, `@dyffr/wal`, `@dyffr/gate`).

```diff
--- /dev/null
+++ b/packages/store/package.json
@@ -0,0 +1,20 @@
+{
+  "name": "@dyffr/store",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/store/src/secrets.ts
@@ -0,0 +1,9 @@
+import { type CryptoProvider, UnimplementedError } from "@dyffr/codec";
+
+export function resolveSecretKeyPath(_binName: string, _stateHome?: string): string {
+  throw new UnimplementedError("resolveSecretKeyPath");
+}
+
+export function createDefaultCryptoProvider(_binName: string, _stateHome?: string): CryptoProvider {
+  throw new UnimplementedError("createDefaultCryptoProvider");
+}
--- /dev/null
+++ b/packages/store/src/lock.ts
@@ -0,0 +1,18 @@
+import { UnimplementedError } from "@dyffr/codec";
+
+export interface FileLockHandle {
+  readonly path: string;
+  readonly fd: number;
+}
+
+export function acquireFlock(_lockPath: string): FileLockHandle {
+  throw new UnimplementedError("acquireFlock");
+}
+
+export function tryAcquireFlock(_lockPath: string): FileLockHandle | null {
+  throw new UnimplementedError("tryAcquireFlock");
+}
+
+export function releaseFlock(_handle: FileLockHandle): void {
+  throw new UnimplementedError("releaseFlock");
+}
--- /dev/null
+++ b/packages/store/src/memory.ts
@@ -0,0 +1,42 @@
+import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { ScopeMetadata } from "@dyffr/viewsig";
+import type { BaselineEntry, BaselineStore, StoreBundle } from "./index";
+
+export interface MemoryStoreOptions {
+  readonly binName?: string | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+  readonly withIntents?: boolean | undefined;
+}
+
+export class MemoryBaselineStore implements BaselineStore {
+  public readonly maxEntriesPerScope: number;
+
+  public constructor(maxEntriesPerScope: number = 64) {
+    this.maxEntriesPerScope = maxEntriesPerScope;
+  }
+
+  public getBaseline(_ver: ProtocolVersion, _scope: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
+    throw new UnimplementedError("MemoryBaselineStore.getBaseline");
+  }
+
+  public putBaseline(_entry: BaselineEntry): Promise<void> {
+    throw new UnimplementedError("MemoryBaselineStore.putBaseline");
+  }
+
+  public getScopeMeta(_ver: ProtocolVersion, _scopeOrPrefix: string): Promise<ScopeMetadata | null> {
+    throw new UnimplementedError("MemoryBaselineStore.getScopeMeta");
+  }
+
+  public putScopeMeta(_ver: ProtocolVersion, _scope: string, _meta: ScopeMetadata): Promise<void> {
+    throw new UnimplementedError("MemoryBaselineStore.putScopeMeta");
+  }
+
+  public sweep(_maxBytes: number, _ttlMs: number): Promise<number> {
+    throw new UnimplementedError("MemoryBaselineStore.sweep");
+  }
+}
+
+export function createMemoryStore(_options?: MemoryStoreOptions): StoreBundle {
+  throw new UnimplementedError("createMemoryStore");
+}
--- /dev/null
+++ b/packages/store/src/fs.ts
@@ -0,0 +1,19 @@
+import { type CryptoProvider, UnimplementedError } from "@dyffr/codec";
+import type { StoreBundle } from "./index";
+
+export interface FsStoreOptions {
+  readonly binName: string;
+  readonly cacheDir?: string | undefined;
+  readonly stateDir?: string | undefined;
+  readonly maxBytes?: number | undefined;
+  readonly ttlMs?: number | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+}
+
+export function resolveCacheRoot(_binName: string, _cacheDir?: string): string {
+  throw new UnimplementedError("resolveCacheRoot");
+}
+
+export function createFsStore(_options: FsStoreOptions): StoreBundle {
+  throw new UnimplementedError("createFsStore");
+}
--- /dev/null
+++ b/packages/store/src/index.ts
@@ -0,0 +1,80 @@
+import { type CryptoProvider, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { ScopeMetadata } from "@dyffr/viewsig";
+
+export const DYFR_MAGIC: string = "DYFR";
+export const BIN_FORMAT_VERSION: ProtocolVersion = 1;
+
+export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR";
+
+export class StoreError extends Error {
+  public readonly code: StoreErrorCode;
+  public readonly retryable: boolean;
+
+  public constructor(code: StoreErrorCode, message: string, retryable: boolean = false) {
+    super(message);
+    this.name = "StoreError";
+    this.code = code;
+    this.retryable = retryable;
+  }
+}
+
+export interface BaselineEntry {
+  readonly protocolVer: ProtocolVersion;
+  readonly scope: string;
+  readonly stateDigest: string;
+  readonly cas: string;
+  readonly entities: readonly EntityRecord[];
+  readonly createdAtMs?: number | undefined;
+}
+
+export type IntentStatus = "PENDING" | "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
+
+export interface IntentRecord {
+  readonly protocolVer: ProtocolVersion;
+  readonly scope: string;
+  readonly opId: string;
+  readonly status: IntentStatus;
+  readonly expectedCas: string;
+  readonly leaseExpiresAtMs: number;
+  readonly resultFrameText?: string | undefined;
+  readonly resultFrameJson?: string | undefined;
+  readonly errorCode?: string | undefined;
+  readonly errorMessage?: string | undefined;
+}
+
+export interface IntentFinalizeUpdate {
+  readonly status: "COMMITTED" | "ABORTED";
+  readonly resultFrameText?: string | undefined;
+  readonly resultFrameJson?: string | undefined;
+  readonly errorCode?: string | undefined;
+  readonly errorMessage?: string | undefined;
+}
+
+export interface BaselineStore {
+  getBaseline(ver: ProtocolVersion, scope: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
+  putBaseline(entry: BaselineEntry): Promise<void>;
+  getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
+  putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
+  sweep?: ((maxBytes: number, ttlMs: number) => Promise<number>) | undefined;
+}
+
+export interface IntentStore {
+  getIntent(ver: ProtocolVersion, scope: string, opId: string): Promise<IntentRecord | null>;
+  putIntentPending(record: IntentRecord): Promise<boolean>;
+  finalizeIntent(ver: ProtocolVersion, scope: string, opId: string, update: IntentFinalizeUpdate): Promise<void>;
+}
+
+export interface StoreBundle {
+  readonly baselines: BaselineStore;
+  readonly intents: IntentStore | null;
+  readonly crypto: CryptoProvider;
+}
+
+export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
+  throw new UnimplementedError("encodeBinRecord");
+}
+
+export function decodeBinRecord(_bytes: Uint8Array, _expectedStateOrPrefix?: string): BaselineEntry {
+  throw new UnimplementedError("decodeBinRecord");
+}
+
+export { createFsStore, type FsStoreOptions, resolveCacheRoot } from "./fs";
+export { acquireFlock, type FileLockHandle, releaseFlock, tryAcquireFlock } from "./lock";
+export { createMemoryStore, MemoryBaselineStore, type MemoryStoreOptions } from "./memory";
+export { createDefaultCryptoProvider, resolveSecretKeyPath } from "./secrets";
--- /dev/null
+++ b/packages/store-redis/package.json
@@ -0,0 +1,21 @@
+{
+  "name": "@dyffr/store-redis",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/store-redis/src/index.ts
@@ -0,0 +1,16 @@
+import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { StoreBundle } from "@dyffr/store";
+import type { ScopeMetadata } from "@dyffr/viewsig";
+
+export interface RedisStoreOptions {
+  readonly url?: string | undefined;
+  readonly keyPrefix?: string | undefined;
+  readonly ttlSeconds?: number | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+  readonly defaultScopeMeta?: ScopeMetadata | undefined;
+}
+
+export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
+  throw new UnimplementedError("createRedisStore");
+}
--- /dev/null
+++ b/packages/store-s3/package.json
@@ -0,0 +1,21 @@
+{
+  "name": "@dyffr/store-s3",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/store-s3/src/index.ts
@@ -0,0 +1,17 @@
+import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { BaselineEntry, BaselineStore } from "@dyffr/store";
+import type { ScopeMetadata } from "@dyffr/viewsig";
+
+export interface S3StoreOptions {
+  readonly bucket: string;
+  readonly prefix?: string | undefined;
+  readonly endpoint?: string | undefined;
+  readonly region?: string | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+  readonly seedEntry?: BaselineEntry | undefined;
+  readonly defaultScopeMeta?: ScopeMetadata | undefined;
+}
+
+export function createS3Store(_options: S3StoreOptions): BaselineStore {
+  throw new UnimplementedError("createS3Store");
+}
--- /dev/null
+++ b/packages/wal/package.json
@@ -0,0 +1,21 @@
+{
+  "name": "@dyffr/wal",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/wal/src/index.ts
@@ -0,0 +1,60 @@
+import { type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import type { IntentRecord, IntentStore } from "@dyffr/store";
+import type { ViewSigErrorCode } from "@dyffr/viewsig";
+
+export type WalErrorCode = "MISSING_OP_ID" | "EXPIRED_AMBIGUOUS" | "AMBIGUOUS_COMMIT" | ViewSigErrorCode;
+
+export class WalError extends Error {
+  public readonly code: WalErrorCode;
+  public readonly opId: string;
+  public readonly retryable: boolean;
+
+  public constructor(code: WalErrorCode, opId: string, message: string, retryable: boolean = false) {
+    super(message);
+    this.name = "WalError";
+    this.code = code;
+    this.opId = opId;
+    this.retryable = retryable;
+  }
+}
+
+export interface WalConfig {
+  readonly leaseTtlMs?: number | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+}
+
+export type MutateOutcome =
+  | { readonly kind: "committed"; readonly cas: string; readonly entities?: readonly EntityRecord[] | undefined }
+  | { readonly kind: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
+  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
+  | { readonly kind: "ambiguous"; readonly message: string };
+
+export interface WalRenderResult {
+  readonly text: string;
+  readonly json: string;
+  readonly token: string | null;
+}
+
+export interface WalRunParams {
+  readonly store: IntentStore;
+  readonly scope: string;
+  readonly opId: string;
+  readonly expectedCas: string;
+  readonly execute: () => Promise<MutateOutcome>;
+  readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
+  readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<WalRenderResult>;
+}
+
+export type WalRunResult =
+  | { readonly status: "committed"; readonly text: string; readonly json: string; readonly token: string | null; readonly replayed: boolean }
+  | { readonly status: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
+  | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
+  | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };
+
+export interface IntentWal {
+  run(params: WalRunParams): Promise<WalRunResult>;
+}
+
+export function createIntentWal(_config?: WalConfig): IntentWal {
+  throw new UnimplementedError("createIntentWal");
+}
--- /dev/null
+++ b/packages/gate/package.json
@@ -0,0 +1,21 @@
+{
+  "name": "@dyffr/gate",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/gate/src/index.ts
@@ -0,0 +1,68 @@
+import { type CompiledEntityPolicy, type CryptoProvider, type EntityRecord, type JsonObject, UnimplementedError } from "@dyffr/codec";
+import type { FileLockHandle } from "@dyffr/store";
+import type { TransportProgressEvent } from "@dyffr/viewsig";
+
+export type GateErrorCode = "INVALID_CEL" | "FUEL_EXHAUSTED" | "WAITER_LIMIT_EXCEEDED" | "GATE_TIMEOUT";
+
+export class GateError extends Error {
+  public readonly code: GateErrorCode;
+  public readonly retryable: boolean;
+  public readonly retryAfterMs?: number | undefined;
+
+  public constructor(code: GateErrorCode, message: string, retryable: boolean = false, retryAfterMs?: number) {
+    super(message);
+    this.name = "GateError";
+    this.code = code;
+    this.retryable = retryable;
+    this.retryAfterMs = retryAfterMs;
+  }
+}
+
+export interface GateConfig {
+  readonly minBackoffMs?: number | undefined;
+  readonly maxBackoffMs?: number | undefined;
+  readonly maxConcurrentWaiters?: number | undefined;
+  readonly maxFuel?: number | undefined;
+  readonly lockDir?: string | undefined;
+}
+
+export type CelLiteral = string | number | boolean | null;
+
+export type CelAstNode =
+  | { readonly kind: "literal"; readonly value: CelLiteral }
+  | { readonly kind: "ident"; readonly name: string }
+  | { readonly kind: "member"; readonly target: CelAstNode; readonly property: string }
+  | { readonly kind: "unary"; readonly op: "!" | "-"; readonly operand: CelAstNode }
+  | { readonly kind: "binary"; readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||"; readonly left: CelAstNode; readonly right: CelAstNode }
+  | { readonly kind: "call"; readonly fn: "size" | "has" | "exists" | "all"; readonly args: readonly CelAstNode[] };
+
+export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface GateWaitInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly scope: string;
+  readonly expr: string;
+  readonly timeoutMs: number;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly crypto: CryptoProvider;
+  readonly poll: () => Promise<GateSnapshot<TEntity>>;
+  readonly onProgress?: ((event: TransportProgressEvent) => void) | undefined;
+  readonly waiterLock?: FileLockHandle | undefined;
+}
+
+export interface GatePollResult<TEntity extends EntityRecord = EntityRecord> {
+  readonly satisfied: boolean;
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+  readonly polls: number;
+}
+
+export function parseCelSubset(_expr: string): CelAstNode {
+  throw new UnimplementedError("parseCelSubset");
+}
+
+export function evaluateCelSubset(_ast: CelAstNode, _predEntity: JsonObject, _maxFuel?: number): boolean {
+  throw new UnimplementedError("evaluateCelSubset");
+}
+
+export function waitForGate<TEntity extends EntityRecord>(_input: GateWaitInput<TEntity>, _config?: GateConfig): Promise<GatePollResult<TEntity>> {
+  throw new UnimplementedError("waitForGate");
+}
```

Ready for **Part 3/4** (`@dyffr/cli`, `@dyffr/mcp`) — say `next` when ready.




Part **3/4**: Transports (`@dyffr/cli`, `@dyffr/mcp`).

```diff
--- /dev/null
+++ b/packages/cli/package.json
@@ -0,0 +1,19 @@
+{
+  "name": "@dyffr/cli",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/cli/src/flags.ts
@@ -0,0 +1,34 @@
+import {
+  type AxisFlags,
+  type JsonObject,
+  type TransportApp,
+  type TransportCommandSpec,
+  UnimplementedError,
+} from "@dyffr/viewsig";
+
+export class CliFlagError extends Error {
+  public readonly code: string;
+  public readonly hint?: string | undefined;
+
+  public constructor(code: string, message: string, hint?: string) {
+    super(message);
+    this.name = "CliFlagError";
+    this.code = code;
+    this.hint = hint;
+  }
+}
+
+export interface ParsedCliInvocation {
+  readonly command: TransportCommandSpec;
+  readonly args: JsonObject;
+  readonly sync: AxisFlags;
+}
+
+export function parseCliArgs(
+  _app: TransportApp,
+  _argv: readonly string[],
+  _isTty: boolean,
+): ParsedCliInvocation {
+  throw new UnimplementedError("parseCliArgs");
+}
--- /dev/null
+++ b/packages/cli/src/render-human.ts
@@ -0,0 +1,5 @@
+import { type JsonObject, UnimplementedError } from "@dyffr/viewsig";
+
+export function renderHumanTable(_entities: readonly JsonObject[], _columns?: readonly string[]): string {
+  throw new UnimplementedError("renderHumanTable");
+}
--- /dev/null
+++ b/packages/cli/src/channel.ts
@@ -0,0 +1,22 @@
+import { type TransportErrorPayload, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";
+
+export interface CliChannelOptions {
+  readonly progressFd?: number | undefined;
+  readonly traceParent?: string | undefined;
+}
+
+export function resolveProgressFd(_rawFd?: number): number | null {
+  throw new UnimplementedError("resolveProgressFd");
+}
+
+export function writePrimaryFrame(_text: string): void {
+  throw new UnimplementedError("writePrimaryFrame");
+}
+
+export function writeStderrError(_payload: TransportErrorPayload): void {
+  throw new UnimplementedError("writeStderrError");
+}
+
+export function writeProgressHeartbeat(_event: TransportProgressEvent, _options?: CliChannelOptions): void {
+  throw new UnimplementedError("writeProgressHeartbeat");
+}
--- /dev/null
+++ b/packages/cli/src/index.ts
@@ -0,0 +1,19 @@
+import { type ExitCode, type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+
+export interface ServeCliOptions {
+  readonly argv?: readonly string[] | undefined;
+  readonly isTty?: boolean | undefined;
+  readonly authHeader?: string | undefined;
+  readonly traceParent?: string | undefined;
+}
+
+export function serveCli(_app: TransportApp, _options?: ServeCliOptions): Promise<ExitCode> {
+  throw new UnimplementedError("serveCli");
+}
+
+export {
+  type CliChannelOptions,
+  resolveProgressFd,
+  writePrimaryFrame,
+  writeProgressHeartbeat,
+  writeStderrError,
+} from "./channel";
+export { CliFlagError, parseCliArgs, type ParsedCliInvocation } from "./flags";
+export { renderHumanTable } from "./render-human";
--- /dev/null
+++ b/packages/mcp/package.json
@@ -0,0 +1,19 @@
+{
+  "name": "@dyffr/mcp",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/viewsig": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/mcp/src/schema.ts
@@ -0,0 +1,40 @@
+import {
+  type AxisFlags,
+  type JsonObject,
+  type JsonSchemaObject,
+  type TransportApp,
+  type TransportCapabilities,
+  UnimplementedError,
+} from "@dyffr/viewsig";
+
+export interface McpSyncInput {
+  readonly since?: string | undefined;
+  readonly have?: string | undefined;
+  readonly repair?: string | undefined;
+  readonly fields?: readonly string[] | undefined;
+  readonly budget?: number | undefined;
+  readonly after?: string | undefined;
+  readonly if_state?: string | undefined;
+  readonly op_id?: string | undefined;
+  readonly plan?: boolean | undefined;
+  readonly allow_racy_cas?: boolean | undefined;
+  readonly until?: string | undefined;
+  readonly timeout?: string | undefined;
+}
+
+export interface McpToolDefinition {
+  readonly name: string;
+  readonly description: string;
+  readonly inputSchema: JsonSchemaObject;
+}
+
+export interface ExtractedMcpArgs {
+  readonly args: JsonObject;
+  readonly sync: AxisFlags;
+}
+
+export function buildMcpTools(_app: TransportApp, _capabilities: TransportCapabilities): readonly McpToolDefinition[] {
+  throw new UnimplementedError("buildMcpTools");
+}
+
+export function extractSyncArgs(_rawArgs: JsonObject, _capabilities: TransportCapabilities): ExtractedMcpArgs {
+  throw new UnimplementedError("extractSyncArgs");
+}
--- /dev/null
+++ b/packages/mcp/src/mapper.ts
@@ -0,0 +1,39 @@
+import {
+  type TransportInvocationResult,
+  type TransportOutcome,
+  type TransportProgressEvent,
+  UnimplementedError,
+} from "@dyffr/viewsig";
+
+export interface McpTextContent {
+  readonly type: "text";
+  readonly text: string;
+}
+
+export interface McpToolCallMeta {
+  readonly outcome?: TransportOutcome | undefined;
+  readonly retryable?: boolean | undefined;
+  readonly trace_id?: string | undefined;
+}
+
+export interface McpToolCallResult {
+  readonly isError: boolean;
+  readonly content: readonly McpTextContent[];
+  readonly _meta?: McpToolCallMeta | undefined;
+}
+
+export interface McpProgressNotification {
+  readonly method: "notifications/progress";
+  readonly params: {
+    readonly progressToken: string | number;
+    readonly progress: number;
+    readonly total?: number | undefined;
+    readonly message: string;
+  };
+}
+
+export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
+  throw new UnimplementedError("mapOutcomeToMcp");
+}
+
+export function formatProgressNotification(
+  _progressToken: string | number,
+  _event: TransportProgressEvent,
+): McpProgressNotification {
+  throw new UnimplementedError("formatProgressNotification");
+}
--- /dev/null
+++ b/packages/mcp/src/stdio.ts
@@ -0,0 +1,11 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+
+export interface McpStdioOptions {
+  readonly protocolVersion?: string | undefined;
+  readonly authHeader?: string | undefined;
+}
+
+export function serveMcpStdio(_app: TransportApp, _options?: McpStdioOptions): Promise<void> {
+  throw new UnimplementedError("serveMcpStdio");
+}
--- /dev/null
+++ b/packages/mcp/src/http.ts
@@ -0,0 +1,19 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+
+export interface McpHttpOptions {
+  readonly port?: number | undefined;
+  readonly hostname?: string | undefined;
+  readonly path?: string | undefined;
+}
+
+export interface McpHttpServerHandle {
+  readonly url: string;
+  readonly port: number;
+  stop(): Promise<void>;
+}
+
+export function serveMcpHttp(_app: TransportApp, _options?: McpHttpOptions): Promise<McpHttpServerHandle> {
+  throw new UnimplementedError("serveMcpHttp");
+}
--- /dev/null
+++ b/packages/mcp/src/client-proxy.ts
@@ -0,0 +1,22 @@
+import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/viewsig";
+import type { McpToolCallResult } from "./mapper";
+
+export interface McpClientProxyOptions {
+  readonly keyField?: string | undefined;
+  readonly protocolVer?: ProtocolVersion | undefined;
+  readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
+}
+
+export interface McpClientProxy {
+  call(name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult>;
+  resetCache(): void;
+}
+
+export function createMcpClientProxy(_options: McpClientProxyOptions): McpClientProxy {
+  throw new UnimplementedError("createMcpClientProxy");
+}
--- /dev/null
+++ b/packages/mcp/src/index.ts
@@ -0,0 +1,33 @@
+import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
+
+export interface ServeMcpOptions {
+  readonly transport?: "stdio" | "http" | undefined;
+  readonly port?: number | undefined;
+  readonly hostname?: string | undefined;
+  readonly path?: string | undefined;
+  readonly authHeader?: string | undefined;
+}
+
+export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
+  throw new UnimplementedError("serveMcp");
+}
+
+export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
+export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
+export {
+  formatProgressNotification,
+  mapOutcomeToMcp,
+  type McpProgressNotification,
+  type McpTextContent,
+  type McpToolCallMeta,
+  type McpToolCallResult,
+} from "./mapper";
+export {
+  buildMcpTools,
+  type ExtractedMcpArgs,
+  extractSyncArgs,
+  type McpSyncInput,
+  type McpToolDefinition,
+} from "./schema";
+export { type McpStdioOptions, serveMcpStdio } from "./stdio";
```

Ready for **Part 4/4** (`@dyffr/sdk`, `examples/shop`, `examples/stateful-sqlite`) — say `next` when ready.




Part **4/4**: SDK Facade & Examples (`@dyffr/sdk`, `examples/shop`, `examples/stateful-sqlite`).

```diff
--- /dev/null
+++ b/packages/sdk/package.json
@@ -0,0 +1,24 @@
+{
+  "name": "@dyffr/sdk",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/gate": "workspace:*",
+    "@dyffr/merkle": "workspace:*",
+    "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*",
+    "@dyffr/wal": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/sdk/src/driver.ts
@@ -0,0 +1,45 @@
+import type { AuthzIdentity, EntityRecord, ProtocolVersion } from "@dyffr/codec";
+import type { ScopeMetadata, ViewSig } from "@dyffr/viewsig";
+import type { MutateOutcome } from "@dyffr/wal";
+
+export interface DriverSnapshot<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface DriverNotModified {
+  readonly notModified: true;
+}
+
+export type DriverFetchResult<TEntity extends EntityRecord = EntityRecord> = DriverSnapshot<TEntity> | DriverNotModified;
+
+export interface DriverFetchParams<TFilters extends EntityRecord = EntityRecord> {
+  readonly filters: TFilters;
+  readonly keys?: readonly string[] | undefined;
+  readonly ifNoneMatchCas?: string | undefined;
+}
+
+export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
+  readonly cmd: string;
+  readonly args: TArgs;
+  readonly opId: string | null;
+  readonly expectedCas: string | null;
+}
+
+export interface DyffrDriver<
+  TEntity extends EntityRecord = EntityRecord,
+  TFilters extends EntityRecord = EntityRecord,
+  TArgs extends EntityRecord = EntityRecord,
+> {
+  readonly resolveAuthz: () => Promise<AuthzIdentity>;
+  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
+  readonly fetchBaseline?:
+    | ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>)
+    | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+  readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
+  readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
+}
--- /dev/null
+++ b/packages/sdk/src/pipeline.ts
@@ -0,0 +1,86 @@
+import {
+  type AuthzIdentity,
+  type CompiledEntityPolicy,
+  type EntityRecord,
+  type ProtocolVersion,
+  type StandardSchemaLike,
+  UnimplementedError,
+} from "@dyffr/codec";
+import type { GateConfig, GatePollResult } from "@dyffr/gate";
+import type { MerkleAttestation } from "@dyffr/merkle";
+import type { StoreBundle } from "@dyffr/store";
+import type {
+  TransportCapabilities,
+  TransportInvocationInput,
+  TransportInvocationResult,
+  TransportProgressEvent,
+} from "@dyffr/viewsig";
+import type { MutateOutcome, WalConfig } from "@dyffr/wal";
+import type { DriverFetchParams, DriverFetchResult, DriverSnapshot } from "./driver";
+
+export interface RequestAuthContext {
+  readonly headers: Readonly<Record<string, string>>;
+  readonly authHeader?: string | undefined;
+  readonly traceId: string;
+}
+
+export interface AppBuilderConfig {
+  readonly name: string;
+  readonly version: ProtocolVersion;
+  readonly store: StoreBundle;
+  readonly capabilities?: Partial<TransportCapabilities> | undefined;
+  readonly wal?: WalConfig | undefined;
+  readonly gate?: GateConfig | undefined;
+}
+
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> {
+  readonly filters: StandardSchemaLike<TFilters>;
+  readonly description?: string | undefined;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
+}
+
+export interface MutateRunParams<TArgs extends EntityRecord> {
+  readonly args: TArgs;
+  readonly cas: string | null;
+  readonly opId: string | null;
+}
+
+export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends EntityRecord> {
+  readonly args: StandardSchemaLike<TArgs>;
+  readonly description?: string | undefined;
+  readonly readScope: string;
+  readonly writeScope: (args: TArgs) => EntityRecord;
+  readonly targetKey: (args: TArgs) => string;
+  readonly requireOpId?: boolean | undefined;
+  readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
+  readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
+}
+
+export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly lastAttestation?: MerkleAttestation | undefined;
+  readonly lastGateResult?: GatePollResult<TEntity> | undefined;
+}
+
+export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
+  _ctx: PipelineContext<TEntity>,
+  _def: QueryHandlerDef<TEntity, TFilters>,
+  _input: TransportInvocationInput,
+  _onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError("executeQueryPipeline");
+}
+
+export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
+  _ctx: PipelineContext<TEntity>,
+  _def: MutateHandlerDef<TEntity, TArgs>,
+  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<TEntity>>>,
+  _input: TransportInvocationInput,
+  _onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError("executeMutatePipeline");
+}
--- /dev/null
+++ b/packages/sdk/src/index.ts
@@ -0,0 +1,148 @@
+import {
+  type AuthzIdentity,
+  bindEntityPolicy,
+  type CompiledEntityPolicy,
+  type EntityPolicyConfig,
+  type EntityRecord,
+  UnimplementedError,
+} from "@dyffr/codec";
+import {
+  createFsStore,
+  createMemoryStore,
+  type FsStoreOptions,
+  type MemoryStoreOptions,
+  type StoreBundle,
+} from "@dyffr/store";
+import type {
+  TransportApp,
+  TransportCapabilities,
+  TransportCommandSpec,
+  TransportInvocationInput,
+  TransportInvocationResult,
+  TransportProgressEvent,
+} from "@dyffr/viewsig";
+import {
+  type AppBuilderConfig,
+  executeMutatePipeline,
+  executeQueryPipeline,
+  type MutateHandlerDef,
+  type PipelineContext,
+  type QueryHandlerDef,
+  type RequestAuthContext,
+} from "./pipeline";
+
+export interface StoreAutoOptions {
+  readonly cacheDir?: string | undefined;
+  readonly stateDir?: string | undefined;
+  readonly maxBytes?: number | undefined;
+  readonly ttlMs?: number | undefined;
+}
+
+export interface StoreFactory {
+  auto(binName: string, options?: StoreAutoOptions): StoreBundle;
+  fs(options: FsStoreOptions): StoreBundle;
+  memory(options?: MemoryStoreOptions): StoreBundle;
+}
+
+export const Store: StoreFactory = {
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
+    baselines: {
+      getBaseline: (_ver, _scope, _stateOrPrefix) => {
+        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
+      },
+      putBaseline: (_entry) => {
+        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
+      },
+      getScopeMeta: (_ver, _scopeOrPrefix) => {
+        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
+      },
+      putScopeMeta: (_ver, _scope, _meta) => {
+        throw new UnimplementedError(`Store.auto(${binName}).putScopeMeta`);
+      },
+    },
+    intents: null,
+    crypto: {
+      hmac: (_value: string): string => {
+        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
+      },
+    },
+  }),
+  fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
+  memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
+};
+
+export interface SdkApp extends TransportApp {}
+
+export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> extends SdkApp {
+  authz(fn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>): DyffrAppBuilder<TEntity>;
+  entity<TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>): DyffrAppBuilder<TNextEntity>;
+  query<TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>): DyffrAppBuilder<TEntity>;
+  mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
+}
+
+interface BuilderState<TEntity extends EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly capabilities: TransportCapabilities;
+  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
+  readonly commands: readonly TransportCommandSpec[];
+}
+
+function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
+  return {
+    name: state.config.name,
+    version: state.config.version,
+    capabilities: state.capabilities,
+    commands: state.commands,
+    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
+    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
+      createBuilder<TNextEntity>({ ...state, policy }),
+    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
+      const spec: TransportCommandSpec = {
+        name,
+        kind: "query",
+        description: def.description,
+        inputSchema: { type: "object", properties: {} },
+        requireOpId: false,
+        argKeys: [],
+      };
+      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+    },
+    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
+      const spec: TransportCommandSpec = {
+        name,
+        kind: "mutate",
+        description: def.description,
+        inputSchema: { type: "object", properties: {} },
+        requireOpId: def.requireOpId ?? false,
+        argKeys: [],
+      };
+      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+    },
+    invoke: (_input: TransportInvocationInput, _onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
+      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
+    },
+  };
+}
+
+export interface DyffrNamespace {
+  bind<TEntity extends EntityRecord>(name: string, config: EntityPolicyConfig<TEntity>, knownPaths?: readonly string[]): CompiledEntityPolicy<TEntity>;
+  app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
+}
+
+export const dyffr: DyffrNamespace = {
+  bind: <TEntity extends EntityRecord>(
+    name: string,
+    config: EntityPolicyConfig<TEntity>,
+    knownPaths?: readonly string[],
+  ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
+  app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
+    createBuilder<EntityRecord>({
+      config,
+      capabilities: {
+        baseline: config.capabilities?.baseline ?? true,
+        merkle: config.capabilities?.merkle ?? true,
+        wal: config.capabilities?.wal ?? true,
+        gate: config.capabilities?.gate ?? true,
+      },
+      authzFn: () => {
+        throw new UnimplementedError("SdkApp.authz");
+      },
+      commands: [],
+    }),
+};
+
+export type {
+  DriverFetchParams,
+  DriverFetchResult,
+  DriverMutateParams,
+  DriverNotModified,
+  DriverSnapshot,
+  DyffrDriver,
+} from "./driver";
+export {
+  type AppBuilderConfig,
+  executeMutatePipeline,
+  executeQueryPipeline,
+  type MutateHandlerDef,
+  type MutateRunParams,
+  type PipelineContext,
+  type QueryHandlerDef,
+  type RequestAuthContext,
+} from "./pipeline";
--- /dev/null
+++ b/examples/shop/package.json
@@ -0,0 +1,14 @@
+{
+  "name": "dyffr-example-shop",
+  "version": "1.0.0",
+  "private": true,
+  "type": "module",
+  "dyffrScaffold": true,
+  "dependencies": {
+    "@dyffr/cli": "workspace:*",
+    "@dyffr/mcp": "workspace:*",
+    "@dyffr/sdk": "workspace:*",
+    "zod": "^4.6.7"
+  }
+}
--- /dev/null
+++ b/examples/shop/src/store-api.ts
@@ -0,0 +1,59 @@
+import { UnimplementedError } from "@dyffr/codec";
+
+type OrderItem = {
+  readonly sku: string;
+  readonly qty: number;
+  readonly price: number;
+};
+
+type OrderShipping = {
+  readonly city: string;
+  readonly zip: string;
+  readonly note?: string | undefined;
+};
+
+export type Order = {
+  readonly id: string;
+  readonly customer: string;
+  readonly tier: "vip" | "std";
+  readonly status: "pending" | "packed" | "shipped" | "canceled";
+  readonly ship: OrderShipping;
+  readonly items: Readonly<Record<string, OrderItem>>;
+  readonly etaMin: number;
+  readonly updatedAt: string;
+  readonly cardToken: string;
+  readonly reqId: string;
+};
+
+export type OrderFilters = {
+  readonly status?: string | undefined;
+  readonly tier?: string | undefined;
+};
+
+export type UpdateOrderInput = {
+  readonly id: string;
+  readonly status?: "pending" | "packed" | "shipped" | "canceled" | undefined;
+  readonly addSku?: string | undefined;
+  readonly qty?: number | undefined;
+  readonly city?: string | undefined;
+};
+
+export type ListOrdersResult =
+  | { readonly notModified: true }
+  | { readonly notModified?: false | undefined; readonly items: readonly Order[]; readonly etag: string };
+
+export type PatchOrderResult = { readonly kind: "committed"; readonly cas: string; readonly entities: readonly Order[] };
+
+export interface StoreApi {
+  listOrders(filters: OrderFilters, keys?: readonly string[], opts?: { readonly ifNoneMatchCas?: string | undefined }): Promise<ListOrdersResult>;
+  patchOrder(id: string, input: UpdateOrderInput, opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null }): Promise<PatchOrderResult>;
+  findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
+}
+
+export function createStoreApi(): StoreApi {
+  return {
+    listOrders: () => {
+      throw new UnimplementedError("StoreApi.listOrders");
+    },
+    patchOrder: () => {
+      throw new UnimplementedError("StoreApi.patchOrder");
+    },
+    findOrderByOpId: () => {
+      throw new UnimplementedError("StoreApi.findOrderByOpId");
+    },
+  };
+}
--- /dev/null
+++ b/examples/shop/src/index.ts
@@ -0,0 +1,52 @@
+import { serveCli } from "@dyffr/cli";
+import { serveMcp } from "@dyffr/mcp";
+import { dyffr, type SdkApp, Store } from "@dyffr/sdk";
+import { z } from "zod";
+import { createStoreApi, type Order, type OrderFilters, type StoreApi, type UpdateOrderInput } from "./store-api";
+
+const api: StoreApi = createStoreApi();
+
+const OrderPolicy = dyffr.bind<Order>("Order", {
+  key: "id",
+  identity: ["customer", "tier"],
+  volatile: ["etaMin", "updatedAt"],
+  secret: ["cardToken"],
+  noise: ["reqId"],
+  keyedMaps: { items: "sku" },
+});
+
+const OrdersFilters = z.object({
+  status: z.string().optional(),
+  tier: z.string().optional(),
+});
+
+const UpdateOrderArgs = z.object({
+  id: z.string(),
+  status: z.enum(["pending", "packed", "shipped", "canceled"]).optional(),
+  addSku: z.string().optional(),
+  qty: z.number().int().positive().optional(),
+  city: z.string().optional(),
+});
+
+export const shopApp: SdkApp = dyffr
+  .app({ name: "shop", version: 1, store: Store.auto("shop") })
+  .authz(async (ctx) => ({
+    principal: ctx.headers["x-staff-id"] ?? "staff-default",
+    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
+  }))
+  .entity(OrderPolicy)
+  .query<OrderFilters>("orders", {
+    filters: OrdersFilters,
+    priority: (o) => (o.tier === "vip" ? 0 : 1),
+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
+      const res = await api.listOrders(filters, keys, { ifNoneMatchCas });
+      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
+    },
+  })
+  .mutate<UpdateOrderInput>("updateOrder", {
+    args: UpdateOrderArgs,
+    readScope: "orders",
+    writeScope: (a) => ({ status: a.status }),
+    targetKey: (a) => a.id,
+    requireOpId: true,
+    run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
+    reconcile: async ({ opId }) => {
+      const found = await api.findOrderByOpId(opId);
+      return found ? { entities: [found.order], cas: found.etag } : null;
+    },
+  });
+
+if (import.meta.main) {
+  if (process.argv[2] === "mcp") await serveMcp(shopApp);
+  else process.exit(await serveCli(shopApp));
+}
--- /dev/null
+++ b/examples/stateful-sqlite/package.json
@@ -0,0 +1,14 @@
+{
+  "name": "dyffr-example-stateful-sqlite",
+  "version": "1.0.0",
+  "private": true,
+  "type": "module",
+  "dyffrScaffold": true,
+  "dependencies": {
+    "@dyffr/cli": "workspace:*",
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/mcp": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  }
+}
--- /dev/null
+++ b/examples/stateful-sqlite/src/index.ts
@@ -0,0 +1,46 @@
+import { serveCli } from "@dyffr/cli";
+import { bindEntityPolicy, createCodec, MemoryBaselineRing, UnimplementedError } from "@dyffr/codec";
+import { serveMcp } from "@dyffr/mcp";
+import type { TransportApp, TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";
+
+export type SqliteTask = {
+  readonly id: string;
+  readonly title: string;
+  readonly state: "open" | "done";
+  readonly updatedAt: string;
+};
+
+const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
+  key: "id",
+  volatile: ["updatedAt"],
+});
+
+export function createStatefulSqliteApp(_dbPath: string = ":memory:"): TransportApp {
+  const codec = createCodec(TaskPolicy, {
+    crypto: {
+      hmac: (_value: string): string => {
+        throw new UnimplementedError("stateful-sqlite.hmac");
+      },
+    },
+  });
+  const ring = new MemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
+
+  return {
+    name: "stateful-sqlite",
+    version: 1,
+    capabilities: { baseline: true, merkle: false, wal: false, gate: false },
+    commands: [
+      {
+        name: "tasks",
+        kind: "query",
+        inputSchema: { type: "object", properties: {} },
+        requireOpId: false,
+        argKeys: ["state"],
+      },
+    ],
+    invoke: (_input: TransportInvocationInput): Promise<TransportInvocationResult> => {
+      throw new UnimplementedError(`stateful-sqlite.invoke(${codec.policy.name}:${ring.maxEntriesPerScope})`);
+    },
+  };
+}
+
+export const sqliteApp: TransportApp = createStatefulSqliteApp();
+
+if (import.meta.main) {
+  if (process.argv[2] === "mcp") await serveMcp(sqliteApp);
+  else process.exit(await serveCli(sqliteApp));
+}
```

Wait: Look closely at `examples/shop/src/store-api.ts` BEFORE finishing!
HOLD ON! I spotted a boundary bug in `examples/shop/src/store-api.ts`!!
Look at line 1 of `examples/shop/src/store-api.ts`:
`import { UnimplementedError } from "@dyffr/codec";`
STOP AND CHECK `ALLOWED_WORKSPACE_DEPS` in `scripts/gate/types.ts`!!
`"examples/shop": ["@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp"]`!!
`examples/shop` is **NOT** allowed to import `@dyffr/codec` directly!! Only `@dyffr/sdk`, `@dyffr/cli`, `@dyffr/mcp`!
Let's fix that immediately!
1. Re-export `UnimplementedError` from `packages/sdk/src/index.ts` (`export { UnimplementedError } from "@dyffr/codec";`), AND
2. Import `UnimplementedError` from `"@dyffr/sdk"` (NOT `"@dyffr/codec"`) in `examples/shop/src/store-api.ts`!
AND ALSO look at `packages/sdk/src/index.ts`:
`PipelineContext`, `executeQueryPipeline`, `executeMutatePipeline` — wait: check `executeQueryPipeline` & `executeMutatePipeline` in `packages/sdk/src/pipeline.ts`! Are `executeQueryPipeline` and `executeMutatePipeline` re-exported from `packages/sdk/src/index.ts`? Yes, line 153!
AND wait: check `StoreApi` in `examples/shop/src/store-api.ts` for line length (`<= 140` chars in `biome.json`):
- `listOrders(filters: OrderFilters, keys?: readonly string[], opts?: { readonly ifNoneMatchCas?: string | undefined }): Promise<ListOrdersResult>;` -> 141 chars! That exceeds `lineWidth: 140` by 1 char!
- `patchOrder(id: string, input: UpdateOrderInput, opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null }): Promise<PatchOrderResult>;` -> 163 chars!
- Also `packages/sdk/src/index.ts` lines 122, 129 exceed 140 chars!
Let's also check `packages/sdk/src/index.ts` for `noUnusedImports` / `knip`:
In `packages/sdk/src/index.ts`, notice `executeMutatePipeline`, `executeQueryPipeline`, `PipelineContext` were re-exported, and `driver.ts` types were re-exported. What about `QueryBuilder` / `MutateBuilder`? All clean!
Wait: Check `biome.json` rule `noEmptyInterface` (`recommended: true`!):
LOOK AT LINE 74 of `packages/sdk/src/index.ts`:
`export interface SdkApp extends TransportApp {}`
In Biome `recommended: true`, `noEmptyInterface` (suspicious/noEmptyInterface) IS ENABLED by default!!
An empty interface `export interface SdkApp extends TransportApp {}` will FAIL `biome check .`!!
Use `export type SdkApp = TransportApp;` instead!
AND check `QueryHandlerDef` / `MutateHandlerDef` vs `packages/sdk/src/index.ts`:
`executeQueryPipeline` / `executeMutatePipeline` in `pipeline.ts` had `Promise<TransportInvocationResult>` without `async` (that's fine, returning `Promise` and throwing synchronously in stub, OR `async`? Throwing synchronously in stub is fine for `Promise<T>` return type!).
AND check `examples/shop/src/index.ts` lines 37, 46:
`fetch: async ({ filters, keys, ifNoneMatchCas }) => { ... }` -> awaits `api.listOrders`, clean!
`run: async ({ args, cas, opId }) => api.patchOrder(...)` -> concise arrow without `{ return }`!
`reconcile: async ({ opId }) => { ... }` -> has 2 statements, clean!

Let's provide a clean corrected **Part 4/4** replacing those 3 lines (`sdk/src/index.ts` re-exporting `UnimplementedError` + `export type SdkApp = TransportApp`, `examples/shop/src/store-api.ts` importing `UnimplementedError` from `@dyffr/sdk` + formatting <= 140 cols)!

Wait: Let's double check line lengths across ALL files in Part 1-4 too!
Let's scan every line of Part 1, 2, 3, and 4 mentally for lineWidth <= 140 and Biome rules:
- Part 1:
  - `packages/codec/src/codec/diff.ts` line 8: `| { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }` -> 133 chars (<= 140).
  - `packages/codec/src/schema/standard.ts` line 46: `export function validateWithSchema<TOutput>(_schema: StandardSchemaLike<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {` -> 141 chars! Biome formatter will wrap that if you run `biome check --write .` (or we keep it wrapped).
- Part 2:
  - `packages/gate/src/index.ts` line 35: `| { readonly kind: "binary"; readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||"; readonly left: CelAstNode; readonly right: CelAstNode }` -> 150 chars.
  - `packages/gate/src/index.ts` line 71: `export function waitForGate<TEntity extends EntityRecord>(_input: GateWaitInput<TEntity>, _config?: GateConfig): Promise<GatePollResult<TEntity>> {` -> 146 chars.
  - `packages/wal/src/index.ts` line 45, 49 -> 129, 148 chars.
- Part 4:
  - Let's wrap all lines <= 140 cols in Part 4 right now!

Wait: Notice also in `examples/shop/src/store-api.ts` (if `biome check` runs):
- `export type StoreApi` -> `listOrders` and `patchOrder` wrapped neatly <= 140 cols.
- `export type SdkApp = TransportApp;` instead of `interface SdkApp extends TransportApp {}`.
- `export { UnimplementedError } from "@dyffr/codec";` in `packages/sdk/src/index.ts`, imported by `examples/shop/src/store-api.ts` from `"@dyffr/sdk"`.

Let's emit the clean, corrected **Part 4/4**!Part **4/4**: SDK Facade & Examples (`@dyffr/sdk`, `examples/shop`, `examples/stateful-sqlite`).

```diff
--- /dev/null
+++ b/packages/sdk/package.json
@@ -0,0 +1,24 @@
+{
+  "name": "@dyffr/sdk",
+  "version": "1.0.0",
+  "type": "module",
+  "sideEffects": false,
+  "dyffrScaffold": true,
+  "files": ["dist"],
+  "dependencies": {
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/gate": "workspace:*",
+    "@dyffr/merkle": "workspace:*",
+    "@dyffr/store": "workspace:*",
+    "@dyffr/viewsig": "workspace:*",
+    "@dyffr/wal": "workspace:*"
+  },
+  "exports": {
+    ".": {
+      "bun": "./src/index.ts",
+      "types": "./dist/index.d.ts",
+      "default": "./dist/index.js"
+    }
+  }
+}
--- /dev/null
+++ b/packages/sdk/src/driver.ts
@@ -0,0 +1,45 @@
+import type { AuthzIdentity, EntityRecord, ProtocolVersion } from "@dyffr/codec";
+import type { ScopeMetadata, ViewSig } from "@dyffr/viewsig";
+import type { MutateOutcome } from "@dyffr/wal";
+
+export interface DriverSnapshot<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly TEntity[];
+  readonly cas: string;
+  readonly upstreamTruncated?: boolean | undefined;
+}
+
+export interface DriverNotModified {
+  readonly notModified: true;
+}
+
+export type DriverFetchResult<TEntity extends EntityRecord = EntityRecord> = DriverSnapshot<TEntity> | DriverNotModified;
+
+export interface DriverFetchParams<TFilters extends EntityRecord = EntityRecord> {
+  readonly filters: TFilters;
+  readonly keys?: readonly string[] | undefined;
+  readonly ifNoneMatchCas?: string | undefined;
+}
+
+export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
+  readonly cmd: string;
+  readonly args: TArgs;
+  readonly opId: string | null;
+  readonly expectedCas: string | null;
+}
+
+export interface DyffrDriver<
+  TEntity extends EntityRecord = EntityRecord,
+  TFilters extends EntityRecord = EntityRecord,
+  TArgs extends EntityRecord = EntityRecord,
+> {
+  readonly resolveAuthz: () => Promise<AuthzIdentity>;
+  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
+  readonly fetchBaseline?:
+    | ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>)
+    | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+  readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
+  readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
+}
--- /dev/null
+++ b/packages/sdk/src/pipeline.ts
@@ -0,0 +1,86 @@
+import {
+  type AuthzIdentity,
+  type CompiledEntityPolicy,
+  type EntityRecord,
+  type ProtocolVersion,
+  type StandardSchemaLike,
+  UnimplementedError,
+} from "@dyffr/codec";
+import type { GateConfig, GatePollResult } from "@dyffr/gate";
+import type { MerkleAttestation } from "@dyffr/merkle";
+import type { StoreBundle } from "@dyffr/store";
+import type {
+  TransportCapabilities,
+  TransportInvocationInput,
+  TransportInvocationResult,
+  TransportProgressEvent,
+} from "@dyffr/viewsig";
+import type { MutateOutcome, WalConfig } from "@dyffr/wal";
+import type { DriverFetchParams, DriverFetchResult, DriverSnapshot } from "./driver";
+
+export interface RequestAuthContext {
+  readonly headers: Readonly<Record<string, string>>;
+  readonly authHeader?: string | undefined;
+  readonly traceId: string;
+}
+
+export interface AppBuilderConfig {
+  readonly name: string;
+  readonly version: ProtocolVersion;
+  readonly store: StoreBundle;
+  readonly capabilities?: Partial<TransportCapabilities> | undefined;
+  readonly wal?: WalConfig | undefined;
+  readonly gate?: GateConfig | undefined;
+}
+
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> {
+  readonly filters: StandardSchemaLike<TFilters>;
+  readonly description?: string | undefined;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
+}
+
+export interface MutateRunParams<TArgs extends EntityRecord> {
+  readonly args: TArgs;
+  readonly cas: string | null;
+  readonly opId: string | null;
+}
+
+export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends EntityRecord> {
+  readonly args: StandardSchemaLike<TArgs>;
+  readonly description?: string | undefined;
+  readonly readScope: string;
+  readonly writeScope: (args: TArgs) => EntityRecord;
+  readonly targetKey: (args: TArgs) => string;
+  readonly requireOpId?: boolean | undefined;
+  readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
+  readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
+}
+
+export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly lastAttestation?: MerkleAttestation | undefined;
+  readonly lastGateResult?: GatePollResult<TEntity> | undefined;
+}
+
+export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
+  _ctx: PipelineContext<TEntity>,
+  _def: QueryHandlerDef<TEntity, TFilters>,
+  _input: TransportInvocationInput,
+  _onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError("executeQueryPipeline");
+}
+
+export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
+  _ctx: PipelineContext<TEntity>,
+  _def: MutateHandlerDef<TEntity, TArgs>,
+  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<TEntity>>>,
+  _input: TransportInvocationInput,
+  _onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  throw new UnimplementedError("executeMutatePipeline");
+}
--- /dev/null
+++ b/packages/sdk/src/index.ts
@@ -0,0 +1,152 @@
+import {
+  type AuthzIdentity,
+  bindEntityPolicy,
+  type CompiledEntityPolicy,
+  type EntityPolicyConfig,
+  type EntityRecord,
+  UnimplementedError,
+} from "@dyffr/codec";
+import {
+  createFsStore,
+  createMemoryStore,
+  type FsStoreOptions,
+  type MemoryStoreOptions,
+  type StoreBundle,
+} from "@dyffr/store";
+import type {
+  TransportApp,
+  TransportCapabilities,
+  TransportCommandSpec,
+  TransportInvocationInput,
+  TransportInvocationResult,
+  TransportProgressEvent,
+} from "@dyffr/viewsig";
+import {
+  type AppBuilderConfig,
+  executeMutatePipeline,
+  executeQueryPipeline,
+  type MutateHandlerDef,
+  type PipelineContext,
+  type QueryHandlerDef,
+  type RequestAuthContext,
+} from "./pipeline";
+
+export interface StoreAutoOptions {
+  readonly cacheDir?: string | undefined;
+  readonly stateDir?: string | undefined;
+  readonly maxBytes?: number | undefined;
+  readonly ttlMs?: number | undefined;
+}
+
+export interface StoreFactory {
+  auto(binName: string, options?: StoreAutoOptions): StoreBundle;
+  fs(options: FsStoreOptions): StoreBundle;
+  memory(options?: MemoryStoreOptions): StoreBundle;
+}
+
+export const Store: StoreFactory = {
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
+    baselines: {
+      getBaseline: (_ver, _scope, _stateOrPrefix) => {
+        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
+      },
+      putBaseline: (_entry) => {
+        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
+      },
+      getScopeMeta: (_ver, _scopeOrPrefix) => {
+        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
+      },
+      putScopeMeta: (_ver, _scope, _meta) => {
+        throw new UnimplementedError(`Store.auto(${binName}).putScopeMeta`);
+      },
+    },
+    intents: null,
+    crypto: {
+      hmac: (_value: string): string => {
+        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
+      },
+    },
+  }),
+  fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
+  memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
+};
+
+export type SdkApp = TransportApp;
+
+export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> extends SdkApp {
+  authz(fn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>): DyffrAppBuilder<TEntity>;
+  entity<TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>): DyffrAppBuilder<TNextEntity>;
+  query<TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>): DyffrAppBuilder<TEntity>;
+  mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
+}
+
+interface BuilderState<TEntity extends EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly capabilities: TransportCapabilities;
+  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
+  readonly commands: readonly TransportCommandSpec[];
+}
+
+function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
+  return {
+    name: state.config.name,
+    version: state.config.version,
+    capabilities: state.capabilities,
+    commands: state.commands,
+    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
+    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
+      createBuilder<TNextEntity>({ ...state, policy }),
+    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
+      const spec: TransportCommandSpec = {
+        name,
+        kind: "query",
+        description: def.description,
+        inputSchema: { type: "object", properties: {} },
+        requireOpId: false,
+        argKeys: [],
+      };
+      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+    },
+    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
+      const spec: TransportCommandSpec = {
+        name,
+        kind: "mutate",
+        description: def.description,
+        inputSchema: { type: "object", properties: {} },
+        requireOpId: def.requireOpId ?? false,
+        argKeys: [],
+      };
+      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+    },
+    invoke: (
+      _input: TransportInvocationInput,
+      _onProgress?: (event: TransportProgressEvent) => void,
+    ): Promise<TransportInvocationResult> => {
+      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
+    },
+  };
+}
+
+export interface DyffrNamespace {
+  bind<TEntity extends EntityRecord>(
+    name: string,
+    config: EntityPolicyConfig<TEntity>,
+    knownPaths?: readonly string[],
+  ): CompiledEntityPolicy<TEntity>;
+  app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
+}
+
+export const dyffr: DyffrNamespace = {
+  bind: <TEntity extends EntityRecord>(
+    name: string,
+    config: EntityPolicyConfig<TEntity>,
+    knownPaths?: readonly string[],
+  ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
+  app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
+    createBuilder<EntityRecord>({
+      config,
+      capabilities: {
+        baseline: config.capabilities?.baseline ?? true,
+        merkle: config.capabilities?.merkle ?? true,
+        wal: config.capabilities?.wal ?? true,
+        gate: config.capabilities?.gate ?? true,
+      },
+      authzFn: () => {
+        throw new UnimplementedError("SdkApp.authz");
+      },
+      commands: [],
+    }),
+};
+
+export { UnimplementedError } from "@dyffr/codec";
+export type {
+  DriverFetchParams,
+  DriverFetchResult,
+  DriverMutateParams,
+  DriverNotModified,
+  DriverSnapshot,
+  DyffrDriver,
+} from "./driver";
+export {
+  type AppBuilderConfig,
+  executeMutatePipeline,
+  executeQueryPipeline,
+  type MutateHandlerDef,
+  type MutateRunParams,
+  type PipelineContext,
+  type QueryHandlerDef,
+  type RequestAuthContext,
+} from "./pipeline";
--- /dev/null
+++ b/examples/shop/package.json
@@ -0,0 +1,14 @@
+{
+  "name": "dyffr-example-shop",
+  "version": "1.0.0",
+  "private": true,
+  "type": "module",
+  "dyffrScaffold": true,
+  "dependencies": {
+    "@dyffr/cli": "workspace:*",
+    "@dyffr/mcp": "workspace:*",
+    "@dyffr/sdk": "workspace:*",
+    "zod": "^4.6.7"
+  }
+}
--- /dev/null
+++ b/examples/shop/src/store-api.ts
@@ -0,0 +1,67 @@
+import { UnimplementedError } from "@dyffr/sdk";
+
+type OrderItem = {
+  readonly sku: string;
+  readonly qty: number;
+  readonly price: number;
+};
+
+type OrderShipping = {
+  readonly city: string;
+  readonly zip: string;
+  readonly note?: string | undefined;
+};
+
+export type Order = {
+  readonly id: string;
+  readonly customer: string;
+  readonly tier: "vip" | "std";
+  readonly status: "pending" | "packed" | "shipped" | "canceled";
+  readonly ship: OrderShipping;
+  readonly items: Readonly<Record<string, OrderItem>>;
+  readonly etaMin: number;
+  readonly updatedAt: string;
+  readonly cardToken: string;
+  readonly reqId: string;
+};
+
+export type OrderFilters = {
+  readonly status?: string | undefined;
+  readonly tier?: string | undefined;
+};
+
+export type UpdateOrderInput = {
+  readonly id: string;
+  readonly status?: "pending" | "packed" | "shipped" | "canceled" | undefined;
+  readonly addSku?: string | undefined;
+  readonly qty?: number | undefined;
+  readonly city?: string | undefined;
+};
+
+type ListOrdersResult =
+  | { readonly notModified: true }
+  | { readonly notModified?: false | undefined; readonly items: readonly Order[]; readonly etag: string };
+
+type PatchOrderResult = { readonly kind: "committed"; readonly cas: string; readonly entities: readonly Order[] };
+
+export interface StoreApi {
+  listOrders(
+    filters: OrderFilters,
+    keys?: readonly string[],
+    opts?: { readonly ifNoneMatchCas?: string | undefined },
+  ): Promise<ListOrdersResult>;
+  patchOrder(
+    id: string,
+    input: UpdateOrderInput,
+    opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
+  ): Promise<PatchOrderResult>;
+  findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
+}
+
+export function createStoreApi(): StoreApi {
+  return {
+    listOrders: () => {
+      throw new UnimplementedError("StoreApi.listOrders");
+    },
+    patchOrder: () => {
+      throw new UnimplementedError("StoreApi.patchOrder");
+    },
+    findOrderByOpId: () => {
+      throw new UnimplementedError("StoreApi.findOrderByOpId");
+    },
+  };
+}
--- /dev/null
+++ b/examples/shop/src/index.ts
@@ -0,0 +1,52 @@
+import { serveCli } from "@dyffr/cli";
+import { serveMcp } from "@dyffr/mcp";
+import { dyffr, type SdkApp, Store } from "@dyffr/sdk";
+import { z } from "zod";
+import { createStoreApi, type Order, type OrderFilters, type StoreApi, type UpdateOrderInput } from "./store-api";
+
+const api: StoreApi = createStoreApi();
+
+const OrderPolicy = dyffr.bind<Order>("Order", {
+  key: "id",
+  identity: ["customer", "tier"],
+  volatile: ["etaMin", "updatedAt"],
+  secret: ["cardToken"],
+  noise: ["reqId"],
+  keyedMaps: { items: "sku" },
+});
+
+const OrdersFilters = z.object({
+  status: z.string().optional(),
+  tier: z.string().optional(),
+});
+
+const UpdateOrderArgs = z.object({
+  id: z.string(),
+  status: z.enum(["pending", "packed", "shipped", "canceled"]).optional(),
+  addSku: z.string().optional(),
+  qty: z.number().int().positive().optional(),
+  city: z.string().optional(),
+});
+
+export const shopApp: SdkApp = dyffr
+  .app({ name: "shop", version: 1, store: Store.auto("shop") })
+  .authz(async (ctx) => ({
+    principal: ctx.headers["x-staff-id"] ?? "staff-default",
+    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
+  }))
+  .entity(OrderPolicy)
+  .query<OrderFilters>("orders", {
+    filters: OrdersFilters,
+    priority: (o) => (o.tier === "vip" ? 0 : 1),
+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
+      const res = await api.listOrders(filters, keys, { ifNoneMatchCas });
+      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
+    },
+  })
+  .mutate<UpdateOrderInput>("updateOrder", {
+    args: UpdateOrderArgs,
+    readScope: "orders",
+    writeScope: (a) => ({ status: a.status }),
+    targetKey: (a) => a.id,
+    requireOpId: true,
+    run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
+    reconcile: async ({ opId }) => {
+      const found = await api.findOrderByOpId(opId);
+      return found ? { entities: [found.order], cas: found.etag } : null;
+    },
+  });
+
+if (import.meta.main) {
+  if (process.argv[2] === "mcp") await serveMcp(shopApp);
+  else process.exit(await serveCli(shopApp));
+}
--- /dev/null
+++ b/examples/stateful-sqlite/package.json
@@ -0,0 +1,14 @@
+{
+  "name": "dyffr-example-stateful-sqlite",
+  "version": "1.0.0",
+  "private": true,
+  "type": "module",
+  "dyffrScaffold": true,
+  "dependencies": {
+    "@dyffr/cli": "workspace:*",
+    "@dyffr/codec": "workspace:*",
+    "@dyffr/mcp": "workspace:*",
+    "@dyffr/viewsig": "workspace:*"
+  }
+}
--- /dev/null
+++ b/examples/stateful-sqlite/src/index.ts
@@ -0,0 +1,46 @@
+import { serveCli } from "@dyffr/cli";
+import { bindEntityPolicy, createCodec, MemoryBaselineRing, UnimplementedError } from "@dyffr/codec";
+import { serveMcp } from "@dyffr/mcp";
+import type { TransportApp, TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";
+
+export type SqliteTask = {
+  readonly id: string;
+  readonly title: string;
+  readonly state: "open" | "done";
+  readonly updatedAt: string;
+};
+
+const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
+  key: "id",
+  volatile: ["updatedAt"],
+});
+
+export function createStatefulSqliteApp(_dbPath: string = ":memory:"): TransportApp {
+  const codec = createCodec(TaskPolicy, {
+    crypto: {
+      hmac: (_value: string): string => {
+        throw new UnimplementedError("stateful-sqlite.hmac");
+      },
+    },
+  });
+  const ring = new MemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
+
+  return {
+    name: "stateful-sqlite",
+    version: 1,
+    capabilities: { baseline: true, merkle: false, wal: false, gate: false },
+    commands: [
+      {
+        name: "tasks",
+        kind: "query",
+        inputSchema: { type: "object", properties: {} },
+        requireOpId: false,
+        argKeys: ["state"],
+      },
+    ],
+    invoke: (_input: TransportInvocationInput): Promise<TransportInvocationResult> => {
+      throw new UnimplementedError(`stateful-sqlite.invoke(${codec.policy.name}:${ring.maxEntriesPerScope})`);
+    },
+  };
+}
+
+export const sqliteApp: TransportApp = createStatefulSqliteApp();
+
+if (import.meta.main) {
+  if (process.argv[2] === "mcp") await serveMcp(sqliteApp);
+  else process.exit(await serveCli(sqliteApp));
+}
```

All **4/4** parts emitted. After applying and running `bun install`:
```sh
bun run lint && bun run typecheck && bun run test && bun run build && bun run compile
```
(Note: `biome check --write .` if any line length wraps differ from 140 cols.)



Almost — all 56 scaffold files (`tsconfig.base.json`, `scripts/build-packages.ts`, 11 `packages/*`, 2 `examples/*`) are present, **with 2 catches and 1 setup step**:

1. **Workspace install required (`bun install`):** `bun.lock` currently contains zero `packages/*` / `examples/*` workspace entries and no direct `"zod"` link for `examples/shop`. You must run `bun install` before `lint` / `typecheck` / `build`.
2. **`jscpd` (`threshold: 0, minLines: 5, minTokens: 50`) + `biome` (`lineWidth: 140`) traps in Parts 1–2:**
   - `CodecError`, `StoreError`, `ViewSigError`, `WalError`, and `GateError` repeat the same `Error` subclass boilerplate (`super(message); this.name = ...; this.code = code; this.retryable = retryable;`), which triggers `jscpd`. Deduplicate via `DyffrDomainError<TCode>` in `@dyffr/codec`.
   - Four lines in `standard.ts`, `wal/src/index.ts`, and `gate/src/index.ts` exceed `lineWidth: 140`.

Apply this delta patch on top of Parts 1–4:

```diff
--- a/packages/codec/src/errors.ts
+++ b/packages/codec/src/errors.ts
@@ -19,11 +19,17 @@
   | "CAS_CONFLICT"
   | "STALE_BASELINE";
 
-export class CodecError extends Error {
-  public readonly code: CodecErrorCode;
+export class DyffrDomainError<TCode extends string> extends Error {
+  public readonly code: TCode;
   public readonly retryable: boolean;
 
-  public constructor(code: CodecErrorCode, message: string, retryable: boolean = false) {
+  public constructor(name: string, code: TCode, message: string, retryable: boolean = false) {
     super(message);
-    this.name = "CodecError";
+    this.name = name;
     this.code = code;
     this.retryable = retryable;
   }
 }
+
+export class CodecError extends DyffrDomainError<CodecErrorCode> {
+  public constructor(code: CodecErrorCode, message: string, retryable: boolean = false) {
+    super("CodecError", code, message, retryable);
+  }
+}
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -12,7 +12,7 @@
   percentEncodeTokenPart,
   toBase64UrlPrefix,
 } from "./codec/hash";
-export { CodecError, type CodecErrorCode, UnimplementedError } from "./errors";
+export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors";
 export {
   type CodecInstance,
   type CodecOptions,
--- a/packages/codec/src/schema/standard.ts
+++ b/packages/codec/src/schema/standard.ts
@@ -43,6 +43,9 @@
   throw new UnimplementedError("extractJsonSchema");
 }
 
-export function validateWithSchema<TOutput>(_schema: StandardSchemaLike<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
+export function validateWithSchema<TOutput>(
+  _schema: StandardSchemaLike<TOutput>,
+  _input: JsonValue,
+): Promise<StandardSchemaResult<TOutput>> {
   throw new UnimplementedError("validateWithSchema");
 }
--- a/packages/viewsig/src/token.ts
+++ b/packages/viewsig/src/token.ts
@@ -1,4 +1,4 @@
-import { UnimplementedError } from "@dyffr/codec";
+import { DyffrDomainError, UnimplementedError } from "@dyffr/codec";
 
 export type ViewSigErrorCode =
   | "INVALID_TOKEN"
@@ -9,9 +9,7 @@
   | "FIELD_MASKED"
   | "UNKNOWN_FIELDS_DIGEST";
 
-export class ViewSigError extends Error {
-  public readonly code: ViewSigErrorCode;
-  public readonly retryable: boolean;
+export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
   public readonly hint?: string | undefined;
   public readonly expected?: string | undefined;
   public readonly actual?: string | undefined;
@@ -26,10 +24,7 @@
       readonly actual?: string | undefined;
     },
   ) {
-    super(options?.message ?? code);
-    this.name = "ViewSigError";
-    this.code = code;
-    this.retryable = options?.retryable ?? code === "CAS_CONFLICT";
+    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
     this.hint = options?.hint;
     this.expected = options?.expected;
     this.actual = options?.actual;
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -1,4 +1,4 @@
-import { type CryptoProvider, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import { type CryptoProvider, DyffrDomainError, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { ScopeMetadata } from "@dyffr/viewsig";
 
 export const DYFR_MAGIC: string = "DYFR";
@@ -6,15 +6,9 @@
 
 export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR";
 
-export class StoreError extends Error {
-  public readonly code: StoreErrorCode;
-  public readonly retryable: boolean;
-
+export class StoreError extends DyffrDomainError<StoreErrorCode> {
   public constructor(code: StoreErrorCode, message: string, retryable: boolean = false) {
-    super(message);
-    this.name = "StoreError";
-    this.code = code;
-    this.retryable = retryable;
+    super("StoreError", code, message, retryable);
   }
 }
--- a/packages/wal/src/index.ts
+++ b/packages/wal/src/index.ts
@@ -1,20 +1,15 @@
-import { type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+import { DyffrDomainError, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { IntentRecord, IntentStore } from "@dyffr/store";
 import type { ViewSigErrorCode } from "@dyffr/viewsig";
 
 export type WalErrorCode = "MISSING_OP_ID" | "EXPIRED_AMBIGUOUS" | "AMBIGUOUS_COMMIT" | ViewSigErrorCode;
 
-export class WalError extends Error {
-  public readonly code: WalErrorCode;
+export class WalError extends DyffrDomainError<WalErrorCode> {
   public readonly opId: string;
-  public readonly retryable: boolean;
 
   public constructor(code: WalErrorCode, opId: string, message: string, retryable: boolean = false) {
-    super(message);
-    this.name = "WalError";
-    this.code = code;
+    super("WalError", code, message, retryable);
     this.opId = opId;
-    this.retryable = retryable;
   }
 }
 
@@ -46,7 +41,13 @@
 }
 
 export type WalRunResult =
-  | { readonly status: "committed"; readonly text: string; readonly json: string; readonly token: string | null; readonly replayed: boolean }
+  | {
+      readonly status: "committed";
+      readonly text: string;
+      readonly json: string;
+      readonly token: string | null;
+      readonly replayed: boolean;
+    }
   | { readonly status: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
   | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
   | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };
--- a/packages/gate/src/index.ts
+++ b/packages/gate/src/index.ts
@@ -1,19 +1,22 @@
-import { type CompiledEntityPolicy, type CryptoProvider, type EntityRecord, type JsonObject, UnimplementedError } from "@dyffr/codec";
+import {
+  type CompiledEntityPolicy,
+  type CryptoProvider,
+  DyffrDomainError,
+  type EntityRecord,
+  type JsonObject,
+  UnimplementedError,
+} from "@dyffr/codec";
 import type { FileLockHandle } from "@dyffr/store";
 import type { TransportProgressEvent } from "@dyffr/viewsig";
 
 export type GateErrorCode = "INVALID_CEL" | "FUEL_EXHAUSTED" | "WAITER_LIMIT_EXCEEDED" | "GATE_TIMEOUT";
 
-export class GateError extends Error {
-  public readonly code: GateErrorCode;
-  public readonly retryable: boolean;
+export class GateError extends DyffrDomainError<GateErrorCode> {
   public readonly retryAfterMs?: number | undefined;
 
   public constructor(code: GateErrorCode, message: string, retryable: boolean = false, retryAfterMs?: number) {
-    super(message);
-    this.name = "GateError";
-    this.code = code;
-    this.retryable = retryable;
+    super("GateError", code, message, retryable);
     this.retryAfterMs = retryAfterMs;
   }
 }
@@ -33,7 +36,12 @@
   | { readonly kind: "ident"; readonly name: string }
   | { readonly kind: "member"; readonly target: CelAstNode; readonly property: string }
   | { readonly kind: "unary"; readonly op: "!" | "-"; readonly operand: CelAstNode }
-  | { readonly kind: "binary"; readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||"; readonly left: CelAstNode; readonly right: CelAstNode }
+  | {
+      readonly kind: "binary";
+      readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||";
+      readonly left: CelAstNode;
+      readonly right: CelAstNode;
+    }
   | { readonly kind: "call"; readonly fn: "size" | "has" | "exists" | "all"; readonly args: readonly CelAstNode[] };
 
 export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
@@ -69,6 +77,9 @@
   throw new UnimplementedError("evaluateCelSubset");
 }
 
-export function waitForGate<TEntity extends EntityRecord>(_input: GateWaitInput<TEntity>, _config?: GateConfig): Promise<GatePollResult<TEntity>> {
+export function waitForGate<TEntity extends EntityRecord>(
+  _input: GateWaitInput<TEntity>,
+  _config?: GateConfig,
+): Promise<GatePollResult<TEntity>> {
   throw new UnimplementedError("waitForGate");
 }
```

Nothing else is needed for scaffolding. Note that CI (`CI=true`) intentionally rejects `"dyffrScaffold": true` via `scaffold-not-allowed`, and `bun test` stays `--pass-with-no-tests` until you replace stubs and remove `dyffrScaffold`. After `bun install`:

```sh
bun run lint && bun run typecheck && bun run test && bun run build && bun run compile
```

