# demo-volatile-rotation-false-displacement — volatile-only CAS rotation on a widened windowed slice emits a full header + fabricated `< 2` displacement + boundary line instead of the documented 2-token `=:v3`

## (a) Doc/spec expectation

`docs/dyffr.demo.md:138-146` (Turn 3 "Volatile `CAS` Rotation") promises the exact frame when only a `volatile` field (`updatedAt`) rotated behind the caller:

> **Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c2`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.**
>
> ```bash
> $ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2,cord-004,h1 --fields status,ship,items,etaMin --budget 75
> =:v3
> ```
>
> * **Cost: 2 tokens.** Because `etaMin` is `volatile` and `--budget` is set, the frame runs loaded-baseline slice equality ... and updates caller's `CAS` without incrementing `Hop`.

`docs/dyffr.architecture.md:150-153` (§P4 "Unchanged") makes it normative:

> * **Unchanged:** Only emitted if `State`, `CAS` (if unchanged), **and rendered View slice** (identical `--fields` and window cut) match; never increments `Hop`:
>   * Identical `CAS` $\rightarrow$ `=`
>   * Rotated `CAS` (backend bumped version in `volatile`/`noise` fields only) $\rightarrow$ `=:<NewCAS>`

`docs/dyffr.architecture.md:157` bounds what a displacement line may claim:

> * Entities displaced out of the window render as `< <N>` (never `-`).

and `docs/dyffr.demo.md:308` prices the whole feature: "Volatile `CAS` Rotation | ~2,400 tokens | **2 tokens** (`=:v3`)".

## (b) Actual observed behavior

Standalone consumer app from the 12 packed `@dyffr/*` 1.0.0 tarballs (`npm install --offline`, Bun 1.3.14), demo-§1 shape (entity `Task`, `volatile: ["etaMin","updatedAt"]`, widened poll fields `status,site,loads,etaMin`, `--budget 75`). Sequence mirrors demo Turns 2→3: initial windowed poll, off-window purge + priority jump, widening `--since` poll (token `@<Scope>/<State>:v2~d4gzl,ctsk-004`), then a backend job bumps **only** `updatedAt` (CAS `v2`→`v3`; `State` digest unchanged — the T3 header below proves it: same `<State>` `lRIq06K0`):

```
$ bun tracker.ts tasks --since "$T2" --fields status,site,loads,etaMin --budget 75
@lRIq06K0:v3~d4gzl,ctsk-004,h1
< 2
... 2/4 >tsk-004
exit 0
```

Instead of the promised 2-token `=:v3` (no `Hop` increment):

1. A full delta **header is emitted** (~7 tokens) with the state digest unchanged and the **same window cut** (`ctsk-004`) as the caller's token — the rendered slice is byte-identical to the caller's baseline, so the "Unchanged" rule requires `=:v3`.
2. **`< 2` is fabricated**: it claims 2 entities were displaced out of the window, but both the previous and the current window are identical (`(0,tsk-001),(0,tsk-004)`; entities unchanged apart from the `volatile` bump) — zero entities moved. This directly violates "Entities displaced out of the window render as `< <N>`" being a truthful window delta, and costs 5 lines / ~14 tokens instead of 2.
3. `Hop` is incremented (`h1` appears in the emitted token) although the slice is unchanged — "never increments `Hop`" (architecture:151).

The frame is worse than useless: a caller that trusts `< 2` drops 2 entities from its reconstructed slice that were never actually displaced, silently corrupting its entity map and `--have` attestations. Reproduced twice from clean state (exit 0 both runs).

Relation to filed findings: `windowed-unchanged-hop-frame` (FIXED, verified against the world binary) covered the *opposite* swallow case — bare `=` with the CAS bump missing under an `f<Fields>` trailer; here the CAS **is** in the header but the frame degenerates to header + fabricated displacement on the `d<Fields4>` slice the demo §1 consumer actually receives. `volatile-slice-stale-baseline-cas-unchanged` covered a stale cached slice claimed as `=` when CAS did **not** rotate; here CAS did rotate and the slice is fresh. `window-reveal-displacement` (FIXED) was about reveal/displacement rendering in genuine window-change polls — here nothing moved at all.

## (c) Repro steps

`bash repro.sh` (self-contained: packs the 12 `@dyffr/*` tarballs from this repo checkout, `npm install --offline`, builds the demo-§1-shaped tracker app, performs the purge/priority-jump widening poll, bumps only `updatedAt`, and re-polls with the same fields/budget; asserts the frame is not `=:<CAS>` and contains a fabricated `< N>` displacement line). Exit 0 = reproduced; exit 1 = clean. Verified twice from clean state, exit 0 both runs.
