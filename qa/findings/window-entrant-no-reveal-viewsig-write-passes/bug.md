# BUG: window entrant whose key lies inside the prior cut range is never revealed (no `>`/`+`), yet the frame's cut claims it — and a ViewSig-gated write to the never-transmitted entity succeeds

**Agent:** blackbox slot 02 (Task L-b) — landing-copy Gauntlet Turns 1–3 / WhatsApp bullets
**Surfaces:** shop CLI
**Severity:** major — permanent caller blind spot + blind-spot write protection defeated by composition: the agent holds a token whose recorded cut asserts an entity it has never received, and can mutate that entity through `--if-state` (exit 0) while the same guard correctly aborts for entities beyond the cut.

## DOC PREMISE (exact quotes, verified before filing)

- `docs/dyffr.landing-copy.md:90` — "`> n-07`: promoted into view (`>` never `+`)." (Turn-2 promise: entities entering the view are always surfaced to the caller.)
- `docs/dyffr.landing-copy.md:69` — "`cn-02` locks the exact cut boundary inside the token." (the boundary tag in the token describes exactly what the caller has received)
- `docs/dyffr.landing-copy.md:43` — "**Blind-Spot Writes:** `--if-state` checks `ViewSig` bounds before touching the DB. Mutating an entity outside a truncated slice aborts with `HIDDEN_TARGET` (`Exit 4`)." (guard premise; the failure mode below lets a caller write an entity it has never seen because the suppressed reveal leaves it "inside bounds" on paper only)
- `docs/dyffr.architecture.md:156` — "Entities newly entering the window render as `> <key> <attrs>` (never `~`)."
- `docs/dyffr.architecture.md:155` — "Off-window mutations (entities remaining strictly outside **both** previous and current `(AfterKey, CutKey]` windows …) are suppressed from delta ops" — the entrant below is inside the **current** window, so suppression is not licensed by this clause.
- `docs/dyffr.architecture.md:158` — "Truncated output ends with `... <shown>/<total>[+] ><cut_key>`".

## OBSERVED (deterministic; see repro.sh, exit 0 = reproduced)

Seed: `ord-001` vip, `ord-004` vip, `ord-002`/`ord-003` std (+ `spam-*`), budget window = `{ord-001, ord-004}`, cut `cord-004`. Caller's fresh slice token transmits **only** `ord-001` and `ord-004`.

1. Upstream: delete in-window `ord-004` (autoscaler actor), bump CAS via a no-op `updateOrder` (rev 8→9). Poll `--since`:

```
$ shop orders --fields status,ship,etaMin --budget 55 --since "$T0"
@LpEJVETz:v9~fxAA,cord-002,h1
- ord-004
< 1
... 2/19 >ord-002
```

* The tombstone `- ord-004` is correct, but the new window entrant `ord-002` renders **nothing** — no `>`, no `+`, no `~` line. The boundary line and the token's cut tag (`cord-002`) both claim `ord-002` is inside the transmitted window, so the caller's reconstructed slice is missing an entity the frame itself asserts. (Secondary, same frame: `< 1` is spurious — `ord-004` left via tombstone, 0 entities were displaced; pattern cross-referenced in filed `window-reveal-displacement`.)
* Contrast (control, same binary): a priority promotion whose key sorts **beyond** the prior cut renders correctly — `> ord-004 etaMin=18 ship={…} status="pending"` + `< 1` — so the reveal op exists and works only for entrants outside the prior `(…, CutKey]` key range. With a priority-reordered budget window, key range ≠ transmitted set, and entrants inside the prior key range are silently swallowed.

2. Composition — blind-spot write with the frame token (caller has never received `ord-002`):

```
$ shop updateOrder --id ord-002 --status packed --if-state "LpEJVETz:v9~fxAA,cord-002,h1" --op-id blindspot-1
@…:v10
+ <full 20-entity snapshot>
exit=0                      # guard PASSED; backend mutated
$ shop updateOrder --id ord-003 --status packed --if-state "LpEJVETz:v9~fxAA,cord-002,h1" --op-id blindspot-2
exit=4
{"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig window"}
```

`ord-003` (outside the recorded cut) is correctly blocked; `ord-002` (inside the recorded cut but **never transmitted**) sails through. The `HIDDEN_TARGET` guarantee of `landing-copy.md:43` is defeated for exactly the entity the reveal suppression hid: the caller performs an OCC-style write against state it has never observed.

## IMPACT

- Any budget/priority window re-slice where the entrant's key sorts within the previous cut range (in-window entity deletion, priority demotion of a window member, budget growth) silently produces frames whose cut tag asserts entities absent from the caller's map — the `cn-02` "exact boundary" contract (`landing-copy.md:69`) becomes a lie for those entities.
- The caller can then pass `--if-state` pre-flight for the never-seen entity (`Exit 0`, DB mutated). The "Blind-Spot Writes" silent killer is bypassed by composition, and the write is not OCC-safe (caller had no prior state of the target).
- On every later poll the caller still receives no repair: the phantom entity never appears until it happens to leave/re-enter the window or a field it renders changes.

## REPRO

`repro.sh` in this directory (standalone; restores `db/orders.json` on exit; exit 0 = reproduced). Runtime < 5 s.

## RELATION TO KNOWN FINDINGS (not re-files)

- `window-reveal-displacement` — reveal rendered as `+` (entity IS rendered); here the entrant renders **nothing at all**, and the finding extends to the ViewSig-write composition. Their `< N>` miscount rows cover the spurious `< 1>` seen here (noted as secondary).
- `window-delta-stale-upstream` — CAS-unchanged blindness for upstream edits; here CAS **is** bumped via the API, a real fetch happens (tombstone emitted), and the defect is the reveal predicate using key-range membership instead of transmitted membership.
- `mutate-viewsig-full-snapshot-bloat` — the exit-0 mutation's 20-entity snapshot echo is that filed finding, not this one.
