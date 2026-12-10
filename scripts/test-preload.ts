import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";

export interface IsolationSnapshot {
  readonly cwd: string;
  readonly env: ReadonlyMap<string, string>;
  readonly tempPrefix: string;
}

export function getTestTempPrefix(): string {
  return `dyffr-test-${process.pid}-`;
}

export function captureIsolationSnapshot(tempPrefix: string = getTestTempPrefix()): IsolationSnapshot {
  const env = new Map<string, string>();
  for (const key of Object.keys(process.env)) {
    const value = process.env[key];
    if (value !== undefined) env.set(key, value);
  }
  return { cwd: process.cwd(), env, tempPrefix };
}

function diffEnvKeys(base: ReadonlyMap<string, string>): readonly string[] {
  const diffs: string[] = [];
  const currKeys = new Set<string>(Object.keys(process.env));
  for (const [key, baseValue] of base) {
    const currValue = process.env[key];
    if (currValue === undefined) diffs.push(`-${key}`);
    else if (currValue !== baseValue) diffs.push(`~${key}`);
    currKeys.delete(key);
  }
  for (const extra of currKeys) {
    if (process.env[extra] !== undefined) diffs.push(`+${extra}`);
  }
  return diffs.toSorted();
}

export function detectIsolationLeaks(snapshot: IsolationSnapshot, baseTmpDir: string = tmpdir()): readonly string[] {
  const leaks: string[] = [];
  const currCwd = process.cwd();
  if (currCwd !== snapshot.cwd) leaks.push(`cwd mutated from ${snapshot.cwd} to ${currCwd}`);
  const envDiffs = diffEnvKeys(snapshot.env);
  if (envDiffs.length > 0) leaks.push(`process.env leaked keys: ${envDiffs.join(", ")}`);
  const leakedDirs = readdirSync(baseTmpDir).filter((name) => name.startsWith(snapshot.tempPrefix));
  if (leakedDirs.length > 0) leaks.push(`leaked temp dirs: ${leakedDirs.join(", ")}`);
  return leaks;
}

process.env.TZ = "UTC";
const baseSnapshot = captureIsolationSnapshot();

process.on("uncaughtException", (error: Error, origin: NodeJS.UncaughtExceptionOrigin): void => {
  console.error(`[fatal:${origin}]`, error);
  process.exit(1);
});

process.on("exit", (code: number): void => {
  if (code !== 0) return;
  const leaks = detectIsolationLeaks(baseSnapshot);
  if (leaks.length > 0) {
    for (const leak of leaks) console.error(`test-residual: ${leak}`);
    process.exitCode = 1;
  }
});
