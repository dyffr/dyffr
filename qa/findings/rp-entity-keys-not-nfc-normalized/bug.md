# rp-entity-keys-not-nfc-normalized — entity keys bypass the mandated NFC canonicalization: window order follows raw (unnormalized) UTF-8 bytes, and two distinct entities with NFC-equivalent keys render as visually identical `+ café …` lines while the same input on `keyedMaps` sub-keys is rejected `INVALID_CBOR "Duplicate NFC key in CBOR map"`

**Severity:** LOW-MEDIUM — spec-conformance defect on the read path with a silent-collision footgun: callers reconstructing state from compact text frames (or any consumer keying entities by the rendered key) cannot distinguish two NFC-equivalent entities; the same equivalence is strictly enforced one map level lower, proving the codec has the normalization and simply does not apply it to entity keys.
**Component:** @dyffr/codec (entity-key canonicalization / CBOR map keying) surfaced through the @dyffr/sdk query pipeline
**Filed by:** QA agent 3-a (second wave, read-path mission). Not adjacent to `empty-add-sku-keyedmap-corruption` (that is the empty-string sub-key; this is NFC normalization of top-level entity keys).

## (a) Doc/spec expectation

- `docs/dyffr.architecture.md:78` (Canonical Encoding — entity keys are explicitly covered):
  > "**Serialization:** **Deterministic CBOR (RFC 8949 §4.2)**. Maps and entity keys sorted strictly by **UTF-8 NFC byte order** (never UTF-16 code units or locale collation); `-0.0` normalized to `0`; `NaN`/`Inf` rejected; ..."
- `docs/dyffr.architecture.md:155` (the window slice — and therefore page composition / cut-key selection — inherits this order):
  > "`--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order"
- `docs/dyffr.architecture.md:70` (the policy IR carries `knownPaths` + wildcards, i.e. canonical attribute/keyspace handling is a first-class contract).

Under UTF-8 NFC byte order, `"café-1"` (NFC) and `"café-2"` (NFD, `cafe`+`U+0301`) normalize to `"café-1"` / `"café-2"`, so `'1' (0x31) < '2' (0x32)` ⇒ **café-1 sorts first**. Raw unnormalized byte order (and UTF-16 code-unit order) both put the NFD key first, which the spec forbids.

## (b) Actual observed behavior (bun 1.3.14, packed dist tarballs, npm install --offline, SDK facade `app.invoke`; repro-output.txt)

**(1) Window/render order violates NFC byte order.** Entities `caf\u00E9-1` (NFC, status `nfc-one`) and `cafe\u0301-2` (NFD, status `nfd-two`), equal priority:

```
(1) rendered order: "café-2" -> "café-1"
@pzh8E49M/A97Hmla0:v0~dq54A
+ café-2 status="nfd-two"
+ café-1 status="nfc-one"
```

`café-2` (NFD) renders first — raw-byte order — although NFC-normalized order requires `café-1` first. Budget-window slicing therefore cuts at a different entity than the spec's order mandates whenever NFC/NFD keys mix.

**(2) NFC-equivalent duplicate entity keys pass through unguarded.** Two distinct backend entities, keys `caf\u00E9` (NFC) and `cafe\u0301` (NFD):

```
(2) backend entities: 2 | frame entities: 2
(2) frame lines: "+ café status=\"nfd-entity\"" | "+ café status=\"nfc-entity\""
```

Both are framed and hashed (no error). In the compact text frame the two `+ <key>` lines are visually identical (one key is NFD); a caller merging by key silently collapses one entity. The State digest is computed over a map that — under the mandated NFC normalization of entity keys — would contain duplicate keys.

**(3) Control — the same equivalence IS enforced for `keyedMaps` sub-keys.** Identical two-key input on the `items` keyed map:

```
(3) keyedMaps control: {"code":"INVALID_CBOR","retryable":false,"trace_id":"r3","hint":"Duplicate NFC key in CBOR map"}
```

The codec performs NFC key normalization and duplicate rejection for sub-map keys but not for entity keys, contradicting `architecture.md:78`, which names "Maps **and entity keys**" in the same sentence.

## (c) Repro steps

`repro.sh` (self-contained: packs tarballs from `/home/z/my-project/dyffr-qa/packages` into a mktemp dir, `npm install --offline`, runs the SDK-facade probe; exit 0 = reproduced, exit 1 = clean). Verified **exit 0 on three consecutive clean-state runs** (deterministic). Assertions: (1) NFD key renders before NFC key; (2) both NFC-equivalent entities pass into one frame; (3) control requires the `INVALID_CBOR` "Duplicate NFC key" rejection on keyedMaps.

Impact: (a) page composition / cut-key choice deviates from the spec'd ordering for mixed NFC/NFD keysets; (b) NFC-equivalent keys silently produce un-distinguishable frame lines instead of the fail-closed behavior the codec demonstrably implements one level down — a consumer rebuilding a keyed map from the wire loses entities without any diagnostic.
