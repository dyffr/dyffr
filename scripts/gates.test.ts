import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { loadBaseTsConfig } from "../scripts/shared";
import { spawnCliWithOptions, withTempDir } from "../scripts/test-invariants";

const ROOT_DIR = resolve(import.meta.dir, "..");
const PURE_PKGS: readonly string[] = ["contracts", "viewsig", "codec", "merkle"];
const FORBIDDEN_MODULE_PREFIXES: readonly string[] = ["node:", "bun:ffi"];
const FORBIDDEN_GLOBALS: ReadonlySet<string> = new Set(["Bun", "fetch", "WebSocket", "setTimeout", "setInterval", "setImmediate"]);
const ALLOWED_DEPS: Readonly<Record<string, readonly string[]>> = {
  contracts: [],
  viewsig: ["contracts"],
  codec: ["contracts", "viewsig"],
  merkle: ["contracts", "codec"],
  wal: ["contracts", "store"],
  cli: ["contracts"],
  mcp: ["contracts"],
};
const UI_BANNED_DEPS: ReadonlySet<string> = new Set(["codec", "viewsig", "merkle", "store", "wal", "gate", "sdk"]);
const EXAMPLE_BANNED_DEPS: ReadonlySet<string> = new Set(["store", "wal", "gate", "sdk"]);

const taskTails: Promise<unknown>[] = [Promise.resolve()];

function lastTaskTail(): Promise<unknown> {
  return taskTails[taskTails.length - 1] ?? Promise.resolve();
}

function serialized(task: () => Promise<void> | void): Promise<void> {
  const run = lastTaskTail().then(
    () => task(),
    () => task(),
  );
  taskTails.push(
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

interface PkgManifest {
  readonly name: string;
  readonly deps: readonly string[];
}

function collectSrcFiles(dir: string, base: string, out: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) collectSrcFiles(join(dir, entry.name), rel, out);
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
}

function isForbiddenIoIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  return FORBIDDEN_GLOBALS.has(node.text);
}

function scanForbiddenIo(rel: string, sf: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (spec !== undefined && ts.isStringLiteral(spec) && FORBIDDEN_MODULE_PREFIXES.some((prefix) => spec.text.startsWith(prefix))) {
        found.push(`${rel}: forbidden module "${spec.text}"`);
      }
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "process") {
      if (node.name.text === "env" || node.name.text === "cwd") found.push(`${rel}: process.${node.name.text}`);
    }
    if (ts.isIdentifier(node) && isForbiddenIoIdentifier(node)) found.push(`${rel}: forbidden global ${node.text}`);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function scanWalStoreImports(): readonly string[] {
  const srcDir = join(ROOT_DIR, "packages/wal/src");
  const files: string[] = [];
  collectSrcFiles(srcDir, "", files);
  const found: string[] = [];
  for (const rel of files) {
    const text = readFileSync(join(srcDir, rel), "utf8");
    if (text.includes("@dyffr/store")) found.push(`packages/wal/src/${rel}`);
  }
  return found;
}

function readPkgManifest(pkgDir: string): PkgManifest {
  const raw = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {
    name?: string;
    dependencies?: Record<string, string>;
  };
  const deps = Object.keys(raw.dependencies ?? {})
    .filter((dep) => dep.startsWith("@dyffr/"))
    .map((dep) => dep.slice("@dyffr/".length));
  return { name: raw.name ?? "", deps };
}

function readWorkspaceDeps(): Map<string, readonly string[]> {
  const deps = new Map<string, readonly string[]>();
  for (const entry of readdirSync(join(ROOT_DIR, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = join(ROOT_DIR, "packages", entry.name);
    const manifest = readPkgManifest(pkgDir);
    deps.set(entry.name, manifest.deps);
  }
  return deps;
}

function detectDepCycles(deps: ReadonlyMap<string, readonly string[]>): readonly string[] {
  const state = new Map<string, number>();
  const cycles: string[] = [];
  const visit = (pkg: string, stack: readonly string[]): void => {
    const st = state.get(pkg) ?? 0;
    if (st === 1) {
      cycles.push(`${[...stack, pkg].join("->")}`);
      return;
    }
    if (st === 2) return;
    state.set(pkg, 1);
    for (const dep of deps.get(pkg) ?? []) visit(dep, [...stack, pkg]);
    state.set(pkg, 2);
  };
  for (const pkg of deps.keys()) visit(pkg, []);
  return cycles;
}

function transitiveDeps(pkg: string, deps: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> {
  const seen = new Set<string>();
  const stack = [...(deps.get(pkg) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined || seen.has(next)) continue;
    seen.add(next);
    stack.push(...(deps.get(next) ?? []));
  }
  return seen;
}

const ALL_WORKSPACE_PKGS: readonly string[] = [
  "contracts",
  "viewsig",
  "codec",
  "merkle",
  "store",
  "store-redis",
  "store-s3",
  "wal",
  "gate",
  "cli",
  "mcp",
  "sdk",
];

async function stageDistPackages(tmp: string): Promise<void> {
  const needsBuild = ALL_WORKSPACE_PKGS.some((pkg) => !existsSync(join(ROOT_DIR, "packages", pkg, "dist/index.js")));
  if (needsBuild) {
    const build = await spawnCliWithOptions(["bun", "run", "scripts/build-packages.ts"], { cwd: ROOT_DIR, timeoutMs: 180000 });
    expect(build.exitCode).toBe(0);
  }
  for (const pkg of ALL_WORKSPACE_PKGS) {
    const dst = join(tmp, "node_modules/@dyffr", pkg);
    mkdirSync(dst, { recursive: true });
    cpSync(join(ROOT_DIR, "packages", pkg, "package.json"), join(dst, "package.json"));
    cpSync(join(ROOT_DIR, "packages", pkg, "dist"), join(dst, "dist"), { recursive: true });
  }
}

describe("dyffr CI gate registry [DAG-AND-BUILD-GATES]", () => {
  test(
    "[DAG-001] zero I/O, timer, or FFI imports in pure core packages",
    () =>
      serialized(() => {
        const violations: string[] = [];
        for (const pkg of PURE_PKGS) {
          const files: string[] = [];
          collectSrcFiles(join(ROOT_DIR, "packages", pkg, "src"), "", files);
          for (const rel of files) {
            const sf = ts.createSourceFile(
              rel,
              readFileSync(join(ROOT_DIR, "packages", pkg, "src", rel), "utf8"),
              ts.ScriptTarget.Latest,
              true,
            );
            violations.push(...scanForbiddenIo(`packages/${pkg}/src/${rel}`, sf));
          }
        }
        expect(violations).toStrictEqual([]);
      }),
    30000,
  );

  test(
    "[DAG-002] strict acyclic workspace dependency graph",
    () =>
      serialized(() => {
        const deps = readWorkspaceDeps();
        const violations: string[] = [];
        for (const [pkg, allowed] of Object.entries(ALLOWED_DEPS)) {
          const actual = deps.get(pkg) ?? [];
          const unexpected = actual.filter((dep) => !allowed.includes(dep));
          if (unexpected.length > 0) violations.push(`${pkg}: unexpected deps ${unexpected.join(", ")}`);
        }
        violations.push(...detectDepCycles(deps).map((cycle) => `dependency cycle ${cycle}`));
        for (const ui of ["cli", "mcp"]) {
          const closure = [...transitiveDeps(ui, deps)].filter((dep) => UI_BANNED_DEPS.has(dep));
          if (closure.length > 0) violations.push(`${ui}: transitive banned deps ${closure.join(", ")}`);
        }
        const example = readPkgManifest(join(ROOT_DIR, "examples/stateful-sqlite"));
        const banned = example.deps.filter((dep) => EXAMPLE_BANNED_DEPS.has(dep));
        if (banned.length > 0) violations.push(`examples/stateful-sqlite: banned deps ${banned.join(", ")}`);
        violations.push(...scanWalStoreImports().map((rel) => `${rel}: direct @dyffr/store source import`));
        expect(violations).toStrictEqual([]);
      }),
    30000,
  );

  test(
    "[DAG-003] isolatedDeclarations and workspace build emit clean dist",
    () =>
      serialized(async () => {
        const config = loadBaseTsConfig(ROOT_DIR);
        expect(config.options.isolatedDeclarations).toBe(true);
        const build = await spawnCliWithOptions(["bun", "run", "scripts/build-packages.ts"], { cwd: ROOT_DIR, timeoutMs: 180000 });
        expect(build.stderr).toBe("");
        expect(build.exitCode).toBe(0);
      }),
    240000,
  );

  test(
    "[DAG-004] toolchain gates pass and preload leak detector trips on intentional pollution",
    () =>
      serialized(async () => {
        expect(process.env.TZ).toBe("UTC");
        const bunfig = readFileSync(join(ROOT_DIR, "bunfig.toml"), "utf8");
        expect(bunfig.includes("coverageThreshold = 0.9")).toBe(true);
        expect(bunfig.includes('preload = ["./scripts/test-preload.ts"]')).toBe(true);
        await withTempDir(async (fakeTmp) => {
          const preloadPath = join(ROOT_DIR, "scripts/test-preload.ts");
          const probeScript = [
            'import { mkdirSync, rmSync } from "node:fs";',
            'import { join } from "node:path";',
            `import { captureIsolationSnapshot, detectIsolationLeaks, getTestTempPrefix } from ${JSON.stringify(preloadPath)};`,
            `const fakeTmp = ${JSON.stringify(fakeTmp)};`,
            'const subCwd = join(fakeTmp, "sub");',
            "mkdirSync(subCwd);",
            "const snap = captureIsolationSnapshot(getTestTempPrefix());",
            "if (detectIsolationLeaks(snap, fakeTmp).length !== 0) process.exit(2);",
            'process.env["__DYFFR_LEAK_PROBE__"] = "1";',
            'if (!detectIsolationLeaks(snap, fakeTmp).some((m) => m.includes("+__DYFFR_LEAK_PROBE__"))) process.exit(3);',
            'Reflect.deleteProperty(process.env, "__DYFFR_LEAK_PROBE__");',
            "const prev = process.cwd(); process.chdir(subCwd);",
            'if (!detectIsolationLeaks(snap, fakeTmp).some((m) => m.includes("cwd mutated"))) process.exit(4);',
            "process.chdir(prev);",
            'const leakDir = join(fakeTmp, getTestTempPrefix() + "intentional"); mkdirSync(leakDir);',
            'if (!detectIsolationLeaks(snap, fakeTmp).some((m) => m.includes("leaked temp dirs"))) process.exit(5);',
            "rmSync(leakDir, { recursive: true, force: true });",
          ].join("\n");
          const probe = await spawnCliWithOptions(["bun", "-e", probeScript], { cwd: ROOT_DIR, timeoutMs: 30000 });
          expect(probe.exitCode).toBe(0);
        });
        const biome = await spawnCliWithOptions(["bunx", "biome", "check", "."], { cwd: ROOT_DIR, timeoutMs: 120000 });
        expect(biome.exitCode).toBe(0);
        const knip = await spawnCliWithOptions(["bunx", "knip", "--no-progress"], { cwd: ROOT_DIR, timeoutMs: 120000 });
        expect(knip.exitCode).toBe(0);
        const jscpd = await spawnCliWithOptions(["bunx", "jscpd", "--config", ".jscpd.json"], { cwd: ROOT_DIR, timeoutMs: 120000 });
        expect(jscpd.exitCode).toBe(0);
        const gate = await spawnCliWithOptions(["bun", "run", "lint:gate"], { cwd: ROOT_DIR, timeoutMs: 120000 });
        expect(gate.exitCode).toBe(0);
      }),
    300000,
  );

  test(
    "[DAG-005] packed/dist @dyffr/* default ESM entrypoints define runtime exports under Node",
    () =>
      serialized(async () => {
        const nodeBin = Bun.which("node");
        if (nodeBin === null) throw new Error("DAG-005 requires node binary");
        await withTempDir(async (tmp) => {
          await stageDistPackages(tmp);
          const nodeSafe = new Set(["contracts", "viewsig", "codec", "merkle", "wal", "cli", "mcp"]);
          for (const pkg of ALL_WORKSPACE_PKGS) {
            const entryUrl = pathToFileURL(join(tmp, "node_modules/@dyffr", pkg, "dist/index.js")).href;
            const script = `import(${JSON.stringify(entryUrl)}).then((m)=>{if(Object.keys(m).length===0)process.exit(2);}).catch((e)=>{console.error(e.message);process.exit(1);});`;
            const res = await spawnCliWithOptions([nodeBin, "--input-type=module", "-e", script], { cwd: tmp, timeoutMs: 15000 });
            expect(res.stderr).not.toContain("is not defined in module");
            if (nodeSafe.has(pkg)) {
              expect(res.exitCode).toBe(0);
            }
          }
        });
      }),
    240000,
  );

  test(
    "[DAG-006] shipped dist/*.d.ts declarations resolve cleanly under node16 and nodenext",
    () =>
      serialized(async () => {
        await withTempDir(async (tmp) => {
          await stageDistPackages(tmp);
          writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "dist-dts-consumer", private: true, type: "module" }));
          const consumerPath = join(tmp, "consumer.ts");
          writeFileSync(
            consumerPath,
            [
              'import { PROTOCOL_VERSION } from "@dyffr/contracts";',
              'import { parseToken } from "@dyffr/viewsig";',
              'import { createCodec } from "@dyffr/codec";',
              'import { buildMerkleTrie } from "@dyffr/merkle";',
              'import { createIntentWal } from "@dyffr/wal";',
              'import { waitForGate } from "@dyffr/gate";',
              'import { createFsStore } from "@dyffr/store";',
              'import { serveCli } from "@dyffr/cli";',
              'import { serveMcp } from "@dyffr/mcp";',
              'import { dyffr } from "@dyffr/sdk";',
              "void [PROTOCOL_VERSION, parseToken, createCodec, buildMerkleTrie, createIntentWal, waitForGate, createFsStore, serveCli, serveMcp, dyffr];",
            ].join("\n"),
          );
          for (const kind of [ts.ModuleResolutionKind.Node16, ts.ModuleResolutionKind.NodeNext]) {
            const opts: ts.CompilerOptions = {
              strict: true,
              noEmit: true,
              skipLibCheck: false,
              module: kind === ts.ModuleResolutionKind.Node16 ? ts.ModuleKind.Node16 : ts.ModuleKind.NodeNext,
              moduleResolution: kind,
              target: ts.ScriptTarget.ES2022,
              types: [],
            };
            const program = ts.createProgram([consumerPath], opts);
            const diags = ts
              .getPreEmitDiagnostics(program)
              .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
            expect(diags).toStrictEqual([]);
          }
        });
      }),
    240000,
  );
});
