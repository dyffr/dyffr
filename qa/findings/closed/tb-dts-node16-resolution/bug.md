# tb-dts-node16-resolution — shipped `.d.ts` entrypoints fail TS2307 under `moduleResolution: node16/nodenext`

## (a) Doc/spec expectation

`dyffr.project-structure.md` (lines 239–252) documents `"types": "./dist/index.d.ts"` in the package `exports` map as the surface for external consumers; `dyffr.demo.md` §1 shows TypeScript consumers importing `@dyffr/sdk`, `@dyffr/cli`, `@dyffr/mcp` directly. Consumers building with ESM-correct `moduleResolution: "node16"`/`"nodenext"` (the standard for Node ESM projects) must be able to resolve these entrypoints.

## (b) Actual observed behavior

Every shipped `dist/*.d.ts` uses **extensionless relative imports** (e.g. `export { buildMerkleTrie } from "./merkle.wire"`), which `node16`/`nodenext` resolution requires to carry the explicit `.js` extension. A minimal consumer fails to typecheck:

```ts
// consumer/node16-only.ts
import { parseToken } from "@dyffr/viewsig";
import { buildMerkleTrie } from "@dyffr/merkle";
import { createCodec } from "@dyffr/codec";
import { dyffr } from "@dyffr/sdk";
```

with tsconfig `{ "module": "node16", "moduleResolution": "node16", "strict": true }`:

```
node_modules/@dyffr/codec/dist/index.d.ts(1,48): error TS2307: Cannot find module './cache/ring.types' or its corresponding type declarations.
node_modules/@dyffr/codec/dist/index.d.ts(2,42): error TS2307: Cannot find module './cache/ring.wire' or its corresponding type declarations.
...
node_modules/@dyffr/merkle/dist/index.d.ts(1,85): error TS2307: Cannot find module './merkle.types' or its corresponding type declarations.
node_modules/@dyffr/merkle/dist/index.d.ts(2,121): error TS2307: Cannot find module './merkle.wire' or its corresponding type declarations.
node_modules/@dyffr/sdk/dist/index.d.ts(1,23): error TS2307: Cannot find module './app.wire' or its corresponding type declarations.
...
```

(Errors fire in all 12 packages; `exit code 2`.) The exact same consumer code **typechecks clean (0 errors)** under `moduleResolution: "bundler"`, proving the d.ts content itself is consistent — only the node16/nodenext resolution mode is broken.

## (c) Severity

**major** — external Node consumers using node16/nodenext (the default ESM-correct configuration) cannot consume the type declarations at all; only `bundler`-mode consumers work.

## (d) Minimal explanation

The per-file `.d.ts` emitter (`build-packages.ts` per `dyffr.project-structure.md`) does not rewrite relative specifiers to `.js`-suffixed form required by `node16` ESM resolution.
