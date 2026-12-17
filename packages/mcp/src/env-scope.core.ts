import { AsyncLocalStorage } from "node:async_hooks";

const envScope = new AsyncLocalStorage<Readonly<Record<string, string | undefined>>>();

export function runWithEnvScopeCore<T>(overrides: Readonly<Record<string, string | undefined>>, fn: () => Promise<T>): Promise<T> {
  const store: Record<string, string | undefined> = { ...overrides };
  return envScope.run(store, fn);
}

export function scopedEnvCore(key: string): string | undefined {
  const store = envScope.getStore();
  if (store !== undefined) return store[key];
  return process.env[key];
}
