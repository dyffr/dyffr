# tb-memorybaselinering-doc-api-mismatch — documented `MemoryBaselineRing` class is not exported by `@dyffr/codec`

## (a) Doc/spec expectation

`dyffr.demo.md` §4 ("Stateful Engine Embedding") instructs consumers to:

```ts
import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec";
...
const baselines = new MemoryBaselineRing({ maxEntriesPerScope: 8 });
```

`dyffr.architecture.md` §2/P2 likewise: "a built-in `MemoryBaselineRing`".

## (b) Actual observed behavior

The `@dyffr/codec` tarball exports only the factory `createMemoryBaselineRing`; there is no `MemoryBaselineRing` value export (the name exists only as a *type*):

```
$ bun -e "const m = await import('@dyffr/codec'); console.log('MemoryBaselineRing =', String(m.MemoryBaselineRing)); console.log('createMemoryBaselineRing =', String(typeof m.createMemoryBaselineRing));"
MemoryBaselineRing = undefined
createMemoryBaselineRing = function
```

Consumer code copied verbatim from the demo doc fails at runtime (`new undefined(...)` → TypeError) and at type level (`import { MemoryBaselineRing } from "@dyffr/codec"` → TS: only a type import / not a value). The `dist/index.js` shell also lists `createMemoryBaselineRing` and no `MemoryBaselineRing`.

## (c) Severity

**minor** — API naming divergence between the shipped package and the primary integration example; every consumer following the demo doc verbatim breaks.

## (d) Minimal explanation

Docs were written against the class API; the package ships a factory (`createMemoryBaselineRing`) instead. Doc and tarball must agree (either export the class or update the demo).
