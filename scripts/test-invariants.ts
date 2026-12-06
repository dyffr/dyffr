import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function deepFreeze<T extends object>(value: T): T {
  for (const key of Object.keys(value) as Array<keyof T>) {
    const child = value[key];
    if (typeof child === "object" && child !== null) deepFreeze(child);
  }
  Object.freeze(value);
  return value;
}

export async function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "dyffr-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

export function assertRoundTrip<T extends object, TWire>(encode: (v: T) => TWire, decode: (w: TWire) => T, value: T): void {
  const frozen = deepFreeze(value);
  expect(decode(encode(frozen))).toStrictEqual(frozen);
}

export async function assertLinear<TSmall, TLarge, TResult>(
  fn: (input: TSmall | TLarge) => TResult | Promise<TResult>,
  smallInput: TSmall,
  largeInput: TLarge,
  maxRatio = 25,
): Promise<void> {
  await fn(smallInput);
  let smallBest = Number.POSITIVE_INFINITY;
  let largeBest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i++) {
    const t0 = Bun.nanoseconds();
    await fn(smallInput);
    smallBest = Math.min(smallBest, Math.max(1, Bun.nanoseconds() - t0));
    const t1 = Bun.nanoseconds();
    await fn(largeInput);
    largeBest = Math.min(largeBest, Bun.nanoseconds() - t1);
  }
  expect(largeBest / smallBest).toBeLessThan(maxRatio);
}
