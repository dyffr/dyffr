# BUG: OCC `CAS_CONFLICT` "exact divergence" frame degenerates into a full-collection snapshot whenever >=2 entities changed since the caller's expected CAS — the trailer-less Turn-5a exact-diff promise only holds for single-entity gaps

**Agent:** blackbox slot 03 (Task L-c — landing-copy Turns 4–6 / Five Silent Killers / Pick-Your-Layer)
**Surface:** shop CLI (`$W/bin/shop`), also confirmed identical degeneration over MCP stdio (`shop mcp`) and MCP HTTP (`shop mcp --http`)
**Severity:** major — headline OCC token-economy promise ("Exit 4 + exact 10-token diff") silently degrades to a full re-dump on the error path; no window/forgery involved (pristine caller)

## DOC PREMISE (exact quotes)

- `docs/dyffr.landing-copy.md:129-134` (Turn 5a):
  > `# 5a. OCC collision returns exact divergence`
  > `$ fleet patch n-01 --ver 1.9 --op-id op-8 --if-state a9f2k1x8/r7x2q9b1:e9~f7c4,cn-07,h1`
  > `@k8v3m1p4:e10`
  > `~ n-01 /ver: "1.8"→"1.8.1"`
  > `# exit 4 | stderr: CAS_CONFLICT (e9 -> e10)`
  The doc's flow (`:131`, 4-second proof "Turn 4 (CAS clash): Exit 4 + exact 10-token diff") is the **trailer-less** continuation token form, and the frame shows **only** the concurrent writer's transition.
- `docs/dyffr.landing-copy.md:190`: `Write (OCC clash): ~2,600 tok → ~18 tok  (-99.3%)`
- `docs/dyffr.architecture.md:184` (Outcome Lattice): exit `4` = "Divergence Frame (`@...` + diff **from expected**) on `CAS_CONFLICT`".

## OBSERVED (real output; standalone repro.sh exits 0)

Pristine 4-order scratch world, trailer-less token minted from a `--fields status` read, upstream SRE write bumps CAS before the agent's mutation:

**Case B (control, exactly 1 entity changed upstream) — promise HOLDS:**
```
$ shop updateOrder --id ord-001 --status shipped --op-id op-r2 --if-state YXNe5sS6/<…>:v1
@ZSVqnhwc:v2~h1
~ ord-004 /status: "pending"→"packed"
# exit 4 | {"code":"CAS_CONFLICT","retryable":true,"expected":"v1","actual":"v2"}
```

**Case A (2 entities changed upstream, same trailer-less token shape) — promise BROKEN:**
```
$ shop updateOrder --id ord-001 --status shipped --op-id op-r1 --if-state YXNe5sS6/<…>:v1
@YXNe5sS6/o9uJ028D:v2
+ ord-001 cardToken="hmac:JoCq…" customer="alice" items={sku-9={price=50,qty=1}} ship={city="NYC",note="leave",zip="10001"} status="pending" tier="vip"
+ ord-002 cardToken="hmac:qZE8…" customer="bob"   items={sku-4={price=20,qty=2}} ship={city="SF",…}   status="packed" tier="std"
+ ord-003 cardToken="hmac:wfO3…" customer="carl"  items={sku-8={price=45,qty=1}} ship={city="TX",…}   status="packed" tier="std"
+ ord-004 cardToken="hmac:p_6M…" customer="dana"  items={sku-2={price=80,qty=1}} ship={city="LA",…}   status="pending" tier="std"
# exit 4 | {"code":"CAS_CONFLICT","retryable":true,"expected":"v1","actual":"v2"}
```

Zero `~` delta ops; the "divergence frame" is a complete snapshot under the **default full fieldset** (cardToken/customer/items/ship emitted despite the caller's `--fields status` ViewSig), with the returned token's ViewSig/hop dropped. Discriminator is the **number of entities changed between expected and actual CAS** (>=2 → snapshot; 1 → exact `~` diff), verified across:
- 1 CAS bump carrying 2+ entity edits (raw backend write), and
- 2+ sequential committed mutations between expected and actual (CLI, MCP stdio, and MCP HTTP all emit the same full snapshot, e.g. stale `…/5gae4sy6:v8` vs actual v10 → identical full snapshot on all three transports).

## IMPACT

Any OCC collision in which >=2 entities moved since the caller's snapshot (the *normal* case under concurrent writers, and exactly the fleet-gauntlet world of 24 nodes) costs a full-collection re-dump instead of the promised ~10–18-token exact diff — on the routine, guaranteed error path. With the 20-order shop world this re-enters entity data (secrets in HMAC form) the caller already holds (Axiom 1.1.2); the `-99.3%` Write-clash economics claim is falsified for this path.

## DISTINCTNESS FROM FILED FINDINGS

- `conflict-divergence-frame-viewsig-window-leak` files the **window/privacy leak** (windowed token `~…,cord-001`, entities beyond the cut leaked). Here the token is **trailer-less** (no window promised — nothing "leaks"); the violation is the exact-diff promise itself degenerating, and the trigger (>=2 changed entities) is independent of any window boundary.
- `mutate-viewsig-full-snapshot-bloat` files **post-commit success** frames carrying a ViewSig trailer. This is the **exit-4 CAS_CONFLICT** path with a trailer-less token.
- `viewsig-forged-trailer-bypass` requires a forged trailer; here the caller's token is pristine and unmodified.

## REPRO

`repro.sh` in this directory (standalone; builds its own scratch `$DYFFR_QA_DB` seed + fresh cache; exit 0 = reproduced, 1 = clean). Case A (2 upstream entity changes) must yield >=2 `+` snapshot lines and 0 `~` delta ops on exit 4; control Case B (1 entity change) must yield the exact `~` delta.

## RELATION TO KNOWN FINDINGS (not a re-file)
`conflict-divergence-frame-viewsig-window-leak` (filed 2026-12-14, demo-promise sweep) documented a **windowed-trailer** token receiving a full snapshot on CAS_CONFLICT with 2 upstream entity changes. This finding establishes the sharper discriminator on the **trailer-less pristine-token** path the landing copy and demo Turn 4c actually script: the divergence frame is exact (`~` ops only) for exactly one upstream transition and degenerates to a full-collection snapshot under the default fieldset for >=2 — no window, no ViewSig, no forgery involved. Triage should treat the windowed-token leak as a special case of this transition-count degeneration unless the two paths split.
