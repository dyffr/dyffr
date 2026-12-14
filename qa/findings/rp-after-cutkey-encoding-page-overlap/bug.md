# rp-after-cutkey-encoding-page-overlap — compact truncation boundary prints the percent-encoded `cut_key`, but `--after` consumes the cursor raw (never decoded): replaying the printed `><cut_key>` as the next-page cursor re-delivers the cut entity (page overlap), while the JSON envelope's raw `boundary.after` continues correctly

**Severity:** MEDIUM — silent duplicate entity delivery across pages for any entity key requiring percent-encoding (`%`, `:`, `/`, `~`, `,`, space). The caller's reconstructed state is corrupted without any error; the compact-frame consumer has **no input form** that continues correctly (raw and pre-encoded cursors are indistinguishable to the pipeline).
**Component:** @dyffr/sdk query pipeline — `AxisFlags.after` consumption vs `dyffr-codec` frame boundary rendering / ViewSig cut-tag encoding
**Filed by:** QA agent 3-a (second wave, read-path mission).

## (a) Doc/spec expectation

- `docs/dyffr.architecture.md:93` (percent-encoding must stay invertible):
  > "Literal `%`, `:`, `/`, `~`, `,`, and space (` `) in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded (`%25` first) so header splitting and POSIX shells remain unambiguous **and invertible**."
- `docs/dyffr.architecture.md:159` (the compact boundary line is the pagination cursor carrier):
  > "Truncated output ends with `... <shown>/<total>[+] ><cut_key>` (appending `+` when `upstreamTruncated = true` ...)"
- `docs/dyffr.architecture.md:204` (the continuation contract the printed cut_key plays in compact mode):
  > "`boundary.after` equals `cut_key` for next-page `--after` and `has_more` is `true` when `shown < total || upstreamTruncated`"
- `docs/dyffr.architecture.md:209` (grammar):
  > "`> <key> <attrs>` | `< <N>` | `... <shown>/<total>[+] ><cut_key>` | `!big <key> <attrs>`"

A consumer following these lines takes the `><cut_key>` from a truncated compact frame (the compact analogue of `boundary.after`) and passes it as the next `--after`; encoding is supposed to make that round-trip unambiguous and invertible.

## (b) Actual observed behavior (bun 1.3.14, packed dist tarballs, npm install --offline, SDK facade `app.invoke`; repro-output.txt)

Entity keys: `a`, `b`, `slash/key`, `z` (all std priority; `slash/key` carries a longer `assignee` so budget 48 truncates exactly at it).

```
page1 boundary: {"shown":3,"total":4,"has_more":true,"after":"slash/key"}
page1 token  : Zak2gFUu/BB3_byWX:v0~dnY7N,cslash%2Fkey
JSON boundary.after (raw)     : "slash/key"
compact '><cut_key>' (encoded): "slash%2Fkey"
page2 with RAW after: ["z"]
page2 with PRINTED cut_key as after: ["slash/key","z"]
REPRODUCED: printed cut_key 'slash%2Fkey' fed back as --after re-delivers 'slash/key' (page overlap); raw key does not: ["z"]
```

- Raw continuation (`after: "slash/key"`, the JSON `boundary.after`): page 2 = `["z"]` — correct exclusive window `(slash/key, …]` per the `architecture.md:163` window formula.
- Verbatim compact continuation (`after: "slash%2Fkey"`, exactly what the frame prints in `... 3/4 >slash%2Fkey` and in the token's `c` tag): page 2 = `["slash/key","z"]` — **`slash/key` is re-delivered** although it was already shown on page 1. The ViewSig records `aslash%252Fkey` (`afterKey` = the literal string `slash%2Fkey`), i.e. the input is consumed **raw, never percent-decoded**, so the encoded printed cut key lands at a different `(priority, key)` position than the entity it names.

Additional probe evidence (same harness): passing `after: "pct%2Fkey"` where an entity is literally named `pct%2Fkey` records `apct%252Fkey` — the pipeline applies no decoding to `--after` in either direction, so raw keys round-trip correctly but the printed encoded cut key cannot be replayed without the consumer independently knowing it must percent-decode first (undocumented; and the frame gives no hint that the boundary line's key differs from `boundary.after`'s raw form).

## (c) Repro steps

`repro.sh` (self-contained: packs tarballs from `/home/z/my-project/dyffr-qa/packages` into a mktemp dir, `npm install --offline`, runs the SDK-facade probe; exit 0 = reproduced, exit 1 = clean). Verified **exit 0 on three consecutive clean-state runs** (deterministic; budget 48 cuts exactly at `slash/key`).

Impact: compact-frame (headless/pipe) consumers doing `--after` pagination per the wire grammar get overlapping pages — duplicate `+` ops and duplicated JSON `entities` for any key containing `%`, `/`, `:`, `~`, `,`, or a space — silently inflating/corrupting the caller's entity map. The `architecture.md:93` "invertible" promise is broken at the cursor round-trip, and the `architecture.md:204` `boundary.after == cut_key` parity does not hold between the JSON envelope and the compact boundary line.
