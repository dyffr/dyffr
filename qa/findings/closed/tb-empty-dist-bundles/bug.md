# tb-empty-dist-bundles — every packed `@dyffr/*` tarball ships a non-functional `dist/index.js`

## (a) Doc/spec expectation

`dyffr.project-structure.md` (§ "Zero-build development inside Bun via conditional exports", lines 239–252):

> Zero-build development inside Bun via conditional exports (`"bun"` resolves straight to TypeScript source; `"default"` resolves compiled JS + `.d.ts` for **external Node consumers**):
> ```json
> "files": ["dist"],
>   "exports": { ".": { ... "types": "./dist/index.d.ts", "default": "./dist/index.js" } }
> ```

`dyffr.architecture.md` §2 ("Pure Core ... embeddable directly") and §5 likewise assume external consumers can import the packaged modules. The `exports` map in every shipped tarball promises `"default": "./dist/index.js"` as the compiled ESM artifact.

## (b) Actual observed behavior

All 12 packed tarballs (`@dyffr/{contracts,viewsig,codec,merkle,store,store-redis,store-s3,wal,gate,cli,mcp,sdk}`) contain a `dist/index.js` that consists **only** of an `export { ... }` statement with **no definitions** (a `bun build` artifact emitting only the re-export shell). Any non-bun ESM consumer crashes at link time:

```
$ node -e "import('@dyffr/merkle').then(m=>console.log(Object.keys(m))).catch(e=>{console.error('ERR:',e.message);process.exit(1)})"
ERR: Export 'buildMerkleTrie' is not defined in module
```

Full sweep over all 12 packages (each fails identically):

```
contracts FAIL: Export 'BIN_FORMAT_VERSION' is not defined in module
viewsig   FAIL: Export 'assertScopeCompatible' is not defined in module
codec     FAIL: Export 'CodecError' is not defined in module
merkle    FAIL: Export 'buildMerkleTrie' is not defined in module
store     FAIL: Export 'MemoryBaselineStore' is not defined in module
store-redis FAIL: Export 'buildRedisKey' is not defined in module
store-s3  FAIL: Export 'buildS3ObjectKey' is not defined in module
wal       FAIL: Export 'WalError' is not defined in module
gate      FAIL: Export 'GateError' is not defined in module
cli       FAIL: Export 'CliFlagError' is not defined in module
mcp       FAIL: Export 'buildMcpTools' is not defined in module
sdk       FAIL: Export 'Store' is not defined in module
```

Root cause visible in the shipped artifact itself (`node_modules/@dyffr/merkle/dist/index.js`, 10 lines total — exports declared, nothing defined):

```js
// @bun
export {
  verifyHaveAttestation,
  parseHaveAttestation,
  extractRepairSubtree,
  computeAttestation,
  buildMerkleTrie
};
```

This includes the previously-suspected `@dyffr/merkle`: the breakage is not a missing `merkle.core.js` (the `.d.ts` chain resolves fine under `bundler` resolution); the entire *bundled JS* is an empty shell. Bun consumers are unaffected only because the `"bun"` export condition points at `./src/index.ts` (TypeScript source shipped in the tarball), completely bypassing `dist/`.

## (c) Severity

**critical** — the packages are unusable by any external Node/deno/bundler consumer; only Bun-via-TS-source consumers work.

## (d) Minimal explanation

`bun build` (mis)configuration emits an entry chunk containing only re-exports without the bundled module bodies, and `npm pack` shipped it. The `"default"` export condition — the one promised for "external Node consumers" — resolves to this broken file.
