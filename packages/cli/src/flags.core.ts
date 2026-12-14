import {
  type AxisFlags,
  type JsonObject,
  type JsonSchemaProperty,
  type JsonValue,
  type TransportApp,
  type TransportCommandSpec,
  isJsonObject,
  jsonValuesEqual,
  parseDurationMs,
  parseJsonValue,
  validateAxisRequest,
} from "@dyffr/contracts";
import { CliFlagError, type ParsedCliInvocation } from "./cli.types";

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

interface ParseTokenState {
  readonly command: TransportCommandSpec;
  readonly sync: MutableSyncAcc;
  readonly args: Record<string, JsonValue>;
}

type AxisFlagHandler = (val: string, sync: MutableSyncAcc) => void;

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `${flagName} requires positive integer`);
  const val = Number(raw);
  if (!Number.isSafeInteger(val)) throw new CliFlagError("INVALID_FLAG", `${flagName} exceeds safe integer range`);
  return val;
}

function toKebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function readNextValue(
  argv: readonly string[],
  idx: number,
  flag: string,
  inlineVal: string | undefined,
): { readonly val: string; readonly step: number } {
  if (inlineVal !== undefined) return { val: inlineVal, step: 0 };
  const next = argv[idx + 1];
  if (next === undefined) throw new CliFlagError("INVALID_FLAG", `Flag "${flag}" requires a value`);
  return { val: next, step: 1 };
}

function parseObjectFlagValue(raw: string, flagName: string): JsonValue {
  const parsed = parseJsonValue(raw);
  if (parsed === null || !isJsonObject(parsed)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects JSON object`);
  return parsed;
}

function coerceSchemaArg(prop: JsonSchemaProperty, raw: string, flagName: string): JsonValue {
  let value: JsonValue = raw;
  switch (prop.type) {
    case "integer": {
      if (!/^-?[0-9]+$/.test(raw)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects integer`);
      value = Number(raw);
      break;
    }
    case "number": {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects number`);
      value = n;
      break;
    }
    case "boolean": {
      if (raw === "true" || raw === "1") value = true;
      else if (raw === "false" || raw === "0") value = false;
      else throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" expects boolean`);
      break;
    }
    case "array": {
      value = raw.length === 0 ? [] : raw.split(",");
      break;
    }
    case "object": {
      value = parseObjectFlagValue(raw, flagName);
      break;
    }
  }
  if (prop.enum !== undefined && !prop.enum.some((opt) => jsonValuesEqual(opt, value))) {
    throw new CliFlagError("INVALID_FLAG", `Flag "${flagName}" must be one of: ${prop.enum.map(String).join(", ")}`);
  }
  return value;
}

const AXIS_FLAG_HANDLERS: Readonly<Record<string, AxisFlagHandler>> = {
  since: (val, sync) => {
    sync.since = val;
  },
  have: (val, sync) => {
    if (!/^[^:\s]+:(0|[1-9][0-9]*)$/.test(val)) throw new CliFlagError("INVALID_FLAG", `Invalid --have attestation "${val}"`);
    sync.have = val;
  },
  repair: (val, sync) => {
    sync.repair = val;
  },
  fields: (val, sync) => {
    const list = val.split(",").filter((s) => s.length > 0);
    if (list.length === 0) throw new CliFlagError("INVALID_FLAG", "--fields requires at least one field");
    sync.fields = list;
  },
  budget: (val, sync) => {
    sync.budget = parsePositiveInt(val, "--budget");
  },
  after: (val, sync) => {
    sync.after = val;
  },
  format: (val, sync) => {
    if (val !== "compact" && val !== "json" && val !== "human") throw new CliFlagError("INVALID_FLAG", `Invalid format "${val}"`);
    sync.format = val;
  },
  "if-state": (val, sync) => {
    sync.ifState = val;
  },
  "op-id": (val, sync) => {
    sync.opId = val;
  },
  until: (val, sync) => {
    sync.until = val;
  },
  timeout: (val, sync) => {
    const ms = parseDurationMs(val);
    if (ms === null) throw new CliFlagError("INVALID_FLAG", `Invalid duration "${val}"`);
    sync.timeoutMs = ms;
  },
  "progress-fd": (val, sync) => {
    sync.progressFd = parsePositiveInt(val, "--progress-fd");
  },
};

function applyAxisFlag(
  name: string,
  argv: readonly string[],
  idx: number,
  inlineVal: string | undefined,
  sync: MutableSyncAcc,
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
  handler(val, sync);
  return { matched: true, step };
}

function findArgKey(cmd: TransportCommandSpec, flagName: string): string | null {
  for (const key of cmd.argKeys) {
    if (key === flagName || toKebabCase(key) === flagName) return key;
  }
  return null;
}

function consumeFlagToken(
  argv: readonly string[],
  idx: number,
  flagName: string,
  inlineVal: string | undefined,
  state: ParseTokenState,
): number {
  const axisRes = applyAxisFlag(flagName, argv, idx, inlineVal, state.sync);
  if (axisRes.matched) return axisRes.step;
  const argKey = findArgKey(state.command, flagName);
  if (argKey === null) throw new CliFlagError("UNKNOWN_FLAG", `Unknown flag "--${flagName}"`);
  const prop = state.command.inputSchema.properties[argKey] ?? {};
  if (prop.type === "boolean" && inlineVal === undefined && (argv[idx + 1] === undefined || argv[idx + 1]?.startsWith("--"))) {
    state.args[argKey] = true;
    return 0;
  }
  const { val, step } = readNextValue(argv, idx, `--${flagName}`, inlineVal);
  state.args[argKey] = coerceSchemaArg(prop, val, `--${flagName}`);
  return step;
}

export function formatCliHelpCore(app: TransportApp): string {
  const cmds = app.commands.map((c) => `  ${c.name} (${c.kind})  ${c.argKeys.map((k) => `--${toKebabCase(k)}`).join(" ")}`);
  return [`Usage: ${app.name} <command> [flags]`, "", "Commands:", ...cmds].join("\n");
}

function flagConsumesNextToken(command: TransportCommandSpec | undefined, name: string, nextTok: string | undefined): boolean {
  if (command === undefined) return false;
  const argKey = findArgKey(command, name);
  if (argKey === null) return false;
  const isBoolArg = command.inputSchema.properties[argKey]?.type === "boolean";
  return isBoolArg && (nextTok === undefined || nextTok.startsWith("--"));
}

export function isHelpRequestedCore(app: TransportApp, argv: readonly string[]): boolean {
  const first = argv[0];
  if (first === "--help" || first === "-h") return true;
  if (first === undefined) return false;
  const command = app.commands.find((c) => c.name === first);
  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === undefined) continue;
    if (tok === "--help" || tok === "-h") return true;
    if (!tok.startsWith("--") || tok.includes("=")) continue;
    const name = tok.slice(2);
    if (name === "plan" || name === "allow-racy-cas") continue;
    if (flagConsumesNextToken(command, name, argv[i + 1])) continue;
    i++;
  }
  return false;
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
  const state: ParseTokenState = { command, sync, args };
  for (let i = 1; i < argv.length; i++) {
    const rawTok = argv[i];
    if (rawTok === undefined || !rawTok.startsWith("--")) {
      throw new CliFlagError("INVALID_FLAG", `Unexpected positional argument "${rawTok ?? ""}"`);
    }
    const eqIdx = rawTok.indexOf("=");
    const flagName = eqIdx === -1 ? rawTok.slice(2) : rawTok.slice(2, eqIdx);
    const inlineVal = eqIdx === -1 ? undefined : rawTok.slice(eqIdx + 1);
    i += consumeFlagToken(argv, i, flagName, inlineVal, state);
  }
  const finalSync: AxisFlags = { ...sync };
  const axisErr = validateAxisRequest(app.capabilities, command.kind, finalSync);
  if (axisErr !== null) throw new CliFlagError(axisErr.code, axisErr.message);
  for (const req of command.inputSchema.required ?? []) {
    if (!Object.hasOwn(args, req)) throw new CliFlagError("INVALID_FLAG", `Missing required flag "--${toKebabCase(req)}"`);
  }
  const finalArgs: JsonObject = args;
  return { command, args: finalArgs, sync: finalSync };
}
