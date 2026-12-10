import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DyffrDomainError, type FrameKind, type JsonObject, type JsonValue, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import { getTestTempPrefix } from "./test-preload";

export function deepFreeze<T extends object>(value: T): T {
  if (ArrayBuffer.isView(value)) return value;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const child = value[key];
    if (typeof child === "object" && child !== null) deepFreeze(child);
  }
  Object.freeze(value);
  return value;
}

export async function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), getTestTempPrefix()));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function withEnv<T>(overrides: Readonly<Record<string, string | undefined>>, fn: () => T | Promise<T>): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const key of Object.keys(overrides)) {
    prev.set(key, process.env[key]);
    const nextValue = overrides[key];
    if (nextValue === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = nextValue;
  }
  try {
    return await fn();
  } finally {
    for (const [key, oldValue] of prev) {
      if (oldValue === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = oldValue;
    }
  }
}

export async function withCwd<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
  }
}

export async function assertIdempotent<TIn extends object, TOut>(fn: (input: TIn) => TOut | Promise<TOut>, input: TIn): Promise<TOut> {
  const frozen = deepFreeze(input);
  const first = await fn(frozen);
  expect(await fn(frozen)).toStrictEqual(first);
  const [c1, c2] = await Promise.all([fn(frozen), fn(frozen)]);
  expect(c1).toStrictEqual(first);
  expect(c2).toStrictEqual(first);
  return first;
}

export function assertRoundTrip<T, TWire>(encode: (v: T) => TWire, decode: (w: TWire) => T, value: T): void {
  const frozen = typeof value === "object" && value !== null ? deepFreeze(value) : value;
  expect(decode(encode(frozen))).toStrictEqual(frozen);
}

export interface SeededRng {
  nextU32(): number;
  nextInt(minInclusive: number, maxExclusive: number): number;
  nextBool(): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
  nextString(alphabet: string, minLen: number, maxLen: number): string;
}

export function createRng(seed: number): SeededRng {
  let state = seed >>> 0;
  const nextU32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const nextInt = (minInclusive: number, maxExclusive: number): number => {
    if (maxExclusive <= minInclusive) throw new RangeError(`invalid range [${minInclusive}, ${maxExclusive})`);
    return minInclusive + (nextU32() % (maxExclusive - minInclusive));
  };
  const pick = <T>(items: readonly T[]): T => {
    const item = items[nextInt(0, items.length)];
    if (item === undefined) throw new RangeError("cannot pick from empty array");
    return item;
  };
  const shuffle = <T>(items: readonly T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = nextInt(0, i + 1);
      const a = out[i];
      const b = out[j];
      if (a !== undefined && b !== undefined) {
        out[i] = b;
        out[j] = a;
      }
    }
    return out;
  };
  const nextString = (alphabet: string, minLen: number, maxLen: number): string => {
    const len = nextInt(minLen, maxLen + 1);
    let out = "";
    for (let i = 0; i < len; i++) out += alphabet[nextInt(0, alphabet.length)] ?? "";
    return out;
  };
  return { nextU32, nextInt, nextBool: () => (nextU32() & 1) === 1, pick, shuffle, nextString };
}

export async function assertProperty<T>(
  name: string,
  seed: number,
  runs: number,
  generate: (rng: SeededRng, runIdx: number) => T,
  check: (sample: T, runIdx: number) => void | Promise<void>,
): Promise<void> {
  const rng = createRng(seed);
  for (let i = 0; i < runs; i++) {
    const sample = generate(rng, i);
    try {
      await check(sample, i);
    } catch (err) {
      if (err instanceof Error) throw new Error(`[property:${name} seed=${seed} run=${i}] ${err.message}`, { cause: err });
      throw new Error(`[property:${name} seed=${seed} run=${i}] non-Error failure`);
    }
  }
}

export async function assertDomainErrorCode(fn: () => void | Promise<void>, expectedCode: string): Promise<DyffrDomainError> {
  let caught: DyffrDomainError | null = null;
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof DyffrDomainError)) throw err instanceof Error ? err : new TypeError("non-Error thrown");
    caught = err;
  }
  if (caught === null) throw new TypeError(`expected DyffrDomainError(${expectedCode}) but resolved`);
  expect(caught.code).toBe(expectedCode);
  return caught;
}

export async function assertMetamorphic<TBase extends object, TResult>(
  base: TBase,
  transform: (b: TBase) => TBase,
  extractInvariant: (res: TResult) => JsonValue,
  run: (input: TBase) => TResult | Promise<TResult>,
): Promise<TResult> {
  const rBase = await run(deepFreeze(base));
  const rAlt = await run(deepFreeze(transform(base)));
  expect(extractInvariant(rAlt)).toStrictEqual(extractInvariant(rBase));
  return rBase;
}

export async function assertOracleParity<TInput extends object, TOut>(
  samples: readonly TInput[],
  oracleA: (input: TInput) => TOut | Promise<TOut>,
  oracleB: (input: TInput) => TOut | Promise<TOut>,
): Promise<void> {
  for (const sample of samples) {
    const frozen = deepFreeze(sample);
    expect(await oracleA(frozen)).toStrictEqual(await oracleB(frozen));
  }
}

export interface CliCapture {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SpawnCliOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cwd?: string | undefined;
  readonly stdin?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

function mergeSpawnEnv(overrides: Readonly<Record<string, string | undefined>> | undefined): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  if (overrides === undefined) return env;
  for (const key of Object.keys(overrides)) {
    const value = overrides[key];
    if (value === undefined) Reflect.deleteProperty(env, key);
    else env[key] = value;
  }
  return env;
}

export async function spawnCliWithOptions(cmd: readonly string[], options: SpawnCliOptions = {}): Promise<CliCapture> {
  const env = mergeSpawnEnv(options.env);
  const baseOpts = options.cwd !== undefined ? { cwd: options.cwd, env } : { env };
  const proc =
    options.stdin !== undefined
      ? Bun.spawn([...cmd], { ...baseOpts, stdin: new TextEncoder().encode(options.stdin), stdout: "pipe", stderr: "pipe" })
      : Bun.spawn([...cmd], { ...baseOpts, stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer =
    options.timeoutMs !== undefined
      ? setTimeout((): void => {
          timedOut = true;
          proc.kill();
        }, options.timeoutMs)
      : null;
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) throw new Error(`spawnCliWithOptions timed out after ${options.timeoutMs ?? 0}ms: ${cmd.join(" ")}`);
    return { exitCode, stdout, stderr };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function spawnCli(cmd: readonly string[], envOverrides: Record<string, string> = {}): Promise<CliCapture> {
  return spawnCliWithOptions(cmd, { env: envOverrides });
}

export async function spawnCliRace(
  specs: readonly { readonly cmd: readonly string[]; readonly options?: SpawnCliOptions | undefined }[],
): Promise<readonly CliCapture[]> {
  return Promise.all(specs.map((spec) => spawnCliWithOptions(spec.cmd, spec.options)));
}

export function assertErrorPayload(stderrText: string, expectedCode: string): JsonObject {
  const lines = stderrText.trim().split("\n");
  const jsonLine = [...lines].reverse().find((line) => line.trim().startsWith("{")) ?? "";
  const parsed = parseJsonValue(jsonLine);
  if (parsed === null || !isJsonObject(parsed)) throw new TypeError(`expected JSON error payload on stderr, got: ${stderrText}`);
  expect(parsed["code"]).toBe(expectedCode);
  expect(typeof parsed["retryable"]).toBe("boolean");
  expect(typeof parsed["trace_id"]).toBe("string");
  return parsed;
}

export function assertFrameJsonShape(jsonText: string, expectedKind: FrameKind): JsonObject {
  const parsed = parseJsonValue(jsonText);
  if (parsed === null || !isJsonObject(parsed)) throw new TypeError(`expected frame JSON object, got: ${jsonText}`);
  expect(parsed["kind"]).toBe(expectedKind);
  if (expectedKind === "plan") expect(parsed["token"]).toBeNull();
  if (expectedKind === "snapshot") expect(Array.isArray(parsed["entities"])).toBe(true);
  if (expectedKind === "delta" || expectedKind === "plan") expect(Array.isArray(parsed["ops"])).toBe(true);
  return parsed;
}

export function assertNoSecretLeak(payload: string | JsonValue, plaintextSecret: string): void {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  expect(serialized.includes(plaintextSecret)).toBe(false);
}
