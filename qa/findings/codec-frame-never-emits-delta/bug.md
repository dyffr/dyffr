# codec.frame() never emits transition-diff ops when upstream state actually changes — every change poll collapses to a full snapshot

**Severity:** HIGH (the product's central token-economy claim depends on delta ops)
**Component:** @dyffr/codec `frame()` (pure core) — corroborated through @dyffr/sdk query pipeline
**Filed by:** QA agent-04 (slot L-d, landing "Pick Your Layer" + hero install claims)

## DOC PREMISE (exact quotes)

- `docs/dyffr.demo.md:124-127` (Turn 2 — delta poll after upstream change):
  > `$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002 --fields status,ship,items,etaMin --budget 75`
  > `@n8c4q2z0:v2~f9c2,cord-004,h1`
  > `~ ord-001 +/etaMin 25`
  > `> ord-004 status="pending" ...`
- `docs/dyffr.demo.md:350-356` (§4 reference impl — the documented consumer call shape):
  > `return orderCodec.frame({ scope, prev: prevEntities ? { state: parsed!.state, cas: parsed!.cas, entities: prevEntities, viewSig: parsed!.viewSig } : null, curr: { ... }, view: opts, }).text;`
- `docs/dyffr.architecture.md:99-101` (Transition Diff Engine):
  > `Modified scalar/atomic value: ~ <key> /a/b: <old>→<new>` … `Nested map / keyed-collection insert or delete: ~ <key> +/a/c <val> and ~ <key> -/a/d`
- `docs/dyffr.landing-copy.md:207`:
  > `• Field change: ~ n-01 /ver: "1.8"→"1.9"`
- `docs/dyffr.landing-copy.md:184`:
  > `Agents get 1-token `=` polls, OCC diffs, and crash recovery.`
- `docs/dyffr.landing-copy.md:175-176` (Pure Core suffices):
  > `Mount **Pure Core** (`@dyffr/codec` + `@dyffr/viewsig`). Zero I/O, zero `.bin` cache, zero WAL, zero poller.`
- `docs/dyffr.architecture.md:82`: `frame({ scope, prev, curr, view, forceSnapshot? }) -> FrameResult { kind, token, text, ... }`

## OBSERVED (real runtime, bun 1.3.14 against packed dist tarballs via `bun install --offline`)

1. Pure core: `codec.frame({ scope, prev: { state, cas, entities } /* exact demo §4 shape */, curr: { changed state, cas: "v2" }, view })` returns
   `kind = "snapshot"` with text `"@YXNe5sS6/w-u3Fk-T:v2~duHdo\n+ o1 items={...} status=\"shipped\""` — the single changed field is re-inserted with `+`, never `~ o1 /status: "pending"→"shipped"`.
   Tried every plausible `prev` shape (viewSig object / string / absent, full digest vs 8-char prefix state, raw vs slice vs π_sync-projected entities, `forceSnapshot: false`): identical result.
2. Contrast proving the delta path exists but is dead on change: with `prev.state === curr.state` (no change) frame returns `kind = "delta"` (empty `@FVOGMAJB:v1~duHdo,h1`).
3. End-to-end `@dyffr/sdk` `dyffr.app(...).query(...)` + `app.invoke({... sync: { since: <token> }})`: idle poll correctly emits `=`, but after the backend entity changes and CAS rotates `v1→v2`, the delta poll emits a FULL snapshot
   `"@YXNe5sS6/DBUlX_cP:2~duHdo\n+ ord-001 ...\n+ ord-002 ..."` — no `~`/`>`/`-` ops.

## IMPACT

- The advertised economics ("Poll (volatile noise): 2 tok", "Field change: ~ n-01 /ver") are unreachable: every real change re-downloads the whole π_sync slice, so context cost degrades to snapshot-on-every-change (~-98% claim collapses for any mutating workload).
- CAS still rotates (`:v2`) and hop/ViewSig trailer are attached, so downstream consumers can't detect the fallback — silent behavioral corruption, not an error.
- `framePlan`/`slice` also crash on record-shaped entities (`{} is not iterable`), so no alternate documented path produces diffs.

## REPRO

`repro.sh` — standalone; installs @dyffr/codec + @dyffr/sdk (+deps) from the packed tarballs with bun --offline, runs the demo §4-shaped pure-core frame sequence and an sdk app.invoke delta poll.
Exit 0 = reproduced (verified: exit 0). Output in repro-output.txt.

## ORCHESTRATOR VERIFICATION + TRIAGE SCOPE (2026-12-14)
Re-verified exit 0 against the packed dist tarballs. Isolating detail for triage: the compiled `shop` binary (which bundles the workspace TypeScript sources via the `bun` export condition) demonstrably emits `~`/`>` delta ops in production sweeps, while the published dist artifacts consumed via `npm i` do not — the delta path is dead specifically in the **dist build** that the landing copy's `[ npm i @dyffr/codec ]` hero targets.
