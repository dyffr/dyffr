```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -5,6 +5,9 @@
   "sideEffects": false,
   "dyffrScaffold": true,
   "files": ["dist"],
+  "dependencies": {
+    "@noble/hashes": "^1.7.1"
+  },
   "exports": {
     ".": {
       "bun": "./src/index.ts",
```

```diff
--- a/packages/codec/src/schema/policy.ts
+++ b/packages/codec/src/schema/policy.ts
@@ -7,6 +7,7 @@ export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord>
   readonly key: Extract<keyof TEntity, string> | string;
   readonly identity?: readonly string[] | undefined;
   readonly volatile?: readonly string[] | undefined;
+  readonly writableVolatile?: readonly string[] | undefined;
   readonly secret?: readonly string[] | undefined;
   readonly noise?: readonly string[] | undefined;
   readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
@@ -18,22 +19,35 @@ export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecor
   readonly config: EntityPolicyConfig<TEntity>;
   readonly knownPaths: readonly string[];
   readonly fieldClasses: Readonly<Record<string, FieldClass>>;
+  readonly writableVolatile: readonly string[];
   readonly keyedMaps: Readonly<Record<string, string>>;
   readonly isClosedSchema: boolean;
 }
 
+function assignFieldClass(target: Record<string, FieldClass>, paths: readonly string[] | undefined, fieldClass: FieldClass): void {
+  if (!paths) return;
+  for (const path of paths) target[path] = fieldClass;
+}
+
 export function bindEntityPolicy<TEntity extends EntityRecord>(
   name: string,
   config: EntityPolicyConfig<TEntity>,
   knownPaths?: readonly string[],
 ): CompiledEntityPolicy<TEntity> {
+  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
+  assignFieldClass(fieldClasses, config.identity, "identity");
+  assignFieldClass(fieldClasses, config.volatile, "volatile");
+  assignFieldClass(fieldClasses, config.writableVolatile, "volatile");
+  assignFieldClass(fieldClasses, config.secret, "secret");
+  assignFieldClass(fieldClasses, config.noise, "noise");
   return {
     name,
     keyField: config.key,
     config,
     knownPaths: knownPaths ?? [],
-    fieldClasses: { [config.key]: "key" },
+    fieldClasses,
+    writableVolatile: config.writableVolatile ?? [],
     keyedMaps: config.keyedMaps ?? {},
     isClosedSchema: knownPaths !== undefined,
   };
```

```diff
--- a/packages/codec/src/schema/standard.ts
+++ b/packages/codec/src/schema/standard.ts
@@ -17,6 +17,7 @@ export interface StandardSchemaLike<TOutput> {
     readonly vendor: string;
     readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
   };
+  readonly jsonSchema?: JsonSchemaObject | undefined;
 }
 
 export interface JsonSchemaProperty {
```

```diff
--- a/packages/codec/src/codec/hash.ts
+++ b/packages/codec/src/codec/hash.ts
@@ -2,6 +2,8 @@ import { UnimplementedError } from "../errors";
 import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
 
+export const WIRE_PREFIX_CHARS: number = 8;
+
 export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
   throw new UnimplementedError("defaultBlake3Hasher");
 }
@@ -14,6 +16,10 @@ export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string
   throw new UnimplementedError("toBase64UrlPrefix");
 }
 
+export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
+  throw new UnimplementedError("matchesDigestPrefix");
+}
+
 export function percentEncodeTokenPart(_value: string): string {
   throw new UnimplementedError("percentEncodeTokenPart");
 }
```

```diff
--- /dev/null
+++ b/packages/codec/src/frame/token.ts
@@ -0,0 +1,70 @@
+import { DyffrDomainError, UnimplementedError } from "../errors";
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
+export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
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
+    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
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
+export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
+  throw new UnimplementedError("decodeFieldsTag");
+}
```

```diff
--- a/packages/codec/src/frame/framer.ts
+++ b/packages/codec/src/frame/framer.ts
@@ -1,20 +1,8 @@
 import { UnimplementedError } from "../errors";
 import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
-import type { FrameJsonEnvelope, FrameKind } from "./json";
-
-export interface ViewSigData {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface TokenData {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSigData | null;
-}
+import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json";
+import type { FieldsRegistry, ParsedToken, ViewSig } from "./token";
 
 export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly fields?: readonly string[] | undefined;
@@ -23,13 +11,15 @@ export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly format?: "compact" | "json" | "human" | undefined;
   readonly repairPrefix?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FramePrevInput {
   readonly state: string;
   readonly cas: string;
   readonly entities: readonly EntityRecord[];
-  readonly viewSig: ViewSigData | null;
+  readonly viewSig: ViewSig | null;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
@@ -41,7 +31,7 @@ export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
 
 export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
   readonly scope: string;
-  readonly since: TokenData;
+  readonly since: ParsedToken;
   readonly currState: string;
   readonly currCas: string;
   readonly view: ViewOptions<TEntity>;
@@ -52,6 +42,15 @@ export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
   readonly prev: FramePrevInput | null;
   readonly curr: FrameCurrInput<TEntity>;
   readonly view: ViewOptions<TEntity>;
+  readonly forceSnapshot?: boolean | undefined;
+}
+
+export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly precond: PrecondStatus;
+  readonly cas: string | null;
+  readonly curr: readonly TEntity[];
+  readonly next: readonly TEntity[];
+  readonly view?: ViewOptions<TEntity> | undefined;
 }
 
 export interface FrameResult {
@@ -60,13 +59,24 @@ export interface FrameResult {
   readonly text: string;
   readonly json: string;
   readonly envelope: FrameJsonEnvelope;
+  readonly sliceEntities: readonly JsonObject[];
   readonly renderEntities: readonly JsonObject[];
 }
 
+export interface AmbiguousFrameResult {
+  readonly kind: "ambiguous";
+  readonly token: null;
+  readonly text: string;
+  readonly json: string;
+}
+
 export interface CodecOptions {
   readonly crypto: CryptoProvider;
   readonly hasher?: Blake3Hasher | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly maxHop?: number | undefined;
+  readonly maxDeltaFraction?: number | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
@@ -75,6 +85,7 @@ export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
   readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
   readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
   readonly frame: (input: FrameInput<TEntity>) => FrameResult;
+  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
 }
 
 export function createCodec<TEntity extends EntityRecord>(
@@ -93,5 +104,12 @@ export function createCodec<TEntity extends EntityRecord>(
     frame: (_input: FrameInput<TEntity>): FrameResult => {
       throw new UnimplementedError("CodecInstance.frame");
     },
+    framePlan: (_input: FramePlanInput<TEntity>): FrameResult => {
+      throw new UnimplementedError("CodecInstance.framePlan");
+    },
   };
 }
+
+export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
+  throw new UnimplementedError("formatAmbiguousFrame");
+}
```

```diff
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -8,23 +8,39 @@ export {
   computeScope,
   computeStateDigest,
   defaultBlake3Hasher,
+  matchesDigestPrefix,
   percentDecodeTokenPart,
   percentEncodeTokenPart,
   toBase64UrlPrefix,
+  WIRE_PREFIX_CHARS,
 } from "./codec/hash";
 export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors";
 export {
+  type AmbiguousFrameResult,
   type CodecInstance,
   type CodecOptions,
   createCodec,
   type FrameCurrInput,
   type FrameInput,
+  type FramePlanInput,
   type FramePrevInput,
   type FrameResult,
-  type TokenData,
+  formatAmbiguousFrame,
   type TryUnchangedInput,
   type ViewOptions,
-  type ViewSigData,
 } from "./frame/framer";
 export { buildFrameJson, type FrameBoundary, type FrameJsonEnvelope, type FrameKind, type PrecondStatus } from "./frame/json";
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
+} from "./frame/token";
 export type {
```

```diff
--- a/packages/viewsig/src/token.ts
+++ b/packages/viewsig/src/token.ts
@@ -1,75 +1,13 @@
-import { DyffrDomainError, UnimplementedError } from "@dyffr/codec";
-
-export type ViewSigErrorCode =
-  | "INVALID_TOKEN"
-  | "INVALID_VIEWSIG"
-  | "SCOPE_MISMATCH"
-  | "CAS_CONFLICT"
-  | "HIDDEN_TARGET"
-  | "FIELD_MASKED"
-  | "UNKNOWN_FIELDS_DIGEST";
-
-export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
-  public readonly hint?: string | undefined;
-  public readonly expected?: string | undefined;
-  public readonly actual?: string | undefined;
-
-  public constructor(
-    code: ViewSigErrorCode,
-    options?: {
-      readonly message?: string | undefined;
-      readonly retryable?: boolean | undefined;
-      readonly hint?: string | undefined;
-      readonly expected?: string | undefined;
-      readonly actual?: string | undefined;
-    },
-  ) {
-    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
-    this.hint = options?.hint;
-    this.expected = options?.expected;
-    this.actual = options?.actual;
-  }
-}
-
-export interface ViewSig {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface ParsedToken {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSig | null;
-}
-
-export interface FieldsRegistry {
-  resolve(fieldsDigest4: string): readonly string[] | null;
-  register(fields: readonly string[]): string;
-}
-
-export function parseToken(_tokenStr: string): ParsedToken {
-  throw new UnimplementedError("parseToken");
-}
-
-export function formatToken(_token: ParsedToken): string {
-  throw new UnimplementedError("formatToken");
-}
-
-export function parseViewSig(_raw: string): ViewSig {
-  throw new UnimplementedError("parseViewSig");
-}
-
-export function formatViewSig(_viewSig: ViewSig): string {
-  throw new UnimplementedError("formatViewSig");
-}
-
-export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
-  throw new UnimplementedError("encodeFieldsTag");
-}
-
-export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
-  throw new UnimplementedError("decodeFieldsTag");
-}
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
+} from "@dyffr/codec";
```

```diff
--- a/packages/viewsig/src/occ.ts
+++ b/packages/viewsig/src/occ.ts
@@ -2,8 +2,10 @@ import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, Unimplement
 import type { FieldsRegistry, ViewSig } from "./token";
 
 export interface ScopeMetadata {
+  readonly scope: string;
   readonly command: string;
   readonly canonical_filters: JsonValue;
   readonly authz_identity: string;
+  readonly schema_hash: string;
   readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
```

```diff
--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,4 +1,4 @@
-export { type JsonObject, type JsonSchemaObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+export { type JsonObject, type JsonSchemaObject, matchesDigestPrefix, type ProtocolVersion, UnimplementedError, WIRE_PREFIX_CHARS } from "@dyffr/codec";
 export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
 export {
   decodeFieldsTag,
```

```diff
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -36,7 +36,7 @@ export interface IntentRecord {
 }
 
 export interface IntentFinalizeUpdate {
-  readonly status: "COMMITTED" | "ABORTED";
+  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
@@ -44,7 +44,7 @@ export interface IntentFinalizeUpdate {
 }
 
 export interface BaselineStore {
-  getBaseline(ver: ProtocolVersion, scope: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
+  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
   putBaseline(entry: BaselineEntry): Promise<void>;
   getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
   putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
@@ -67,7 +67,7 @@ export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
   throw new UnimplementedError("encodeBinRecord");
 }
 
-export function decodeBinRecord(_bytes: Uint8Array, _expectedStateOrPrefix?: string): BaselineEntry {
+export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
   throw new UnimplementedError("decodeBinRecord");
 }
```

```diff
--- a/packages/store/src/memory.ts
+++ b/packages/store/src/memory.ts
@@ -15,7 +15,7 @@ export class MemoryBaselineStore implements BaselineStore {
     this.maxEntriesPerScope = maxEntriesPerScope;
   }
 
-  public getBaseline(_ver: ProtocolVersion, _scope: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
+  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
     throw new UnimplementedError("MemoryBaselineStore.getBaseline");
   }
```

```diff
--- a/packages/store-redis/src/index.ts
+++ b/packages/store-redis/src/index.ts
@@ -1,13 +1,11 @@
 import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { StoreBundle } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
 
 export interface RedisStoreOptions {
   readonly url?: string | undefined;
   readonly keyPrefix?: string | undefined;
   readonly ttlSeconds?: number | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
   readonly crypto?: CryptoProvider | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
 }
 
 export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
```

```diff
--- a/packages/store-s3/src/index.ts
+++ b/packages/store-s3/src/index.ts
@@ -1,14 +1,11 @@
 import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { BaselineEntry, BaselineStore } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
+import type { BaselineStore } from "@dyffr/store";
 
 export interface S3StoreOptions {
   readonly bucket: string;
   readonly prefix?: string | undefined;
   readonly endpoint?: string | undefined;
   readonly region?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
-  readonly seedEntry?: BaselineEntry | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
 }
 
 export function createS3Store(_options: S3StoreOptions): BaselineStore {
```

```diff
--- a/packages/gate/src/index.ts
+++ b/packages/gate/src/index.ts
@@ -42,7 +42,8 @@ export type CelAstNode =
       readonly left: CelAstNode;
       readonly right: CelAstNode;
     }
-  | { readonly kind: "call"; readonly fn: "size" | "has" | "exists" | "all"; readonly args: readonly CelAstNode[] };
+  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
+  | { readonly kind: "comprehension"; readonly op: "exists" | "all"; readonly target: CelAstNode; readonly iterVar: string; readonly predicate: CelAstNode };
 
 export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
   readonly entities: readonly TEntity[];
```

```diff
--- a/packages/sdk/src/driver.ts
+++ b/packages/sdk/src/driver.ts
@@ -26,16 +26,19 @@ export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
   readonly expectedCas: string | null;
 }
 
+export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
+  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+}
+
 export interface DyffrDriver<
   TEntity extends EntityRecord = EntityRecord,
   TFilters extends EntityRecord = EntityRecord,
   TArgs extends EntityRecord = EntityRecord,
-> {
+> extends DriverReadHooks<TEntity> {
   readonly resolveAuthz: () => Promise<AuthzIdentity>;
   readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
-  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
-  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
   readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
   readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
 }
```

```diff
--- a/packages/sdk/src/pipeline.ts
+++ b/packages/sdk/src/pipeline.ts
@@ -10,7 +10,7 @@ import type { GateConfig, GatePollResult } from "@dyffr/gate";
 import type { MerkleAttestation } from "@dyffr/merkle";
 import type { StoreBundle } from "@dyffr/store";
 import type { TransportCapabilities, TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
 import type { MutateOutcome, WalConfig } from "@dyffr/wal";
-import type { DriverFetchParams, DriverFetchResult, DriverSnapshot } from "./driver";
+import type { DriverFetchParams, DriverFetchResult, DriverReadHooks, DriverSnapshot } from "./driver";
 
 export interface RequestAuthContext {
   readonly headers: Readonly<Record<string, string>>;
@@ -21,13 +21,14 @@ export interface RequestAuthContext {
 export interface AppBuilderConfig {
   readonly name: string;
   readonly version: ProtocolVersion;
-  readonly store: StoreBundle;
+  readonly store?: StoreBundle | undefined;
+  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
   readonly capabilities?: Partial<TransportCapabilities> | undefined;
   readonly wal?: WalConfig | undefined;
   readonly gate?: GateConfig | undefined;
 }
 
-export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> {
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
   readonly filters: StandardSchemaLike<TFilters>;
   readonly description?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
@@ -45,6 +46,7 @@ export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends Enti
   readonly readScope: string;
   readonly writeScope: (args: TArgs) => EntityRecord;
   readonly targetKey: (args: TArgs) => string;
+  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
   readonly requireOpId?: boolean | undefined;
   readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
   readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
@@ -67,7 +69,7 @@ export function executeQueryPipeline<TEntity extends EntityRecord, TFilters exte
 export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: MutateHandlerDef<TEntity, TArgs>,
-  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<TEntity>>>,
+  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<EntityRecord>>>,
   _input: TransportInvocationInput,
   _onProgress?: (event: TransportProgressEvent) => void,
 ): Promise<TransportInvocationResult> {
```

```diff
--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,11 +1,13 @@
 import {
   type AuthzIdentity,
+  CodecError,
   type CompiledEntityPolicy,
   type EntityPolicyConfig,
   type EntityRecord,
+  extractJsonSchema,
   UnimplementedError,
   bindEntityPolicy,
+  validateWithSchema,
 } from "@dyffr/codec";
-import { type FsStoreOptions, type MemoryStoreOptions, type StoreBundle, createFsStore, createMemoryStore } from "@dyffr/store";
+import { type FsStoreOptions, type IntentStore, type MemoryStoreOptions, type StoreBundle, createFsStore, createMemoryStore } from "@dyffr/store";
 import type {
   TransportApp,
   TransportCapabilities,
@@ -14,7 +16,15 @@ import type {
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/viewsig";
-import type { AppBuilderConfig, MutateHandlerDef, QueryHandlerDef, RequestAuthContext } from "./pipeline";
+import type { DriverSnapshot } from "./driver";
+import {
+  type AppBuilderConfig,
+  executeMutatePipeline,
+  executeQueryPipeline,
+  type MutateHandlerDef,
+  type QueryHandlerDef,
+  type RequestAuthContext,
+} from "./pipeline";
 
 export interface StoreAutoOptions {
   readonly cacheDir?: string | undefined;
@@ -30,27 +40,39 @@ export interface StoreFactory {
 }
 
 export const Store: StoreFactory = {
-  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
-    baselines: {
-      getBaseline: (_ver, _scope, _stateOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
+    let cached: StoreBundle | null = null;
+    const getStore = (): StoreBundle => {
+      if (!cached) {
+        cached = createFsStore({
+          binName,
+          cacheDir: options?.cacheDir,
+          stateDir: options?.stateDir,
+          maxBytes: options?.maxBytes,
+          ttlMs: options?.ttlMs,
+        });
+      }
+      return cached;
+    };
+    const getIntents = (): IntentStore => {
+      const intents = getStore().intents;
+      if (!intents) throw new UnimplementedError(`Store.auto(${binName}).intents`);
+      return intents;
+    };
+    return {
+      baselines: {
+        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
+        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
+        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
+        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
+        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
       },
-      putBaseline: (_entry) => {
-        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
+      intents: {
+        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
+        putIntentPending: (record) => getIntents().putIntentPending(record),
+        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
       },
-      getScopeMeta: (_ver, _scopeOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
+      crypto: {
+        hmac: (value: string): string => getStore().crypto.hmac(value),
+        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
       },
-    },
-    intents: null,
-    crypto: {
-      hmac: (_value: string): string => {
-        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
-      },
-    },
-  }),
+    };
+  },
   fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
   memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
 };
@@ -64,51 +86,105 @@ export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> ex
   mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
 }
 
+interface QueryRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly readSnapshot: (input: TransportInvocationInput) => Promise<DriverSnapshot<EntityRecord>>;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
+interface MutateRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    queries: ReadonlyMap<string, QueryRunner>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
 interface BuilderState<TEntity extends EntityRecord> {
   readonly config: AppBuilderConfig;
   readonly capabilities: TransportCapabilities;
   readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
   readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
-  readonly commands: readonly TransportCommandSpec[];
+  readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly mutates: ReadonlyMap<string, MutateRunner>;
 }
 
 function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
   return {
     name: state.config.name,
     version: state.config.version,
     capabilities: state.capabilities,
-    commands: state.commands,
+    get commands(): readonly TransportCommandSpec[] {
+      const specs: TransportCommandSpec[] = [];
+      for (const query of state.queries.values()) specs.push(query.spec());
+      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
+      return specs;
+    },
     authz: (fn) => createBuilder({ ...state, authzFn: fn }),
     entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
       createBuilder<TNextEntity>({ ...state, policy }),
     query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "query",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
+      const nextQueries = new Map(state.queries);
+      nextQueries.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.filters);
+          return {
+            name,
+            kind: "query",
+            description: def.description,
+            inputSchema,
+            requireOpId: false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        readSnapshot: async (input) => {
+          const parsed = await validateWithSchema(def.filters, input.args);
+          if (parsed.issues) throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
+          const res = await def.fetch({ filters: parsed.value });
+          if ("notModified" in res) throw new CodecError("STALE_BASELINE", `Unexpected NotModified for "${name}" snapshot`);
+          return res;
+        },
+        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
+      });
+      return createBuilder({ ...state, queries: nextQueries });
     },
     mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "mutate",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: def.requireOpId ?? false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
+      const nextMutates = new Map(state.mutates);
+      nextMutates.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.args);
+          return {
+            name,
+            kind: "mutate",
+            description: def.description,
+            inputSchema,
+            requireOpId: def.requireOpId ?? false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        invoke: (config, authz, queries, input, onProgress) => {
+          const readRegistry = new Map<string, (req: TransportInvocationInput) => Promise<DriverSnapshot<EntityRecord>>>();
+          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.readSnapshot);
+          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
+        },
+      });
+      return createBuilder({ ...state, mutates: nextMutates });
     },
-    invoke: (
-      _input: TransportInvocationInput,
-      _onProgress?: (event: TransportProgressEvent) => void,
-    ): Promise<TransportInvocationResult> => {
-      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
+    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
+      const query = state.queries.get(input.command);
+      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
+      const mutate = state.mutates.get(input.command);
+      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
+      return Promise.resolve({
+        outcome: "ERROR",
+        exitCode: 1,
+        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
+      });
     },
   };
 }
@@ -134,12 +210,14 @@ export const dyffr: DyffrNamespace = {
       authzFn: () => {
         throw new UnimplementedError("SdkApp.authz");
       },
-      commands: [],
+      queries: new Map(),
+      mutates: new Map(),
     }),
 };
 
 export { UnimplementedError } from "@dyffr/codec";
 export type {
   DriverFetchParams,
   DriverFetchResult,
   DriverMutateParams,
   DriverNotModified,
+  DriverReadHooks,
   DriverSnapshot,
   DyffrDriver,
 } from "./driver";
```

```diff
--- a/packages/mcp/src/schema.ts
+++ b/packages/mcp/src/schema.ts
@@ -26,7 +26,7 @@ export interface ExtractedMcpArgs {
   readonly sync: AxisFlags;
 }
 
-export function buildMcpTools(_app: TransportApp, _capabilities: TransportCapabilities): readonly McpToolDefinition[] {
+export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
   throw new UnimplementedError("buildMcpTools");
 }
```

```diff
--- a/packages/mcp/src/mapper.ts
+++ b/packages/mcp/src/mapper.ts
@@ -27,10 +27,32 @@ export interface McpProgressNotification {
   };
 }
 
+export interface McpLogNotification {
+  readonly method: "notifications/message";
+  readonly params: {
+    readonly level: "debug" | "info" | "warning" | "error";
+    readonly logger?: string | undefined;
+    readonly data: string;
+  };
+}
+
+export interface McpResourceUpdatedNotification {
+  readonly method: "notifications/resources/updated";
+  readonly params: {
+    readonly uri: string;
+  };
+}
+
 export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
   throw new UnimplementedError("mapOutcomeToMcp");
 }
 
 export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
   throw new UnimplementedError("formatProgressNotification");
 }
+
+export function formatLogNotification(_level: "debug" | "info" | "warning" | "error", _data: string, _logger?: string): McpLogNotification {
+  throw new UnimplementedError("formatLogNotification");
+}
+
+export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
+  throw new UnimplementedError("formatResourceUpdatedNotification");
+}
```

```diff
--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -16,7 +16,11 @@ export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promis
 export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
 export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
 export {
+  formatLogNotification,
   formatProgressNotification,
+  formatResourceUpdatedNotification,
   mapOutcomeToMcp,
+  type McpLogNotification,
   type McpProgressNotification,
+  type McpResourceUpdatedNotification,
   type McpTextContent,
```

```diff
--- a/packages/mcp/src/client-proxy.ts
+++ b/packages/mcp/src/client-proxy.ts
@@ -1,9 +1,10 @@
-import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/viewsig";
+import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/viewsig";
 import type { McpToolCallResult } from "./mapper";
 
 export interface McpClientProxyOptions {
   readonly keyField?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
   readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
 }
```

```diff
--- a/examples/shop/src/index.ts
+++ b/examples/shop/src/index.ts
@@ -47,6 +47,11 @@ export const shopApp: SdkApp = dyffr
     readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
+    requiredFields: (a) => [
+      ...(a.status !== undefined ? ["status"] : []),
+      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
+      ...(a.city !== undefined ? ["ship"] : []),
+    ],
     requireOpId: true,
     run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
     reconcile: async ({ opId }) => {
```

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -286,7 +286,7 @@ stateful ACID engines (SQLite/KV/event stores, Surface read adapters) already ow
 ```ts
 import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec";
-import { parseToken, assertVisible, ViewSigError } from "@dyffr/viewsig";
+import { parseToken, assertVisible, matchesDigestPrefix, ViewSigError } from "@dyffr/viewsig";
 
 // 1. Pure zero-I/O codec with injected host secret HMAC and bounded in-memory baseline ring
 const orderCodec = createCodec(OrderPolicy, {
@@ -298,7 +298,7 @@ const baselines = new MemoryBaselineRing({ maxEntriesPerScope: 8 });
 export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
   const scope = computeScope(1, cmd, filters, authz, orderCodec.schemaHash);
   const parsed = sinceToken ? parseToken(sinceToken) : null;
-  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
+  const sameScope = parsed && (!parsed.scope || matchesDigestPrefix(scope, parsed.scope));
   const head = nativeDb.readSnapshot(scope); // { txRev, entities, upstreamTruncated }
   const currState = orderCodec.hashState(1, head.entities);
 
@@ -323,7 +323,7 @@ export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIden
 // 3. Mutation gate: self-contained scope, CAS, & ViewSig visibility check returning typed domain errors
 export function checkWritePrecondition(expectedScope: string, tokenStr: string, targetKey: string, requiredFields: string[]) {
   const tok = parseToken(tokenStr);
-  if (tok.scope && tok.scope !== expectedScope) throw new ViewSigError("SCOPE_MISMATCH");
+  if (tok.scope && !matchesDigestPrefix(expectedScope, tok.scope)) throw new ViewSigError("SCOPE_MISMATCH");
   if (String(nativeDb.currentTxRev(expectedScope)) !== tok.cas) throw new ViewSigError("CAS_CONFLICT"); // nativeDb.currentTxRev must be scoped strictly per expectedScope
   assertVisible(OrderPolicy, tok.viewSig, {
```


Yes — deep pass caught **5 additional wiring gaps** (missed in the first pass) plus line-length/import-order constraints under `biome.json`:

1. **`TransportInvocationInput` drops HTTP/CLI headers:** `examples/shop` reads `ctx.headers["x-staff-id"]` and `ctx.headers["x-warehouse-role"]` in `.authz(ctx)`, yet `TransportInvocationInput`, `ServeCliOptions`, `ServeMcpOptions`, and `McpStdioOptions` omit `headers`.
2. **`executeMutatePipeline` `readRegistry` breaks on filters, `keys`, `priority`, and `hooks`:** A bare `(input) => DriverSnapshot` callback validates mutation `args` against query `filters`, drops `keys` (needed for P4 cache-miss bounds checks), and strips `priority` and `DriverReadHooks`.
3. **`IntentRecord` loses conflict/error state on `--op-id` replay:** `IntentRecord` and `IntentFinalizeUpdate` omit `actualCas` and `errorRetryable` required by `WalRunResult` on `ABORTED` replay.
4. **`ScopeValidationInput` omits `authz_identity` / `schema_hash` verification:** `assertScopeCompatible` cannot verify tenant or schema identity on resolved `ScopeMetadata` without expected values.
5. **Line width / import sorting:** `packages/viewsig/src/index.ts` line exceeded `biome.json`'s `140`-char limit; `BaselineCache.get` should accept `stateOrPrefix` to match wire-prefix resolution.

Complete, deduplicated final patch set:

```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -5,6 +5,9 @@
   "sideEffects": false,
   "dyffrScaffold": true,
   "files": ["dist"],
+  "dependencies": {
+    "@noble/hashes": "^1.7.1"
+  },
   "exports": {
     ".": {
       "bun": "./src/index.ts",
```

```diff
--- a/packages/codec/src/cache/ring.ts
+++ b/packages/codec/src/cache/ring.ts
@@ -2,7 +2,7 @@ import { UnimplementedError } from "../errors";
 import type { EntityRecord, ProtocolVersion } from "../schema/crypto";
 
 export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
-  get(ver: ProtocolVersion, scope: string, state: string): readonly TEntity[] | null;
+  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
   put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
 }
 
@@ -17,7 +17,7 @@ export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> imp
     this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
   }
 
-  public get(_ver: ProtocolVersion, _scope: string, _state: string): readonly TEntity[] | null {
+  public get(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): readonly TEntity[] | null {
     throw new UnimplementedError("MemoryBaselineRing.get");
   }
```

```diff
--- a/packages/codec/src/schema/policy.ts
+++ b/packages/codec/src/schema/policy.ts
@@ -7,6 +7,7 @@ export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord>
   readonly key: Extract<keyof TEntity, string> | string;
   readonly identity?: readonly string[] | undefined;
   readonly volatile?: readonly string[] | undefined;
+  readonly writableVolatile?: readonly string[] | undefined;
   readonly secret?: readonly string[] | undefined;
   readonly noise?: readonly string[] | undefined;
   readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
@@ -18,22 +19,35 @@ export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecor
   readonly config: EntityPolicyConfig<TEntity>;
   readonly knownPaths: readonly string[];
   readonly fieldClasses: Readonly<Record<string, FieldClass>>;
+  readonly writableVolatile: readonly string[];
   readonly keyedMaps: Readonly<Record<string, string>>;
   readonly isClosedSchema: boolean;
 }
 
+function assignFieldClass(target: Record<string, FieldClass>, paths: readonly string[] | undefined, fieldClass: FieldClass): void {
+  if (!paths) return;
+  for (const path of paths) target[path] = fieldClass;
+}
+
 export function bindEntityPolicy<TEntity extends EntityRecord>(
   name: string,
   config: EntityPolicyConfig<TEntity>,
   knownPaths?: readonly string[],
 ): CompiledEntityPolicy<TEntity> {
+  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
+  assignFieldClass(fieldClasses, config.identity, "identity");
+  assignFieldClass(fieldClasses, config.volatile, "volatile");
+  assignFieldClass(fieldClasses, config.writableVolatile, "volatile");
+  assignFieldClass(fieldClasses, config.secret, "secret");
+  assignFieldClass(fieldClasses, config.noise, "noise");
   return {
     name,
     keyField: config.key,
     config,
     knownPaths: knownPaths ?? [],
-    fieldClasses: { [config.key]: "key" },
+    fieldClasses,
+    writableVolatile: config.writableVolatile ?? [],
     keyedMaps: config.keyedMaps ?? {},
     isClosedSchema: knownPaths !== undefined,
   };
```

```diff
--- a/packages/codec/src/schema/standard.ts
+++ b/packages/codec/src/schema/standard.ts
@@ -17,6 +17,7 @@ export interface StandardSchemaLike<TOutput> {
     readonly vendor: string;
     readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
   };
+  readonly jsonSchema?: JsonSchemaObject | undefined;
 }
 
 export interface JsonSchemaProperty {
```

```diff
--- a/packages/codec/src/codec/hash.ts
+++ b/packages/codec/src/codec/hash.ts
@@ -2,6 +2,8 @@ import { UnimplementedError } from "../errors";
 import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
 
+export const WIRE_PREFIX_CHARS: number = 8;
+
 export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
   throw new UnimplementedError("defaultBlake3Hasher");
 }
@@ -14,6 +16,10 @@ export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string
   throw new UnimplementedError("toBase64UrlPrefix");
 }
 
+export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
+  throw new UnimplementedError("matchesDigestPrefix");
+}
+
 export function percentEncodeTokenPart(_value: string): string {
   throw new UnimplementedError("percentEncodeTokenPart");
 }
```

```diff
--- /dev/null
+++ b/packages/codec/src/frame/token.ts
@@ -0,0 +1,70 @@
+import { DyffrDomainError, UnimplementedError } from "../errors";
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
+export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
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
+    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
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
+export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
+  throw new UnimplementedError("decodeFieldsTag");
+}
```

```diff
--- a/packages/codec/src/frame/framer.ts
+++ b/packages/codec/src/frame/framer.ts
@@ -1,20 +1,8 @@
 import { UnimplementedError } from "../errors";
 import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
-import type { FrameJsonEnvelope, FrameKind } from "./json";
-
-export interface ViewSigData {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface TokenData {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSigData | null;
-}
+import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json";
+import type { FieldsRegistry, ParsedToken, ViewSig } from "./token";
 
 export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly fields?: readonly string[] | undefined;
@@ -23,13 +11,15 @@ export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly format?: "compact" | "json" | "human" | undefined;
   readonly repairPrefix?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FramePrevInput {
   readonly state: string;
   readonly cas: string;
   readonly entities: readonly EntityRecord[];
-  readonly viewSig: ViewSigData | null;
+  readonly viewSig: ViewSig | null;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
@@ -41,7 +31,7 @@ export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
 
 export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
   readonly scope: string;
-  readonly since: TokenData;
+  readonly since: ParsedToken;
   readonly currState: string;
   readonly currCas: string;
   readonly view: ViewOptions<TEntity>;
@@ -52,6 +42,15 @@ export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
   readonly prev: FramePrevInput | null;
   readonly curr: FrameCurrInput<TEntity>;
   readonly view: ViewOptions<TEntity>;
+  readonly forceSnapshot?: boolean | undefined;
+}
+
+export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly precond: PrecondStatus;
+  readonly cas: string | null;
+  readonly curr: readonly TEntity[];
+  readonly next: readonly TEntity[];
+  readonly view?: ViewOptions<TEntity> | undefined;
 }
 
 export interface FrameResult {
@@ -60,13 +59,24 @@ export interface FrameResult {
   readonly text: string;
   readonly json: string;
   readonly envelope: FrameJsonEnvelope;
+  readonly sliceEntities: readonly JsonObject[];
   readonly renderEntities: readonly JsonObject[];
 }
 
+export interface AmbiguousFrameResult {
+  readonly kind: "ambiguous";
+  readonly token: null;
+  readonly text: string;
+  readonly json: string;
+}
+
 export interface CodecOptions {
   readonly crypto: CryptoProvider;
   readonly hasher?: Blake3Hasher | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly maxHop?: number | undefined;
+  readonly maxDeltaFraction?: number | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
@@ -75,6 +85,7 @@ export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
   readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
   readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
   readonly frame: (input: FrameInput<TEntity>) => FrameResult;
+  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
 }
 
 export function createCodec<TEntity extends EntityRecord>(
@@ -93,5 +104,12 @@ export function createCodec<TEntity extends EntityRecord>(
     frame: (_input: FrameInput<TEntity>): FrameResult => {
       throw new UnimplementedError("CodecInstance.frame");
     },
+    framePlan: (_input: FramePlanInput<TEntity>): FrameResult => {
+      throw new UnimplementedError("CodecInstance.framePlan");
+    },
   };
 }
+
+export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
+  throw new UnimplementedError("formatAmbiguousFrame");
+}
```

```diff
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -8,23 +8,39 @@ export {
   computeScope,
   computeStateDigest,
   defaultBlake3Hasher,
+  matchesDigestPrefix,
   percentDecodeTokenPart,
   percentEncodeTokenPart,
   toBase64UrlPrefix,
+  WIRE_PREFIX_CHARS,
 } from "./codec/hash";
 export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors";
 export {
+  type AmbiguousFrameResult,
   type CodecInstance,
   type CodecOptions,
   createCodec,
   type FrameCurrInput,
   type FrameInput,
+  type FramePlanInput,
   type FramePrevInput,
   type FrameResult,
-  type TokenData,
+  formatAmbiguousFrame,
   type TryUnchangedInput,
   type ViewOptions,
-  type ViewSigData,
 } from "./frame/framer";
 export { buildFrameJson, type FrameBoundary, type FrameJsonEnvelope, type FrameKind, type PrecondStatus } from "./frame/json";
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
+} from "./frame/token";
 export type {
```

```diff
--- a/packages/viewsig/src/token.ts
+++ b/packages/viewsig/src/token.ts
@@ -1,75 +1,13 @@
-import { DyffrDomainError, UnimplementedError } from "@dyffr/codec";
-
-export type ViewSigErrorCode =
-  | "INVALID_TOKEN"
-  | "INVALID_VIEWSIG"
-  | "SCOPE_MISMATCH"
-  | "CAS_CONFLICT"
-  | "HIDDEN_TARGET"
-  | "FIELD_MASKED"
-  | "UNKNOWN_FIELDS_DIGEST";
-
-export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
-  public readonly hint?: string | undefined;
-  public readonly expected?: string | undefined;
-  public readonly actual?: string | undefined;
-
-  public constructor(
-    code: ViewSigErrorCode,
-    options?: {
-      readonly message?: string | undefined;
-      readonly retryable?: boolean | undefined;
-      readonly hint?: string | undefined;
-      readonly expected?: string | undefined;
-      readonly actual?: string | undefined;
-    },
-  ) {
-    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
-    this.hint = options?.hint;
-    this.expected = options?.expected;
-    this.actual = options?.actual;
-  }
-}
-
-export interface ViewSig {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface ParsedToken {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSig | null;
-}
-
-export interface FieldsRegistry {
-  resolve(fieldsDigest4: string): readonly string[] | null;
-  register(fields: readonly string[]): string;
-}
-
-export function parseToken(_tokenStr: string): ParsedToken {
-  throw new UnimplementedError("parseToken");
-}
-
-export function formatToken(_token: ParsedToken): string {
-  throw new UnimplementedError("formatToken");
-}
-
-export function parseViewSig(_raw: string): ViewSig {
-  throw new UnimplementedError("parseViewSig");
-}
-
-export function formatViewSig(_viewSig: ViewSig): string {
-  throw new UnimplementedError("formatViewSig");
-}
-
-export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
-  throw new UnimplementedError("encodeFieldsTag");
-}
-
-export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
-  throw new UnimplementedError("decodeFieldsTag");
-}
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
+} from "@dyffr/codec";
```

```diff
--- a/packages/viewsig/src/occ.ts
+++ b/packages/viewsig/src/occ.ts
@@ -2,8 +2,10 @@ import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, Unimplement
 import type { FieldsRegistry, ViewSig } from "./token";
 
 export interface ScopeMetadata {
+  readonly scope: string;
   readonly command: string;
   readonly canonical_filters: JsonValue;
   readonly authz_identity: string;
+  readonly schema_hash: string;
   readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
@@ -18,6 +20,8 @@ export interface ScopeValidationInput {
   readonly tokenScope: string | null;
   readonly defaultReadScope: string;
   readonly expectedWriteScopeFilters: JsonValue;
+  readonly expectedAuthzIdentity?: string | undefined;
+  readonly expectedSchemaHash?: string | undefined;
   readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
 }
```

```diff
--- a/packages/viewsig/src/transport.ts
+++ b/packages/viewsig/src/transport.ts
@@ -74,6 +74,7 @@ export interface TransportInvocationInput {
   readonly sync: AxisFlags;
   readonly traceId: string;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
```

```diff
--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,4 +1,11 @@
-export { type JsonObject, type JsonSchemaObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+export {
+  type JsonObject,
+  type JsonSchemaObject,
+  matchesDigestPrefix,
+  type ProtocolVersion,
+  UnimplementedError,
+  WIRE_PREFIX_CHARS,
+} from "@dyffr/codec";
 export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
 export {
   decodeFieldsTag,
```

```diff
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -32,19 +32,21 @@ export interface IntentRecord {
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
 }
 
 export interface IntentFinalizeUpdate {
-  readonly status: "COMMITTED" | "ABORTED";
+  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
 }
 
 export interface BaselineStore {
-  getBaseline(ver: ProtocolVersion, scope: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
+  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
   putBaseline(entry: BaselineEntry): Promise<void>;
   getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
   putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
@@ -67,7 +69,7 @@ export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
   throw new UnimplementedError("encodeBinRecord");
 }
 
-export function decodeBinRecord(_bytes: Uint8Array, _expectedStateOrPrefix?: string): BaselineEntry {
+export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
   throw new UnimplementedError("decodeBinRecord");
 }
```

```diff
--- a/packages/store/src/memory.ts
+++ b/packages/store/src/memory.ts
@@ -15,7 +15,7 @@ export class MemoryBaselineStore implements BaselineStore {
     this.maxEntriesPerScope = maxEntriesPerScope;
   }
 
-  public getBaseline(_ver: ProtocolVersion, _scope: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
+  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
     throw new UnimplementedError("MemoryBaselineStore.getBaseline");
   }
```

```diff
--- a/packages/store-redis/src/index.ts
+++ b/packages/store-redis/src/index.ts
@@ -1,13 +1,11 @@
 import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { StoreBundle } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
 
 export interface RedisStoreOptions {
   readonly url?: string | undefined;
   readonly keyPrefix?: string | undefined;
   readonly ttlSeconds?: number | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
   readonly crypto?: CryptoProvider | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
 }
 
 export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
```

```diff
--- a/packages/store-s3/src/index.ts
+++ b/packages/store-s3/src/index.ts
@@ -1,14 +1,11 @@
 import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { BaselineEntry, BaselineStore } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
+import type { BaselineStore } from "@dyffr/store";
 
 export interface S3StoreOptions {
   readonly bucket: string;
   readonly prefix?: string | undefined;
   readonly endpoint?: string | undefined;
   readonly region?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
-  readonly seedEntry?: BaselineEntry | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
 }
 
 export function createS3Store(_options: S3StoreOptions): BaselineStore {
```

```diff
--- a/packages/gate/src/index.ts
+++ b/packages/gate/src/index.ts
@@ -42,7 +42,14 @@ export type CelAstNode =
       readonly left: CelAstNode;
       readonly right: CelAstNode;
     }
-  | { readonly kind: "call"; readonly fn: "size" | "has" | "exists" | "all"; readonly args: readonly CelAstNode[] };
+  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
+  | {
+      readonly kind: "comprehension";
+      readonly op: "exists" | "all";
+      readonly target: CelAstNode;
+      readonly iterVar: string;
+      readonly predicate: CelAstNode;
+    };
 
 export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
   readonly entities: readonly TEntity[];
```

```diff
--- a/packages/sdk/src/driver.ts
+++ b/packages/sdk/src/driver.ts
@@ -26,16 +26,19 @@ export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
   readonly expectedCas: string | null;
 }
 
+export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
+  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+}
+
 export interface DyffrDriver<
   TEntity extends EntityRecord = EntityRecord,
   TFilters extends EntityRecord = EntityRecord,
   TArgs extends EntityRecord = EntityRecord,
-> {
+> extends DriverReadHooks<TEntity> {
   readonly resolveAuthz: () => Promise<AuthzIdentity>;
   readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
-  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
-  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
   readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
   readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
 }
```

```diff
--- a/packages/sdk/src/pipeline.ts
+++ b/packages/sdk/src/pipeline.ts
@@ -2,6 +2,7 @@ import {
   type AuthzIdentity,
   type CompiledEntityPolicy,
   type EntityRecord,
+  type JsonObject,
   type ProtocolVersion,
   type StandardSchemaLike,
   UnimplementedError,
@@ -10,7 +11,7 @@ import type { GateConfig, GatePollResult } from "@dyffr/gate";
 import type { MerkleAttestation } from "@dyffr/merkle";
 import type { StoreBundle } from "@dyffr/store";
 import type { TransportCapabilities, TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
 import type { MutateOutcome, WalConfig } from "@dyffr/wal";
-import type { DriverFetchParams, DriverFetchResult, DriverSnapshot } from "./driver";
+import type { DriverFetchParams, DriverFetchResult, DriverReadHooks, DriverSnapshot } from "./driver";
 
 export interface RequestAuthContext {
   readonly headers: Readonly<Record<string, string>>;
@@ -21,13 +22,14 @@ export interface RequestAuthContext {
 export interface AppBuilderConfig {
   readonly name: string;
   readonly version: ProtocolVersion;
-  readonly store: StoreBundle;
+  readonly store?: StoreBundle | undefined;
+  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
   readonly capabilities?: Partial<TransportCapabilities> | undefined;
   readonly wal?: WalConfig | undefined;
   readonly gate?: GateConfig | undefined;
 }
 
-export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> {
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
   readonly filters: StandardSchemaLike<TFilters>;
   readonly description?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
@@ -45,6 +47,7 @@ export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends Enti
   readonly readScope: string;
   readonly writeScope: (args: TArgs) => EntityRecord;
   readonly targetKey: (args: TArgs) => string;
+  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
   readonly requireOpId?: boolean | undefined;
   readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
   readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
@@ -58,6 +61,17 @@ export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
   readonly lastGateResult?: GatePollResult<TEntity> | undefined;
 }
 
+export interface RegisteredQueryAccessor {
+  readonly policy: CompiledEntityPolicy<EntityRecord>;
+  readonly priority?: ((entity: EntityRecord) => number) | undefined;
+  readonly fetch: (
+    filters: JsonObject,
+    keys?: readonly string[],
+    ifNoneMatchCas?: string,
+  ) => Promise<DriverFetchResult<EntityRecord>>;
+  readonly hooks: DriverReadHooks<EntityRecord>;
+}
+
 export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: QueryHandlerDef<TEntity, TFilters>,
@@ -67,7 +81,7 @@ export function executeQueryPipeline<TEntity extends EntityRecord, TFilters exte
 export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: MutateHandlerDef<TEntity, TArgs>,
-  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<TEntity>>>,
+  _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
   _input: TransportInvocationInput,
   _onProgress?: (event: TransportProgressEvent) => void,
 ): Promise<TransportInvocationResult> {
```

```diff
--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,11 +1,13 @@
 import {
   type AuthzIdentity,
+  CodecError,
   type CompiledEntityPolicy,
   type EntityPolicyConfig,
   type EntityRecord,
   UnimplementedError,
   bindEntityPolicy,
+  extractJsonSchema,
+  validateWithSchema,
 } from "@dyffr/codec";
-import { type FsStoreOptions, type MemoryStoreOptions, type StoreBundle, createFsStore, createMemoryStore } from "@dyffr/store";
+import {
+  type FsStoreOptions,
+  type IntentStore,
+  type MemoryStoreOptions,
+  type StoreBundle,
+  createFsStore,
+  createMemoryStore,
+} from "@dyffr/store";
 import type {
   TransportApp,
   TransportCapabilities,
@@ -14,7 +16,15 @@ import type {
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/viewsig";
-import type { AppBuilderConfig, MutateHandlerDef, QueryHandlerDef, RequestAuthContext } from "./pipeline";
+import {
+  type AppBuilderConfig,
+  type MutateHandlerDef,
+  type QueryHandlerDef,
+  type RegisteredQueryAccessor,
+  type RequestAuthContext,
+  executeMutatePipeline,
+  executeQueryPipeline,
+} from "./pipeline";
 
 export interface StoreAutoOptions {
   readonly cacheDir?: string | undefined;
@@ -30,27 +40,39 @@ export interface StoreFactory {
 }
 
 export const Store: StoreFactory = {
-  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
-    baselines: {
-      getBaseline: (_ver, _scope, _stateOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
+    let cached: StoreBundle | null = null;
+    const getStore = (): StoreBundle => {
+      if (!cached) {
+        cached = createFsStore({
+          binName,
+          cacheDir: options?.cacheDir,
+          stateDir: options?.stateDir,
+          maxBytes: options?.maxBytes,
+          ttlMs: options?.ttlMs,
+        });
+      }
+      return cached;
+    };
+    const getIntents = (): IntentStore => {
+      const intents = getStore().intents;
+      if (!intents) throw new UnimplementedError(`Store.auto(${binName}).intents`);
+      return intents;
+    };
+    return {
+      baselines: {
+        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
+        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
+        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
+        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
+        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
       },
-      putBaseline: (_entry) => {
-        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
+      intents: {
+        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
+        putIntentPending: (record) => getIntents().putIntentPending(record),
+        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
       },
-      getScopeMeta: (_ver, _scopeOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
+      crypto: {
+        hmac: (value: string): string => getStore().crypto.hmac(value),
+        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
       },
-    },
-    intents: null,
-    crypto: {
-      hmac: (_value: string): string => {
-        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
-      },
-    },
-  }),
+    };
+  },
   fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
   memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
 };
@@ -64,51 +86,112 @@ export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> ex
   mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
 }
 
+interface QueryRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly accessor: RegisteredQueryAccessor;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
+interface MutateRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    queries: ReadonlyMap<string, QueryRunner>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
 interface BuilderState<TEntity extends EntityRecord> {
   readonly config: AppBuilderConfig;
   readonly capabilities: TransportCapabilities;
   readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
   readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
-  readonly commands: readonly TransportCommandSpec[];
+  readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly mutates: ReadonlyMap<string, MutateRunner>;
 }
 
 function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
   return {
     name: state.config.name,
     version: state.config.version,
     capabilities: state.capabilities,
-    commands: state.commands,
+    get commands(): readonly TransportCommandSpec[] {
+      const specs: TransportCommandSpec[] = [];
+      for (const query of state.queries.values()) specs.push(query.spec());
+      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
+      return specs;
+    },
     authz: (fn) => createBuilder({ ...state, authzFn: fn }),
     entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
       createBuilder<TNextEntity>({ ...state, policy }),
     query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "query",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
+      const priorityFn = def.priority;
+      const nextQueries = new Map(state.queries);
+      nextQueries.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.filters);
+          return {
+            name,
+            kind: "query",
+            description: def.description,
+            inputSchema,
+            requireOpId: false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        accessor: {
+          policy,
+          priority: priorityFn ? (entity: EntityRecord): number => priorityFn(entity as TEntity) : undefined,
+          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
+            const parsed = await validateWithSchema(def.filters, rawFilters);
+            if (parsed.issues) throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
+            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
+          },
+          hooks: {
+            fetchBaseline: def.fetchBaseline,
+            assertVisibility: def.assertVisibility,
+            resolveScopeMeta: def.resolveScopeMeta,
+          },
+        },
+        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
+      });
+      return createBuilder({ ...state, queries: nextQueries });
     },
     mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "mutate",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: def.requireOpId ?? false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
+      const nextMutates = new Map(state.mutates);
+      nextMutates.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.args);
+          return {
+            name,
+            kind: "mutate",
+            description: def.description,
+            inputSchema,
+            requireOpId: def.requireOpId ?? false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        invoke: (config, authz, queries, input, onProgress) => {
+          const readRegistry = new Map<string, RegisteredQueryAccessor>();
+          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
+          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
+        },
+      });
+      return createBuilder({ ...state, mutates: nextMutates });
     },
-    invoke: (
-      _input: TransportInvocationInput,
-      _onProgress?: (event: TransportProgressEvent) => void,
-    ): Promise<TransportInvocationResult> => {
-      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
+    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
+      const query = state.queries.get(input.command);
+      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
+      const mutate = state.mutates.get(input.command);
+      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
+      return Promise.resolve({
+        outcome: "ERROR",
+        exitCode: 1,
+        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
+      });
     },
   };
 }
@@ -134,12 +217,14 @@ export const dyffr: DyffrNamespace = {
       authzFn: () => {
         throw new UnimplementedError("SdkApp.authz");
       },
-      commands: [],
+      queries: new Map(),
+      mutates: new Map(),
     }),
 };
 
 export { UnimplementedError } from "@dyffr/codec";
 export type {
   DriverFetchParams,
   DriverFetchResult,
   DriverMutateParams,
   DriverNotModified,
+  DriverReadHooks,
   DriverSnapshot,
   DyffrDriver,
 } from "./driver";
@@ -150,5 +235,6 @@ export {
   type MutateHandlerDef,
   type MutateRunParams,
   type PipelineContext,
   type QueryHandlerDef,
+  type RegisteredQueryAccessor,
   type RequestAuthContext,
 } from "./pipeline";
```

```diff
--- a/packages/cli/src/index.ts
+++ b/packages/cli/src/index.ts
@@ -4,6 +4,7 @@ export interface ServeCliOptions {
   readonly argv?: readonly string[] | undefined;
   readonly isTty?: boolean | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
   readonly traceParent?: string | undefined;
 }
```

```diff
--- a/packages/mcp/src/stdio.ts
+++ b/packages/mcp/src/stdio.ts
@@ -3,6 +3,7 @@ import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
 export interface McpStdioOptions {
   readonly protocolVersion?: string | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
```

```diff
--- a/packages/mcp/src/schema.ts
+++ b/packages/mcp/src/schema.ts
@@ -26,7 +26,7 @@ export interface ExtractedMcpArgs {
   readonly sync: AxisFlags;
 }
 
-export function buildMcpTools(_app: TransportApp, _capabilities: TransportCapabilities): readonly McpToolDefinition[] {
+export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
   throw new UnimplementedError("buildMcpTools");
 }
```

```diff
--- a/packages/mcp/src/mapper.ts
+++ b/packages/mcp/src/mapper.ts
@@ -27,10 +27,32 @@ export interface McpProgressNotification {
   };
 }
 
+export interface McpLogNotification {
+  readonly method: "notifications/message";
+  readonly params: {
+    readonly level: "debug" | "info" | "warning" | "error";
+    readonly logger?: string | undefined;
+    readonly data: string;
+  };
+}
+
+export interface McpResourceUpdatedNotification {
+  readonly method: "notifications/resources/updated";
+  readonly params: {
+    readonly uri: string;
+  };
+}
+
 export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
   throw new UnimplementedError("mapOutcomeToMcp");
 }
 
 export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
   throw new UnimplementedError("formatProgressNotification");
 }
+
+export function formatLogNotification(_level: "debug" | "info" | "warning" | "error", _data: string, _logger?: string): McpLogNotification {
+  throw new UnimplementedError("formatLogNotification");
+}
+
+export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
+  throw new UnimplementedError("formatResourceUpdatedNotification");
+}
```

```diff
--- a/packages/mcp/src/client-proxy.ts
+++ b/packages/mcp/src/client-proxy.ts
@@ -1,9 +1,10 @@
-import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/viewsig";
+import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/viewsig";
 import type { McpToolCallResult } from "./mapper";
 
 export interface McpClientProxyOptions {
   readonly keyField?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
   readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
 }
```

```diff
--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -6,6 +6,7 @@ export interface ServeMcpOptions {
   readonly hostname?: string | undefined;
   readonly path?: string | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
 
 export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
@@ -16,7 +17,11 @@ export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promis
 export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
 export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
 export {
+  formatLogNotification,
   formatProgressNotification,
+  formatResourceUpdatedNotification,
   mapOutcomeToMcp,
+  type McpLogNotification,
   type McpProgressNotification,
+  type McpResourceUpdatedNotification,
   type McpTextContent,
```

```diff
--- a/examples/shop/src/index.ts
+++ b/examples/shop/src/index.ts
@@ -47,6 +47,11 @@ export const shopApp: SdkApp = dyffr
     readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
+    requiredFields: (a) => [
+      ...(a.status !== undefined ? ["status"] : []),
+      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
+      ...(a.city !== undefined ? ["ship"] : []),
+    ],
     requireOpId: true,
     run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
     reconcile: async ({ opId }) => {
```

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -286,7 +286,7 @@ stateful ACID engines (SQLite/KV/event stores, Surface read adapters) already ow
 ```ts
 import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec";
-import { parseToken, assertVisible, ViewSigError } from "@dyffr/viewsig";
+import { parseToken, assertVisible, matchesDigestPrefix, ViewSigError } from "@dyffr/viewsig";
 
 // 1. Pure zero-I/O codec with injected host secret HMAC and bounded in-memory baseline ring
 const orderCodec = createCodec(OrderPolicy, {
@@ -298,7 +298,7 @@ const baselines = new MemoryBaselineRing({ maxEntriesPerScope: 8 });
 export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
   const scope = computeScope(1, cmd, filters, authz, orderCodec.schemaHash);
   const parsed = sinceToken ? parseToken(sinceToken) : null;
-  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
+  const sameScope = parsed && (!parsed.scope || matchesDigestPrefix(scope, parsed.scope));
   const head = nativeDb.readSnapshot(scope); // { txRev, entities, upstreamTruncated }
   const currState = orderCodec.hashState(1, head.entities);
 
@@ -323,7 +323,7 @@ export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIden
 // 3. Mutation gate: self-contained scope, CAS, & ViewSig visibility check returning typed domain errors
 export function checkWritePrecondition(expectedScope: string, tokenStr: string, targetKey: string, requiredFields: string[]) {
   const tok = parseToken(tokenStr);
-  if (tok.scope && tok.scope !== expectedScope) throw new ViewSigError("SCOPE_MISMATCH");
+  if (tok.scope && !matchesDigestPrefix(expectedScope, tok.scope)) throw new ViewSigError("SCOPE_MISMATCH");
   if (String(nativeDb.currentTxRev(expectedScope)) !== tok.cas) throw new ViewSigError("CAS_CONFLICT"); // nativeDb.currentTxRev must be scoped strictly per expectedScope
   assertVisible(OrderPolicy, tok.viewSig, {
```


Found **5 more wiring gaps** plus 3 `biome.json` (`lineWidth: 140` / `organizeImports`) violations in my prior diff:

1. **`ScopeValidationInput` (`packages/viewsig/src/occ.ts`):** Missing `expectedAuthzIdentity` and `expectedSchemaHash` (prose mentioned it; diff omitted it).
2. **`IntentRecord` & `WalRunParams` (`packages/store/src/index.ts`, `packages/wal/src/index.ts`):** `expectedCas` was typed `string` instead of `string | null`, blocking unconditional `--op-id` mutations (`MutateRunParams.cas: string | null`). `WalRunParams`/`WalRunResult` also lacked `renderConflict` / divergence frame payload for `CAS_CONFLICT` replay.
3. **`CodecInstance.slice` (`packages/codec/src/frame/framer.ts`):** Missing pure slice reconstructor for `--have` verification over cached `BaselineEntry.entities`, forcing `@dyffr/sdk` to duplicate framer sorting/windowing/field-filtering.
4. **`McpClientProxyOptions.applyFrame` (`packages/mcp/src/client-proxy.ts`):** Without an `applyFrame` hook alongside `computeAttestation`, `client-proxy.ts` cannot parse compact wire deltas into local entities without duplicating `@dyffr/codec`'s parser.
5. **Line-length / import-sort fixes:** `decodeFieldsTag` (141 chars), `formatLogNotification` (141 chars), `sdk/src/index.ts` (`invoke` 145 chars, import ordering).

Complete, verified patch set:

```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -5,6 +5,9 @@
   "sideEffects": false,
   "dyffrScaffold": true,
   "files": ["dist"],
+  "dependencies": {
+    "@noble/hashes": "^1.7.1"
+  },
   "exports": {
     ".": {
       "bun": "./src/index.ts",
```

```diff
--- a/packages/codec/src/cache/ring.ts
+++ b/packages/codec/src/cache/ring.ts
@@ -2,7 +2,7 @@ import { UnimplementedError } from "../errors";
 import type { EntityRecord, ProtocolVersion } from "../schema/crypto";
 
 export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
-  get(ver: ProtocolVersion, scope: string, state: string): readonly TEntity[] | null;
+  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
   put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
 }
 
@@ -17,7 +17,7 @@ export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> imp
     this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
   }
 
-  public get(_ver: ProtocolVersion, _scope: string, _state: string): readonly TEntity[] | null {
+  public get(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): readonly TEntity[] | null {
     throw new UnimplementedError("MemoryBaselineRing.get");
   }
```

```diff
--- a/packages/codec/src/schema/policy.ts
+++ b/packages/codec/src/schema/policy.ts
@@ -7,6 +7,7 @@ export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord>
   readonly key: Extract<keyof TEntity, string> | string;
   readonly identity?: readonly string[] | undefined;
   readonly volatile?: readonly string[] | undefined;
+  readonly writableVolatile?: readonly string[] | undefined;
   readonly secret?: readonly string[] | undefined;
   readonly noise?: readonly string[] | undefined;
   readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
@@ -18,22 +19,35 @@ export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecor
   readonly config: EntityPolicyConfig<TEntity>;
   readonly knownPaths: readonly string[];
   readonly fieldClasses: Readonly<Record<string, FieldClass>>;
+  readonly writableVolatile: readonly string[];
   readonly keyedMaps: Readonly<Record<string, string>>;
   readonly isClosedSchema: boolean;
 }
 
+function assignFieldClass(target: Record<string, FieldClass>, paths: readonly string[] | undefined, fieldClass: FieldClass): void {
+  if (!paths) return;
+  for (const path of paths) target[path] = fieldClass;
+}
+
 export function bindEntityPolicy<TEntity extends EntityRecord>(
   name: string,
   config: EntityPolicyConfig<TEntity>,
   knownPaths?: readonly string[],
 ): CompiledEntityPolicy<TEntity> {
+  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
+  assignFieldClass(fieldClasses, config.identity, "identity");
+  assignFieldClass(fieldClasses, config.volatile, "volatile");
+  assignFieldClass(fieldClasses, config.writableVolatile, "volatile");
+  assignFieldClass(fieldClasses, config.secret, "secret");
+  assignFieldClass(fieldClasses, config.noise, "noise");
   return {
     name,
     keyField: config.key,
     config,
     knownPaths: knownPaths ?? [],
-    fieldClasses: { [config.key]: "key" },
+    fieldClasses,
+    writableVolatile: config.writableVolatile ?? [],
     keyedMaps: config.keyedMaps ?? {},
     isClosedSchema: knownPaths !== undefined,
   };
```

```diff
--- a/packages/codec/src/schema/standard.ts
+++ b/packages/codec/src/schema/standard.ts
@@ -17,6 +17,7 @@ export interface StandardSchemaLike<TOutput> {
     readonly vendor: string;
     readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
   };
+  readonly jsonSchema?: JsonSchemaObject | undefined;
 }
 
 export interface JsonSchemaProperty {
```

```diff
--- a/packages/codec/src/codec/hash.ts
+++ b/packages/codec/src/codec/hash.ts
@@ -2,6 +2,8 @@ import { UnimplementedError } from "../errors";
 import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
 
+export const WIRE_PREFIX_CHARS: number = 8;
+
 export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
   throw new UnimplementedError("defaultBlake3Hasher");
 }
@@ -14,6 +16,10 @@ export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string
   throw new UnimplementedError("toBase64UrlPrefix");
 }
 
+export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
+  throw new UnimplementedError("matchesDigestPrefix");
+}
+
 export function percentEncodeTokenPart(_value: string): string {
   throw new UnimplementedError("percentEncodeTokenPart");
 }
```

```diff
--- /dev/null
+++ b/packages/codec/src/frame/token.ts
@@ -0,0 +1,74 @@
+import { DyffrDomainError, UnimplementedError } from "../errors";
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
+export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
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
+    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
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
```

```diff
--- a/packages/codec/src/frame/framer.ts
+++ b/packages/codec/src/frame/framer.ts
@@ -1,20 +1,8 @@
 import { UnimplementedError } from "../errors";
 import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
-import type { FrameJsonEnvelope, FrameKind } from "./json";
-
-export interface ViewSigData {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface TokenData {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSigData | null;
-}
+import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json";
+import type { FieldsRegistry, ParsedToken, ViewSig } from "./token";
 
 export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly fields?: readonly string[] | undefined;
@@ -23,13 +11,15 @@ export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly format?: "compact" | "json" | "human" | undefined;
   readonly repairPrefix?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FramePrevInput {
   readonly state: string;
   readonly cas: string;
   readonly entities: readonly EntityRecord[];
-  readonly viewSig: ViewSigData | null;
+  readonly viewSig: ViewSig | null;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
@@ -41,7 +31,7 @@ export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
 
 export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
   readonly scope: string;
-  readonly since: TokenData;
+  readonly since: ParsedToken;
   readonly currState: string;
   readonly currCas: string;
   readonly view: ViewOptions<TEntity>;
@@ -52,6 +42,22 @@ export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
   readonly prev: FramePrevInput | null;
   readonly curr: FrameCurrInput<TEntity>;
   readonly view: ViewOptions<TEntity>;
+  readonly forceSnapshot?: boolean | undefined;
+}
+
+export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly precond: PrecondStatus;
+  readonly cas: string | null;
+  readonly curr: readonly TEntity[];
+  readonly next: readonly TEntity[];
+  readonly view?: ViewOptions<TEntity> | undefined;
+}
+
+export interface SliceInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly EntityRecord[];
+  readonly viewSig: ViewSig | null;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface FrameResult {
@@ -60,13 +66,24 @@ export interface FrameResult {
   readonly text: string;
   readonly json: string;
   readonly envelope: FrameJsonEnvelope;
+  readonly sliceEntities: readonly JsonObject[];
   readonly renderEntities: readonly JsonObject[];
 }
 
+export interface AmbiguousFrameResult {
+  readonly kind: "ambiguous";
+  readonly token: null;
+  readonly text: string;
+  readonly json: string;
+}
+
 export interface CodecOptions {
   readonly crypto: CryptoProvider;
   readonly hasher?: Blake3Hasher | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly maxHop?: number | undefined;
+  readonly maxDeltaFraction?: number | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
@@ -75,6 +92,8 @@ export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
   readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
   readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
   readonly frame: (input: FrameInput<TEntity>) => FrameResult;
+  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
+  readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
 }
 
 export function createCodec<TEntity extends EntityRecord>(
@@ -93,5 +112,15 @@ export function createCodec<TEntity extends EntityRecord>(
     frame: (_input: FrameInput<TEntity>): FrameResult => {
       throw new UnimplementedError("CodecInstance.frame");
     },
+    framePlan: (_input: FramePlanInput<TEntity>): FrameResult => {
+      throw new UnimplementedError("CodecInstance.framePlan");
+    },
+    slice: (_input: SliceInput<TEntity>): readonly JsonObject[] => {
+      throw new UnimplementedError("CodecInstance.slice");
+    },
   };
 }
+
+export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
+  throw new UnimplementedError("formatAmbiguousFrame");
+}
```

```diff
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -8,23 +8,41 @@ export {
   computeScope,
   computeStateDigest,
   defaultBlake3Hasher,
+  matchesDigestPrefix,
   percentDecodeTokenPart,
   percentEncodeTokenPart,
   toBase64UrlPrefix,
+  WIRE_PREFIX_CHARS,
 } from "./codec/hash";
 export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors";
 export {
+  type AmbiguousFrameResult,
   type CodecInstance,
   type CodecOptions,
   createCodec,
   type FrameCurrInput,
   type FrameInput,
+  type FramePlanInput,
   type FramePrevInput,
   type FrameResult,
-  type TokenData,
+  formatAmbiguousFrame,
+  type SliceInput,
   type TryUnchangedInput,
   type ViewOptions,
-  type ViewSigData,
 } from "./frame/framer";
 export { buildFrameJson, type FrameBoundary, type FrameJsonEnvelope, type FrameKind, type PrecondStatus } from "./frame/json";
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
+} from "./frame/token";
 export type {
```

```diff
--- a/packages/viewsig/src/token.ts
+++ b/packages/viewsig/src/token.ts
@@ -1,75 +1,13 @@
-import { DyffrDomainError, UnimplementedError } from "@dyffr/codec";
-
-export type ViewSigErrorCode =
-  | "INVALID_TOKEN"
-  | "INVALID_VIEWSIG"
-  | "SCOPE_MISMATCH"
-  | "CAS_CONFLICT"
-  | "HIDDEN_TARGET"
-  | "FIELD_MASKED"
-  | "UNKNOWN_FIELDS_DIGEST";
-
-export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
-  public readonly hint?: string | undefined;
-  public readonly expected?: string | undefined;
-  public readonly actual?: string | undefined;
-
-  public constructor(
-    code: ViewSigErrorCode,
-    options?: {
-      readonly message?: string | undefined;
-      readonly retryable?: boolean | undefined;
-      readonly hint?: string | undefined;
-      readonly expected?: string | undefined;
-      readonly actual?: string | undefined;
-    },
-  ) {
-    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
-    this.hint = options?.hint;
-    this.expected = options?.expected;
-    this.actual = options?.actual;
-  }
-}
-
-export interface ViewSig {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface ParsedToken {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSig | null;
-}
-
-export interface FieldsRegistry {
-  resolve(fieldsDigest4: string): readonly string[] | null;
-  register(fields: readonly string[]): string;
-}
-
-export function parseToken(_tokenStr: string): ParsedToken {
-  throw new UnimplementedError("parseToken");
-}
-
-export function formatToken(_token: ParsedToken): string {
-  throw new UnimplementedError("formatToken");
-}
-
-export function parseViewSig(_raw: string): ViewSig {
-  throw new UnimplementedError("parseViewSig");
-}
-
-export function formatViewSig(_viewSig: ViewSig): string {
-  throw new UnimplementedError("formatViewSig");
-}
-
-export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
-  throw new UnimplementedError("encodeFieldsTag");
-}
-
-export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
-  throw new UnimplementedError("decodeFieldsTag");
-}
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
+} from "@dyffr/codec";
```

```diff
--- a/packages/viewsig/src/occ.ts
+++ b/packages/viewsig/src/occ.ts
@@ -2,8 +2,10 @@ import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, Unimplement
 import type { FieldsRegistry, ViewSig } from "./token";
 
 export interface ScopeMetadata {
+  readonly scope: string;
   readonly command: string;
   readonly canonical_filters: JsonValue;
   readonly authz_identity: string;
+  readonly schema_hash: string;
   readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
@@ -18,6 +20,8 @@ export interface ScopeValidationInput {
   readonly tokenScope: string | null;
   readonly defaultReadScope: string;
   readonly expectedWriteScopeFilters: JsonValue;
+  readonly expectedAuthzIdentity?: string | undefined;
+  readonly expectedSchemaHash?: string | undefined;
   readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
 }
```

```diff
--- a/packages/viewsig/src/transport.ts
+++ b/packages/viewsig/src/transport.ts
@@ -74,6 +74,7 @@ export interface TransportInvocationInput {
   readonly sync: AxisFlags;
   readonly traceId: string;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
```

```diff
--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,4 +1,11 @@
-export { type JsonObject, type JsonSchemaObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+export {
+  type JsonObject,
+  type JsonSchemaObject,
+  matchesDigestPrefix,
+  type ProtocolVersion,
+  UnimplementedError,
+  WIRE_PREFIX_CHARS,
+} from "@dyffr/codec";
 export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
 export {
   decodeFieldsTag,
```

```diff
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -28,23 +28,25 @@ export interface IntentRecord {
   readonly scope: string;
   readonly opId: string;
   readonly status: IntentStatus;
-  readonly expectedCas: string;
+  readonly expectedCas: string | null;
   readonly leaseExpiresAtMs: number;
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
 }
 
 export interface IntentFinalizeUpdate {
-  readonly status: "COMMITTED" | "ABORTED";
+  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
 }
 
 export interface BaselineStore {
-  getBaseline(ver: ProtocolVersion, scope: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
+  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
   putBaseline(entry: BaselineEntry): Promise<void>;
   getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
   putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
@@ -67,7 +69,7 @@ export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
   throw new UnimplementedError("encodeBinRecord");
 }
 
-export function decodeBinRecord(_bytes: Uint8Array, _expectedStateOrPrefix?: string): BaselineEntry {
+export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
   throw new UnimplementedError("decodeBinRecord");
 }
```

```diff
--- a/packages/store/src/memory.ts
+++ b/packages/store/src/memory.ts
@@ -15,7 +15,7 @@ export class MemoryBaselineStore implements BaselineStore {
     this.maxEntriesPerScope = maxEntriesPerScope;
   }
 
-  public getBaseline(_ver: ProtocolVersion, _scope: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
+  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
     throw new UnimplementedError("MemoryBaselineStore.getBaseline");
   }
```

```diff
--- a/packages/store-redis/src/index.ts
+++ b/packages/store-redis/src/index.ts
@@ -1,13 +1,11 @@
 import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { StoreBundle } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
 
 export interface RedisStoreOptions {
   readonly url?: string | undefined;
   readonly keyPrefix?: string | undefined;
   readonly ttlSeconds?: number | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
   readonly crypto?: CryptoProvider | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
 }
 
 export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
```

```diff
--- a/packages/store-s3/src/index.ts
+++ b/packages/store-s3/src/index.ts
@@ -1,14 +1,11 @@
 import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { BaselineEntry, BaselineStore } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
+import type { BaselineStore } from "@dyffr/store";
 
 export interface S3StoreOptions {
   readonly bucket: string;
   readonly prefix?: string | undefined;
   readonly endpoint?: string | undefined;
   readonly region?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
-  readonly seedEntry?: BaselineEntry | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
 }
 
 export function createS3Store(_options: S3StoreOptions): BaselineStore {
```

```diff
--- a/packages/wal/src/index.ts
+++ b/packages/wal/src/index.ts
@@ -33,10 +33,11 @@ export interface WalRunParams {
   readonly store: IntentStore;
   readonly scope: string;
   readonly opId: string;
-  readonly expectedCas: string;
+  readonly expectedCas: string | null;
   readonly execute: () => Promise<MutateOutcome>;
   readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
   readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<WalRenderResult>;
+  readonly renderConflict?: ((outcome: Extract<MutateOutcome, { readonly kind: "cas_conflict" }>) => Promise<WalRenderResult>) | undefined;
 }
 
 export type WalRunResult =
@@ -47,7 +48,14 @@ export type WalRunResult =
       readonly token: string | null;
       readonly replayed: boolean;
     }
-  | { readonly status: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
+  | {
+      readonly status: "cas_conflict";
+      readonly actualCas?: string | undefined;
+      readonly entities?: readonly EntityRecord[] | undefined;
+      readonly text?: string | undefined;
+      readonly json?: string | undefined;
+      readonly token?: string | null | undefined;
+    }
   | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
   | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };
```

```diff
--- a/packages/gate/src/index.ts
+++ b/packages/gate/src/index.ts
@@ -42,7 +42,14 @@ export type CelAstNode =
       readonly left: CelAstNode;
       readonly right: CelAstNode;
     }
-  | { readonly kind: "call"; readonly fn: "size" | "has" | "exists" | "all"; readonly args: readonly CelAstNode[] };
+  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
+  | {
+      readonly kind: "comprehension";
+      readonly op: "exists" | "all";
+      readonly target: CelAstNode;
+      readonly iterVar: string;
+      readonly predicate: CelAstNode;
+    };
 
 export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
   readonly entities: readonly TEntity[];
```

```diff
--- a/packages/sdk/src/driver.ts
+++ b/packages/sdk/src/driver.ts
@@ -26,16 +26,19 @@ export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
   readonly expectedCas: string | null;
 }
 
+export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
+  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+}
+
 export interface DyffrDriver<
   TEntity extends EntityRecord = EntityRecord,
   TFilters extends EntityRecord = EntityRecord,
   TArgs extends EntityRecord = EntityRecord,
-> {
+> extends DriverReadHooks<TEntity> {
   readonly resolveAuthz: () => Promise<AuthzIdentity>;
   readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
-  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
-  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
   readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
   readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
 }
```

```diff
--- a/packages/sdk/src/pipeline.ts
+++ b/packages/sdk/src/pipeline.ts
@@ -2,6 +2,7 @@ import {
   type AuthzIdentity,
   type CompiledEntityPolicy,
   type EntityRecord,
+  type JsonObject,
   type ProtocolVersion,
   type StandardSchemaLike,
   UnimplementedError,
@@ -10,7 +11,7 @@ import type { GateConfig, GatePollResult } from "@dyffr/gate";
 import type { MerkleAttestation } from "@dyffr/merkle";
 import type { StoreBundle } from "@dyffr/store";
 import type { TransportCapabilities, TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
 import type { MutateOutcome, WalConfig } from "@dyffr/wal";
-import type { DriverFetchParams, DriverFetchResult, DriverSnapshot } from "./driver";
+import type { DriverFetchParams, DriverFetchResult, DriverReadHooks, DriverSnapshot } from "./driver";
 
 export interface RequestAuthContext {
   readonly headers: Readonly<Record<string, string>>;
@@ -21,13 +22,14 @@ export interface RequestAuthContext {
 export interface AppBuilderConfig {
   readonly name: string;
   readonly version: ProtocolVersion;
-  readonly store: StoreBundle;
+  readonly store?: StoreBundle | undefined;
+  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
   readonly capabilities?: Partial<TransportCapabilities> | undefined;
   readonly wal?: WalConfig | undefined;
   readonly gate?: GateConfig | undefined;
 }
 
-export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> {
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
   readonly filters: StandardSchemaLike<TFilters>;
   readonly description?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
@@ -45,6 +47,7 @@ export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends Enti
   readonly readScope: string;
   readonly writeScope: (args: TArgs) => EntityRecord;
   readonly targetKey: (args: TArgs) => string;
+  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
   readonly requireOpId?: boolean | undefined;
   readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
   readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
@@ -58,6 +61,17 @@ export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
   readonly lastGateResult?: GatePollResult<TEntity> | undefined;
 }
 
+export interface RegisteredQueryAccessor {
+  readonly policy: CompiledEntityPolicy<EntityRecord>;
+  readonly priority?: ((entity: EntityRecord) => number) | undefined;
+  readonly fetch: (
+    filters: JsonObject,
+    keys?: readonly string[],
+    ifNoneMatchCas?: string,
+  ) => Promise<DriverFetchResult<EntityRecord>>;
+  readonly hooks: DriverReadHooks<EntityRecord>;
+}
+
 export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: QueryHandlerDef<TEntity, TFilters>,
@@ -67,7 +81,7 @@ export function executeQueryPipeline<TEntity extends EntityRecord, TFilters exte
 export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: MutateHandlerDef<TEntity, TArgs>,
-  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<TEntity>>>,
+  _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
   _input: TransportInvocationInput,
   _onProgress?: (event: TransportProgressEvent) => void,
 ): Promise<TransportInvocationResult> {
```

```diff
--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,11 +1,15 @@
 import {
   type AuthzIdentity,
+  CodecError,
   type CompiledEntityPolicy,
   type EntityPolicyConfig,
   type EntityRecord,
   UnimplementedError,
   bindEntityPolicy,
+  extractJsonSchema,
+  validateWithSchema,
 } from "@dyffr/codec";
-import { type FsStoreOptions, type MemoryStoreOptions, type StoreBundle, createFsStore, createMemoryStore } from "@dyffr/store";
+import {
+  type FsStoreOptions,
+  type IntentStore,
+  type MemoryStoreOptions,
+  type StoreBundle,
+  createFsStore,
+  createMemoryStore,
+} from "@dyffr/store";
 import type {
   TransportApp,
   TransportCapabilities,
@@ -14,7 +18,15 @@ import type {
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/viewsig";
-import type { AppBuilderConfig, MutateHandlerDef, QueryHandlerDef, RequestAuthContext } from "./pipeline";
+import {
+  type AppBuilderConfig,
+  type MutateHandlerDef,
+  type QueryHandlerDef,
+  type RegisteredQueryAccessor,
+  type RequestAuthContext,
+  executeMutatePipeline,
+  executeQueryPipeline,
+} from "./pipeline";
 
 export interface StoreAutoOptions {
   readonly cacheDir?: string | undefined;
@@ -30,27 +42,39 @@ export interface StoreFactory {
 }
 
 export const Store: StoreFactory = {
-  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
-    baselines: {
-      getBaseline: (_ver, _scope, _stateOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
+    let cached: StoreBundle | null = null;
+    const getStore = (): StoreBundle => {
+      if (!cached) {
+        cached = createFsStore({
+          binName,
+          cacheDir: options?.cacheDir,
+          stateDir: options?.stateDir,
+          maxBytes: options?.maxBytes,
+          ttlMs: options?.ttlMs,
+        });
+      }
+      return cached;
+    };
+    const getIntents = (): IntentStore => {
+      const intents = getStore().intents;
+      if (!intents) throw new UnimplementedError(`Store.auto(${binName}).intents`);
+      return intents;
+    };
+    return {
+      baselines: {
+        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
+        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
+        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
+        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
+        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
       },
-      putBaseline: (_entry) => {
-        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
+      intents: {
+        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
+        putIntentPending: (record) => getIntents().putIntentPending(record),
+        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
       },
-      getScopeMeta: (_ver, _scopeOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
+      crypto: {
+        hmac: (value: string): string => getStore().crypto.hmac(value),
+        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
       },
-    },
-    intents: null,
-    crypto: {
-      hmac: (_value: string): string => {
-        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
-      },
-    },
-  }),
+    };
+  },
   fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
   memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
 };
@@ -64,51 +88,116 @@ export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> ex
   mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
 }
 
+interface QueryRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly accessor: RegisteredQueryAccessor;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
+interface MutateRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    queries: ReadonlyMap<string, QueryRunner>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
 interface BuilderState<TEntity extends EntityRecord> {
   readonly config: AppBuilderConfig;
   readonly capabilities: TransportCapabilities;
   readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
   readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
-  readonly commands: readonly TransportCommandSpec[];
+  readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly mutates: ReadonlyMap<string, MutateRunner>;
 }
 
 function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
   return {
     name: state.config.name,
     version: state.config.version,
     capabilities: state.capabilities,
-    commands: state.commands,
+    get commands(): readonly TransportCommandSpec[] {
+      const specs: TransportCommandSpec[] = [];
+      for (const query of state.queries.values()) specs.push(query.spec());
+      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
+      return specs;
+    },
     authz: (fn) => createBuilder({ ...state, authzFn: fn }),
     entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
       createBuilder<TNextEntity>({ ...state, policy }),
     query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "query",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
+      const priorityFn = def.priority;
+      const nextQueries = new Map(state.queries);
+      nextQueries.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.filters);
+          return {
+            name,
+            kind: "query",
+            description: def.description,
+            inputSchema,
+            requireOpId: false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        accessor: {
+          policy,
+          priority: priorityFn ? (entity: EntityRecord): number => priorityFn(entity as TEntity) : undefined,
+          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
+            const parsed = await validateWithSchema(def.filters, rawFilters);
+            if (parsed.issues) {
+              throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
+            }
+            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
+          },
+          hooks: {
+            fetchBaseline: def.fetchBaseline,
+            assertVisibility: def.assertVisibility,
+            resolveScopeMeta: def.resolveScopeMeta,
+          },
+        },
+        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
+      });
+      return createBuilder({ ...state, queries: nextQueries });
     },
     mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "mutate",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: def.requireOpId ?? false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
+      const nextMutates = new Map(state.mutates);
+      nextMutates.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.args);
+          return {
+            name,
+            kind: "mutate",
+            description: def.description,
+            inputSchema,
+            requireOpId: def.requireOpId ?? false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        invoke: (config, authz, queries, input, onProgress) => {
+          const readRegistry = new Map<string, RegisteredQueryAccessor>();
+          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
+          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
+        },
+      });
+      return createBuilder({ ...state, mutates: nextMutates });
     },
     invoke: (
-      _input: TransportInvocationInput,
-      _onProgress?: (event: TransportProgressEvent) => void,
+      input: TransportInvocationInput,
+      onProgress?: (event: TransportProgressEvent) => void,
     ): Promise<TransportInvocationResult> => {
-      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
+      const query = state.queries.get(input.command);
+      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
+      const mutate = state.mutates.get(input.command);
+      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
+      return Promise.resolve({
+        outcome: "ERROR",
+        exitCode: 1,
+        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
+      });
     },
   };
 }
@@ -134,12 +222,14 @@ export const dyffr: DyffrNamespace = {
       authzFn: () => {
         throw new UnimplementedError("SdkApp.authz");
       },
-      commands: [],
+      queries: new Map(),
+      mutates: new Map(),
     }),
 };
 
 export { UnimplementedError } from "@dyffr/codec";
 export type {
   DriverFetchParams,
   DriverFetchResult,
   DriverMutateParams,
   DriverNotModified,
+  DriverReadHooks,
   DriverSnapshot,
   DyffrDriver,
 } from "./driver";
@@ -150,5 +240,6 @@ export {
   type MutateHandlerDef,
   type MutateRunParams,
   type PipelineContext,
   type QueryHandlerDef,
+  type RegisteredQueryAccessor,
   type RequestAuthContext,
 } from "./pipeline";
```

```diff
--- a/packages/cli/src/index.ts
+++ b/packages/cli/src/index.ts
@@ -4,6 +4,7 @@ export interface ServeCliOptions {
   readonly argv?: readonly string[] | undefined;
   readonly isTty?: boolean | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
   readonly traceParent?: string | undefined;
 }
```

```diff
--- a/packages/mcp/src/stdio.ts
+++ b/packages/mcp/src/stdio.ts
@@ -3,6 +3,7 @@ import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
 export interface McpStdioOptions {
   readonly protocolVersion?: string | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
```

```diff
--- a/packages/mcp/src/schema.ts
+++ b/packages/mcp/src/schema.ts
@@ -26,7 +26,7 @@ export interface ExtractedMcpArgs {
   readonly sync: AxisFlags;
 }
 
-export function buildMcpTools(_app: TransportApp, _capabilities: TransportCapabilities): readonly McpToolDefinition[] {
+export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
   throw new UnimplementedError("buildMcpTools");
 }
```

```diff
--- a/packages/mcp/src/mapper.ts
+++ b/packages/mcp/src/mapper.ts
@@ -27,10 +27,36 @@ export interface McpProgressNotification {
   };
 }
 
+export interface McpLogNotification {
+  readonly method: "notifications/message";
+  readonly params: {
+    readonly level: "debug" | "info" | "warning" | "error";
+    readonly logger?: string | undefined;
+    readonly data: string;
+  };
+}
+
+export interface McpResourceUpdatedNotification {
+  readonly method: "notifications/resources/updated";
+  readonly params: {
+    readonly uri: string;
+  };
+}
+
 export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
   throw new UnimplementedError("mapOutcomeToMcp");
 }
 
 export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
   throw new UnimplementedError("formatProgressNotification");
 }
+
+export function formatLogNotification(
+  _level: "debug" | "info" | "warning" | "error",
+  _data: string,
+  _logger?: string,
+): McpLogNotification {
+  throw new UnimplementedError("formatLogNotification");
+}
+
+export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
+  throw new UnimplementedError("formatResourceUpdatedNotification");
+}
```

```diff
--- a/packages/mcp/src/client-proxy.ts
+++ b/packages/mcp/src/client-proxy.ts
@@ -1,9 +1,11 @@
-import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/viewsig";
+import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/viewsig";
 import type { McpToolCallResult } from "./mapper";
 
 export interface McpClientProxyOptions {
   readonly keyField?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly applyFrame?: ((prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>) | undefined;
+  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
   readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
 }
```

```diff
--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -6,6 +6,7 @@ export interface ServeMcpOptions {
   readonly hostname?: string | undefined;
   readonly path?: string | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
 
 export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
@@ -16,7 +17,11 @@ export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promis
 export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
 export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
 export {
+  formatLogNotification,
   formatProgressNotification,
+  formatResourceUpdatedNotification,
   mapOutcomeToMcp,
+  type McpLogNotification,
   type McpProgressNotification,
+  type McpResourceUpdatedNotification,
   type McpTextContent,
```

```diff
--- a/examples/shop/src/index.ts
+++ b/examples/shop/src/index.ts
@@ -47,6 +47,11 @@ export const shopApp: SdkApp = dyffr
     readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
+    requiredFields: (a) => [
+      ...(a.status !== undefined ? ["status"] : []),
+      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
+      ...(a.city !== undefined ? ["ship"] : []),
+    ],
     requireOpId: true,
     run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
     reconcile: async ({ opId }) => {
```

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -286,7 +286,7 @@ stateful ACID engines (SQLite/KV/event stores, Surface read adapters) already ow
 ```ts
 import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec";
-import { parseToken, assertVisible, ViewSigError } from "@dyffr/viewsig";
+import { parseToken, assertVisible, matchesDigestPrefix, ViewSigError } from "@dyffr/viewsig";
 
 // 1. Pure zero-I/O codec with injected host secret HMAC and bounded in-memory baseline ring
 const orderCodec = createCodec(OrderPolicy, {
@@ -298,7 +298,7 @@ const baselines = new MemoryBaselineRing({ maxEntriesPerScope: 8 });
 export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
   const scope = computeScope(1, cmd, filters, authz, orderCodec.schemaHash);
   const parsed = sinceToken ? parseToken(sinceToken) : null;
-  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
+  const sameScope = parsed && (!parsed.scope || matchesDigestPrefix(scope, parsed.scope));
   const head = nativeDb.readSnapshot(scope); // { txRev, entities, upstreamTruncated }
   const currState = orderCodec.hashState(1, head.entities);
 
@@ -323,7 +323,7 @@ export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIden
 // 3. Mutation gate: self-contained scope, CAS, & ViewSig visibility check returning typed domain errors
 export function checkWritePrecondition(expectedScope: string, tokenStr: string, targetKey: string, requiredFields: string[]) {
   const tok = parseToken(tokenStr);
-  if (tok.scope && tok.scope !== expectedScope) throw new ViewSigError("SCOPE_MISMATCH");
+  if (tok.scope && !matchesDigestPrefix(expectedScope, tok.scope)) throw new ViewSigError("SCOPE_MISMATCH");
   if (String(nativeDb.currentTxRev(expectedScope)) !== tok.cas) throw new ViewSigError("CAS_CONFLICT"); // nativeDb.currentTxRev must be scoped strictly per expectedScope
   assertVisible(OrderPolicy, tok.viewSig, {
```


Targeted diff patches for **Section 1 (`docs/`)** and **Section 2 (`packages/codec/` & `packages/viewsig/`)** — day-1 wording, cross-language byte contracts pinned, pure data kernel boundary, zero duplicate DTOs, strict `isolatedDeclarations` + `biome` compliance.

---

### Section 1: Protocol & Architecture Specs (`docs/`)

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -47,17 +47,20 @@ Every collection declares a deterministic primary key $K$ (array indices such as
 * **Derived Pipelines:**
   * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing. `volatile` fields appear in `compact` output only when explicitly named in `--fields` (never hashed into `State`, and when requested, require loaded-baseline view-slice equality rather than the O(1) `tryFrameUnchanged` shortcut).
   * $\pi_{\text{pred}}$: Evaluates `--until` predicates (retains `volatile` runtime state).
-  * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning.
+  * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning; includes `volatile` only when listed in `writableVolatile`.
   * $\pi_{\text{render}}$: Feeds human/JSON output so operators retain `volatile` and `noise` debugging fields.
-* **Secret Handling (`CryptoProvider`):** `secret` fields are never written in plaintext to disk or `stdout`. `dyffr-codec` accepts an injected `CryptoProvider` (`{ hmac(value): string }` or `{ versionId(value): string }`) via `createCodec(policy, { crypto })`; `dyffr-sdk` / `dyffr-store` defaults to a persistent 256-bit local key (`$XDG_STATE_HOME/<bin>/secret.key`, `0600`) or KMS-derived key.
+* **Secret Handling (`CryptoProvider`):** `secret` fields are never written in plaintext to disk or `stdout`. `dyffr-codec` accepts an injected `CryptoProvider` (`{ hmac(value, fieldPath?): string }` or `{ versionId(value): string }`) via `createCodec(policy, { crypto })`; the standard format is `"hmac:" + Base64url_16(HMAC-SHA256(key256, "dyffr:v1:" || (fieldPath ?? "") || "\0" || value_utf8)[0..16])`, backed by a persistent 256-bit local key (`$XDG_STATE_HOME/<bin>/secret.key`, `0600`) or KMS-derived key.
 * **Command R/W-Sets:** Every command statically binds `ReadScope`, `WriteScope`, target key selector, and `require_op_id: bool`.
-* **Sparse Policy Overlay (Existing Schemas):** Every attribute on an existing domain type, ORM model, or validation schema (TypeScript, Zod, `@standard-schema/spec`, OpenAPI) defaults to `semantic`. Consumers declare only sparse exceptions (`key`, `identity`, `volatile`, `secret`, `noise`, `keyedMaps`, and nested path wildcards like `items.*.reservedAt`). Existing schemas are reused directly for CLI arg parsing and MCP `inputSchema` generation.
+* **Universal Schema & Policy IR:** Every attribute on a domain schema defaults to `semantic`; policies serialize as a language-neutral `EntityPolicyIr` JSON document (`key`, `identity`, `volatile`, `writableVolatile`, `secret`, `noise`, `keyedMaps`, `knownPaths`, `priorityRanks`, plus wildcards like `items.*.reservedAt`). Command inputs normalize to **JSON Schema Draft 2020-12** (compiled from Zod/`@standard-schema/spec` in TS, Pydantic in Python, `schemars` in Rust) for cross-SDK CLI flag parsing and MCP `inputSchema` generation.
 * **Zero Heuristic Stripping:** Never auto-classify `volatile` fields by name patterns (e.g., `*At`, `*Time`); time-bearing attributes remain `semantic` unless explicitly overridden.
 
 ---
 
 ### P2. Pure Codec, ViewSig, Diff & Optional Merkle Trie (`dyffr-codec`, `dyffr-viewsig`, `dyffr-merkle`)
 
 #### Canonical Encoding
-* **Serialization:** **Deterministic CBOR (RFC 8949 §4.2)**. Maps sorted lexicographically by byte-encoded UTF-8 NFC keys; `-0.0` normalized to `0`; `NaN`/`Inf` rejected; strict distinction between signed/unsigned integers and IEEE-754 floats.
-* **Hash Function:** **BLAKE3-128** (128-bit / 16 bytes stored on disk). On the wire, `Scope` and `State` render as **8-char URL-safe Base64url prefixes** (48-bit per-scope identity, ~7 BPE tokens per full header).
+* **Serialization:** **Deterministic CBOR (RFC 8949 §4.2)**. Maps and entity keys sorted strictly by **UTF-8 NFC byte order** (never UTF-16 code units or locale collation); `-0.0` normalized to `0`; `NaN`/`Inf` rejected; strict distinction between signed/unsigned integers and IEEE-754 floats.
+* **Hash Function:** **BLAKE3-128** (128-bit / 16 bytes, returned in-memory as **22-char unpadded Base64url**). On the wire, `Scope` and `State` render as **8-char URL-safe Base64url prefixes** (48-bit per-scope identity, ~7 BPE tokens per full header); `matchesDigestPrefix` accepts either full 22-char or 8-char prefix strings.
 
 #### Pure Frame API, Topology & Wire Token
-Pure framing executes synchronously with zero I/O via `computeScope(protocolVer, cmd, filters, authz, schemaHash) -> Scope` and `createCodec(policy, { crypto })` returning `{ schemaHash, hashState(protocolVer, entities) -> StateDigest, tryFrameUnchanged({ scope, since, currState, currCas, view }) -> FrameResult | null, frame({ scope, prev, curr, view }) -> FrameResult { kind, token, text, json } }` (`tryFrameUnchanged` is the O(1) fast path emitting `=` or `=:<NewCAS>` without loading baseline entities, returning `null` whenever `view.fields` includes any `volatile` attribute, `fields`/`after` differ from `since.viewSig`, or `since.viewSig?.cutKey != null || view.budget != null`; `frame` accepts structural `ViewSigData`/`TokenData` DTOs with zero `dyffr-viewsig` import), paired with `BaselineCache { get(ver, scope, state) -> Entities | null; put(ver, scope, state, entities) }` (`MemoryBaselineRing` built in). Pure core emits typed outcome errors (`HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `CAS_CONFLICT`, `STALE_BASELINE`) independent of transport exit codes. When `dyffr-merkle` is attached, rendered $\pi_{\text{sync}}$ slices (and full entity sets for `--repair <prefix>`) are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines may omit `dyffr-merkle`.
+Pure framing executes synchronously with zero I/O or host re-entry callbacks via `computeScope(protocolVer, cmd, filters, authz, schemaHash) -> Scope` and `createCodec(policy, { crypto })` returning `{ schemaHash, hashState(protocolVer, entities) -> StateDigest, tryFrameUnchanged({ scope, since, currState, currCas, view }) -> FrameResult | null, frame({ scope, prev, curr, view, forceSnapshot? }) -> FrameResult { kind, token, text, json, envelope, sliceEntities, renderEntities, fieldsEntry? }, framePlan(input) -> FrameResult, slice(input) -> JsonObject[] }` (`tryFrameUnchanged` is the O(1) fast path emitting `=` or `=:<NewCAS>` without loading baseline entities, returning `null` whenever `view.fields` includes any `volatile` attribute, `fields`/`after` differ from `since.viewSig`, or `since.viewSig?.cutKey != null || view.budget != null`; `ViewSig`/`ParsedToken` wire codecs and `FieldsRegistry` live inside `dyffr-codec` and are re-exported by `dyffr-viewsig`; rank/priority maps can be passed declaratively as `priorities` or `priorityRanks` for zero-callback C-ABI/WASM invocation), paired with `BaselineCache { get(ver, scopeOrPrefix, stateOrPrefix) -> Entities | null; put(ver, scope, state, entities) }` (`MemoryBaselineRing` built in). Pure core emits typed outcome errors (`HIDDEN_TARGET`, `FIELD_MASKED`, `SCOPE_MISMATCH`, `CAS_CONFLICT`, `STALE_BASELINE`) independent of transport exit codes. When `dyffr-merkle` is attached, rendered $\pi_{\text{sync}}$ slices (and full entity sets for `--repair <prefix>`) are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines may omit `dyffr-merkle`.
 
 ```text
 Snapshot Token:  <Scope>/<State>:<CAS>[~<ViewSig>]
 Delta Token:     <State>:<CAS>[~<ViewSig>]
 ```
 
-* **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity, SchemaHash)`. (`SchemaHash` folds canonical attribute paths and field classes so rolling schema changes degrade prior tokens cleanly to Snapshot/`SCOPE_MISMATCH` instead of shifting field-bitset ordinals.)
+* **`Scope`:** `BLAKE3-128(CanonicalCBOR([ProtocolVer, Command, CanonicalFilters, AuthzIdentity, SchemaHash]))`. (`SchemaHash = BLAKE3-128(CanonicalCBOR([ProtocolVer, keyField, sorted_utf8([[path, class], ...]), sorted_utf8([[mapPath, subKey], ...]), sorted_utf8(writableVolatile), isClosedSchema]))` so rolling schema changes degrade prior tokens cleanly to Snapshot/`SCOPE_MISMATCH` instead of shifting field-bitset ordinals.)
   * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
-* **`State`:** `BLAKE3(ProtocolVer, CanonicalCBOR(sorted_pi_sync_entities))` (computed directly in `dyffr-codec` with zero dependency on `dyffr-merkle`).
-* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or compact `BLAKE3-64` Base64url digest folded over sorted `(k, cas)` pairs for multi-entity collections). Literal `%`, `:`, `/`, `~`, and `,` in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded (`%25` first) so header splitting and POSIX shells remain unambiguous and invertible.
-* **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields>|d<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `f<Fields>` is a deterministic Base64url attribute-index bitset over the sorted canonical attribute paths of closed `≤ 64`-attribute schemas (statelessly invertible in `dyffr-codec`/`dyffr-viewsig` without `scope.json`); `d<Fields4>` is a distinct-prefix 4-char digest + `FieldsRegistry` fallback for open schemas or `> 64` attributes so `parseToken()` distinguishes both modes statelessly without a schema argument. `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **`State`:** `BLAKE3-128(CanonicalCBOR([ProtocolVer, sorted_pi_sync_entities]))` (computed directly in `dyffr-codec` with zero dependency on `dyffr-merkle`).
+* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or compact `BLAKE3-64` Base64url digest folded over sorted `(k, cas)` pairs for multi-entity collections). Literal `%`, `:`, `/`, `~`, `,`, and ASCII whitespace/control bytes in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded (`%25` first) so header splitting and POSIX shells remain unambiguous and invertible.
+* **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields>|d<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `f<Fields>` is an unpadded Base64url bitset of `ceil(N / 8)` bytes (`byte[i >> 3] |= 1 << (i & 7)`) over UTF-8-sorted `knownPaths` for closed `≤ 64`-attribute schemas; `d<Fields4>` is `d` + the first 4 unpadded Base64url chars of `BLAKE3-128(CanonicalCBOR(sorted_utf8_unique(fields)))` + `FieldsRegistry` fallback for open schemas or `> 64` attributes so `parseToken()` distinguishes both modes statelessly without a schema argument. `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
 * **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
 
@@ -85,10 +88,12 @@ dyffr/
   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
 ```
 
-* **`scope.json` (`ScopeMetadata`):** `{ command, canonical_filters, authz_identity, known_fields?: Record<string, string[]> }` per `<Scope>` so cross-command `--if-state` mutations verify filter containment and open/`> 64`-attribute schemas resolve masked `d<Fields4>` slices (`≤ 64`-attribute closed schemas invert `f<Fields>` statelessly via the canonical bitset).
+* **`scope.json` (`ScopeMetadata`):** `{ scope, command, canonical_filters, authz_identity, schema_hash, known_fields?: Record<string, string[]> }` per `<Scope>` so cross-command `--if-state` mutations resolve full 128-bit `<Scope>`, verify filter containment / authz / schema hash, and invert masked `d<Fields4>` slices (`≤ 64`-attribute closed schemas invert `f<Fields>` statelessly via the canonical bitset).
 * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
+* **`<OpID>.bin` Intent Header:** `[4B Magic "DYFI"][2B ProtocolVer (u16 BE = 1)][CanonicalCBOR(IntentRecord)]`
+* **Distributed Store Key Schemas (Cross-SDK Parity):** Redis stores `<prefix>:v<ver>:scope:<scope22>` (JSON `ScopeMetadata`), `<prefix>:v<ver>:state:<scope22>:<state22>` (raw `.bin` bytes, `EX ttlSeconds`), and `<prefix>:v<ver>:intent:<scope22>:<opId>` (raw `<OpID>.bin` bytes, `SET NX PX`). S3 stores `<prefix>/states/<ver>/<scope22>/scope.json` and `<prefix>/states/<ver>/<scope22>/<state22>.bin`.
 * **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
-* **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
+* **Verify-on-Read:** Recompute `BLAKE3-128` of `[ProtocolVer, entities]` against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
 * **Wire Prefix Resolution:** Reads resolve 8-char Base64url wire tokens to matching 128-bit `<Scope>` / `<State>` `.bin` entries; ambiguous prefix collisions degrade safely to Snapshot.
 * **Eviction:** Explicit `mtime` update on read paired with `flock` / open-before-unlink TTL and cap sweep (no reliance on `atime`).
 * **Intent Lease Expiry:** `PENDING` intent records expire after `LeaseTTL` (default `30s`) into `EXPIRED_AMBIGUOUS`, requiring explicit backend reconciliation (`reconcile(op_id)`) or cold read before reuse.
@@ -117,12 +122,12 @@ Adapters bind only the capabilities their backend requires:
   * Anchor heuristic exceeded for unattested callers: `hop >= MaxDepth` (default `5`) or cumulative touched-entity fraction `>= 0.30`.
   * Token threshold exceeded: `DeltaTokens >= 0.7 * SnapshotTokens` (estimated deterministically as `ceil(utf8_bytes / 4)`).
 * **Unchanged:** Only emitted if `State`, `CAS` (if unchanged), **and rendered View slice** (identical `--fields` and window cut) match; never increments `Hop`:
   * Identical `CAS` $\rightarrow$ `=`
   * Rotated `CAS` (backend bumped version in `volatile`/`noise` fields only) $\rightarrow$ `=:<NewCAS>`
 * **Field Widening & Subtree Repair:**
   * When `--fields` widens relative to prior `f<Fields>`, newly requested attributes on surviving entities emit as `~ <key> +/field <val>` (promoted to Snapshot if delta tokens $\ge 0.7 \times$ Snapshot). Narrowed fields are omitted without emitting `-`.
   * `--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header.
-* **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order (`priority(entity)` may read only `key | identity | semantic` attributes—never `volatile` or `noise`):
+* **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, utf8_bytes(key))` order (`priority` reads only `key | identity | semantic` attributes—never `volatile` or `noise`—and is passed via `priorityRanks` / `priorities` score maps so pure core execution requires no host callbacks). `--budget B` counts `ceil(utf8_bytes / 4)` across header + ops/entities + boundary line:
   * Entities newly entering the window render as `> <key> <attrs>` (never `~`).
   * Entities displaced out of the window render as `< <N>` (never `-`).
   * Off-window mutations (entities remaining strictly outside both previous and current `(AfterKey, CutKey]` windows—including deletions of entities never transmitted to the caller) are suppressed from delta ops; if `State` rotated with zero in-window transitions, emit a header-only delta (`@<NewState>:<NewCAS>[~<ViewSig>]` + boundary line if truncated).
@@ -174,6 +179,11 @@ Invocations compose up to four orthogonal parameter axes based on mounted module
 * **Entity & Boundary Lines:**
   * `+ <key> <canonical_attrs>`
   * `- <key>` | `- <prefix>* (<N>)`
   * `~ <key> /path/field: <old>→<new>` | `+/path <val>` | `-/path`
   * `> <key> <attrs>` | `< <N>` | `... <shown>/<total>[+] ><cut_key>` | `!big <key> <attrs>`
+* **Compact Value Encoding:**
+  * Strings serialize as RFC 8259 JSON-escaped `"..."`; integers omit `.0`; floats reject `NaN`/`Inf` and normalize `-0.0` to `0`; arrays serialize `[v1,v2,...]`; maps sort keys by UTF-8 byte order as `{k1=v1,k2=v2,...}` (unquoted key when matching `/^[A-Za-z_][A-Za-z0-9_-]*$/`, JSON-quoted otherwise).
+  * Top-level attributes render as `k=v` pairs separated by single ASCII spaces in UTF-8 sorted key order; transitions use `U+2192` (`→`) with zero spaces around `:`.
```

```diff
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -22,6 +22,12 @@ dyffr/
 ├── docs/
 │   ├── dyffr.architecture.md         # Canonical v1 protocol & kernel spec
 │   ├── dyffr.project-structure.md    # Monorepo layout & DAG spec
 │   └── dyffr.demo.md                 # E2E shop CLI + MCP reference walkthrough
+├── spec/                             # Language-neutral protocol IR & conformance suite (polyglot SDK contract)
+│   └── v1/
+│       ├── policy.schema.json        # EntityPolicyIr JSON Schema
+│       └── vectors/                  # Golden CBOR, .bin, ViewSig, Merkle, diff, CEL, Redis/S3 fixtures
+├── core/                             # Shared Rust pure-core workspace (dyffr-core + dyffr-ffi C-ABI/WASM for Python/Rust/Go)
 │
 ├── packages/
 │   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # createCodec() (hashState/tryFrameUnchanged/frame), computeScope(), BaselineCache, MemoryBaselineRing, TokenData/ViewSigData DTOs
+│   │   │   ├── index.ts              # createCodec() (hashState/tryFrameUnchanged/frame/framePlan/slice), computeScope(), BaselineCache, MemoryBaselineRing, ViewSig/ParsedToken
 │   │   │   ├── cache/
 │   │   │   │   └── ring.ts           # BaselineCache interface + MemoryBaselineRing
 │   │   │   ├── schema/
 │   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
-│   │   │   │   ├── standard.ts       # @standard-schema/spec & Zod adapter + JSON Schema gen
+│   │   │   │   ├── standard.ts       # JSON Schema Draft 2020-12 IR + @standard-schema/spec adapter
 │   │   │   │   ├── projections.ts    # π_sync, π_pred, π_cas, π_render extractors
 │   │   │   │   └── crypto.ts         # CryptoProvider interface (HMAC/versionId injection)
 │   │   │   ├── codec/
 │   │   │   │   ├── cbor.ts           # Deterministic CBOR (RFC 8949 §4.2)
 │   │   │   │   ├── hash.ts           # BLAKE3-128 + 8-char Base64url prefix + Scope/State (sorted CBOR) + % escape
 │   │   │   │   └── diff.ts           # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
 │   │   │   └── frame/
 │   │   │       ├── framer.ts         # View slicer (priority/key, --budget, sigils >,<,...,!big)
-│   │   │       └── json.ts           # Discriminated FrameResult.json envelope
+│   │   │       ├── json.ts           # Discriminated FrameResult.json envelope
+│   │   │       └── token.ts          # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
 │   │   └── tests/
 │   │       ├── codec.test.ts         # CBOR (-0.0, NaN, NFC), % escape, pure 0-I/O boundary check
 │   │       └── sync.test.ts          # Truncation reveal/hide, field widening, 0.7 cap, drift re-anchor
 │   │
 │   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O ViewSig & OCC visibility guard
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible(), ViewSigError, FieldsRegistry
-│   │   │   ├── token.ts              # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
+│   │   │   ├── token.ts              # Re-exports ViewSig & token codecs from @dyffr/codec
 │   │   │   ├── occ.ts                # ScopeMetadata check + (AfterKey, CutKey] window visibility
 │   │   │   └── transport.ts          # Pure TransportApp & TransportOutcome contracts + capability flags
```

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -286,7 +286,7 @@ stateful ACID engines (SQLite/KV/event stores, Surface read adapters) already ow
 ```ts
 import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec";
-import { parseToken, assertVisible, ViewSigError } from "@dyffr/viewsig";
+import { parseToken, assertVisible, matchesDigestPrefix, ViewSigError } from "@dyffr/viewsig";
 
 // 1. Pure zero-I/O codec with injected host secret HMAC and bounded in-memory baseline ring
 const orderCodec = createCodec(OrderPolicy, {
@@ -298,7 +298,7 @@ const baselines = new MemoryBaselineRing({ maxEntriesPerScope: 8 });
 export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
   const scope = computeScope(1, cmd, filters, authz, orderCodec.schemaHash);
   const parsed = sinceToken ? parseToken(sinceToken) : null;
-  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
+  const sameScope = parsed && (!parsed.scope || matchesDigestPrefix(scope, parsed.scope));
   const head = nativeDb.readSnapshot(scope); // { txRev, entities, upstreamTruncated }
   const currState = orderCodec.hashState(1, head.entities);
 
@@ -323,7 +323,7 @@ export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIden
 // 3. Mutation gate: self-contained scope, CAS, & ViewSig visibility check returning typed domain errors
 export function checkWritePrecondition(expectedScope: string, tokenStr: string, targetKey: string, requiredFields: string[]) {
   const tok = parseToken(tokenStr);
-  if (tok.scope && tok.scope !== expectedScope) throw new ViewSigError("SCOPE_MISMATCH");
+  if (tok.scope && !matchesDigestPrefix(expectedScope, tok.scope)) throw new ViewSigError("SCOPE_MISMATCH");
   if (String(nativeDb.currentTxRev(expectedScope)) !== tok.cas) throw new ViewSigError("CAS_CONFLICT"); // nativeDb.currentTxRev must be scoped strictly per expectedScope
   assertVisible(OrderPolicy, tok.viewSig, {
```

---

### Section 2: Pure Core (`packages/codec/` & `packages/viewsig/`)

```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -5,6 +5,9 @@
   "sideEffects": false,
   "dyffrScaffold": true,
   "files": ["dist"],
+  "dependencies": {
+    "@noble/hashes": "^1.7.1"
+  },
   "exports": {
     ".": {
       "bun": "./src/index.ts",
```

```diff
--- a/packages/codec/src/cache/ring.ts
+++ b/packages/codec/src/cache/ring.ts
@@ -2,7 +2,7 @@ import { UnimplementedError } from "../errors";
 import type { EntityRecord, ProtocolVersion } from "../schema/crypto";
 
 export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
-  get(ver: ProtocolVersion, scope: string, state: string): readonly TEntity[] | null;
+  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
   put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
 }
 
@@ -17,7 +17,7 @@ export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> imp
     this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
   }
 
-  public get(_ver: ProtocolVersion, _scope: string, _state: string): readonly TEntity[] | null {
+  public get(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): readonly TEntity[] | null {
     throw new UnimplementedError("MemoryBaselineRing.get");
   }
```

```diff
--- a/packages/codec/src/schema/crypto.ts
+++ b/packages/codec/src/schema/crypto.ts
@@ -16,8 +16,14 @@ export interface AuthzIdentity {
 }
 
 export interface CryptoProvider {
-  readonly hmac: (value: string) => string;
+  readonly hmac: (value: string, fieldPath?: string) => string;
   readonly versionId?: ((value: string) => string) | undefined;
 }
 
 export type Blake3Hasher = (data: Uint8Array) => Uint8Array;
+
+export interface PriorityRankRule {
+  readonly path: string;
+  readonly map: Readonly<Record<string, number>>;
+  readonly defaultRank?: number | undefined;
+}
```

```diff
--- a/packages/codec/src/schema/policy.ts
+++ b/packages/codec/src/schema/policy.ts
@@ -1,5 +1,5 @@
 import { UnimplementedError } from "../errors";
-import type { EntityRecord } from "./crypto";
+import type { EntityRecord, PriorityRankRule } from "./crypto";
 
 export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";
 
@@ -7,9 +7,11 @@ export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord>
   readonly key: Extract<keyof TEntity, string> | string;
   readonly identity?: readonly string[] | undefined;
   readonly volatile?: readonly string[] | undefined;
+  readonly writableVolatile?: readonly string[] | undefined;
   readonly secret?: readonly string[] | undefined;
   readonly noise?: readonly string[] | undefined;
   readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
+  readonly priorityRanks?: readonly PriorityRankRule[] | undefined;
 }
 
 export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
@@ -18,24 +20,83 @@ export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecor
   readonly config: EntityPolicyConfig<TEntity>;
   readonly knownPaths: readonly string[];
   readonly fieldClasses: Readonly<Record<string, FieldClass>>;
+  readonly writableVolatile: readonly string[];
   readonly keyedMaps: Readonly<Record<string, string>>;
   readonly isClosedSchema: boolean;
+  readonly priorityRanks: readonly PriorityRankRule[];
 }
 
+export interface EntityPolicyIr {
+  readonly version: 1;
+  readonly name: string;
+  readonly key: string;
+  readonly identity: readonly string[];
+  readonly volatile: readonly string[];
+  readonly writableVolatile: readonly string[];
+  readonly secret: readonly string[];
+  readonly noise: readonly string[];
+  readonly keyedMaps: Readonly<Record<string, string>>;
+  readonly knownPaths: readonly string[];
+  readonly isClosedSchema: boolean;
+  readonly priorityRanks: readonly PriorityRankRule[];
+}
+
+function assignFieldClass(target: Record<string, FieldClass>, paths: readonly string[] | undefined, fieldClass: FieldClass): void {
+  if (!paths) return;
+  for (const path of paths) target[path] = fieldClass;
+}
+
 export function bindEntityPolicy<TEntity extends EntityRecord>(
   name: string,
   config: EntityPolicyConfig<TEntity>,
   knownPaths?: readonly string[],
 ): CompiledEntityPolicy<TEntity> {
+  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
+  assignFieldClass(fieldClasses, config.identity, "identity");
+  assignFieldClass(fieldClasses, config.volatile, "volatile");
+  assignFieldClass(fieldClasses, config.writableVolatile, "volatile");
+  assignFieldClass(fieldClasses, config.secret, "secret");
+  assignFieldClass(fieldClasses, config.noise, "noise");
   return {
     name,
     keyField: config.key,
     config,
     knownPaths: knownPaths ?? [],
-    fieldClasses: { [config.key]: "key" },
+    fieldClasses,
+    writableVolatile: config.writableVolatile ?? [],
     keyedMaps: config.keyedMaps ?? {},
     isClosedSchema: knownPaths !== undefined,
+    priorityRanks: config.priorityRanks ?? [],
   };
 }
 
+export function exportPolicyIr<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
+  return {
+    version: 1,
+    name: policy.name,
+    key: policy.keyField,
+    identity: [...(policy.config.identity ?? [])],
+    volatile: [...(policy.config.volatile ?? [])],
+    writableVolatile: [...policy.writableVolatile],
+    secret: [...(policy.config.secret ?? [])],
+    noise: [...(policy.config.noise ?? [])],
+    keyedMaps: { ...policy.keyedMaps },
+    knownPaths: [...policy.knownPaths],
+    isClosedSchema: policy.isClosedSchema,
+    priorityRanks: [...policy.priorityRanks],
+  };
+}
+
+export function importPolicyIr(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
+  return bindEntityPolicy<EntityRecord>(
+    ir.name,
+    {
+      key: ir.key,
+      identity: ir.identity,
+      volatile: ir.volatile,
+      writableVolatile: ir.writableVolatile,
+      secret: ir.secret,
+      noise: ir.noise,
+      keyedMaps: ir.keyedMaps,
+      priorityRanks: ir.priorityRanks,
+    },
+    ir.isClosedSchema ? ir.knownPaths : undefined,
+  );
+}
+
 export function classifyPath<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
```

```diff
--- a/packages/codec/src/schema/standard.ts
+++ b/packages/codec/src/schema/standard.ts
@@ -1,5 +1,5 @@
 import { UnimplementedError } from "../errors";
-import type { JsonValue } from "./crypto";
+import type { JsonObject, JsonValue } from "./crypto";
 
 export interface StandardSchemaPathSegment {
   readonly key: PropertyKey;
@@ -17,6 +17,7 @@ export interface StandardSchemaLike<TOutput> {
     readonly vendor: string;
     readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
   };
+  readonly jsonSchema?: JsonSchemaObject | undefined;
 }
 
 export interface JsonSchemaProperty {
@@ -31,17 +32,24 @@ export interface JsonSchemaProperty {
 }
 
 export interface JsonSchemaObject {
+  readonly $schema?: string | undefined;
   readonly type: "object";
   readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
   readonly required?: readonly string[] | undefined;
   readonly additionalProperties?: boolean | undefined;
 }
 
-export function extractJsonSchema<TOutput>(_schema: StandardSchemaLike<TOutput>): JsonSchemaObject {
+export type JsonSchemaSpec<TOutput = JsonObject> = JsonSchemaObject & {
+  readonly _output?: TOutput | undefined;
+};
+
+export type SchemaSource<TOutput = JsonObject> = StandardSchemaLike<TOutput> | JsonSchemaSpec<TOutput>;
+
+export function extractJsonSchema<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
   throw new UnimplementedError("extractJsonSchema");
 }
 
 export function validateWithSchema<TOutput>(
-  _schema: StandardSchemaLike<TOutput>,
+  _schema: SchemaSource<TOutput>,
   _input: JsonValue,
 ): Promise<StandardSchemaResult<TOutput>> {
   throw new UnimplementedError("validateWithSchema");
```

```diff
--- a/packages/codec/src/codec/hash.ts
+++ b/packages/codec/src/codec/hash.ts
@@ -2,6 +2,8 @@ import { UnimplementedError } from "../errors";
 import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
 
+export const WIRE_PREFIX_CHARS: number = 8;
+
 export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
   throw new UnimplementedError("defaultBlake3Hasher");
 }
@@ -14,6 +16,10 @@ export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string
   throw new UnimplementedError("toBase64UrlPrefix");
 }
 
+export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
+  throw new UnimplementedError("matchesDigestPrefix");
+}
+
 export function percentEncodeTokenPart(_value: string): string {
   throw new UnimplementedError("percentEncodeTokenPart");
 }
```

```diff
--- /dev/null
+++ b/packages/codec/src/frame/token.ts
@@ -0,0 +1,74 @@
+import { DyffrDomainError, UnimplementedError } from "../errors";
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
+export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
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
+    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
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
```

```diff
--- a/packages/codec/src/frame/framer.ts
+++ b/packages/codec/src/frame/framer.ts
@@ -1,20 +1,8 @@
 import { UnimplementedError } from "../errors";
 import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
 import type { CompiledEntityPolicy } from "../schema/policy";
-import type { FrameJsonEnvelope, FrameKind } from "./json";
-
-export interface ViewSigData {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface TokenData {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSigData | null;
-}
+import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json";
+import type { FieldsRegistry, ParsedToken, ViewSig } from "./token";
 
 export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly fields?: readonly string[] | undefined;
@@ -23,13 +11,17 @@ export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
   readonly format?: "compact" | "json" | "human" | undefined;
   readonly repairPrefix?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly priorities?: Readonly<Record<string, number>> | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
 export interface FramePrevInput {
   readonly state: string;
   readonly cas: string;
   readonly entities: readonly EntityRecord[];
-  readonly viewSig: ViewSigData | null;
+  readonly viewSig: ViewSig | null;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
 export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
@@ -41,7 +33,7 @@ export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
 
 export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
   readonly scope: string;
-  readonly since: TokenData;
+  readonly since: ParsedToken;
   readonly currState: string;
   readonly currCas: string;
   readonly view: ViewOptions<TEntity>;
@@ -52,6 +44,24 @@ export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
   readonly prev: FramePrevInput | null;
   readonly curr: FrameCurrInput<TEntity>;
   readonly view: ViewOptions<TEntity>;
+  readonly forceSnapshot?: boolean | undefined;
+}
+
+export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly precond: PrecondStatus;
+  readonly cas: string | null;
+  readonly curr: readonly TEntity[];
+  readonly next: readonly TEntity[];
+  readonly view?: ViewOptions<TEntity> | undefined;
+}
+
+export interface SliceInput<TEntity extends EntityRecord = EntityRecord> {
+  readonly entities: readonly EntityRecord[];
+  readonly viewSig: ViewSig | null;
+  readonly priority?: ((entity: TEntity) => number) | undefined;
+  readonly priorities?: Readonly<Record<string, number>> | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
 export interface FrameResult {
@@ -60,13 +70,26 @@ export interface FrameResult {
   readonly text: string;
   readonly json: string;
   readonly envelope: FrameJsonEnvelope;
+  readonly sliceEntities: readonly JsonObject[];
   readonly renderEntities: readonly JsonObject[];
+  readonly fieldsEntry?: readonly [string, readonly string[]] | undefined;
 }
 
+export interface AmbiguousFrameResult {
+  readonly kind: "ambiguous";
+  readonly token: null;
+  readonly text: string;
+  readonly json: string;
+}
+
 export interface CodecOptions {
   readonly crypto: CryptoProvider;
   readonly hasher?: Blake3Hasher | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly maxHop?: number | undefined;
+  readonly maxDeltaFraction?: number | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
 export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
@@ -75,6 +98,8 @@ export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
   readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
   readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
   readonly frame: (input: FrameInput<TEntity>) => FrameResult;
+  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
+  readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
 }
 
 export function createCodec<TEntity extends EntityRecord>(
@@ -93,5 +118,15 @@ export function createCodec<TEntity extends EntityRecord>(
     frame: (_input: FrameInput<TEntity>): FrameResult => {
       throw new UnimplementedError("CodecInstance.frame");
     },
+    framePlan: (_input: FramePlanInput<TEntity>): FrameResult => {
+      throw new UnimplementedError("CodecInstance.framePlan");
+    },
+    slice: (_input: SliceInput<TEntity>): readonly JsonObject[] => {
+      throw new UnimplementedError("CodecInstance.slice");
+    },
   };
 }
+
+export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
+  throw new UnimplementedError("formatAmbiguousFrame");
+}
```

```diff
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -8,23 +8,41 @@ export {
   computeScope,
   computeStateDigest,
   defaultBlake3Hasher,
+  matchesDigestPrefix,
   percentDecodeTokenPart,
   percentEncodeTokenPart,
   toBase64UrlPrefix,
+  WIRE_PREFIX_CHARS,
 } from "./codec/hash";
 export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors";
 export {
+  type AmbiguousFrameResult,
   type CodecInstance,
   type CodecOptions,
   createCodec,
   type FrameCurrInput,
   type FrameInput,
+  type FramePlanInput,
   type FramePrevInput,
   type FrameResult,
-  type TokenData,
+  formatAmbiguousFrame,
+  type SliceInput,
   type TryUnchangedInput,
   type ViewOptions,
-  type ViewSigData,
 } from "./frame/framer";
 export { buildFrameJson, type FrameBoundary, type FrameJsonEnvelope, type FrameKind, type PrecondStatus } from "./frame/json";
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
+} from "./frame/token";
 export type {
   AuthzIdentity,
@@ -36,15 +54,27 @@ export type {
   JsonPrimitive,
   JsonValue,
+  PriorityRankRule,
   ProtocolVersion,
 } from "./schema/crypto";
-export { bindEntityPolicy, classifyPath, type CompiledEntityPolicy, type EntityPolicyConfig, type FieldClass } from "./schema/policy";
+export {
+  bindEntityPolicy,
+  classifyPath,
+  type CompiledEntityPolicy,
+  type EntityPolicyConfig,
+  type EntityPolicyIr,
+  exportPolicyIr,
+  type FieldClass,
+  importPolicyIr,
+} from "./schema/policy";
 export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections";
 export {
   extractJsonSchema,
   type JsonSchemaObject,
   type JsonSchemaProperty,
+  type JsonSchemaSpec,
+  type SchemaSource,
   type StandardSchemaIssue,
   type StandardSchemaLike,
   type StandardSchemaPathSegment,
```

```diff
--- a/packages/viewsig/src/token.ts
+++ b/packages/viewsig/src/token.ts
@@ -1,75 +1,13 @@
-import { DyffrDomainError, UnimplementedError } from "@dyffr/codec";
-
-export type ViewSigErrorCode =
-  | "INVALID_TOKEN"
-  | "INVALID_VIEWSIG"
-  | "SCOPE_MISMATCH"
-  | "CAS_CONFLICT"
-  | "HIDDEN_TARGET"
-  | "FIELD_MASKED"
-  | "UNKNOWN_FIELDS_DIGEST";
-
-export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
-  public readonly hint?: string | undefined;
-  public readonly expected?: string | undefined;
-  public readonly actual?: string | undefined;
-
-  public constructor(
-    code: ViewSigErrorCode,
-    options?: {
-      readonly message?: string | undefined;
-      readonly retryable?: boolean | undefined;
-      readonly hint?: string | undefined;
-      readonly expected?: string | undefined;
-      readonly actual?: string | undefined;
-    },
-  ) {
-    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
-    this.hint = options?.hint;
-    this.expected = options?.expected;
-    this.actual = options?.actual;
-  }
-}
-
-export interface ViewSig {
-  readonly fieldsTag?: string | undefined;
-  readonly afterKey?: string | undefined;
-  readonly cutKey?: string | undefined;
-  readonly hop: number;
-}
-
-export interface ParsedToken {
-  readonly scope: string | null;
-  readonly state: string;
-  readonly cas: string;
-  readonly viewSig: ViewSig | null;
-}
-
-export interface FieldsRegistry {
-  resolve(fieldsDigest4: string): readonly string[] | null;
-  register(fields: readonly string[]): string;
-}
-
-export function parseToken(_tokenStr: string): ParsedToken {
-  throw new UnimplementedError("parseToken");
-}
-
-export function formatToken(_token: ParsedToken): string {
-  throw new UnimplementedError("formatToken");
-}
-
-export function parseViewSig(_raw: string): ViewSig {
-  throw new UnimplementedError("parseViewSig");
-}
-
-export function formatViewSig(_viewSig: ViewSig): string {
-  throw new UnimplementedError("formatViewSig");
-}
-
-export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
-  throw new UnimplementedError("encodeFieldsTag");
-}
-
-export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
-  throw new UnimplementedError("decodeFieldsTag");
-}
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
+} from "@dyffr/codec";
```

```diff
--- a/packages/viewsig/src/occ.ts
+++ b/packages/viewsig/src/occ.ts
@@ -2,22 +2,28 @@ import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, Unimplement
 import type { FieldsRegistry, ViewSig } from "./token";
 
 export interface ScopeMetadata {
+  readonly scope: string;
   readonly command: string;
   readonly canonical_filters: JsonValue;
   readonly authz_identity: string;
+  readonly schema_hash: string;
   readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
 }
 
 export interface VisibilityCheckInput {
   readonly targetKey: string;
   readonly requiredFields?: readonly string[] | undefined;
   readonly fieldsRegistry?: FieldsRegistry | undefined;
+  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
+  readonly targetInWindow?: boolean | undefined;
   readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
 }
 
 export interface ScopeValidationInput {
   readonly tokenScope: string | null;
   readonly defaultReadScope: string;
   readonly expectedWriteScopeFilters: JsonValue;
+  readonly expectedAuthzIdentity?: string | undefined;
+  readonly expectedSchemaHash?: string | undefined;
   readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
 }
```

```diff
--- a/packages/viewsig/src/transport.ts
+++ b/packages/viewsig/src/transport.ts
@@ -74,6 +74,7 @@ export interface TransportInvocationInput {
   readonly sync: AxisFlags;
   readonly traceId: string;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
```

```diff
--- a/packages/viewsig/src/index.ts
+++ b/packages/viewsig/src/index.ts
@@ -1,4 +1,11 @@
-export { type JsonObject, type JsonSchemaObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
+export {
+  type JsonObject,
+  type JsonSchemaObject,
+  matchesDigestPrefix,
+  type ProtocolVersion,
+  UnimplementedError,
+  WIRE_PREFIX_CHARS,
+} from "@dyffr/codec";
 export { assertScopeCompatible, assertVisible, type ScopeMetadata, type ScopeValidationInput, type VisibilityCheckInput } from "./occ";
 export {
   decodeFieldsTag,
```



Targeted diff patches for **Section 3 (Polyfills)** and **Section 4 (Host SDK & Transports)**, aligned with Section 1–2 contracts and compliant with `isolatedDeclarations`, `exactOptionalPropertyTypes`, and `biome.json`.

---

### Section 3: Polyfills (`store`, `store-redis`, `store-s3`, `wal`, `gate`)

```diff
--- a/packages/store/src/index.ts
+++ b/packages/store/src/index.ts
@@ -2,6 +2,7 @@ import { type CryptoProvider, DyffrDomainError, type EntityRecord, type Protocol
 import type { ScopeMetadata } from "@dyffr/viewsig";
 
 export const DYFR_MAGIC: string = "DYFR";
+export const DYFI_MAGIC: string = "DYFI";
 export const BIN_FORMAT_VERSION: ProtocolVersion = 1;
 
 export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR";
@@ -28,23 +29,25 @@ export interface IntentRecord {
   readonly scope: string;
   readonly opId: string;
   readonly status: IntentStatus;
-  readonly expectedCas: string;
+  readonly expectedCas: string | null;
   readonly leaseExpiresAtMs: number;
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
 }
 
 export interface IntentFinalizeUpdate {
-  readonly status: "COMMITTED" | "ABORTED";
+  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
+  readonly errorRetryable?: boolean | undefined;
+  readonly actualCas?: string | undefined;
 }
 
 export interface BaselineStore {
-  getBaseline(ver: ProtocolVersion, scope: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
+  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
   putBaseline(entry: BaselineEntry): Promise<void>;
   getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
   putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
@@ -67,11 +70,19 @@ export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
   throw new UnimplementedError("encodeBinRecord");
 }
 
-export function decodeBinRecord(_bytes: Uint8Array, _expectedStateOrPrefix?: string): BaselineEntry {
+export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
   throw new UnimplementedError("decodeBinRecord");
 }
 
+export function encodeIntentRecord(_record: IntentRecord): Uint8Array {
+  throw new UnimplementedError("encodeIntentRecord");
+}
+
+export function decodeIntentRecord(_bytes: Uint8Array): IntentRecord {
+  throw new UnimplementedError("decodeIntentRecord");
+}
+
 export { createFsStore, type FsStoreOptions, resolveCacheRoot } from "./fs";
 export { acquireFlock, type FileLockHandle, releaseFlock, tryAcquireFlock } from "./lock";
 export { createMemoryStore, MemoryBaselineStore, type MemoryStoreOptions } from "./memory";
-export { createDefaultCryptoProvider, resolveSecretKeyPath } from "./secrets";
+export { createDefaultCryptoProvider, formatSecretHmac, resolveSecretKeyPath } from "./secrets";
```

```diff
--- a/packages/store/src/memory.ts
+++ b/packages/store/src/memory.ts
@@ -15,7 +15,7 @@ export class MemoryBaselineStore implements BaselineStore {
     this.maxEntriesPerScope = maxEntriesPerScope;
   }
 
-  public getBaseline(_ver: ProtocolVersion, _scope: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
+  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
     throw new UnimplementedError("MemoryBaselineStore.getBaseline");
   }
```

```diff
--- a/packages/store/src/secrets.ts
+++ b/packages/store/src/secrets.ts
@@ -4,6 +4,10 @@ export function resolveSecretKeyPath(_binName: string, _stateHome?: string): str
   throw new UnimplementedError("resolveSecretKeyPath");
 }
 
+export function formatSecretHmac(_key: Uint8Array, _value: string, _fieldPath?: string): string {
+  throw new UnimplementedError("formatSecretHmac");
+}
+
 export function createDefaultCryptoProvider(_binName: string, _stateHome?: string): CryptoProvider {
   throw new UnimplementedError("createDefaultCryptoProvider");
 }
```

```diff
--- a/packages/store-redis/src/index.ts
+++ b/packages/store-redis/src/index.ts
@@ -1,15 +1,22 @@
 import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { StoreBundle } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
 
 export interface RedisStoreOptions {
   readonly url?: string | undefined;
   readonly keyPrefix?: string | undefined;
   readonly ttlSeconds?: number | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
   readonly crypto?: CryptoProvider | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
+}
+
+export function buildRedisKey(
+  _prefix: string,
+  _ver: ProtocolVersion,
+  _kind: "scope" | "state" | "intent",
+  _scope: string,
+  _subKey?: string,
+): string {
+  throw new UnimplementedError("buildRedisKey");
 }
 
 export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
```

```diff
--- a/packages/store-s3/src/index.ts
+++ b/packages/store-s3/src/index.ts
@@ -1,15 +1,16 @@
 import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
-import type { BaselineEntry, BaselineStore } from "@dyffr/store";
-import type { ScopeMetadata } from "@dyffr/viewsig";
+import type { BaselineStore } from "@dyffr/store";
 
 export interface S3StoreOptions {
   readonly bucket: string;
   readonly prefix?: string | undefined;
   readonly endpoint?: string | undefined;
   readonly region?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
-  readonly seedEntry?: BaselineEntry | undefined;
-  readonly defaultScopeMeta?: ScopeMetadata | undefined;
+}
+
+export function buildS3ObjectKey(_prefix: string, _ver: ProtocolVersion, _scope: string, _file: string): string {
+  throw new UnimplementedError("buildS3ObjectKey");
 }
 
 export function createS3Store(_options: S3StoreOptions): BaselineStore {
```

```diff
--- a/packages/wal/src/index.ts
+++ b/packages/wal/src/index.ts
@@ -33,10 +33,11 @@ export interface WalRunParams {
   readonly store: IntentStore;
   readonly scope: string;
   readonly opId: string;
-  readonly expectedCas: string;
+  readonly expectedCas: string | null;
   readonly execute: () => Promise<MutateOutcome>;
   readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
   readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<WalRenderResult>;
+  readonly renderConflict?: ((outcome: Extract<MutateOutcome, { readonly kind: "cas_conflict" }>) => Promise<WalRenderResult>) | undefined;
 }
 
 export type WalRunResult =
@@ -47,7 +48,14 @@ export type WalRunResult =
       readonly token: string | null;
       readonly replayed: boolean;
     }
-  | { readonly status: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
+  | {
+      readonly status: "cas_conflict";
+      readonly actualCas?: string | undefined;
+      readonly entities?: readonly EntityRecord[] | undefined;
+      readonly text?: string | undefined;
+      readonly json?: string | undefined;
+      readonly token?: string | null | undefined;
+    }
   | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
   | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };
```

```diff
--- a/packages/gate/src/index.ts
+++ b/packages/gate/src/index.ts
@@ -42,7 +42,14 @@ export type CelAstNode =
       readonly left: CelAstNode;
       readonly right: CelAstNode;
     }
-  | { readonly kind: "call"; readonly fn: "size" | "has" | "exists" | "all"; readonly args: readonly CelAstNode[] };
+  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
+  | {
+      readonly kind: "comprehension";
+      readonly op: "exists" | "all";
+      readonly target: CelAstNode;
+      readonly iterVar: string;
+      readonly predicate: CelAstNode;
+    };
 
 export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
   readonly entities: readonly TEntity[];
@@ -71,7 +78,7 @@ export function parseCelSubset(_expr: string): CelAstNode {
   throw new UnimplementedError("parseCelSubset");
 }
 
-export function evaluateCelSubset(_ast: CelAstNode, _predEntity: JsonObject, _maxFuel?: number): boolean {
+export function evaluateCelSubset(_ast: CelAstNode, _context: JsonObject, _maxFuel?: number): boolean {
   throw new UnimplementedError("evaluateCelSubset");
 }
```

---

### Section 4: Host SDK & Transports (`sdk`, `cli`, `mcp`)

```diff
--- a/packages/sdk/src/driver.ts
+++ b/packages/sdk/src/driver.ts
@@ -26,16 +26,19 @@ export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
   readonly expectedCas: string | null;
 }
 
+export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
+  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
+  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
+  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
+}
+
 export interface DyffrDriver<
   TEntity extends EntityRecord = EntityRecord,
   TFilters extends EntityRecord = EntityRecord,
   TArgs extends EntityRecord = EntityRecord,
-> {
+> extends DriverReadHooks<TEntity> {
   readonly resolveAuthz: () => Promise<AuthzIdentity>;
   readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
-  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
-  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
-  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
   readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
   readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
 }
```

```diff
--- a/packages/sdk/src/pipeline.ts
+++ b/packages/sdk/src/pipeline.ts
@@ -2,15 +2,16 @@ import {
   type AuthzIdentity,
   type CompiledEntityPolicy,
   type EntityRecord,
+  type JsonObject,
   type ProtocolVersion,
-  type StandardSchemaLike,
+  type SchemaSource,
   UnimplementedError,
 } from "@dyffr/codec";
 import type { GateConfig, GatePollResult } from "@dyffr/gate";
 import type { MerkleAttestation } from "@dyffr/merkle";
 import type { StoreBundle } from "@dyffr/store";
 import type { TransportCapabilities, TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
 import type { MutateOutcome, WalConfig } from "@dyffr/wal";
-import type { DriverFetchParams, DriverFetchResult, DriverSnapshot } from "./driver";
+import type { DriverFetchParams, DriverFetchResult, DriverReadHooks, DriverSnapshot } from "./driver";
 
 export interface RequestAuthContext {
   readonly headers: Readonly<Record<string, string>>;
@@ -21,19 +22,20 @@ export interface RequestAuthContext {
 export interface AppBuilderConfig {
   readonly name: string;
   readonly version: ProtocolVersion;
-  readonly store: StoreBundle;
+  readonly store?: StoreBundle | undefined;
+  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
   readonly capabilities?: Partial<TransportCapabilities> | undefined;
   readonly wal?: WalConfig | undefined;
   readonly gate?: GateConfig | undefined;
 }
 
-export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> {
-  readonly filters: StandardSchemaLike<TFilters>;
+export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
+  readonly filters: SchemaSource<TFilters>;
   readonly description?: string | undefined;
   readonly priority?: ((entity: TEntity) => number) | undefined;
   readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
 }
 
 export interface MutateRunParams<TArgs extends EntityRecord> {
   readonly args: TArgs;
   readonly cas: string | null;
   readonly opId: string | null;
 }
 
 export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends EntityRecord> {
-  readonly args: StandardSchemaLike<TArgs>;
+  readonly args: SchemaSource<TArgs>;
   readonly description?: string | undefined;
   readonly readScope: string;
   readonly writeScope: (args: TArgs) => EntityRecord;
   readonly targetKey: (args: TArgs) => string;
+  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
   readonly requireOpId?: boolean | undefined;
   readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
   readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
@@ -58,6 +60,18 @@ export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
   readonly lastGateResult?: GatePollResult<TEntity> | undefined;
 }
 
+export interface RegisteredQueryAccessor {
+  readonly policy: CompiledEntityPolicy<EntityRecord>;
+  readonly priority?: ((entity: EntityRecord) => number) | undefined;
+  readonly computePriorities?: ((entities: readonly EntityRecord[]) => Readonly<Record<string, number>>) | undefined;
+  readonly fetch: (
+    filters: JsonObject,
+    keys?: readonly string[],
+    ifNoneMatchCas?: string,
+  ) => Promise<DriverFetchResult<EntityRecord>>;
+  readonly hooks: DriverReadHooks<EntityRecord>;
+}
+
 export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: QueryHandlerDef<TEntity, TFilters>,
@@ -67,7 +81,7 @@ export function executeQueryPipeline<TEntity extends EntityRecord, TFilters exte
 export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: MutateHandlerDef<TEntity, TArgs>,
-  _queryRegistry: ReadonlyMap<string, (input: TransportInvocationInput) => Promise<DriverSnapshot<TEntity>>>,
+  _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
   _input: TransportInvocationInput,
   _onProgress?: (event: TransportProgressEvent) => void,
 ): Promise<TransportInvocationResult> {
```

```diff
--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,11 +1,15 @@
 import {
   type AuthzIdentity,
+  CodecError,
   type CompiledEntityPolicy,
   type EntityPolicyConfig,
   type EntityRecord,
   UnimplementedError,
   bindEntityPolicy,
+  extractJsonSchema,
+  validateWithSchema,
 } from "@dyffr/codec";
-import { type FsStoreOptions, type MemoryStoreOptions, type StoreBundle, createFsStore, createMemoryStore } from "@dyffr/store";
+import {
+  type FsStoreOptions,
+  type IntentStore,
+  type MemoryStoreOptions,
+  type StoreBundle,
+  createFsStore,
+  createMemoryStore,
+} from "@dyffr/store";
 import type {
   TransportApp,
   TransportCapabilities,
@@ -14,7 +18,15 @@ import type {
   TransportInvocationResult,
   TransportProgressEvent,
 } from "@dyffr/viewsig";
-import type { AppBuilderConfig, MutateHandlerDef, QueryHandlerDef, RequestAuthContext } from "./pipeline";
+import {
+  type AppBuilderConfig,
+  type MutateHandlerDef,
+  type QueryHandlerDef,
+  type RegisteredQueryAccessor,
+  type RequestAuthContext,
+  executeMutatePipeline,
+  executeQueryPipeline,
+} from "./pipeline";
 
 export interface StoreAutoOptions {
   readonly cacheDir?: string | undefined;
@@ -30,27 +42,39 @@ export interface StoreFactory {
 }
 
 export const Store: StoreFactory = {
-  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
-    baselines: {
-      getBaseline: (_ver, _scope, _stateOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
+  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
+    let cached: StoreBundle | null = null;
+    const getStore = (): StoreBundle => {
+      if (!cached) {
+        cached = createFsStore({
+          binName,
+          cacheDir: options?.cacheDir,
+          stateDir: options?.stateDir,
+          maxBytes: options?.maxBytes,
+          ttlMs: options?.ttlMs,
+        });
+      }
+      return cached;
+    };
+    const getIntents = (): IntentStore => {
+      const intents = getStore().intents;
+      if (!intents) throw new UnimplementedError(`Store.auto(${binName}).intents`);
+      return intents;
+    };
+    return {
+      baselines: {
+        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
+        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
+        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
+        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
+        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
       },
-      putBaseline: (_entry) => {
-        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
+      intents: {
+        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
+        putIntentPending: (record) => getIntents().putIntentPending(record),
+        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
       },
-      getScopeMeta: (_ver, _scopeOrPrefix) => {
-        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
+      crypto: {
+        hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
+        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
       },
-    },
-    intents: null,
-    crypto: {
-      hmac: (_value: string): string => {
-        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
-      },
-    },
-  }),
+    };
+  },
   fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
   memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
 };
@@ -64,51 +88,125 @@ export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> ex
   mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
 }
 
+interface QueryRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly accessor: RegisteredQueryAccessor;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
+interface MutateRunner {
+  readonly spec: () => TransportCommandSpec;
+  readonly invoke: (
+    config: AppBuilderConfig,
+    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
+    queries: ReadonlyMap<string, QueryRunner>,
+    input: TransportInvocationInput,
+    onProgress?: (event: TransportProgressEvent) => void,
+  ) => Promise<TransportInvocationResult>;
+}
+
 interface BuilderState<TEntity extends EntityRecord> {
   readonly config: AppBuilderConfig;
   readonly capabilities: TransportCapabilities;
   readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
   readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
-  readonly commands: readonly TransportCommandSpec[];
+  readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly mutates: ReadonlyMap<string, MutateRunner>;
 }
 
 function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
   return {
     name: state.config.name,
     version: state.config.version,
     capabilities: state.capabilities,
-    commands: state.commands,
+    get commands(): readonly TransportCommandSpec[] {
+      const specs: TransportCommandSpec[] = [];
+      for (const query of state.queries.values()) specs.push(query.spec());
+      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
+      return specs;
+    },
     authz: (fn) => createBuilder({ ...state, authzFn: fn }),
     entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
       createBuilder<TNextEntity>({ ...state, policy }),
     query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "query",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
+      const priorityFn = def.priority;
+      const computePriorities = priorityFn
+        ? (entities: readonly EntityRecord[]): Readonly<Record<string, number>> => {
+            const scores: Record<string, number> = {};
+            for (const entity of entities) {
+              const key = entity[policy.keyField];
+              if (typeof key === "string") scores[key] = priorityFn(entity as TEntity);
+            }
+            return scores;
+          }
+        : undefined;
+      const nextQueries = new Map(state.queries);
+      nextQueries.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.filters);
+          return {
+            name,
+            kind: "query",
+            description: def.description,
+            inputSchema,
+            requireOpId: false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        accessor: {
+          policy,
+          priority: priorityFn ? (entity: EntityRecord): number => priorityFn(entity as TEntity) : undefined,
+          computePriorities,
+          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
+            const parsed = await validateWithSchema(def.filters, rawFilters);
+            if (parsed.issues) {
+              throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
+            }
+            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
+          },
+          hooks: {
+            fetchBaseline: def.fetchBaseline,
+            assertVisibility: def.assertVisibility,
+            resolveScopeMeta: def.resolveScopeMeta,
+          },
+        },
+        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
+      });
+      return createBuilder({ ...state, queries: nextQueries });
     },
     mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
-      const spec: TransportCommandSpec = {
-        name,
-        kind: "mutate",
-        description: def.description,
-        inputSchema: { type: "object", properties: {} },
-        requireOpId: def.requireOpId ?? false,
-        argKeys: [],
-      };
-      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
+      const nextMutates = new Map(state.mutates);
+      nextMutates.set(name, {
+        spec: () => {
+          const inputSchema = extractJsonSchema(def.args);
+          return {
+            name,
+            kind: "mutate",
+            description: def.description,
+            inputSchema,
+            requireOpId: def.requireOpId ?? false,
+            argKeys: Object.keys(inputSchema.properties),
+          };
+        },
+        invoke: (config, authz, queries, input, onProgress) => {
+          const readRegistry = new Map<string, RegisteredQueryAccessor>();
+          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
+          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
+        },
+      });
+      return createBuilder({ ...state, mutates: nextMutates });
     },
     invoke: (
-      _input: TransportInvocationInput,
-      _onProgress?: (event: TransportProgressEvent) => void,
+      input: TransportInvocationInput,
+      onProgress?: (event: TransportProgressEvent) => void,
     ): Promise<TransportInvocationResult> => {
-      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
+      const query = state.queries.get(input.command);
+      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
+      const mutate = state.mutates.get(input.command);
+      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
+      return Promise.resolve({
+        outcome: "ERROR",
+        exitCode: 1,
+        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
+      });
     },
   };
 }
@@ -134,12 +232,14 @@ export const dyffr: DyffrNamespace = {
       authzFn: () => {
         throw new UnimplementedError("SdkApp.authz");
       },
-      commands: [],
+      queries: new Map(),
+      mutates: new Map(),
     }),
 };
 
 export { UnimplementedError } from "@dyffr/codec";
 export type {
   DriverFetchParams,
   DriverFetchResult,
   DriverMutateParams,
   DriverNotModified,
+  DriverReadHooks,
   DriverSnapshot,
   DyffrDriver,
 } from "./driver";
@@ -150,5 +250,6 @@ export {
   type MutateHandlerDef,
   type MutateRunParams,
   type PipelineContext,
   type QueryHandlerDef,
+  type RegisteredQueryAccessor,
   type RequestAuthContext,
 } from "./pipeline";
```

```diff
--- a/packages/cli/src/index.ts
+++ b/packages/cli/src/index.ts
@@ -4,6 +4,7 @@ export interface ServeCliOptions {
   readonly argv?: readonly string[] | undefined;
   readonly isTty?: boolean | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
   readonly traceParent?: string | undefined;
 }
```

```diff
--- a/packages/mcp/src/stdio.ts
+++ b/packages/mcp/src/stdio.ts
@@ -3,6 +3,7 @@ import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
 export interface McpStdioOptions {
   readonly protocolVersion?: string | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
```

```diff
--- a/packages/mcp/src/schema.ts
+++ b/packages/mcp/src/schema.ts
@@ -26,7 +26,7 @@ export interface ExtractedMcpArgs {
   readonly sync: AxisFlags;
 }
 
-export function buildMcpTools(_app: TransportApp, _capabilities: TransportCapabilities): readonly McpToolDefinition[] {
+export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
   throw new UnimplementedError("buildMcpTools");
 }
```

```diff
--- a/packages/mcp/src/mapper.ts
+++ b/packages/mcp/src/mapper.ts
@@ -27,10 +27,36 @@ export interface McpProgressNotification {
   };
 }
 
+export interface McpLogNotification {
+  readonly method: "notifications/message";
+  readonly params: {
+    readonly level: "debug" | "info" | "warning" | "error";
+    readonly logger?: string | undefined;
+    readonly data: string;
+  };
+}
+
+export interface McpResourceUpdatedNotification {
+  readonly method: "notifications/resources/updated";
+  readonly params: {
+    readonly uri: string;
+  };
+}
+
 export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
   throw new UnimplementedError("mapOutcomeToMcp");
 }
 
 export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
   throw new UnimplementedError("formatProgressNotification");
 }
+
+export function formatLogNotification(
+  _level: "debug" | "info" | "warning" | "error",
+  _data: string,
+  _logger?: string,
+): McpLogNotification {
+  throw new UnimplementedError("formatLogNotification");
+}
+
+export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
+  throw new UnimplementedError("formatResourceUpdatedNotification");
+}
```

```diff
--- a/packages/mcp/src/client-proxy.ts
+++ b/packages/mcp/src/client-proxy.ts
@@ -1,9 +1,14 @@
-import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/viewsig";
+import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/viewsig";
 import type { McpToolCallResult } from "./mapper";
 
 export interface McpClientProxyOptions {
   readonly keyField?: string | undefined;
   readonly protocolVer?: ProtocolVersion | undefined;
+  readonly applyFrame?:
+    | ((prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>)
+    | undefined;
+  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
   readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
 }
```

```diff
--- a/packages/mcp/src/index.ts
+++ b/packages/mcp/src/index.ts
@@ -6,6 +6,7 @@ export interface ServeMcpOptions {
   readonly hostname?: string | undefined;
   readonly path?: string | undefined;
   readonly authHeader?: string | undefined;
+  readonly headers?: Readonly<Record<string, string>> | undefined;
 }
 
 export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
@@ -16,7 +17,11 @@ export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promis
 export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
 export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
 export {
+  formatLogNotification,
   formatProgressNotification,
+  formatResourceUpdatedNotification,
   mapOutcomeToMcp,
+  type McpLogNotification,
   type McpProgressNotification,
+  type McpResourceUpdatedNotification,
   type McpTextContent,
```

*(Next: Section 5 — `examples/` & root config updates, plus Section 6 — `spec/v1/` schema & vector fixtures.)*


Targeted diff patches for **Section 5 (`examples/` & root governance)** and **Section 6 (`spec/v1/` protocol IR & deterministic cross-language vectors)**.

---

### Section 5: Examples & Root Configs

```diff
--- a/examples/shop/src/index.ts
+++ b/examples/shop/src/index.ts
@@ -47,6 +47,11 @@ export const shopApp: SdkApp = dyffr
     readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
+    requiredFields: (a) => [
+      ...(a.status !== undefined ? ["status"] : []),
+      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
+      ...(a.city !== undefined ? ["ship"] : []),
+    ],
     requireOpId: true,
     run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
     reconcile: async ({ opId }) => {
```

```diff
--- a/examples/stateful-sqlite/src/index.ts
+++ b/examples/stateful-sqlite/src/index.ts
@@ -28,7 +28,12 @@ export function createStatefulSqliteApp(_dbPath = ":memory:"): TransportApp {
       {
         name: "tasks",
         kind: "query",
-        inputSchema: { type: "object", properties: {} },
+        inputSchema: {
+          type: "object",
+          properties: {
+            state: { type: "string", enum: ["open", "done"] },
+          },
+        },
         requireOpId: false,
         argKeys: ["state"],
       },
```

```diff
--- a/.gitignore
+++ b/.gitignore
@@ -1,6 +1,7 @@
 node_modules/
 dist/
 coverage/
+core/target/
 .env
 .env.*
 *.tsbuildinfo
```

```diff
--- a/.github/CODEOWNERS
+++ b/.github/CODEOWNERS
@@ -7,3 +7,5 @@
 /scripts/ @maintainers
 /.github/ @maintainers
 /docs/ @maintainers
+/spec/ @maintainers
+/core/ @maintainers
```

---

### Section 6: Net-New Cross-Language Protocol IR & Conformance Vectors (`spec/v1/`)

```diff
--- /dev/null
+++ b/spec/v1/policy.schema.json
@@ -0,0 +1,68 @@
+{
+  "$schema": "https://json-schema.org/draft/2020-12/schema",
+  "$id": "https://dyffr.dev/spec/v1/policy.schema.json",
+  "title": "EntityPolicyIr",
+  "type": "object",
+  "additionalProperties": false,
+  "required": [
+    "version",
+    "name",
+    "key",
+    "identity",
+    "volatile",
+    "writableVolatile",
+    "secret",
+    "noise",
+    "keyedMaps",
+    "knownPaths",
+    "isClosedSchema",
+    "priorityRanks"
+  ],
+  "properties": {
+    "version": { "const": 1 },
+    "name": { "type": "string", "minLength": 1 },
+    "key": { "type": "string", "minLength": 1 },
+    "identity": { "type": "array", "items": { "type": "string" } },
+    "volatile": { "type": "array", "items": { "type": "string" } },
+    "writableVolatile": { "type": "array", "items": { "type": "string" } },
+    "secret": { "type": "array", "items": { "type": "string" } },
+    "noise": { "type": "array", "items": { "type": "string" } },
+    "keyedMaps": {
+      "type": "object",
+      "additionalProperties": { "type": "string" }
+    },
+    "knownPaths": { "type": "array", "items": { "type": "string" } },
+    "isClosedSchema": { "type": "boolean" },
+    "priorityRanks": {
+      "type": "array",
+      "items": {
+        "type": "object",
+        "additionalProperties": false,
+        "required": ["path", "map"],
+        "properties": {
+          "path": { "type": "string", "minLength": 1 },
+          "map": {
+            "type": "object",
+            "additionalProperties": { "type": "number" }
+          },
+          "defaultRank": { "type": "number" }
+        }
+      }
+    }
+  }
+}
```

```diff
--- /dev/null
+++ b/spec/v1/vectors/core-v1.json
@@ -0,0 +1,110 @@
+{
+  "version": 1,
+  "cbor": {
+    "valid": [
+      { "name": "zero", "input": 0, "hex": "00" },
+      { "name": "neg_zero_normalized", "input": -0.0, "hex": "00" },
+      { "name": "neg_one", "input": -1, "hex": "20" },
+      { "name": "float_half", "input": 1.5, "hex": "f93e00" },
+      { "name": "utf8_byte_key_order", "input": { "b": 1, "aa": 2 }, "hex": "a262616102616201" }
+    ],
+    "rejectNonFinite": ["NaN", "Infinity", "-Infinity"]
+  },
+  "percentEscape": [
+    { "raw": "etag:v1/a,b~c%20", "encoded": "etag%3Av1%2Fa%2Cb%7Ec%2520" },
+    { "raw": "ord 1", "encoded": "ord%201" }
+  ],
+  "fieldsBitset": {
+    "knownPaths": ["customer", "etaMin", "items", "status"],
+    "cases": [
+      { "selected": ["status", "items"], "tag": "fDA" }
+    ]
+  },
+  "tokens": {
+    "valid": [
+      {
+        "raw": "k7m2p9x1/m3b8x2v9:v1~fDA,aord-001,cord-002,h1",
+        "parsed": {
+          "scope": "k7m2p9x1",
+          "state": "m3b8x2v9",
+          "cas": "v1",
+          "viewSig": { "fieldsTag": "fDA", "afterKey": "ord-001", "cutKey": "ord-002", "hop": 1 }
+        }
+      },
+      {
+        "raw": "n8c4q2z0:v2",
+        "parsed": { "scope": null, "state": "n8c4q2z0", "cas": "v2", "viewSig": null }
+      },
+      {
+        "raw": "k7m2p9x1/m3b8x2v9:etag%3Av1%2Fa",
+        "parsed": { "scope": "k7m2p9x1", "state": "m3b8x2v9", "cas": "etag:v1/a", "viewSig": null }
+      }
+    ],
+    "invalidCodes": [
+      { "raw": "bad_no_colon", "code": "INVALID_TOKEN" },
+      { "raw": "k7m2p9x1/m3b8x2v9:v1~h-1", "code": "INVALID_VIEWSIG" }
+    ]
+  },
+  "storeKeys": {
+    "redis": [
+      {
+        "prefix": "dyffr",
+        "ver": 1,
+        "kind": "scope",
+        "scope": "k7m2p9x1abcdefgh123456",
+        "expected": "dyffr:v1:scope:k7m2p9x1abcdefgh123456"
+      },
+      {
+        "prefix": "dyffr",
+        "ver": 1,
+        "kind": "state",
+        "scope": "k7m2p9x1abcdefgh123456",
+        "subKey": "m3b8x2v9abcdefgh123456",
+        "expected": "dyffr:v1:state:k7m2p9x1abcdefgh123456:m3b8x2v9abcdefgh123456"
+      },
+      {
+        "prefix": "dyffr",
+        "ver": 1,
+        "kind": "intent",
+        "scope": "k7m2p9x1abcdefgh123456",
+        "subKey": "op-12",
+        "expected": "dyffr:v1:intent:k7m2p9x1abcdefgh123456:op-12"
+      }
+    ],
+    "s3": [
+      {
+        "prefix": "dyffr",
+        "ver": 1,
+        "scope": "k7m2p9x1abcdefgh123456",
+        "file": "scope.json",
+        "expected": "dyffr/states/1/k7m2p9x1abcdefgh123456/scope.json"
+      },
+      {
+        "prefix": "dyffr",
+        "ver": 1,
+        "scope": "k7m2p9x1abcdefgh123456",
+        "file": "m3b8x2v9abcdefgh123456.bin",
+        "expected": "dyffr/states/1/k7m2p9x1abcdefgh123456/m3b8x2v9abcdefgh123456.bin"
+      }
+    ]
+  },
+  "collapse": {
+    "threshold": 16,
+    "collapsesWhenZeroSurvivors": true,
+    "retainsIndividualsWhenSurvivorSharesPrefix": true
+  },
+  "cel": {
+    "maxFuel": 1000,
+    "cases": [
+      { "expr": "etaMin <= 15", "context": { "etaMin": 12 }, "expected": true },
+      {
+        "expr": "entities.all(e, e.etaMin <= 15)",
+        "context": { "entities": [{ "etaMin": 10 }, { "etaMin": 20 }] },
+        "expected": false
+      },
+      {
+        "expr": "items.exists(i, i.qty > 1)",
+        "context": { "items": [{ "qty": 1 }, { "qty": 2 }] },
+        "expected": true
+      }
+    ]
+  }
+}
```

---

### Note on Rust Core (`core/`) & Test Suites (`packages/*/tests/*.test.ts`)
* `core/Cargo.toml` + `core/dyffr-core` + `core/dyffr-ffi` and `packages/*/tests/*.test.ts` are net-new implementation crates/suites rather than scaffold patches; add them once `packages/` stubs are filled in so `bunfig.toml`'s `0.90` coverage threshold is satisfied rather than failing on `UnimplementedError` calls.

No — auditing against `knip.json` (`--no-progress`), `.jscpd.json` (`threshold: 0`, `minLines: 5`, `minTokens: 50`), and strict scaffolding-phase compliance caught **5 tool-gate traps** in the prior patches:

1. **`knip` failure on `@noble/hashes` (`packages/codec/package.json`):** `defaultBlake3Hasher` is still an `UnimplementedError` scaffold with zero `@noble/hashes` imports, so declaring `@noble/hashes` now fails `knip` unused-dependency checks. Omit until implementation phase.
2. **`knip` failure on `@dyffr/viewsig` (`packages/store-redis/package.json`, `packages/store-s3/package.json`):** Removing `defaultScopeMeta` eliminated the only `@dyffr/viewsig` import in both packages; their `package.json` still declares `"@dyffr/viewsig": "workspace:*"`. Drop it and align the DAG in `docs/dyffr.project-structure.md`.
3. **`jscpd` risk in `packages/sdk/src/index.ts`:** The duplicated 11-line `TransportCommandSpec` object builder in `.query()` and `.mutate()` nears `minTokens: 50`. Extract a `buildCommandSpec` helper.
4. **Scaffolding-phase parity in `packages/codec/src/schema/policy.ts`:** `exportPolicyIr` / `importPolicyIr` should stay `UnimplementedError` stubs (consistent with `classifyPath` and `project*`, and removes repeated field-list tokens).
5. **`docs/dyffr.project-structure.md` tree/DAG parity:** Update `store` (`DYFI`, `formatSecretHmac`), `sdk` (`DriverReadHooks`, `RegisteredQueryAccessor`), and `store-redis`/`store-s3` DAG edges to match Sections 2–4.

---

### Delta Corrections to Prior Patches

```diff
--- a/packages/codec/package.json
+++ b/packages/codec/package.json
@@ -5,9 +5,6 @@
   "sideEffects": false,
   "dyffrScaffold": true,
   "files": ["dist"],
-  "dependencies": {
-    "@noble/hashes": "^1.7.1"
-  },
   "exports": {
     ".": {
       "bun": "./src/index.ts",
```

```diff
--- a/packages/store-redis/package.json
+++ b/packages/store-redis/package.json
@@ -7,8 +7,7 @@
   "files": ["dist"],
   "dependencies": {
     "@dyffr/codec": "workspace:*",
-    "@dyffr/store": "workspace:*",
-    "@dyffr/viewsig": "workspace:*"
+    "@dyffr/store": "workspace:*"
   },
   "exports": {
```

```diff
--- a/packages/store-s3/package.json
+++ b/packages/store-s3/package.json
@@ -7,8 +7,7 @@
   "files": ["dist"],
   "dependencies": {
     "@dyffr/codec": "workspace:*",
-    "@dyffr/store": "workspace:*",
-    "@dyffr/viewsig": "workspace:*"
+    "@dyffr/store": "workspace:*"
   },
   "exports": {
```

```diff
--- a/packages/codec/src/schema/policy.ts
+++ b/packages/codec/src/schema/policy.ts
@@ -70,38 +70,12 @@ export function bindEntityPolicy<TEntity extends EntityRecord>(
   };
 }
 
-export function exportPolicyIr<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
-  return {
-    version: 1,
-    name: policy.name,
-    key: policy.keyField,
-    identity: [...(policy.config.identity ?? [])],
-    volatile: [...(policy.config.volatile ?? [])],
-    writableVolatile: [...policy.writableVolatile],
-    secret: [...(policy.config.secret ?? [])],
-    noise: [...(policy.config.noise ?? [])],
-    keyedMaps: { ...policy.keyedMaps },
-    knownPaths: [...policy.knownPaths],
-    isClosedSchema: policy.isClosedSchema,
-    priorityRanks: [...policy.priorityRanks],
-  };
+export function exportPolicyIr<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
+  throw new UnimplementedError("exportPolicyIr");
 }
 
-export function importPolicyIr(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
-  return bindEntityPolicy<EntityRecord>(
-    ir.name,
-    {
-      key: ir.key,
-      identity: ir.identity,
-      volatile: ir.volatile,
-      writableVolatile: ir.writableVolatile,
-      secret: ir.secret,
-      noise: ir.noise,
-      keyedMaps: ir.keyedMaps,
-      priorityRanks: ir.priorityRanks,
-    },
-    ir.isClosedSchema ? ir.knownPaths : undefined,
-  );
+export function importPolicyIr(_ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
+  throw new UnimplementedError("importPolicyIr");
 }
```

```diff
--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -4,6 +4,7 @@ import {
   type CompiledEntityPolicy,
   type EntityPolicyConfig,
   type EntityRecord,
+  type SchemaSource,
   UnimplementedError,
   bindEntityPolicy,
   extractJsonSchema,
@@ -119,6 +120,23 @@ interface BuilderState<TEntity extends EntityRecord> {
   readonly mutates: ReadonlyMap<string, MutateRunner>;
 }
 
+function buildCommandSpec(
+  name: string,
+  kind: "query" | "mutate",
+  schema: SchemaSource<EntityRecord>,
+  description: string | undefined,
+  requireOpId: boolean,
+): TransportCommandSpec {
+  const inputSchema = extractJsonSchema(schema);
+  return {
+    name,
+    kind,
+    description,
+    inputSchema,
+    requireOpId,
+    argKeys: Object.keys(inputSchema.properties),
+  };
+}
+
 function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
   return {
     name: state.config.name,
@@ -149,17 +167,7 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
         : undefined;
       const nextQueries = new Map(state.queries);
       nextQueries.set(name, {
-        spec: () => {
-          const inputSchema = extractJsonSchema(def.filters);
-          return {
-            name,
-            kind: "query",
-            description: def.description,
-            inputSchema,
-            requireOpId: false,
-            argKeys: Object.keys(inputSchema.properties),
-          };
-        },
+        spec: () => buildCommandSpec(name, "query", def.filters as SchemaSource<EntityRecord>, def.description, false),
         accessor: {
           policy,
           priority: priorityFn ? (entity: EntityRecord): number => priorityFn(entity as TEntity) : undefined,
@@ -185,17 +193,7 @@ function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity
       if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
       const nextMutates = new Map(state.mutates);
       nextMutates.set(name, {
-        spec: () => {
-          const inputSchema = extractJsonSchema(def.args);
-          return {
-            name,
-            kind: "mutate",
-            description: def.description,
-            inputSchema,
-            requireOpId: def.requireOpId ?? false,
-            argKeys: Object.keys(inputSchema.properties),
-          };
-        },
+        spec: () => buildCommandSpec(name, "mutate", def.args as SchemaSource<EntityRecord>, def.description, def.requireOpId ?? false),
         invoke: (config, authz, queries, input, onProgress) => {
           const readRegistry = new Map<string, RegisteredQueryAccessor>();
           for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
```

```diff
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -69,10 +69,10 @@ dyffr/
 │   ├── store/                        # @dyffr/store — Optional BaselineStore polyfill + default CryptoProvider
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # Store interface, .bin ("DYFR" v1), scope.json (known_fields)
+│   │   │   ├── index.ts              # Store interface, .bin ("DYFR"/"DYFI" v1), scope.json (known_fields)
 │   │   │   ├── fs.ts                 # Local FS (0700/0600, O_EXCL+rename, verify-on-read)
-│   │   │   ├── secrets.ts            # Local 0600 $XDG_STATE_HOME CryptoProvider fallback
+│   │   │   ├── secrets.ts            # Local 0600 $XDG_STATE_HOME CryptoProvider + formatSecretHmac
 │   │   │   ├── lock.ts               # POSIX flock via bun:ffi (OS-branched libc suffix)
 │   │   │   └── memory.ts             # Ephemeral store for deterministic unit tests
 │   │   └── tests/
 │   │       └── store.test.ts         # O_EXCL atomicity, verify-on-read purge, flock eviction
@@ -94,7 +94,7 @@ dyffr/
 │   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
-│   │   │   ├── driver.ts             # DyffrDriver (resolveAuthz, fetch, fetchBaseline?, assertVisibility?, resolveScopeMeta?, mutate?, reconcile?)
+│   │   │   ├── driver.ts             # DriverReadHooks + DyffrDriver
 │   │   │   └── pipeline.ts           # Capability-gated (View, Baseline, Intent, Gate) runner
 │   │   └── tests/
 │   │       └── sdk.test.ts           # Full facade integration + ifNoneMatchCas fast path
@@ -158,7 +158,7 @@ dyffr/
  (@dyffr/cli, @dyffr/mcp ──▶ @dyffr/viewsig; @dyffr/merkle ──▶ @dyffr/codec;
   @dyffr/store ──▶ @dyffr/viewsig, @dyffr/codec;
   @dyffr/wal, @dyffr/gate ──▶ @dyffr/store, @dyffr/viewsig, @dyffr/codec;
-  @dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store, @dyffr/codec, @dyffr/viewsig;
+  @dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store, @dyffr/codec;
   examples/stateful-sqlite ──▶ @dyffr/codec, @dyffr/viewsig, @dyffr/cli, @dyffr/mcp)
 ```
```

**Check on `packages/sdk/src/index.ts` imports:** ensure `SchemaSource` is sorted before `UnimplementedError` (`AuthzIdentity`, `CodecError`, `CompiledEntityPolicy`, `EntityPolicyConfig`, `EntityRecord`, `SchemaSource`, `UnimplementedError`, `bindEntityPolicy`, `extractJsonSchema`, `validateWithSchema`). Everything else across `biome`, `tsc --noEmit`, `knip`, and `jscpd` aligns cleanly.

