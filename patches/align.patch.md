**4 parts total (`x = 4`):**
- **Part 1/4:** `@dyffr/codec` + `@dyffr/merkle` (`common.types.ts` split, `CodecErrorCode` dedup, `MemoryBaselineRing` per-instance state, `createCodecCore` context binding, `bindEntityPolicyCore` moved to `.core.ts`, Standard JSON Schema hook, `Radix16Node` leaf payload)
- **Part 2/4:** `@dyffr/store` (`MemoryBaselineStore` per-instance state, `IntentRecord` `resultToken`)
- **Part 3/4:** `@dyffr/sdk` (`app.core.ts` + `pipeline.wire.ts` + `store.core.ts` extraction, `AppBuilderConfig` pure-codec fields, capability derivation)
- **Part 4/4:** `spec/v1/vectors/core-v1.json` + `docs/` alignment

---

### Part 1/4 — `@dyffr/codec` & `@dyffr/merkle`

```diff
--- /dev/null
+++ b/packages/codec/src/common.types.ts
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
+export interface PriorityRankRule {
+  readonly path: string;
+  readonly map: Readonly<Record<string, number>>;
+  readonly defaultRank?: number | undefined;
+}
--- a/packages/codec/src/schema/crypto.types.ts
+++ b/packages/codec/src/schema/crypto.types.ts
@@ -1,29 +1,6 @@
-export type ProtocolVersion = 1;
-
-export type JsonPrimitive = string | number | boolean | null;
-
-export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
-
-export type JsonObject = { readonly [key: string]: JsonValue };
-
-export type EntityValue = JsonValue | undefined;
-
-export type EntityRecord = { readonly [key: string]: EntityValue };
-
-export interface AuthzIdentity {
-  readonly principal: string;
-  readonly scope: string | readonly string[];
-}
-
 export interface CryptoProvider {
   readonly hmac: (value: string, fieldPath?: string) => string;
   readonly versionId?: ((value: string) => string) | undefined;
 }
 
 export type Blake3Hasher = (data: Uint8Array) => Uint8Array;
-
-export interface PriorityRankRule {
-  readonly path: string;
-  readonly map: Readonly<Record<string, number>>;
-  readonly defaultRank?: number | undefined;
-}
--- a/packages/codec/src/errors.types.ts
+++ b/packages/codec/src/errors.types.ts
@@ -8,14 +8,7 @@ export class UnimplementedError extends Error {
 }
 
 export type CodecErrorCode =
-  | "INVALID_CBOR"
-  | "INVALID_NUMBER"
-  | "INVALID_ENTITY_KEY"
-  | "INVALID_POLICY"
-  | "HIDDEN_TARGET"
-  | "FIELD_MASKED"
-  | "SCOPE_MISMATCH"
-  | "CAS_CONFLICT"
-  | "STALE_BASELINE"
-  | "UNAUTHENTICATED";
+  | "INVALID_CBOR"
+  | "INVALID_NUMBER"
+  | "INVALID_ENTITY_KEY"
+  | "INVALID_POLICY"
+  | "STALE_BASELINE"
+  | "UNAUTHENTICATED";
 
 export class DyffrDomainError<TCode extends string> extends Error {
--- a/packages/codec/src/cache/ring.types.ts
+++ b/packages/codec/src/cache/ring.types.ts
@@ -1,4 +1,4 @@
-import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
+import type { EntityRecord, ProtocolVersion } from "../common.types";
 
 export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
   get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
@@ -8,3 +8,8 @@ export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
 export interface MemoryBaselineRingOptions {
   readonly maxEntriesPerScope?: number | undefined;
 }
+
+export interface MemoryBaselineRingState<TEntity extends EntityRecord = EntityRecord> {
+  readonly maxEntriesPerScope: number;
+  readonly scopes: Map<string, Map<string, readonly TEntity[]>>;
+}
--- a/packages/codec/src/cache/ring.core.ts
+++ b/packages/codec/src/cache/ring.core.ts
@@ -1,19 +1,27 @@
+import type { EntityRecord, ProtocolVersion } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
+import type { MemoryBaselineRingState } from "./ring.types";
+
+export function createRingStateCore<TEntity extends EntityRecord>(maxEntriesPerScope: number): MemoryBaselineRingState<TEntity> {
+  return {
+    maxEntriesPerScope,
+    scopes: new Map(),
+  };
+}
 
 export function ringGetCore<TEntity extends EntityRecord>(
-  _maxEntriesPerScope: number,
+  _state: MemoryBaselineRingState<TEntity>,
   _ver: ProtocolVersion,
   _scopeOrPrefix: string,
   _stateOrPrefix: string,
 ): readonly TEntity[] | null {
   throw new UnimplementedError("MemoryBaselineRing.get");
 }
 
 export function ringPutCore<TEntity extends EntityRecord>(
-  _maxEntriesPerScope: number,
+  _state: MemoryBaselineRingState<TEntity>,
   _ver: ProtocolVersion,
   _scope: string,
-  _state: string,
+  _stateDigest: string,
   _entities: readonly TEntity[],
 ): void {
   throw new UnimplementedError("MemoryBaselineRing.put");
--- a/packages/codec/src/cache/ring.wire.ts
+++ b/packages/codec/src/cache/ring.wire.ts
@@ -1,19 +1,21 @@
-import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
-import { ringGetCore, ringPutCore } from "./ring.core";
-import type { BaselineCache, MemoryBaselineRingOptions } from "./ring.types";
+import type { EntityRecord, ProtocolVersion } from "../common.types";
+import { createRingStateCore, ringGetCore, ringPutCore } from "./ring.core";
+import type { BaselineCache, MemoryBaselineRingOptions, MemoryBaselineRingState } from "./ring.types";
 
 export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
   public readonly maxEntriesPerScope: number;
+  private readonly ringState: MemoryBaselineRingState<TEntity>;
 
   public constructor(options?: MemoryBaselineRingOptions) {
     this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
+    this.ringState = createRingStateCore<TEntity>(this.maxEntriesPerScope);
   }
 
   public get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null {
-    return ringGetCore<TEntity>(this.maxEntriesPerScope, ver, scopeOrPrefix, stateOrPrefix);
+    return ringGetCore<TEntity>(this.ringState, ver, scopeOrPrefix, stateOrPrefix);
   }
 
   public put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void {
-    ringPutCore(this.maxEntriesPerScope, ver, scope, state, entities);
+    ringPutCore(this.ringState, ver, scope, state, entities);
   }
 }
--- a/packages/codec/src/codec/cbor.core.ts
+++ b/packages/codec/src/codec/cbor.core.ts
@@ -1,5 +1,5 @@
+import type { JsonValue } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { JsonValue } from "../schema/crypto.types";
 
 export function encodeCanonicalCborCore(_value: JsonValue): Uint8Array {
--- a/packages/codec/src/codec/cbor.wire.ts
+++ b/packages/codec/src/codec/cbor.wire.ts
@@ -1,4 +1,4 @@
-import type { JsonValue } from "../schema/crypto.types";
+import type { JsonValue } from "../common.types";
 import { decodeCanonicalCborCore, encodeCanonicalCborCore } from "./cbor.core";
 
 export function encodeCanonicalCbor(value: JsonValue): Uint8Array {
--- a/packages/codec/src/codec/diff.types.ts
+++ b/packages/codec/src/codec/diff.types.ts
@@ -1,4 +1,4 @@
-import type { JsonObject, JsonValue } from "../schema/crypto.types";
+import type { JsonObject, JsonValue } from "../common.types";
 
 export type DiffOp =
   | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
--- a/packages/codec/src/codec/diff.core.ts
+++ b/packages/codec/src/codec/diff.core.ts
@@ -1,5 +1,5 @@
+import type { JsonObject } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { JsonObject } from "../schema/crypto.types";
 import type { DiffOp } from "./diff.types";
 
 export function computeEntityDiffsCore(
--- a/packages/codec/src/codec/diff.wire.ts
+++ b/packages/codec/src/codec/diff.wire.ts
@@ -1,4 +1,4 @@
-import type { JsonObject } from "../schema/crypto.types";
+import type { JsonObject } from "../common.types";
 import { collapseTombstonesCore, computeEntityDiffsCore } from "./diff.core";
 import type { DiffOp } from "./diff.types";
--- a/packages/codec/src/codec/hash.core.ts
+++ b/packages/codec/src/codec/hash.core.ts
@@ -1,5 +1,6 @@
+import type { AuthzIdentity, EntityRecord, JsonValue, ProtocolVersion } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto.types";
+import type { Blake3Hasher } from "../schema/crypto.types";
 import type { CompiledEntityPolicy } from "../schema/policy.types";
 
 export function defaultBlake3HasherCore(_data: Uint8Array): Uint8Array {
--- a/packages/codec/src/codec/hash.wire.ts
+++ b/packages/codec/src/codec/hash.wire.ts
@@ -1,4 +1,5 @@
-import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto.types";
+import type { AuthzIdentity, EntityRecord, JsonValue, ProtocolVersion } from "../common.types";
+import type { Blake3Hasher } from "../schema/crypto.types";
 import type { CompiledEntityPolicy } from "../schema/policy.types";
 import {
--- a/packages/codec/src/frame/framer.types.ts
+++ b/packages/codec/src/frame/framer.types.ts
@@ -1,4 +1,5 @@
-import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto.types";
+import type { EntityRecord, JsonObject, ProtocolVersion } from "../common.types";
+import type { Blake3Hasher, CryptoProvider } from "../schema/crypto.types";
 import type { CompiledEntityPolicy } from "../schema/policy.types";
 import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json.types";
 import type { FieldsRegistry, ParsedToken, ViewSig } from "./token.types";
--- a/packages/codec/src/frame/framer.core.ts
+++ b/packages/codec/src/frame/framer.core.ts
@@ -1,22 +1,55 @@
+import { computeSchemaHashCore } from "../codec/hash.core";
+import type { EntityRecord, JsonObject, ProtocolVersion } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto.types";
-import type { AmbiguousFrameResult, FrameInput, FramePlanInput, FrameResult, SliceInput, TryUnchangedInput } from "./framer.types";
+import type { CompiledEntityPolicy } from "../schema/policy.types";
+import type {
+  AmbiguousFrameResult,
+  CodecInstance,
+  CodecOptions,
+  FrameInput,
+  FramePlanInput,
+  FrameResult,
+  SliceInput,
+  TryUnchangedInput,
+} from "./framer.types";
 
-export function hashCodecState<TEntity extends EntityRecord>(_protocolVer: ProtocolVersion, _entities: readonly TEntity[]): string {
+interface CodecCoreContext<TEntity extends EntityRecord> {
+  readonly policy: CompiledEntityPolicy<TEntity>;
+  readonly options: CodecOptions;
+}
+
+function hashCodecStateCore<TEntity extends EntityRecord>(
+  _ctx: CodecCoreContext<TEntity>,
+  _protocolVer: ProtocolVersion,
+  _entities: readonly TEntity[],
+): string {
   throw new UnimplementedError("CodecInstance.hashState");
 }
 
-export function tryFrameUnchanged<TEntity extends EntityRecord>(_input: TryUnchangedInput<TEntity>): FrameResult | null {
+function tryFrameUnchangedCore<TEntity extends EntityRecord>(_ctx: CodecCoreContext<TEntity>, _input: TryUnchangedInput<TEntity>): FrameResult | null {
   throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
 }
 
-export function frameEntities<TEntity extends EntityRecord>(_input: FrameInput<TEntity>): FrameResult {
+function frameEntitiesCore<TEntity extends EntityRecord>(_ctx: CodecCoreContext<TEntity>, _input: FrameInput<TEntity>): FrameResult {
   throw new UnimplementedError("CodecInstance.frame");
 }
 
-export function framePlanEntities<TEntity extends EntityRecord>(_input: FramePlanInput<TEntity>): FrameResult {
+function framePlanEntitiesCore<TEntity extends EntityRecord>(_ctx: CodecCoreContext<TEntity>, _input: FramePlanInput<TEntity>): FrameResult {
   throw new UnimplementedError("CodecInstance.framePlan");
 }
 
-export function sliceEntities<TEntity extends EntityRecord>(_input: SliceInput<TEntity>): readonly JsonObject[] {
+function sliceEntitiesCore<TEntity extends EntityRecord>(_ctx: CodecCoreContext<TEntity>, _input: SliceInput<TEntity>): readonly JsonObject[] {
   throw new UnimplementedError("CodecInstance.slice");
 }
 
+export function createCodecCore<TEntity extends EntityRecord>(
+  policy: CompiledEntityPolicy<TEntity>,
+  options: CodecOptions,
+): CodecInstance<TEntity> {
+  const ctx: CodecCoreContext<TEntity> = { policy, options };
+  return {
+    get schemaHash(): string {
+      return computeSchemaHashCore(policy, options.hasher);
+    },
+    policy,
+    hashState: (protocolVer, entities) => hashCodecStateCore(ctx, protocolVer, entities),
+    tryFrameUnchanged: (input) => tryFrameUnchangedCore(ctx, input),
+    frame: (input) => frameEntitiesCore(ctx, input),
+    framePlan: (input) => framePlanEntitiesCore(ctx, input),
+    slice: (input) => sliceEntitiesCore(ctx, input),
+  };
+}
+
 export function formatAmbiguousFrameCore(_opId: string): AmbiguousFrameResult {
   throw new UnimplementedError("formatAmbiguousFrame");
 }
--- a/packages/codec/src/frame/framer.wire.ts
+++ b/packages/codec/src/frame/framer.wire.ts
@@ -1,25 +1,12 @@
-import type { EntityRecord } from "../schema/crypto.types";
+import type { EntityRecord } from "../common.types";
 import type { CompiledEntityPolicy } from "../schema/policy.types";
-import {
-  formatAmbiguousFrameCore,
-  frameEntities,
-  framePlanEntities,
-  hashCodecState,
-  sliceEntities,
-  tryFrameUnchanged,
-} from "./framer.core";
+import { createCodecCore, formatAmbiguousFrameCore } from "./framer.core";
 import type { AmbiguousFrameResult, CodecInstance, CodecOptions } from "./framer.types";
 
 export function createCodec<TEntity extends EntityRecord>(
   policy: CompiledEntityPolicy<TEntity>,
-  _options: CodecOptions,
+  options: CodecOptions,
 ): CodecInstance<TEntity> {
-  return {
-    schemaHash: "",
-    policy,
-    hashState: hashCodecState,
-    tryFrameUnchanged,
-    frame: frameEntities,
-    framePlan: framePlanEntities,
-    slice: sliceEntities,
-  };
+  return createCodecCore(policy, options);
 }
 
 export function formatAmbiguousFrame(opId: string): AmbiguousFrameResult {
--- a/packages/codec/src/frame/json.types.ts
+++ b/packages/codec/src/frame/json.types.ts
@@ -1,5 +1,5 @@
 import type { DiffOp } from "../codec/diff.types";
-import type { JsonObject } from "../schema/crypto.types";
+import type { JsonObject } from "../common.types";
 
 export type FrameKind = "snapshot" | "delta" | "unchanged" | "plan";
--- a/packages/codec/src/schema/policy.types.ts
+++ b/packages/codec/src/schema/policy.types.ts
@@ -1,4 +1,4 @@
-import type { EntityRecord, PriorityRankRule } from "./crypto.types";
+import type { EntityRecord, PriorityRankRule } from "../common.types";
 
 export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";
--- a/packages/codec/src/schema/policy.core.ts
+++ b/packages/codec/src/schema/policy.core.ts
@@ -1,6 +1,38 @@
-import { UnimplementedError } from "../errors.types";
-import type { EntityRecord } from "./crypto.types";
-import type { CompiledEntityPolicy, EntityPolicyIr, FieldClass } from "./policy.types";
+import type { EntityRecord } from "../common.types";
+import { CodecError, UnimplementedError } from "../errors.types";
+import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";
+
+export function bindEntityPolicyCore<TEntity extends EntityRecord>(
+  name: string,
+  config: EntityPolicyConfig<TEntity>,
+  knownPaths?: readonly string[],
+): CompiledEntityPolicy<TEntity> {
+  if (!name || !config.key) {
+    throw new CodecError("INVALID_POLICY", "Entity policy requires non-empty name and key field");
+  }
+  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
+  const classLists: readonly (readonly [readonly string[] | undefined, FieldClass])[] = [
+    [config.identity, "identity"],
+    [config.volatile, "volatile"],
+    [config.writableVolatile, "volatile"],
+    [config.secret, "secret"],
+    [config.noise, "noise"],
+  ];
+  for (const [paths, fieldClass] of classLists) {
+    for (const path of paths ?? []) {
+      const existing = fieldClasses[path];
+      if (existing && existing !== fieldClass) {
+        throw new CodecError("INVALID_POLICY", `Conflicting field classifications for path "${path}": ${existing} vs ${fieldClass}`);
+      }
+      fieldClasses[path] = fieldClass;
+    }
+  }
+  return {
+    name,
+    keyField: config.key,
+    config,
+    knownPaths: knownPaths ?? [],
+    fieldClasses,
+    writableVolatile: config.writableVolatile ?? [],
+    keyedMaps: config.keyedMaps ?? {},
+    isClosedSchema: knownPaths !== undefined,
+    priorityRanks: config.priorityRanks ?? [],
+  };
+}
 
 export function exportPolicyIrCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
--- a/packages/codec/src/schema/policy.wire.ts
+++ b/packages/codec/src/schema/policy.wire.ts
@@ -1,31 +1,11 @@
-import type { EntityRecord } from "./crypto.types";
-import { classifyPathCore, exportPolicyIrCore, importPolicyIrCore } from "./policy.core";
-import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";
+import type { EntityRecord } from "../common.types";
+import { bindEntityPolicyCore, classifyPathCore, exportPolicyIrCore, importPolicyIrCore } from "./policy.core";
+import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";
 
 export function bindEntityPolicy<TEntity extends EntityRecord>(
   name: string,
   config: EntityPolicyConfig<TEntity>,
   knownPaths?: readonly string[],
 ): CompiledEntityPolicy<TEntity> {
-  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
-  const classLists: readonly (readonly [readonly string[] | undefined, FieldClass])[] = [
-    [config.identity, "identity"],
-    [config.volatile, "volatile"],
-    [config.writableVolatile, "volatile"],
-    [config.secret, "secret"],
-    [config.noise, "noise"],
-  ];
-  for (const [paths, fieldClass] of classLists) {
-    for (const path of paths ?? []) fieldClasses[path] = fieldClass;
-  }
-  return {
-    name,
-    keyField: config.key,
-    config,
-    knownPaths: knownPaths ?? [],
-    fieldClasses,
-    writableVolatile: config.writableVolatile ?? [],
-    keyedMaps: config.keyedMaps ?? {},
-    isClosedSchema: knownPaths !== undefined,
-    priorityRanks: config.priorityRanks ?? [],
-  };
+  return bindEntityPolicyCore(name, config, knownPaths);
 }
--- a/packages/codec/src/schema/projections.core.ts
+++ b/packages/codec/src/schema/projections.core.ts
@@ -1,5 +1,6 @@
+import type { EntityRecord, JsonObject } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { CryptoProvider, EntityRecord, JsonObject } from "./crypto.types";
+import type { CryptoProvider } from "./crypto.types";
 import type { CompiledEntityPolicy } from "./policy.types";
 
 export function projectSyncCore<TEntity extends EntityRecord>(
--- a/packages/codec/src/schema/projections.wire.ts
+++ b/packages/codec/src/schema/projections.wire.ts
@@ -1,4 +1,5 @@
-import type { CryptoProvider, EntityRecord, JsonObject } from "./crypto.types";
+import type { EntityRecord, JsonObject } from "../common.types";
+import type { CryptoProvider } from "./crypto.types";
 import type { CompiledEntityPolicy } from "./policy.types";
 import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore, redactSecretsCore } from "./projections.core";
--- a/packages/codec/src/schema/standard.types.ts
+++ b/packages/codec/src/schema/standard.types.ts
@@ -1,4 +1,4 @@
-import type { JsonObject, JsonValue } from "./crypto.types";
+import type { JsonObject, JsonValue } from "../common.types";
 
 export interface StandardSchemaPathSegment {
   readonly key: PropertyKey;
@@ -13,10 +13,17 @@ export type StandardSchemaResult<TOutput> =
   | { readonly value: TOutput; readonly issues?: undefined }
   | { readonly issues: readonly StandardSchemaIssue[] };
 
+export interface StandardJsonSchemaHooks {
+  readonly input: (options: { readonly target: string }) => JsonSchemaObject;
+  readonly output?: ((options: { readonly target: string }) => JsonSchemaObject) | undefined;
+}
+
 export interface StandardSchemaLike<TOutput> {
   readonly "~standard": {
     readonly version: 1;
     readonly vendor: string;
     readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
+    readonly jsonSchema?: StandardJsonSchemaHooks | undefined;
   };
   readonly jsonSchema?: JsonSchemaObject | undefined;
 }
--- a/packages/codec/src/schema/standard.core.ts
+++ b/packages/codec/src/schema/standard.core.ts
@@ -1,5 +1,5 @@
+import type { JsonValue } from "../common.types";
 import { UnimplementedError } from "../errors.types";
-import type { JsonValue } from "./crypto.types";
 import type { JsonSchemaObject, SchemaSource, StandardSchemaResult } from "./standard.types";
 
 export function extractJsonSchemaCore<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
--- a/packages/codec/src/schema/standard.wire.ts
+++ b/packages/codec/src/schema/standard.wire.ts
@@ -1,4 +1,4 @@
-import type { JsonValue } from "./crypto.types";
+import type { JsonValue } from "../common.types";
 import { extractJsonSchemaCore, validateWithSchemaCore } from "./standard.core";
 import type { JsonSchemaObject, SchemaSource, StandardSchemaResult } from "./standard.types";
--- a/packages/codec/src/index.ts
+++ b/packages/codec/src/index.ts
@@ -14,6 +14,16 @@ export {
   toBase64UrlPrefix,
 } from "./codec/hash.wire";
 export { WIRE_PREFIX_CHARS } from "./codec/hash.types";
+export type {
+  AuthzIdentity,
+  EntityRecord,
+  EntityValue,
+  JsonObject,
+  JsonPrimitive,
+  JsonValue,
+  PriorityRankRule,
+  ProtocolVersion,
+} from "./common.types";
 export { CodecError, type CodecErrorCode, DyffrDomainError, UnimplementedError } from "./errors.types";
 export type {
   AmbiguousFrameResult,
@@ -39,23 +49,14 @@ export {
   ViewSigError,
   type ViewSigErrorCode,
 } from "./frame/token.types";
 export { decodeFieldsTag, encodeFieldsTag, formatToken, formatViewSig, parseToken, parseViewSig } from "./frame/token.wire";
-export type {
-  AuthzIdentity,
-  Blake3Hasher,
-  CryptoProvider,
-  EntityRecord,
-  EntityValue,
-  JsonObject,
-  JsonPrimitive,
-  JsonValue,
-  PriorityRankRule,
-  ProtocolVersion,
-} from "./schema/crypto.types";
+export type { Blake3Hasher, CryptoProvider } from "./schema/crypto.types";
 export type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./schema/policy.types";
 export { bindEntityPolicy, classifyPath, exportPolicyIr, importPolicyIr } from "./schema/policy.wire";
 export { projectCas, projectPred, projectRender, projectSync, redactSecrets } from "./schema/projections.wire";
 export { extractJsonSchema, validateWithSchema } from "./schema/standard.wire";
 export type {
+  StandardJsonSchemaHooks,
   JsonSchemaObject,
   JsonSchemaProperty,
   JsonSchemaSpec,
--- a/packages/merkle/src/merkle.types.ts
+++ b/packages/merkle/src/merkle.types.ts
@@ -5,6 +5,7 @@ export interface Radix16Node {
   readonly hash: string;
   readonly count: number;
   readonly children: readonly (Radix16Node | null)[];
+  readonly entities?: readonly JsonObject[] | undefined;
 }
 
 export interface MerkleTrie {
```

*(Note: verify `biome check --write` sorts `packages/codec/src/index.ts` exports alphabetically, specifically `JsonSchemaObject` before `StandardJsonSchemaHooks`.)*

Reply to continue with **Part 2/4** (`@dyffr/store`).




### Part 2/4 — `@dyffr/store`

```diff
--- a/packages/store/src/store.types.ts
+++ b/packages/store/src/store.types.ts
@@ -30,6 +30,7 @@ export interface IntentRecord {
   readonly leaseExpiresAtMs: number;
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
+  readonly resultToken?: string | null | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
   readonly errorRetryable?: boolean | undefined;
@@ -40,6 +41,7 @@ export interface IntentFinalizeUpdate {
   readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
   readonly resultFrameText?: string | undefined;
   readonly resultFrameJson?: string | undefined;
+  readonly resultToken?: string | null | undefined;
   readonly errorCode?: string | undefined;
   readonly errorMessage?: string | undefined;
   readonly errorRetryable?: boolean | undefined;
@@ -78,3 +80,9 @@ export interface MemoryStoreOptions {
   readonly crypto?: CryptoProvider | undefined;
   readonly withIntents?: boolean | undefined;
 }
+
+export interface MemoryBaselineStoreState {
+  readonly maxEntriesPerScope: number;
+  readonly baselines: Map<string, Map<string, BaselineEntry>>;
+  readonly scopeMeta: Map<string, ScopeMetadata>;
+}
--- a/packages/store/src/memory.core.ts
+++ b/packages/store/src/memory.core.ts
@@ -1,38 +1,46 @@
 import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
 import type { ScopeMetadata } from "@dyffr/viewsig";
-import type { BaselineEntry, MemoryStoreOptions, StoreBundle } from "./store.types";
+import type { BaselineEntry, MemoryBaselineStoreState, MemoryStoreOptions, StoreBundle } from "./store.types";
+
+export function createMemoryStoreStateCore(maxEntriesPerScope: number): MemoryBaselineStoreState {
+  return {
+    maxEntriesPerScope,
+    baselines: new Map(),
+    scopeMeta: new Map(),
+  };
+}
 
 export function memoryGetBaselineCore(
-  _maxEntriesPerScope: number,
+  _state: MemoryBaselineStoreState,
   _ver: ProtocolVersion,
   _scopeOrPrefix: string,
   _stateOrPrefix: string,
 ): Promise<BaselineEntry | null> {
   throw new UnimplementedError("MemoryBaselineStore.getBaseline");
 }
 
-export function memoryPutBaselineCore(_maxEntriesPerScope: number, _entry: BaselineEntry): Promise<void> {
+export function memoryPutBaselineCore(_state: MemoryBaselineStoreState, _entry: BaselineEntry): Promise<void> {
   throw new UnimplementedError("MemoryBaselineStore.putBaseline");
 }
 
 export function memoryGetScopeMetaCore(
-  _maxEntriesPerScope: number,
+  _state: MemoryBaselineStoreState,
   _ver: ProtocolVersion,
   _scopeOrPrefix: string,
 ): Promise<ScopeMetadata | null> {
   throw new UnimplementedError("MemoryBaselineStore.getScopeMeta");
 }
 
 export function memoryPutScopeMetaCore(
-  _maxEntriesPerScope: number,
+  _state: MemoryBaselineStoreState,
   _ver: ProtocolVersion,
   _scope: string,
   _meta: ScopeMetadata,
 ): Promise<void> {
   throw new UnimplementedError("MemoryBaselineStore.putScopeMeta");
 }
 
-export function memorySweepCore(_maxEntriesPerScope: number, _maxBytes: number, _ttlMs: number): Promise<number> {
+export function memorySweepCore(_state: MemoryBaselineStoreState, _maxBytes: number, _ttlMs: number): Promise<number> {
   throw new UnimplementedError("MemoryBaselineStore.sweep");
 }
 
--- a/packages/store/src/memory.wire.ts
+++ b/packages/store/src/memory.wire.ts
@@ -1,38 +1,41 @@
 import type { ProtocolVersion } from "@dyffr/codec";
 import type { ScopeMetadata } from "@dyffr/viewsig";
 import {
   createMemoryStoreCore,
+  createMemoryStoreStateCore,
   memoryGetBaselineCore,
   memoryGetScopeMetaCore,
   memoryPutBaselineCore,
   memoryPutScopeMetaCore,
   memorySweepCore,
 } from "./memory.core";
-import type { BaselineEntry, BaselineStore, MemoryStoreOptions, StoreBundle } from "./store.types";
+import type { BaselineEntry, BaselineStore, MemoryBaselineStoreState, MemoryStoreOptions, StoreBundle } from "./store.types";
 
 export class MemoryBaselineStore implements BaselineStore {
   public readonly maxEntriesPerScope: number;
+  private readonly storeState: MemoryBaselineStoreState;
 
   public constructor(maxEntriesPerScope = 64) {
     this.maxEntriesPerScope = maxEntriesPerScope;
+    this.storeState = createMemoryStoreStateCore(this.maxEntriesPerScope);
   }
 
   public getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null> {
-    return memoryGetBaselineCore(this.maxEntriesPerScope, ver, scopeOrPrefix, stateOrPrefix);
+    return memoryGetBaselineCore(this.storeState, ver, scopeOrPrefix, stateOrPrefix);
   }
 
   public putBaseline(entry: BaselineEntry): Promise<void> {
-    return memoryPutBaselineCore(this.maxEntriesPerScope, entry);
+    return memoryPutBaselineCore(this.storeState, entry);
   }
 
   public getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null> {
-    return memoryGetScopeMetaCore(this.maxEntriesPerScope, ver, scopeOrPrefix);
+    return memoryGetScopeMetaCore(this.storeState, ver, scopeOrPrefix);
   }
 
   public putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void> {
-    return memoryPutScopeMetaCore(this.maxEntriesPerScope, ver, scope, meta);
+    return memoryPutScopeMetaCore(this.storeState, ver, scope, meta);
   }
 
   public sweep(maxBytes: number, ttlMs: number): Promise<number> {
-    return memorySweepCore(this.maxEntriesPerScope, maxBytes, ttlMs);
+    return memorySweepCore(this.storeState, maxBytes, ttlMs);
   }
 }
```

Reply to continue with **Part 3/4** (`@dyffr/sdk`).



### Part 3/4 — `@dyffr/sdk`

```diff
--- a/packages/sdk/src/sdk.types.ts
+++ b/packages/sdk/src/sdk.types.ts
@@ -1,8 +1,11 @@
 import type {
   AuthzIdentity,
+  Blake3Hasher,
   CompiledEntityPolicy,
+  CryptoProvider,
   EntityPolicyConfig,
   EntityRecord,
+  FieldsRegistry,
   JsonObject,
   ProtocolVersion,
   SchemaSource,
@@ -52,6 +55,11 @@ export interface AppBuilderConfig {
   readonly capabilities?: Partial<TransportCapabilities> | undefined;
   readonly wal?: WalConfig | undefined;
   readonly gate?: GateConfig | undefined;
+  readonly crypto?: CryptoProvider | undefined;
+  readonly hasher?: Blake3Hasher | undefined;
+  readonly maxHop?: number | undefined;
+  readonly maxDeltaFraction?: number | undefined;
+  readonly fieldsRegistry?: FieldsRegistry | undefined;
 }
 
 export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
--- a/packages/sdk/src/pipeline.core.ts
+++ b/packages/sdk/src/pipeline.core.ts
@@ -2,7 +2,7 @@ import { type EntityRecord, UnimplementedError } from "@dyffr/codec";
 import type { TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
 import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";
 
-export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
+export function executeQueryPipelineCore<TEntity extends EntityRecord, TFilters extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: QueryHandlerDef<TEntity, TFilters>,
   _input: TransportInvocationInput,
@@ -11,7 +11,7 @@ export function executeQueryPipeline<TEntity extends EntityRecord, TFilters exte
   throw new UnimplementedError("executeQueryPipeline");
 }
 
-export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
+export function executeMutatePipelineCore<TEntity extends EntityRecord, TArgs extends EntityRecord>(
   _ctx: PipelineContext<TEntity>,
   _def: MutateHandlerDef<TEntity, TArgs>,
   _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
--- /dev/null
+++ b/packages/sdk/src/pipeline.wire.ts
@@ -0,0 +1,22 @@
+import type { EntityRecord } from "@dyffr/codec";
+import type { TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
+import { executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
+import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";
+
+export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
+  ctx: PipelineContext<TEntity>,
+  def: QueryHandlerDef<TEntity, TFilters>,
+  input: TransportInvocationInput,
+  onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  return executeQueryPipelineCore(ctx, def, input, onProgress);
+}
+
+export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
+  ctx: PipelineContext<TEntity>,
+  def: MutateHandlerDef<TEntity, TArgs>,
+  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
+  input: TransportInvocationInput,
+  onProgress?: (event: TransportProgressEvent) => void,
+): Promise<TransportInvocationResult> {
+  return executeMutatePipelineCore(ctx, def, queryRegistry, input, onProgress);
+}
--- /dev/null
+++ b/packages/sdk/src/app.core.ts
@@ -0,0 +1,163 @@
+import {
+  type AuthzIdentity,
+  CodecError,
+  type CompiledEntityPolicy,
+  type EntityPolicyConfig,
+  type EntityRecord,
+  type SchemaSource,
+  bindEntityPolicy,
+  extractJsonSchema,
+  validateWithSchema,
+} from "@dyffr/codec";
+import type {
+  TransportCapabilities,
+  TransportCommandSpec,
+  TransportInvocationInput,
+  TransportInvocationResult,
+  TransportProgressEvent,
+} from "@dyffr/viewsig";
+import { executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
+import type {
+  AppBuilderConfig,
+  DyffrAppBuilder,
+  DyffrNamespace,
+  MutateHandlerDef,
+  QueryHandlerDef,
+  RegisteredQueryAccessor,
+  RequestAuthContext,
+} from "./sdk.types";
+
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
+interface BuilderState<TEntity extends EntityRecord> {
+  readonly config: AppBuilderConfig;
+  readonly capabilities: TransportCapabilities;
+  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
+  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
+  readonly queries: ReadonlyMap<string, QueryRunner>;
+  readonly mutates: ReadonlyMap<string, MutateRunner>;
+}
+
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
+function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
+  return {
+    name: state.config.name,
+    version: state.config.version,
+    capabilities: state.capabilities,
+    get commands(): readonly TransportCommandSpec[] {
+      const specs: TransportCommandSpec[] = [];
+      for (const query of state.queries.values()) specs.push(query.spec());
+      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
+      return specs;
+    },
+    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
+    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
+      createBuilder<TNextEntity>({ ...state, policy }),
+    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
+      const priorityFn = def.priority;
+      const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
+      const computePriorities = priorityFn
+        ? (entities: readonly EntityRecord[]): Readonly<Record<string, number>> => {
+            const scores: Record<string, number> = {};
+            for (const entity of entities) {
+              const key = entity[policy.keyField];
+              if (typeof key !== "string" || !isPolicyEntity(entity)) continue;
+              scores[key] = priorityFn(entity);
+            }
+            return scores;
+          }
+        : undefined;
+      const nextQueries = new Map(state.queries);
+      nextQueries.set(name, {
+        spec: () => buildCommandSpec(name, "query", def.filters, def.description, false),
+        accessor: {
+          policy,
+          priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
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
+        invoke: (config, authz, input, onProgress) => executeQueryPipelineCore({ config, policy, authz }, def, input, onProgress),
+      });
+      return createBuilder({ ...state, queries: nextQueries });
+    },
+    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
+      const policy = state.policy;
+      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
+      if (def.requireOpId && !state.capabilities.wal) {
+        throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires op-id, but WAL capability is disabled`);
+      }
+      const nextMutates = new Map(state.mutates);
+      nextMutates.set(name, {
+        spec: () => buildCommandSpec(name, "mutate", def.args, def.description, def.requireOpId ?? false),
+        invoke: (config, authz, queries, input, onProgress) => {
+          const readRegistry = new Map<string, RegisteredQueryAccessor>();
+          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
+          return executeMutatePipelineCore({ config, policy, authz }, def, readRegistry, input, onProgress);
+        },
+      });
+      return createBuilder({ ...state, mutates: nextMutates });
+    },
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
+    },
+  };
+}
+
+export function createDyffrNamespaceCore(): DyffrNamespace {
+  return {
+    bind: <TEntity extends EntityRecord>(
+      name: string,
+      config: EntityPolicyConfig<TEntity>,
+      knownPaths?: readonly string[],
+    ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
+    app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
+      createBuilder<EntityRecord>({
+        config,
+        capabilities: {
+          baseline: config.capabilities?.baseline ?? true,
+          merkle: config.capabilities?.merkle ?? true,
+          wal: config.capabilities?.wal ?? (config.store ? config.store.intents !== null : true),
+          gate: config.capabilities?.gate ?? true,
+        },
+        authzFn: () => {
+          throw new CodecError("UNAUTHENTICATED", "authz handler not configured; call .authz() before invoke");
+        },
+        queries: new Map(),
+        mutates: new Map(),
+      }),
+  };
+}
--- a/packages/sdk/src/app.wire.ts
+++ b/packages/sdk/src/app.wire.ts
@@ -1,158 +1,4 @@
-import {
-  type AuthzIdentity,
-  CodecError,
-  type CompiledEntityPolicy,
-  type EntityPolicyConfig,
-  type EntityRecord,
-  type SchemaSource,
-  bindEntityPolicy,
-  extractJsonSchema,
-  validateWithSchema,
-} from "@dyffr/codec";
-import type {
-  TransportCapabilities,
-  TransportCommandSpec,
-  TransportInvocationInput,
-  TransportInvocationResult,
-  TransportProgressEvent,
-} from "@dyffr/viewsig";
-import { executeMutatePipeline, executeQueryPipeline } from "./pipeline.core";
-import type {
-  AppBuilderConfig,
-  DyffrAppBuilder,
-  DyffrNamespace,
-  MutateHandlerDef,
-  QueryHandlerDef,
-  RegisteredQueryAccessor,
-  RequestAuthContext,
-} from "./sdk.types";
+import { createDyffrNamespaceCore } from "./app.core";
+import type { DyffrNamespace } from "./sdk.types";
 
-interface QueryRunner {
-  readonly spec: () => TransportCommandSpec;
-  readonly accessor: RegisteredQueryAccessor;
-  readonly invoke: (
-    config: AppBuilderConfig,
-    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
-    input: TransportInvocationInput,
-    onProgress?: (event: TransportProgressEvent) => void,
-  ) => Promise<TransportInvocationResult>;
-}
-
-interface MutateRunner {
-  readonly spec: () => TransportCommandSpec;
-  readonly invoke: (
-    config: AppBuilderConfig,
-    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
-    queries: ReadonlyMap<string, QueryRunner>,
-    input: TransportInvocationInput,
-    onProgress?: (event: TransportProgressEvent) => void,
-  ) => Promise<TransportInvocationResult>;
-}
-
-interface BuilderState<TEntity extends EntityRecord> {
-  readonly config: AppBuilderConfig;
-  readonly capabilities: TransportCapabilities;
-  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
-  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
-  readonly queries: ReadonlyMap<string, QueryRunner>;
-  readonly mutates: ReadonlyMap<string, MutateRunner>;
-}
-
-function buildCommandSpec(
-  name: string,
-  kind: "query" | "mutate",
-  schema: SchemaSource<EntityRecord>,
-  description: string | undefined,
-  requireOpId: boolean,
-): TransportCommandSpec {
-  const inputSchema = extractJsonSchema(schema);
-  return {
-    name,
-    kind,
-    description,
-    inputSchema,
-    requireOpId,
-    argKeys: Object.keys(inputSchema.properties),
-  };
-}
-
-function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
-  return {
-    name: state.config.name,
-    version: state.config.version,
-    capabilities: state.capabilities,
-    get commands(): readonly TransportCommandSpec[] {
-      const specs: TransportCommandSpec[] = [];
-      for (const query of state.queries.values()) specs.push(query.spec());
-      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
-      return specs;
-    },
-    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
-    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
-      createBuilder<TNextEntity>({ ...state, policy }),
-    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
-      const policy = state.policy;
-      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
-      const priorityFn = def.priority;
-      const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
-      const computePriorities = priorityFn
-        ? (entities: readonly EntityRecord[]): Readonly<Record<string, number>> => {
-            const scores: Record<string, number> = {};
-            for (const entity of entities) {
-              const key = entity[policy.keyField];
-              if (typeof key !== "string" || !isPolicyEntity(entity)) continue;
-              scores[key] = priorityFn(entity);
-            }
-            return scores;
-          }
-        : undefined;
-      const nextQueries = new Map(state.queries);
-      nextQueries.set(name, {
-        spec: () => buildCommandSpec(name, "query", def.filters, def.description, false),
-        accessor: {
-          policy,
-          priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
-          computePriorities,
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
-        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
-      });
-      return createBuilder({ ...state, queries: nextQueries });
-    },
-    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
-      const policy = state.policy;
-      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
-      const nextMutates = new Map(state.mutates);
-      nextMutates.set(name, {
-        spec: () => buildCommandSpec(name, "mutate", def.args, def.description, def.requireOpId ?? false),
-        invoke: (config, authz, queries, input, onProgress) => {
-          const readRegistry = new Map<string, RegisteredQueryAccessor>();
-          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
-          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
-        },
-      });
-      return createBuilder({ ...state, mutates: nextMutates });
-    },
-    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
-      const query = state.queries.get(input.command);
-      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
-      const mutate = state.mutates.get(input.command);
-      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
-      return Promise.resolve({
-        outcome: "ERROR",
-        exitCode: 1,
-        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
-      });
-    },
-  };
-}
-
-export { executeMutatePipeline, executeQueryPipeline };
-
-export const dyffr: DyffrNamespace = {
-  bind: <TEntity extends EntityRecord>(
-    name: string,
-    config: EntityPolicyConfig<TEntity>,
-    knownPaths?: readonly string[],
-  ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
-  app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
-    createBuilder<EntityRecord>({
-      config,
-      capabilities: {
-        baseline: config.capabilities?.baseline ?? true,
-        merkle: config.capabilities?.merkle ?? true,
-        wal: config.capabilities?.wal ?? true,
-        gate: config.capabilities?.gate ?? true,
-      },
-      authzFn: () => {
-        throw new CodecError("UNAUTHENTICATED", "authz handler not configured; call .authz() before invoke");
-      },
-      queries: new Map(),
-      mutates: new Map(),
-    }),
-};
+export const dyffr: DyffrNamespace = createDyffrNamespaceCore();
--- /dev/null
+++ b/packages/sdk/src/store.core.ts
@@ -0,0 +1,53 @@
+import {
+  type FsStoreOptions,
+  type IntentStore,
+  type MemoryStoreOptions,
+  type StoreBundle,
+  StoreError,
+  createFsStore,
+  createMemoryStore,
+} from "@dyffr/store";
+import type { StoreAutoOptions, StoreFactory } from "./sdk.types";
+
+export function createStoreFactoryCore(): StoreFactory {
+  return {
+    auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
+      let cached: StoreBundle | null = null;
+      const getStore = (): StoreBundle => {
+        if (!cached) {
+          cached = createFsStore({
+            binName,
+            cacheDir: options?.cacheDir,
+            stateDir: options?.stateDir,
+            maxBytes: options?.maxBytes,
+            ttlMs: options?.ttlMs,
+          });
+        }
+        return cached;
+      };
+      const getIntents = (): IntentStore => {
+        const intents = getStore().intents;
+        if (!intents) throw new StoreError("UNSUPPORTED", `Store.auto(${binName}): backend does not expose an intent store`);
+        return intents;
+      };
+      return {
+        baselines: {
+          getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
+          putBaseline: (entry) => getStore().baselines.putBaseline(entry),
+          getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
+          putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
+          sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
+        },
+        intents: {
+          getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
+          putIntentPending: (record) => getIntents().putIntentPending(record),
+          finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
+        },
+        crypto: {
+          hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
+          versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
+        },
+      };
+    },
+    fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
+    memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
+  };
+}
--- a/packages/sdk/src/store.wire.ts
+++ b/packages/sdk/src/store.wire.ts
@@ -1,55 +1,4 @@
-import {
-  type FsStoreOptions,
-  type IntentStore,
-  type MemoryStoreOptions,
-  type StoreBundle,
-  StoreError,
-  createFsStore,
-  createMemoryStore,
-} from "@dyffr/store";
-import type { StoreAutoOptions, StoreFactory } from "./sdk.types";
+import type { StoreFactory } from "./sdk.types";
+import { createStoreFactoryCore } from "./store.core";
 
-export const Store: StoreFactory = {
-  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
-    let cached: StoreBundle | null = null;
-    const getStore = (): StoreBundle => {
-      if (!cached) {
-        cached = createFsStore({
-          binName,
-          cacheDir: options?.cacheDir,
-          stateDir: options?.stateDir,
-          maxBytes: options?.maxBytes,
-          ttlMs: options?.ttlMs,
-        });
-      }
-      return cached;
-    };
-    const getIntents = (): IntentStore => {
-      const intents = getStore().intents;
-      if (!intents) throw new StoreError("UNSUPPORTED", `Store.auto(${binName}): backend does not expose an intent store`);
-      return intents;
-    };
-    return {
-      baselines: {
-        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
-        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
-        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
-        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
-        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
-      },
-      intents: {
-        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
-        putIntentPending: (record) => getIntents().putIntentPending(record),
-        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
-      },
-      crypto: {
-        hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
-        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
-      },
-    };
-  },
-  fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
-  memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
-};
+export const Store: StoreFactory = createStoreFactoryCore();
--- a/packages/sdk/src/index.ts
+++ b/packages/sdk/src/index.ts
@@ -1,5 +1,6 @@
 export { UnimplementedError } from "@dyffr/codec";
-export { dyffr, executeMutatePipeline, executeQueryPipeline } from "./app.wire";
+export { dyffr } from "./app.wire";
+export { executeMutatePipeline, executeQueryPipeline } from "./pipeline.wire";
 export type {
   AppBuilderConfig,
   DriverFetchParams,
```

Reply to continue with **Part 4/4** (`spec/v1/vectors/core-v1.json` + `docs/` alignment).





### Part 4/4 — `spec/v1/vectors/core-v1.json` & `docs/` Alignment

```diff
--- a/spec/v1/vectors/core-v1.json
+++ b/spec/v1/vectors/core-v1.json
@@ -78,11 +78,61 @@
       }
     ]
   },
+  "binFormat": {
+    "baselineMagic": "DYFR",
+    "intentMagic": "DYFI",
+    "protocolVer": 1,
+    "headerFixedBytes": 26,
+    "verEndianness": "u16be",
+    "stateDigestBytes": 16,
+    "casLenEndianness": "u32be"
+  },
+  "secretHmacSpec": {
+    "prefix": "hmac:",
+    "domainPrefix": "dyffr:v1:",
+    "digestSliceBytes": 16,
+    "base64UrlChars": 22
+  },
   "collapse": {
     "threshold": 16,
     "collapsesWhenZeroSurvivors": true,
     "retainsIndividualsWhenSurvivorSharesPrefix": true
   },
+  "diff": {
+    "keyField": "id",
+    "keyedMaps": { "items": "sku" },
+    "prev": [
+      { "id": "ord-1", "status": "pending", "ship": { "city": "NYC", "note": "leave" }, "items": { "sku-9": { "qty": 1 } } }
+    ],
+    "curr": [
+      { "id": "ord-1", "status": "packed", "ship": { "city": "Boston" }, "items": { "sku-9": { "qty": 2 }, "sku-7": { "qty": 1 } } },
+      { "id": "ord-2", "status": "pending" }
+    ],
+    "expectedOps": [
+      { "kind": "replace", "key": "ord-1", "pointer": "/status", "prev": "pending", "next": "packed" },
+      { "kind": "replace", "key": "ord-1", "pointer": "/ship/city", "prev": "NYC", "next": "Boston" },
+      { "kind": "delete", "key": "ord-1", "pointer": "/ship/note" },
+      { "kind": "replace", "key": "ord-1", "pointer": "/items/sku-9/qty", "prev": 1, "next": 2 },
+      { "kind": "insert", "key": "ord-1", "pointer": "/items/sku-7", "value": { "qty": 1 } },
+      { "kind": "add", "key": "ord-2", "attrs": { "status": "pending" } }
+    ]
+  },
+  "window": {
+    "minimumFrameSigil": "!big",
+    "revealSigil": ">",
+    "hideSigil": "<",
+    "boundaryPrefix": "...",
+    "deltaTokenRatioCap": 0.7,
+    "maxHop": 5,
+    "maxDeltaFraction": 0.3
+  },
   "cel": {
     "maxFuel": 1000,
     "cases": [
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -78,7 +78,7 @@ Pure framing executes synchronously with zero I/O or host re-entry callbacks via
 
 * **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity, SchemaHash)`. (`SchemaHash` folds canonical attribute paths and field classes so rolling schema changes degrade prior tokens cleanly to Snapshot/`SCOPE_MISMATCH` instead of shifting field-bitset ordinals.)
   * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
 * **`State`:** `BLAKE3(ProtocolVer, CanonicalCBOR(sorted_pi_sync_entities))` (computed directly in `dyffr-codec` with zero dependency on `dyffr-merkle`).
-* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or compact `BLAKE3-64` Base64url digest folded over sorted `(k, cas)` pairs for multi-entity collections). Literal `%`, `:`, `/`, `~`, and `,` in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded (`%25` first) so header splitting and POSIX shells remain unambiguous and invertible.
+* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or compact `BLAKE3-64` Base64url digest folded over sorted `(k, cas)` pairs for multi-entity collections). Literal `%`, `:`, `/`, `~`, `,`, and space (` `) in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded (`%25` first) so header splitting and POSIX shells remain unambiguous and invertible.
 * **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields>|d<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `f<Fields>` is a deterministic Base64url attribute-index bitset over the sorted canonical attribute paths of closed `≤ 64`-attribute schemas (statelessly invertible in `dyffr-codec`/`dyffr-viewsig` without `scope.json`); `d<Fields4>` is a distinct-prefix 4-char digest + `FieldsRegistry` fallback for open schemas or `> 64` attributes so `parseToken()` distinguishes both modes statelessly without a schema argument. `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
 * **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
@@ -106,7 +106,7 @@ dyffr/
   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
 ```
 
-* **`scope.json` (`ScopeMetadata`):** `{ command, canonical_filters, authz_identity, known_fields?: Record<string, string[]> }` per `<Scope>` so cross-command `--if-state` mutations verify filter containment and open/`> 64`-attribute schemas resolve masked `d<Fields4>` slices (`≤ 64`-attribute closed schemas invert `f<Fields>` statelessly via the canonical bitset).
+* **`scope.json` (`ScopeMetadata`):** `{ scope, command, canonical_filters, authz_identity, schema_hash, known_fields?: Record<string, string[]> }` per `<Scope>` so cross-command `--if-state` mutations verify filter containment and open/`> 64`-attribute schemas resolve masked `d<Fields4>` slices (`≤ 64`-attribute closed schemas invert `f<Fields>` statelessly via the canonical bitset).
 * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
 * **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
 * **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -33,7 +33,10 @@ const UpdateOrderArgs = z.object({
 // 3. App Definition (4 orthogonal axes enforced by SDK)
 const app = dyffr
   .app({ name: "shop", version: 1, store: Store.auto("shop") })
-  .authz(async (ctx) => ({ principal: ctx.staffId, scope: ctx.warehouseRole }))
+  .authz(async (ctx) => ({
+    principal: ctx.headers["x-staff-id"] ?? "staff-default",
+    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
+  }))
   .entity(OrderPolicy)
 
   .query("orders", {
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -37,114 +37,113 @@ dyffr/
 ├── packages/
 │   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # createCodec() (hashState/tryFrameUnchanged/frame/framePlan/slice), computeScope(), BaselineCache, MemoryBaselineRing, ViewSig/ParsedToken
+│   │   │   ├── common.types.ts       # ProtocolVersion, JsonValue/JsonObject, EntityRecord, AuthzIdentity, PriorityRankRule
+│   │   │   ├── errors.types.ts       # DyffrDomainError, CodecError, UnimplementedError
 │   │   │   ├── cache/
-│   │   │   │   └── ring.ts           # BaselineCache interface + MemoryBaselineRing
+│   │   │   │   └── ring.{types,core,wire}.ts         # BaselineCache interface + MemoryBaselineRing
 │   │   │   ├── schema/
-│   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
-│   │   │   │   ├── standard.ts       # JSON Schema Draft 2020-12 IR + @standard-schema/spec adapter
-│   │   │   │   ├── projections.ts    # π_sync, π_pred, π_cas, π_render extractors
-│   │   │   │   └── crypto.ts         # CryptoProvider interface (HMAC/versionId injection)
+│   │   │   │   ├── policy.{types,core,wire}.ts       # Sparse FieldClass overlay, wildcards, keyedMaps
+│   │   │   │   ├── standard.{types,core,wire}.ts     # JSON Schema Draft 2020-12 IR + @standard-schema/spec adapter
+│   │   │   │   ├── projections.{core,wire}.ts        # π_sync, π_pred, π_cas, π_render extractors
+│   │   │   │   └── crypto.types.ts                   # CryptoProvider + Blake3Hasher contracts
 │   │   │   ├── codec/
-│   │   │   │   ├── cbor.ts           # Deterministic CBOR (RFC 8949 §4.2)
-│   │   │   │   ├── hash.ts           # BLAKE3-128 + 8-char Base64url prefix + Scope/State (sorted CBOR) + % escape
-│   │   │   │   └── diff.ts           # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
+│   │   │   │   ├── cbor.{core,wire}.ts               # Deterministic CBOR (RFC 8949 §4.2)
+│   │   │   │   ├── hash.{types,core,wire}.ts         # BLAKE3-128 + 8-char Base64url prefix + Scope/State (sorted CBOR) + % escape
+│   │   │   │   └── diff.{types,core,wire}.ts         # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
 │   │   │   └── frame/
-│   │   │       ├── framer.ts         # View slicer (priority/key, --budget, sigils >,<,...,!big)
-│   │   │       ├── json.ts           # Discriminated FrameResult.json envelope
-│   │   │       └── token.ts          # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
+│   │   │       ├── framer.{types,core,wire}.ts       # View slicer (priority/key, --budget, sigils >,<,...,!big)
+│   │   │       ├── json.{types,core,wire}.ts         # Discriminated FrameResult.json envelope
+│   │   │       └── token.{types,core,wire}.ts        # Full + bare Delta parser; POSIX-safe f/d/a/c/h comma tags
 │   │   └── tests/
 │   │       ├── codec.test.ts         # CBOR (-0.0, NaN, NFC), % escape, pure 0-I/O boundary check
 │   │       └── sync.test.ts          # Truncation reveal/hide, field widening, 0.7 cap, drift re-anchor
 │   │
 │   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O ViewSig & OCC visibility guard
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible(), ViewSigError, FieldsRegistry
-│   │   │   ├── token.ts              # Re-exports ViewSig & token codecs from @dyffr/codec
-│   │   │   ├── occ.ts                # ScopeMetadata check + (AfterKey, CutKey] window visibility
-│   │   │   └── transport.ts          # Pure TransportApp & TransportOutcome contracts + capability flags
+│   │   │   ├── occ.{types,core,wire}.ts              # ScopeMetadata check + (AfterKey, CutKey] window visibility
+│   │   │   └── transport.types.ts                    # Pure TransportApp & TransportOutcome contracts + capability flags
 │   │   └── tests/
 │   │       └── viewsig.test.ts       # Bare Delta resolution, --after bounds, shell-safe round-trip
 │   │
 │   ├── merkle/                       # @dyffr/merkle — Optional pure Radix-16 trie + --have/--repair
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   └── index.ts              # Trie builder, --have slice root attestation, --repair prefix slicer
+│   │   │   ├── index.ts              # Public re-exports
+│   │   │   └── merkle.{types,core,wire}.ts           # Trie builder, --have slice root attestation, --repair prefix slicer
 │   │   └── tests/
 │   │       └── merkle.test.ts        # Compaction self-heal & unknown d<Fields4> Snapshot fallback
 │   │
 │   ├── store/                        # @dyffr/store — Optional BaselineStore polyfill + default CryptoProvider
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # Store interface, .bin ("DYFR"/"DYFI" v1), scope.json (known_fields)
-│   │   │   ├── fs.ts                 # Local FS (0700/0600, O_EXCL+rename, verify-on-read)
-│   │   │   ├── secrets.ts            # Local 0600 $XDG_STATE_HOME CryptoProvider + formatSecretHmac
-│   │   │   ├── lock.ts               # POSIX flock via bun:ffi (OS-branched libc suffix)
-│   │   │   └── memory.ts             # Ephemeral store for deterministic unit tests
+│   │   │   ├── index.ts              # Public store exports
+│   │   │   ├── store.{types,wire}.ts # Store interfaces, constants, error class, facade wiring
+│   │   │   ├── bin.core.ts           # .bin ("DYFR" v1) codec + verify-on-read
+│   │   │   ├── intent.core.ts        # .bin ("DYFI" v1) intent record codec
+│   │   │   ├── fs.core.ts            # Local FS (0700/0600, O_EXCL+rename, verify-on-read)
+│   │   │   ├── secrets.core.ts       # Local 0600 $XDG_STATE_HOME CryptoProvider + formatSecretHmac
+│   │   │   ├── lock.core.ts          # POSIX flock via bun:ffi (OS-branched libc suffix)
+│   │   │   └── memory.{core,wire}.ts # Ephemeral store for deterministic unit tests
 │   │   └── tests/
 │   │       └── store.test.ts         # O_EXCL atomicity, verify-on-read purge, flock eviction
 │   │
 │   ├── wal/                          # @dyffr/wal — Optional Intent WAL polyfill (--op-id)
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   └── index.ts              # PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS + LeaseTTL
+│   │   │   ├── index.ts              # Public WAL exports
+│   │   │   └── wal.{types,core,wire}.ts              # PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS + LeaseTTL
 │   │   └── tests/
 │   │       └── occ-wal.test.ts       # Multi-process race tests, exit 4 & exit 6 LeaseTTL recovery
 │   │
 │   ├── gate/                         # @dyffr/gate — Optional CEL --until poller
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   └── index.ts              # Bounded CEL evaluator, jitter backoff, waiter slots
+│   │   │   ├── index.ts              # Public gate exports
+│   │   │   ├── gate.{types,wire}.ts  # Gate errors, config, wait contracts
+│   │   │   ├── cel.core.ts           # Bounded CEL subset parser & evaluator
+│   │   │   └── waiter.core.ts        # Jitter backoff & waiter slot loop
 │   │   └── tests/
 │   │       └── gate.test.ts          # CEL fuel exhaustion, timeout, flock MaxConcurrentWaiters
 │   │
 │   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
-│   │   │   ├── driver.ts             # DriverReadHooks + DyffrDriver
-│   │   │   └── pipeline.ts           # Capability-gated (View, Baseline, Intent, Gate) runner
+│   │   │   ├── sdk.types.ts          # DriverReadHooks, DyffrDriver, AppBuilderConfig, handler defs
+│   │   │   ├── app.{core,wire}.ts    # Fluent dyffr.app() / dyffr.bind() builder
+│   │   │   ├── pipeline.{core,wire}.ts               # Capability-gated (View, Baseline, Intent, Gate) runner
+│   │   │   └── store.{core,wire}.ts  # Lazy Store.auto / fs / memory factory
 │   │   └── tests/
 │   │       └── sdk.test.ts           # Full facade integration + ifNoneMatchCas fast path
 │   │
 │   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter (zero polyfill deps)
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # serveCli(app) entrypoint
-│   │   │   ├── flags.ts              # Capability-gated 4-axis flag parser + Standard Schema arg binder
-│   │   │   ├── render-human.ts       # isatty(stdout) ANSI table renderer from TransportResult.renderEntities
-│   │   │   └── channel.ts            # Single stdout/stderr/exit (0,1,4,5,6) writer, --progress-fd, OTel TRACEPARENT
+│   │   │   ├── cli.{types,core,wire}.ts              # serveCli entrypoint & options
+│   │   │   ├── flags.core.ts         # Capability-gated 4-axis flag parser + Standard Schema arg binder
+│   │   │   ├── render.core.ts        # isatty(stdout) ANSI table renderer from TransportResult.renderEntities
+│   │   │   └── channel.core.ts       # Single stdout/stderr/exit (0,1,4,5,6) writer, --progress-fd, OTel TRACEPARENT
 │   │   └── tests/
 │   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
 │   │
 │   ├── mcp/                          # @dyffr/mcp — JSON-RPC 2.0 MCP Transport Adapter (zero polyfill deps)
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # serveMcp(app) router (stdio vs Streamable HTTP)
-│   │   │   ├── schema.ts             # Injects _sync into Zod/StandardSchema tool inputSchema
-│   │   │   ├── stdio.ts              # Line-delimited JSON-RPC over Bun.stdin/stdout
-│   │   │   ├── http.ts               # Stateless Streamable HTTP via Bun.serve()
-│   │   │   ├── mapper.ts             # Outcome lattice -> isError/_meta.outcome (GATE_TIMEOUT) + progress
-│   │   │   └── client-proxy.ts       # Optional MCP proxy maintaining local map for _sync.have
+│   │   │   ├── mcp.{types,core,wire}.ts              # serveMcp router & MCP types
+│   │   │   ├── schema.core.ts        # Injects _sync into Zod/StandardSchema tool inputSchema
+│   │   │   ├── stdio.core.ts         # Line-delimited JSON-RPC over Bun.stdin/stdout
+│   │   │   ├── http.core.ts          # Stateless Streamable HTTP via Bun.serve()
+│   │   │   ├── mapper.core.ts        # Outcome lattice -> isError/_meta.outcome (GATE_TIMEOUT) + progress
+│   │   │   └── client-proxy.core.ts  # Optional MCP proxy maintaining local map for _sync.have
 │   │   └── tests/
 │   │       └── mcp.e2e.test.ts       # JSON-RPC tools/call, notifications/progress, stateless failover
 │   │
 │   ├── store-redis/                  # @dyffr/store-redis — Fleet cache via native Bun.redis
 │   │   ├── package.json
-│   │   └── src/index.ts              # Distributed BaselineStore & IntentStore adapter via Bun.redis
+│   │   └── src/
+│   │       ├── index.ts              # Public exports
+│   │       └── redis.{types,core,wire}.ts            # Distributed BaselineStore & IntentStore adapter via Bun.redis
 │   │
 │   └── store-s3/                     # @dyffr/store-s3 — Shared object store via native Bun.s3
 │       ├── package.json
-│       └── src/index.ts              # Distributed BaselineStore adapter via Bun.s3
+│       └── src/
+│           ├── index.ts              # Public exports
+│           └── s3.{types,core,wire}.ts               # Distributed BaselineStore adapter via Bun.s3
 │
 └── examples/
     ├── shop/                         # Stateless external API binary (@dyffr/sdk + cli/mcp)
     │   ├── package.json
     │   └── src/
-    │       ├── index.ts              # Schema overlay, Zod args, serveCli / serveMcp
-    │       └── store-api.ts          # Simulated backend with ETag CAS, ifNoneMatchCas & op_id index
+    │       ├── index.ts              # Dual-mode CLI / MCP entrypoint
+    │       ├── shop.wire.ts          # Schema overlay, Zod args, app wiring
+    │       └── store-api.{types,core}.ts             # Simulated backend with ETag CAS, ifNoneMatchCas & op_id index
     └── stateful-sqlite/              # Zero-polyfill stateful engine (@dyffr/codec + @dyffr/viewsig)
         ├── package.json
         └── src/
-            └── index.ts              # Native bun:sqlite epoch snapshots + ViewSig OCC
+            ├── index.ts              # Dual-mode CLI / MCP entrypoint
+            └── sqlite.{types,core,wire}.ts           # Native bun:sqlite epoch snapshots + ViewSig OCC
```

**Post-patch checks to run locally:**
1. `bun run comments:clean` (normalizes import sort in `packages/codec/src/index.ts` and formatting via Biome).
2. `bun run lint && bun run typecheck` (verifies `isolatedDeclarations`, `exactOptionalPropertyTypes`, `knip`, and `jscpd`).
3. Once `hash.core.ts` and `secrets.core.ts` are implemented, generate deterministic `BLAKE3-128` (`scope`, `state`, `schemaHash`, `cas`) and `HMAC-SHA256` byte vectors into `spec/v1/vectors/core-v1.json` before shipping `core/`.
