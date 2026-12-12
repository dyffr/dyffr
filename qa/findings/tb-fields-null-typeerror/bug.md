# tb-fields-null-typeerror — `@dyffr/codec` crashes with raw `TypeError` (not typed error) on `view.fields: null`

## (a) Doc/spec expectation

`dyffr.architecture.md` §P2: "Pure core emits **typed outcome errors** ... independent of transport exit codes", and the mission contract for the codec is that bad inputs surface as typed `CodecError`/`DyffrDomainError` values, never raw crashes. `ViewOptions.fields` is typed `readonly string[] | undefined` (`@dyffr/codec` `frame/framer.types.d.ts`), so `null` is a type violation — but JS consumers (no type checking) routinely pass `null` for "no field filter", especially since the demo's view objects use field lists conditionally.

## (b) Actual observed behavior

Both `codec.canTryUnchanged(...)` and `codec.tryFrameUnchanged(...)` crash with an unguarded `TypeError` when `view.fields` is `null`:

```js
import { bindEntityPolicy, createCodec } from "@dyffr/codec";
const policy = bindEntityPolicy("Order", { key: "id", volatile: ["etaMin"] });
const codec = createCodec(policy, { crypto: { hmac: (v) => "hmac:" + v } });
const ents = [{ id: "a", etaMin: 1 }];
const state = codec.hashState(1, ents);
const since = { scope: "SC", state, cas: "v1", viewSig: null };
codec.canTryUnchanged({ scope: "SC", since, view: { fields: null } });
```

```
TypeError: null is not an object (evaluating 'fields.length')
      at computeFieldsTagInfo (.../node_modules/@dyffr/codec/src/frame/framer.core.ts:134:31)
      at canTryUnchangedCore (.../node_modules/@dyffr/codec/src/frame/framer.core.ts:168:19)
```

`process.exit = 1`, no typed error thrown. (Note: other view options accept falsy gracefully — `fields: undefined` works and yields the documented `"="` / `"=:v2"` fast path.)

## (c) Severity

**minor** — requires a JS (untyped) consumer passing `null`; TS consumers are protected by the declared `readonly string[] | undefined` type.

## (d) Minimal explanation

`computeFieldsTagInfo` guards only `fields === undefined`, not `null`; the input is never validated into a typed `CodecError`.
