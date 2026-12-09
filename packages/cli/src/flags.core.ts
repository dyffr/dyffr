import type {
  AxisFlags,
  JsonObject,
  JsonSchemaProperty,
  JsonValue,
  TransportApp,
  TransportCapabilities,
  TransportCommandSpec,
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

interface AxisFlagContext {
  readonly caps: TransportCapabilities;
  readonly sync: MutableSyncAcc;
}

interface ParseTokenState {
  readonly command: TransportCommandSpec;
  readonly caps: TransportCapabilities;
  readonly sync: MutableSyncAcc;
  readonly args: Record<string, JsonValue>;
}

type AxisFlagHandler = (val: string, ctx: AxisFlagContext) => void;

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

function requireCapability(enabled: boolean, flag: string): void {
  if (!enabled) throw new CliFlagError("CAPABILITY_DISABLED", `${flag} unsupported`);
}

const AXIS_FLAG_HANDLERS: Readonly<Record<string, AxisFlagHandler>> = {
  since: (val, ctx) => {
    requireCapability(ctx.caps.baseline, "--since");
    ctx.sync.since = val;
  },
  have: (val, ctx) => {
    requireCapability(ctx.caps.merkle, "--have");
    ctx.sync.have = val;
  },
  repair: (val, ctx) => {
    requireCapability(ctx.caps.merkle, "--repair");
    ctx.sync.repair = val;
  },
  fields: (val, ctx) => {
    ctx.sync.fields = val.split(",").filter((s) => s.length > 0);
  },
  budget: (val, ctx) => {
    ctx.sync.budget = parsePositiveInt(val, "--budget");
  },
  after: (val, ctx) => {
    ctx.sync.after = val;
  },
  format: (val, ctx) => {
    if (val !== "compact" && val !== "json" && val !== "human") throw new CliFlagError("INVALID_FLAG", `Invalid format "${val}"`);
    ctx.sync.format = val;
  },
  "if-state": (val, ctx) => {
    ctx.sync.ifState = val;
  },
  "op-id": (val, ctx) => {
    requireCapability(ctx.caps.wal, "--op-id");
    ctx.sync.opId = val;
  },
  until: (val, ctx) => {
    requireCapability(ctx.caps.gate, "--until");
    ctx.sync.until = val;
  },
  timeout: (val, ctx) => {
    requireCapability(ctx.caps.gate, "--timeout");
    ctx.sync.timeoutMs = parseDurationMs(val);
  },
  "progress-fd": (val, ctx) => {
    requireCapability(ctx.caps.gate, "--progress-fd");
    ctx.sync.progressFd = parsePositiveInt(val, "--progress-fd");
  },
};

function applyAxisFlag(
  name: string,
  argv: readonly string[],
  idx: number,
  inlineVal: string | undefined,
  sync: MutableSyncAcc,
  caps: TransportCapabilities,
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
  handler(val, { caps, sync });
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
  const axisRes = applyAxisFlag(flagName, argv, idx, inlineVal, state.sync, state.caps);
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

export function parseCliArgsCore(app: TransportApp, argv: readonly string[], isTty: boolean): ParsedCliInvocation {
  const cmdName = argv[0];
  if (cmdName === undefined || cmdName.startsWith("-")) {
    throw new CliFlagError("INVALID_FLAG", `Unknown or missing command for app "${app.name}"`);
  }
  const command = app.commands.find((c) => c.name === cmdName);
  if (command === undefined) throw new CliFlagError("UNKNOWN_COMMAND", `Unknown command "${cmdName}"`);
  const sync: MutableSyncAcc = { format: isTty ? "human" : "compact" };
  const args: Record<string, JsonValue> = {};
  const state: ParseTokenState = { command, caps: app.capabilities, sync, args };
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
  const finalArgs: JsonObject = args;
  return { command, args: finalArgs, sync: finalSync };
}
