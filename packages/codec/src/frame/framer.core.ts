import {
  type CompiledEntityPolicy,
  type CryptoProvider,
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
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { decodeFieldsTag, encodeFieldsTag } from "@dyffr/viewsig";
import { CodecError } from "../errors.types";
import type {
  CodecInstance,
  CodecOptions,
  FrameInput,
  FramePlanInput,
  FrameResult,
  FrameSharedDeps,
  SliceInput,
  TryUnchangedInput,
} from "./framer.types";
import type { OrderedItem } from "./slicer.types";

interface FramerDeps<TEntity extends EntityRecord> extends FrameSharedDeps {
  readonly computeSchemaHash: () => string;
  readonly computeStateDigest: (ver: ProtocolVersion, canonicalEntities: readonly JsonValue[]) => string;
  readonly projectSync: (
    policy: CompiledEntityPolicy<TEntity>,
    entity: EntityRecord,
    crypto: CryptoProvider,
    alreadyProjected?: boolean,
  ) => JsonObject;
  readonly projectPred: (
    policy: CompiledEntityPolicy<TEntity>,
    entity: EntityRecord,
    crypto: CryptoProvider,
    alreadyProjected?: boolean,
  ) => JsonObject;
  readonly projectRender: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => JsonObject;
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly pathTouchesVolatile: (policy: CompiledEntityPolicy<TEntity>, path: string) => boolean;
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
  readonly extractEntityKey: (policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord) => string;
  readonly checkWindowMembership: (
    sorted: readonly OrderedItem<EntityRecord>[],
    viewSig: ViewSig | null,
    targetKey: string,
  ) => "in" | "hidden" | "missing_bound";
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

function normalizeViewFields(fields: readonly string[] | undefined): readonly string[] | undefined {
  if (fields === undefined) return undefined;
  if (!Array.isArray(fields)) throw new CodecError("INVALID_POLICY", "view.fields must be an array of field paths");
  return fields;
}

function buildOrdered<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  entities: readonly EntityRecord[],
  fields: readonly string[] | undefined,
  priority: EntityPriority<TEntity> | undefined,
  alreadyProjected: boolean,
  typedLookup?: ReadonlyMap<string, TEntity>,
): readonly OrderedItem<EntityRecord>[] {
  const normalizedFields = normalizeViewFields(fields);
  const items: OrderedItem<EntityRecord>[] = [];
  const staticPriority = typeof priority === "function" ? undefined : priority;
  for (const raw of entities) {
    const key = ctx.deps.extractEntityKey(ctx.policy, raw);
    const sync = ctx.deps.projectSync(ctx.policy, raw, ctx.options.crypto, alreadyProjected);
    const render = ctx.deps.projectRender(ctx.policy, raw);
    const base =
      normalizedFields !== undefined && normalizedFields.length > 0
        ? ctx.deps.projectPred(ctx.policy, raw, ctx.options.crypto, alreadyProjected)
        : sync;
    const selected = ctx.deps.selectFieldsOnEntity(ctx.policy.keyField, base, normalizedFields);
    const typedEntity = typedLookup?.get(key);
    const rank =
      typeof priority === "function" && typedEntity !== undefined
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
  const normalized = normalizeViewFields(fields);
  if (normalized === undefined || normalized.length === 0) return { tag: undefined, entry: undefined };
  const tag = encodeFieldsTag(ctx.policy.knownPaths, normalized, ctx.policy.isClosedSchema, ctx.options.hasher);
  if (!tag.startsWith("d")) return { tag, entry: undefined };
  if (registry !== undefined && typeof registry !== "function") registry.register(normalized, ctx.options.hasher);
  return { tag, entry: [tag.slice(1), [...normalized].toSorted(compareUtf8)] };
}

function hasVolatileField<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, fields: readonly string[] | undefined): boolean {
  for (const field of normalizeViewFields(fields) ?? []) {
    if (ctx.deps.pathTouchesVolatile(ctx.policy, field)) return true;
  }
  return false;
}

function hashCodecStateCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  protocolVer: ProtocolVersion,
  entities: readonly TEntity[],
): string {
  const ordered = buildOrdered(ctx, entities, undefined, undefined, false, indexCurrEntities(ctx, entities));
  return ctx.deps.computeStateDigest(
    protocolVer,
    ordered.map((item) => item.sync),
  );
}

function canTryUnchangedCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view" | "hasAttestation">,
): boolean {
  const fields = normalizeViewFields(input.view.fields);
  if (input.hasAttestation === true) return false;
  if (input.since.scope !== null && !matchesDigestPrefix(input.since.scope, input.scope)) return false;
  if (input.view.budget !== undefined || input.since.viewSig?.cutKey !== undefined || input.view.repairPrefix !== undefined) return false;
  if ((input.view.after ?? undefined) !== input.since.viewSig?.afterKey) return false;
  if (hasVolatileField(ctx, fields)) return false;
  const { tag } = computeFieldsTagInfo(ctx, fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
  return tag === input.since.viewSig?.fieldsTag;
}

function tryFrameUnchangedCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: TryUnchangedInput<TEntity>,
): FrameResult | null {
  if (!canTryUnchangedCore(ctx, input)) return null;
  if (!matchesDigestPrefix(input.since.state, input.currState)) return null;
  return ctx.deps.emitUnchanged(input.currState, input.since.cas, input.currCas, input.since.viewSig, []);
}

function frameEntitiesCore<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, input: FrameInput<TEntity>): FrameResult {
  const typedMap = indexCurrEntities(ctx, input.curr.entities);
  const currOrdered = buildOrdered(
    ctx,
    input.curr.entities,
    input.view.fields,
    input.view.priority,
    input.curr.alreadyProjected ?? false,
    typedMap,
  );
  const { tag, entry } = computeFieldsTagInfo(ctx, input.view.fields, input.view.fieldsRegistry ?? ctx.options.fieldsRegistry);
  const prevFields = ctx.deps.resolvePrevFields(input);
  if (prevFields === null || input.prev === null) return ctx.deps.emitSnapshot(input, currOrdered, tag, entry);
  const prevOrdered = buildOrdered(ctx, input.prev.entities, prevFields, input.view.priority, input.prev.alreadyProjected ?? false);
  return ctx.deps.emitDelta(input, prevOrdered, currOrdered, tag, entry);
}

function framePlanEntitiesCore<TEntity extends EntityRecord>(ctx: CodecCoreContext<TEntity>, input: FramePlanInput<TEntity>): FrameResult {
  const fields = input.view?.fields;
  const priority = input.view?.priority;
  const prevOrdered = buildOrdered(ctx, input.curr, fields, priority, false, indexCurrEntities(ctx, input.curr));
  const nextOrdered = buildOrdered(ctx, input.next, fields, priority, false, indexCurrEntities(ctx, input.next));
  const rawOps = ctx.deps.computeEntityDiffs(
    prevOrdered.map((p) => p.selected),
    nextOrdered.map((n) => n.selected),
    ctx.policy.keyField,
    ctx.policy.keyedMaps,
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
      ? (decodeFieldsTag(ctx.policy.knownPaths, input.viewSig.fieldsTag, input.fieldsRegistry ?? ctx.options.fieldsRegistry) ?? undefined)
      : undefined;
  const ordered = buildOrdered(ctx, input.entities, fields, input.priority, input.alreadyProjected ?? false);
  const after = ctx.deps.sliceAfterKey(ordered, input.viewSig?.afterKey);
  return ctx.deps.sliceToCutKey(after, input.viewSig?.cutKey).map((item) => item.selected);
}

function checkWindowCore<TEntity extends EntityRecord>(
  ctx: CodecCoreContext<TEntity>,
  input: SliceInput<TEntity> & { readonly targetKey: string },
): "in" | "hidden" | "missing_bound" {
  const ordered = buildOrdered(ctx, input.entities, undefined, input.priority, input.alreadyProjected ?? false);
  return ctx.deps.checkWindowMembership(ordered, input.viewSig, input.targetKey);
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
    canTryUnchanged: (input) => canTryUnchangedCore(ctx, input),
    tryFrameUnchanged: (input) => tryFrameUnchangedCore(ctx, input),
    frame: (input) => frameEntitiesCore(ctx, input),
    framePlan: (input) => framePlanEntitiesCore(ctx, input),
    slice: (input) => sliceEntitiesCore(ctx, input),
    checkWindow: (input) => checkWindowCore(ctx, input),
  };
}
