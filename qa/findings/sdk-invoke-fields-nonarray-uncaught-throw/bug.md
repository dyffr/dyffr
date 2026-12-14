# sdk-invoke-fields-nonarray-uncaught-throw — non-array `fields` (string/object/null) escapes the SDK facade `app.invoke()` as an uncaught `CodecError` instead of the documented structured exit-1 error

## (a) Doc/spec expectation

The facade's programmatic entrypoint is the pure `TransportApp` contract, which **returns** a result (never throws) and maps every failure onto the Outcome Lattice:

- `docs/dyffr.architecture.md:215` (§5 Zero-Polyfill Transport Boundary):
  > Both `dyffr-cli` (`serveCli`) and `dyffr-mcp` (`serveMcp`) bind strictly to the pure `TransportApp` contract in `dyffr-contracts` … **returning `{ outcome, exitCode, frame?, renderEntities?, error? }`**
- `docs/dyffr.architecture.md:183` (Outcome Lattice, exit `1`):
  > `1` | `ERROR` | Empty | **Structured JSON error (`code`, `retryable`, `retry_after_ms`, `trace_id`, `hint`)**
- View-axis flag contract, `docs/dyffr.architecture.md:194`:
  > **View (`dyffr-codec` + `dyffr-viewsig`):** `--fields <list>`, `--budget <tokens>`, `--after <key>`, `--format <compact|json|human>`

`@dyffr/sdk`'s exported `TransportApp.invoke(input)` (the documented facade surface — `dyffr.app(...)` returns a `DyffrAppBuilder extends TransportApp`, `node_modules/@dyffr/contracts/dist/transport.types.d.ts`) therefore must surface malformed axis input as a structured `TransportErrorPayload` result, the way it already does for `since`/`have` mis-typing.

## (b) Actual observed behavior

Any non-array `sync.fields` — the single most common JS integration slip (a comma string, an object, or `null`) — **throws an uncaught `CodecError` out of `app.invoke()`**, violating the result contract and the Outcome Lattice; the caller's process crashes unless it happens to wrap the call:

```
$ bun probe.mjs
fields string   : THREW CodecError: view.fields must be an array of field paths
fields null     : THREW CodecError: view.fields must be an array of field paths
fields object   : THREW CodecError: view.fields must be an array of field paths
...
since number    : returned outcome=ERROR exit=1 code=INVALID_TOKEN hint=Invalid --since token
have number     : returned outcome=ERROR exit=1 code=INVALID_ATTESTATION hint=Invalid --have attestation
```

Throw site observed inside the shipped pipeline (`runQueryPipeline` → `frameEntitiesCore` → `normalizeViewFields`, `@dyffr/codec` framer): the SDK facade performs **no axis normalization/validation for the `fields` axis** before handing raw `AxisFlags` to the codec, while the baseline axes (`since`, `have`) ARE validated and return typed `INVALID_TOKEN` / `INVALID_ATTESTATION` results. The asymmetric handling proves the validation layer exists — the `fields` axis simply bypasses it and leaks a codec exception across the `TransportApp` boundary.

(Contrast: the CLI flag parser coerces `--fields "status"` into an array, so this only bites the programmatic facade consumer that demo §1's `dyffr.app(...)` object is explicitly designed for.)

Relation to existing finding: `tb-fields-null-typeerror` filed the *codec-tarball* surface (`codec.tryFrameUnchanged`/`canTryUnchanged` raising a raw `TypeError` on `fields: null` when called directly). This finding is the *SDK facade / TransportApp contract* surface: the documented `app.invoke()` integration crashes uncaught for every non-array `fields` shape (string/object/null) via a different code path (`runQueryPipeline` → `frameEntitiesCore`), and would still crash even if the codec-level TypeError were patched, because the facade never converts codec exceptions into Outcome-Lattice results.

## (c) Repro steps

1. `bash repro.sh` (packs all 12 `@dyffr/*` tarballs from the repo checkout into a temp dir, `npm install --offline` with overrides, runs a demo-§1-shaped task-tracker app under Bun).
2. The probe calls `app.invoke({ sync: { fields: "status" } })` inside try/catch; the exception escapes `invoke` → **exit 0 = bug reproduced**. If invoke returned a structured result (outcome ERROR exit 1), the script exits 1 = clean.

## (d) Impact

- Any programmatic consumer that passes a non-array `fields` (env var, query param, LLM-emitted string) crashes with an uncaught exception instead of receiving `{"code":…, "retryable":…, "trace_id":…}` on the documented error channel — precisely the failure mode the Outcome Lattice exists to prevent.
- Transport wrappers written against the `TransportApp` contract (custom transports are explicitly sanctioned by §5) cannot handle the throw: their typing says `invoke` only ever resolves.

## (e) Severity

**major (consumer-facing contract violation)** — uncaught crash on a one-property mistake at the SDK's primary programmatic boundary.
