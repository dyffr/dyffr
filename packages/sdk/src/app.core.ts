import { CodecError, bindEntityPolicy, extractJsonSchema, validateWithSchema } from "@dyffr/codec";
import type {
  AuthzIdentity,
  CompiledEntityPolicy,
  EntityPolicyConfig,
  EntityRecord,
  JsonObject,
  SchemaSource,
  TransportCapabilities,
  TransportCommandSpec,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/contracts";
import { normalizeCanonicalJson } from "./query-pipeline.core";
import type {
  AppBuilderConfig,
  DyffrAppBuilder,
  DyffrNamespace,
  MutateHandlerDef,
  MutatePipelineFn,
  QueryHandlerDef,
  QueryPipelineFn,
  RegisteredQueryAccessor,
  RequestAuthContext,
} from "./sdk.types";

interface QueryRunner {
  readonly spec: () => TransportCommandSpec;
  readonly accessor: RegisteredQueryAccessor;
  readonly invoke: (
    config: AppBuilderConfig,
    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
    input: TransportInvocationInput,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}

interface MutateRunner {
  readonly spec: () => TransportCommandSpec;
  readonly invoke: (
    config: AppBuilderConfig,
    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
    queries: ReadonlyMap<string, QueryRunner>,
    input: TransportInvocationInput,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}

interface BuilderPipelines {
  readonly query: QueryPipelineFn;
  readonly mutate: MutatePipelineFn;
}

interface BuilderState<TEntity extends EntityRecord> {
  readonly config: AppBuilderConfig;
  readonly capabilities: TransportCapabilities;
  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
  readonly queries: ReadonlyMap<string, QueryRunner>;
  readonly queryAccessors: ReadonlyMap<string, RegisteredQueryAccessor>;
  readonly mutates: ReadonlyMap<string, MutateRunner>;
  readonly pipelines: BuilderPipelines;
}

function resolveAppCapabilities(config: AppBuilderConfig): TransportCapabilities {
  return {
    baseline: config.capabilities?.baseline ?? true,
    merkle: config.capabilities?.merkle ?? true,
    wal: config.capabilities?.wal ?? (config.store ? config.store.intents !== null : true),
    gate: config.capabilities?.gate ?? true,
  };
}

function buildCommandSpec(
  name: string,
  kind: "query" | "mutate",
  schema: SchemaSource<EntityRecord>,
  description: string | undefined,
  requireOpId: boolean,
): TransportCommandSpec {
  const inputSchema = extractJsonSchema(schema);
  return {
    name,
    kind,
    description,
    inputSchema,
    requireOpId,
    argKeys: Object.keys(inputSchema.properties),
  };
}

function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
  return {
    name: state.config.name,
    version: state.config.version,
    capabilities: state.capabilities,
    get commands(): readonly TransportCommandSpec[] {
      const specs: TransportCommandSpec[] = [];
      for (const query of state.queries.values()) specs.push(query.spec());
      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
      return specs;
    },
    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
      createBuilder<TNextEntity>({ ...state, policy }),
    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
      const policy = state.policy;
      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
      const priorityFn = def.priority;
      const isPolicyEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
      const parseFilters = async (rawFilters: JsonObject) => {
        const parsed = await validateWithSchema(def.filters, rawFilters);
        if (parsed.issues) {
          throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
        }
        return parsed.value;
      };
      const accessor: RegisteredQueryAccessor = {
        policy,
        priority: priorityFn ? (entity: EntityRecord): number => (isPolicyEntity(entity) ? priorityFn(entity) : 0) : undefined,
        parseFilters: async (rawFilters) => normalizeCanonicalJson(await parseFilters(rawFilters)),
        fetch: async (rawFilters, keys, ifNoneMatchCas) => {
          const parsed = await parseFilters(rawFilters);
          return def.fetch({ filters: parsed, keys, ifNoneMatchCas });
        },
        hooks: {
          fetchBaseline: def.fetchBaseline,
          assertVisibility: def.assertVisibility,
          resolveScopeMeta: def.resolveScopeMeta,
        },
      };
      const nextQueries = new Map(state.queries);
      const nextAccessors = new Map(state.queryAccessors);
      nextAccessors.set(name, accessor);
      nextQueries.set(name, {
        spec: () => buildCommandSpec(name, "query", def.filters, def.description, false),
        accessor,
        invoke: (config, authz, input, onProgress) =>
          state.pipelines.query({ config, policy, authz }, def, input, state.capabilities, onProgress),
      });
      return createBuilder({ ...state, queries: nextQueries, queryAccessors: nextAccessors });
    },
    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
      const policy = state.policy;
      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
      if (def.requireOpId && !state.capabilities.wal) {
        throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires op-id, but WAL capability is disabled`);
      }
      const nextMutates = new Map(state.mutates);
      nextMutates.set(name, {
        spec: () => buildCommandSpec(name, "mutate", def.args, def.description, def.requireOpId ?? false),
        invoke: (config, authz, _queries, input, onProgress) =>
          state.pipelines.mutate({ config, policy, authz }, def, state.queryAccessors, input, state.capabilities, onProgress),
      });
      return createBuilder({ ...state, mutates: nextMutates });
    },
    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
      const query = state.queries.get(input.command);
      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
      const mutate = state.mutates.get(input.command);
      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
      return Promise.resolve({
        outcome: "ERROR",
        exitCode: 1,
        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
      });
    },
  };
}

export function createDyffrNamespaceCore(pipelines: BuilderPipelines): DyffrNamespace {
  return {
    bind: <TEntity extends EntityRecord>(
      name: string,
      config: EntityPolicyConfig<TEntity>,
      knownPaths?: readonly string[],
    ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
    app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
      createBuilder<EntityRecord>({
        config,
        pipelines,
        capabilities: resolveAppCapabilities(config),
        authzFn: () => {
          throw new CodecError("UNAUTHENTICATED", "authz handler not configured; call .authz() before invoke");
        },
        queries: new Map<string, QueryRunner>(),
        queryAccessors: new Map<string, RegisteredQueryAccessor>(),
        mutates: new Map<string, MutateRunner>(),
      }),
  };
}
