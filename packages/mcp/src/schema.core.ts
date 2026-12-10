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
  if (typeof val === "number" && Number.isFinite(val)) return val;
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

function buildSyncFlags(rawSync: JsonObject, values: SyncFlagValues): AxisFlags {
  const rawFields = rawSync["fields"];
  const fields =
    rawFields !== undefined && isJsonArray(rawFields) ? rawFields.filter((f): f is string => typeof f === "string") : undefined;
  return {
    since: values.since,
    have: values.have,
    repair: values.repair,
    fields,
    budget: typeof rawSync["budget"] === "number" ? rawSync["budget"] : undefined,
    after: readSyncString(rawSync, "after"),
    format: "compact",
    ifState: readSyncString(rawSync, "if_state"),
    opId: values.opId,
    plan: typeof rawSync["plan"] === "boolean" ? rawSync["plan"] : undefined,
    allowRacyCas: typeof rawSync["allow_racy_cas"] === "boolean" ? rawSync["allow_racy_cas"] : undefined,
    until: values.until,
    timeoutMs: values.timeoutMs,
  };
}

export function extractSyncArgsCore(rawArgs: JsonObject, capabilities: TransportCapabilities): ExtractedMcpArgs {
  const args = stripSyncKey(rawArgs);
  const rawSync = rawArgs["_sync"];
  if (rawSync === undefined) return { args, sync: { format: "compact" } };
  if (!isJsonObject(rawSync)) throw new DyffrDomainError("McpProtocolError", "INVALID_SYNC_ARG", "_sync must be an object");
  const values = readSyncStringFields(rawSync);
  const sync = buildSyncFlags(rawSync, values);
  const err = validateAxisRequest(capabilities, null, sync);
  if (err !== null) throw new DyffrDomainError("McpProtocolError", err.code, err.message);
  return { args, sync };
}
