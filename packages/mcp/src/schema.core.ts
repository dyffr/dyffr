import {
  type AxisFlags,
  DyffrDomainError,
  type JsonObject,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type JsonValue,
  type TransportApp,
  type TransportCapabilities,
  isJsonArray,
  isJsonObject,
  parseDurationMs,
  validateAxisRequest,
} from "@dyffr/contracts";
import type { ExtractedMcpArgs, McpToolDefinition } from "./mcp.types";

interface SyncFlagValues {
  readonly since: string | undefined;
  readonly have: string | undefined;
  readonly repair: string | undefined;
  readonly opId: string | undefined;
  readonly until: string | undefined;
  readonly timeoutMs: number | undefined;
}

const ALLOWED_SYNC_KEYS: ReadonlySet<string> = new Set([
  "since",
  "have",
  "repair",
  "fields",
  "budget",
  "after",
  "if_state",
  "op_id",
  "plan",
  "allow_racy_cas",
  "until",
  "timeout",
  "format",
]);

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

function parseTimeoutMs(val: JsonObject[string] | undefined): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val === "string") {
    const ms = parseDurationMs(val);
    if (ms !== null) return ms;
  }
  throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "Invalid _sync.timeout");
}

function readSyncString(obj: JsonObject, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", `_sync.${key} must be string`);
  return v;
}

function readSyncFormat(obj: JsonObject): "compact" | "json" | "human" | undefined {
  const v = obj["format"];
  if (v === undefined) return undefined;
  if (v !== "compact" && v !== "json" && v !== "human") {
    throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", '_sync.format must be "compact" | "json" | "human"');
  }
  return v;
}

function readSyncBoolean(obj: JsonObject, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", `_sync.${key} must be boolean`);
  return v;
}

function stripSyncKey(rawArgs: JsonObject): JsonObject {
  const domainEntries: [string, JsonObject[string]][] = [];
  for (const [k, v] of Object.entries(rawArgs)) {
    if (k !== "_sync") domainEntries.push([k, v]);
  }
  return Object.fromEntries(domainEntries);
}

function readSyncStringFields(rawSync: JsonObject): SyncFlagValues {
  return {
    since: readSyncString(rawSync, "since"),
    have: readSyncString(rawSync, "have"),
    repair: readSyncString(rawSync, "repair"),
    opId: readSyncString(rawSync, "op_id"),
    until: readSyncString(rawSync, "until"),
    timeoutMs: parseTimeoutMs(rawSync["timeout"]),
  };
}

function readSyncFields(rawSync: JsonObject): readonly string[] | undefined {
  const rawFields = rawSync["fields"];
  if (rawFields === undefined) return undefined;
  if (!isJsonArray(rawFields) || rawFields.length === 0 || !rawFields.every((f) => typeof f === "string" && f.length > 0)) {
    throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync.fields must be non-empty string array");
  }
  return rawFields.filter((f): f is string => typeof f === "string");
}

function readSyncBudget(rawSync: JsonObject): number | undefined {
  const rawBudget = rawSync["budget"];
  if (rawBudget === undefined) return undefined;
  if (typeof rawBudget !== "number" || !Number.isSafeInteger(rawBudget) || rawBudget <= 0) {
    throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync.budget must be positive integer");
  }
  return rawBudget;
}

function buildSyncFlags(rawSync: JsonObject, values: SyncFlagValues): AxisFlags {
  return {
    since: values.since,
    have: values.have,
    repair: values.repair,
    fields: readSyncFields(rawSync),
    budget: readSyncBudget(rawSync),
    after: readSyncString(rawSync, "after"),
    format: readSyncFormat(rawSync) ?? "compact",
    ifState: readSyncString(rawSync, "if_state"),
    opId: values.opId,
    plan: readSyncBoolean(rawSync, "plan"),
    allowRacyCas: readSyncBoolean(rawSync, "allow_racy_cas"),
    until: values.until,
    timeoutMs: values.timeoutMs,
  };
}

const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertNoProtoKeys(value: JsonValue, depth: number): void {
  if (depth <= 0 || (!isJsonObject(value) && !isJsonArray(value))) return;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(key))
      throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", `Forbidden prototype-pollution key "${key}"`);
  }
  for (const child of Object.values(value)) assertNoProtoKeys(child, depth - 1);
}

export function extractSyncArgsCore(
  rawArgs: JsonObject,
  capabilities: TransportCapabilities,
  commandKind: "query" | "mutate" | null = null,
): ExtractedMcpArgs {
  assertNoProtoKeys(rawArgs, 6);
  const args = stripSyncKey(rawArgs);
  const rawSync = rawArgs["_sync"];
  if (rawSync === undefined) return { args, sync: { format: "compact" } };
  if (!isJsonObject(rawSync)) throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync must be an object");
  for (const key of Object.keys(rawSync)) {
    if (!ALLOWED_SYNC_KEYS.has(key)) throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", `Unknown _sync key "${key}"`);
  }
  const values = readSyncStringFields(rawSync);
  const sync = buildSyncFlags(rawSync, values);
  const err = validateAxisRequest(capabilities, commandKind, sync);
  if (err !== null) throw new DyffrDomainError("McpProtocolError", err.code, err.message);
  return { args, sync };
}
