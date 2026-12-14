# pkg-standardschema-jsonschema-required — spec-conformant `@standard-schema` filter sources compile clean but crash every query with `INVALID_POLICY`

## (a) Doc/spec expectation

`dyffr.demo.md` §1 ("Consumer SDK Integration", lines 10, 30–31, 49) documents reusing any `@standard-schema/spec` schema directly as `filters`:

> Statelesss external API wrappers consume the convenience `@dyffr/sdk` facade ... keeping existing Prisma/ORM models and **Zod schemas** with a sparse 7-line policy overlay
> ```ts
> // 2. Existing Zod input schemas reused directly for CLI flags & MCP inputSchema
> ...
> .query("orders", {
>   filters: z.object({ status: z.string().optional(), tier: z.string().optional() }),
> ```

`dyffr.architecture.md` P1 (line 70) makes the contract language-neutral via the standard-schema spec:

> **Universal Schema & Policy IR:** ... Command inputs normalize to **JSON Schema Draft 2020-12** (compiled from Zod/`@standard-schema/spec` in TS, Pydantic in Python, `schemars` in Rust) for cross-SDK CLI flag parsing and MCP `inputSchema` generation.

The `@standard-schema/spec` v1 contract itself is only `{ version, vendor, validate }`; the shipped type `@dyffr/contracts/dist/schema.types.d.ts` (lines 62–66) confirms `jsonSchema` is **optional** on both slots:

```ts
readonly "~standard": { version: 1; vendor: string; validate: ...;
    readonly jsonSchema?: StandardJsonSchemaHooks | undefined;   // line 64 — optional
};
readonly jsonSchema?: JsonSchemaObject | undefined;              // line 66 — optional
```

So a consumer implementing exactly the documented `@standard-schema/spec` surface (no `jsonSchema` extension) must typecheck and run.

## (b) Actual observed behavior

A strict-tsc-clean consumer (`tsc --strict --exactOptionalPropertyTypes --noUncheckedIndexedAccess --moduleResolution bundler` → **exit 0**) whose `filters` implements only the spec surface fails at the first `serveCli` invocation with **exit 1 / `INVALID_POLICY`**:

```
$ bun -e "const mod = await import('/tmp/qa2b/app/ts/speconly.ts'); const code = await mod.main(); console.log('RUNTIME EXIT:', code);"
{"code":"INVALID_POLICY","retryable":false,"trace_id":"f234c1b5-5c63-475e-a489-7c288a571c1e","hint":"Standard schema does not provide jsonSchema"}
RUNTIME EXIT: 1
```

Differential proof that the runtime check is presence-only and violates the typed optionality:

```
$ bun sdk-var.mjs   # three variants of SchemaSource
toplevel-only -> exit 0          (top-level jsonSchema present)
hooks-only    -> exit 0          (~standard.jsonSchema hooks present)
neither       -> exit 1          {"code":"INVALID_POLICY",...,"hint":"Standard schema does not provide jsonSchema"}
```

A schema carrying EITHER optional slot passes; a spec-conformant schema carrying NEITHER is rejected at runtime although the type marks both optional. Real-world `@standard-schema/spec` adapters that don't bundle Zod's proprietary `jsonSchema` extension (the spec does not define it) are type-valid but fatally rejected. Zod ≥4.6.7 happens to embed `~standard.jsonSchema` and works — masking the gap for Zod users only.

Type-level proof (strict compiler accepts the failing input):

```
$ node node_modules/typescript/bin/tsc --strict --exactOptionalPropertyTypes --noUncheckedIndexedAccess \
    --module esnext --moduleResolution bundler --target es2023 --noEmit ts/speconly.ts
TSC EXIT: 0
```

(`ts/speconly.ts` feeds `filters: { "~standard": { version: 1, vendor, validate } }` into `dyffr.app(...).query(...)`.)

## (c) Severity

**major** — every documented-schema-conformant SDK consumer hits `INVALID_POLICY` (exit 1) on its first CLI/MCP invocation, with a hint that names an optional-in-types field. Compile-time success + runtime mismatch on the primary adoption path (`dyffr.app().query()`).

## (d) Minimal explanation

`@dyffr/sdk`'s pipeline unconditionally requires a JSON Schema payload from the `filters` source (presence check on `~standard.jsonSchema` or `jsonSchema`), but the published `StandardSchemaLike` type and the `@standard-schema/spec` contract both declare `jsonSchema` optional. Either the runtime check must fall back to an empty/derived input schema, or the type must make `jsonSchema` required.
