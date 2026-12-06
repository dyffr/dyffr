import type ts from "typescript";

export interface GateIssue {
  file: string;
  line: number;
  col: number;
  rule: string;
  message: string;
}

export interface PackageContext {
  key: string;
  dirPrefix: string;
  root: string;
  isPure: boolean;
}

export const PURE_PACKAGE_DIRS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle"]);

export const TRANSPORT_CONSOLE_ALLOW: ReadonlySet<string> = new Set([
  "packages/cli/src/channel.ts",
  "packages/cli/src/render-compact.ts",
  "packages/cli/src/render-human.ts",
  "packages/cli/src/render-json.ts",
  "packages/mcp/src/stdio.ts",
  "packages/mcp/src/http.ts",
]);

export const FORBIDDEN_PURE_GLOBALS: ReadonlySet<string> = new Set([
  "Bun",
  "Buffer",
  "Date",
  "Function",
  "WebSocket",
  "XMLHttpRequest",
  "clearImmediate",
  "clearInterval",
  "clearTimeout",
  "console",
  "crypto",
  "eval",
  "fetch",
  "globalThis",
  "performance",
  "process",
  "require",
  "setImmediate",
  "setInterval",
  "setTimeout",
]);

export const FORBIDDEN_NODE_BARE: ReadonlySet<string> = new Set([
  "buffer",
  "child_process",
  "crypto",
  "dgram",
  "events",
  "fs",
  "fs/promises",
  "http",
  "https",
  "net",
  "os",
  "path",
  "stream",
  "timers",
  "timers/promises",
  "url",
  "util",
  "worker_threads",
]);

export const NATIVE_REPLACED_NODE_IMPORTS: ReadonlySet<string> = new Set([
  "buffer",
  "child_process",
  "crypto",
  "http",
  "https",
  "node:buffer",
  "node:child_process",
  "node:crypto",
  "node:http",
  "node:https",
]);

export const BANNED_NPM_DEPS: ReadonlySet<string> = new Set([
  "@aws-sdk/client-s3",
  "axios",
  "better-sqlite3",
  "chalk",
  "chokidar",
  "commander",
  "date-fns",
  "dayjs",
  "dotenv",
  "express",
  "fast-glob",
  "fastify",
  "fs-extra",
  "glob",
  "got",
  "hono",
  "ioredis",
  "kleur",
  "koa",
  "lodash",
  "lodash-es",
  "minimist",
  "mkdirp",
  "moment",
  "nanoid",
  "node-fetch",
  "ora",
  "redis",
  "rimraf",
  "sqlite3",
  "underscore",
  "undici",
  "uuid",
  "ws",
  "yargs",
]);

export const MUTATING_METHODS: ReadonlySet<string> = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

export const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
export const WEAK_MATCHERS: ReadonlySet<string> = new Set(["toBeDefined", "toBeTruthy", "toBeFalsy", "toBeTypeOf"]);
export const MOCK_TEST_IMPORTS: ReadonlySet<string> = new Set(["mock", "spyOn"]);
export const SKIP_TEST_PROPS: ReadonlySet<string> = new Set(["skip", "todo", "only"]);

export const ALLOWED_WORKSPACE_DEPS: Record<string, readonly string[]> = {
  "@dyffr/codec": [],
  "@dyffr/viewsig": ["@dyffr/codec"],
  "@dyffr/merkle": ["@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/store": ["@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/store-redis": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/store-s3": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/wal": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/gate": ["@dyffr/store", "@dyffr/codec", "@dyffr/viewsig"],
  "@dyffr/cli": ["@dyffr/viewsig"],
  "@dyffr/mcp": ["@dyffr/viewsig"],
  "@dyffr/sdk": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/merkle", "@dyffr/store", "@dyffr/wal", "@dyffr/gate"],
  "examples/shop": ["@dyffr/sdk", "@dyffr/cli", "@dyffr/mcp", "@dyffr/codec", "@dyffr/viewsig"],
  "examples/stateful-sqlite": ["@dyffr/codec", "@dyffr/viewsig", "@dyffr/cli", "@dyffr/mcp"],
};

export function isProductSrc(relPath: string): boolean {
  const [group, , dir] = relPath.split("/");
  return (group === "packages" || group === "examples") && dir === "src";
}

export function isTestPath(relPath: string): boolean {
  return relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts");
}

export function lineColAt(content: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lastNl = -1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i++) {
    if (content.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, col: limit - lastNl };
}

export function addNodeIssue(sf: ts.SourceFile, relPath: string, node: ts.Node, rule: string, message: string, issues: GateIssue[]): void {
  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  issues.push({ file: relPath, line: pos.line + 1, col: pos.character + 1, rule, message });
}
