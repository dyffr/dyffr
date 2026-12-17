# wal-intent-bin-magic-dyfi-divergence — intent `.bin` records use magic `DYFI`, not the spec-mandated `DYFR` record header

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:110-115` places intent records inside the same P3 store tree as baseline
records, both as `.bin` files:

```text
dyffr/
  ├── states/<ProtocolVer>/<Scope>/scope.json
  ├── states/<ProtocolVer>/<Scope>/<State>.bin
  └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
```

`docs/dyffr.architecture.md:118` then defines a **single** record header for these `.bin` records:

> * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`

There is no documented second magic or a separate intent-record layout anywhere in `docs/*.md` or
`spec/v1/` — a consumer implementing an external WAL inspector / drainer against the spec (e.g.
parsing `intents/<ProtocolVer>/<Scope>/<OpID>.bin` for observability, alerting, or manual
`reconcile(op_id)` tooling) is told every record starts with the 4 magic bytes `"DYFR"`.

## (b) Actual observed behavior

Shipped `@dyffr/store` 1.0.0 tarball writes intent records with magic `"DYFI"` and a different
layout (no 16B StateDigest / CASLen / CAS fields — it is `[4B "DYFI"][2B ver][4B payloadLen][CBOR]`),
while baseline state records in the very same tree do use `"DYFR"`. So the spec header is violated
only for the intent half of the tree — an external spec-conformant parser fails on every intent
file (`Invalid DYFR magic`-class error), and the spec's header layout does not describe the intent
record at all.

Real output of `repro.sh` (packed tarballs from this repo checkout, offline npm install, bun):

```text
wal status: cas_conflict
digest: v4sy0SNmtnXGFx6l1muTSQ
intent .bin magic : DYFI (/tmp/qa2d-repro-walmagic/cache/reproapp/dyffr/intents/1/s/op-1.bin)
state  .bin magic : DYFR (/tmp/qa2d-repro-walmagic/cache/reproapp/dyffr/states/1/s/v4sy0SNmtnXGFx6l1muTSQ.bin)
modes: intent=600 state=600
REPRODUCED: intent record magic is 'DYFI', spec promises 'DYFR'
```

Verified twice from clean state (verdict `0` both runs).

Note: `@dyffr/contracts` exports both `DYFR_MAGIC = "DYFR"` and `DYFI_MAGIC = "DYFI"` — the engine
deliberately has two magics, but the spec documents only one (`"DYFR"`).

## (c) Repro steps

```bash
bash /home/z/my-project/dyffr-qa/qa/findings/wal-intent-bin-magic-dyfi-divergence/repro.sh
```

The script packs `@dyffr/{contracts,store,wal}` tarballs from the repo checkout, installs them
offline into a scratch app, produces one intent record via the documented
`createIntentWal().run()` contract and one baseline record via
`store.baselines.putBaseline()`, then compares the first 4 bytes of each artifact.
Exit 0 = reproduced (intent magic `DYFI` ≠ spec `DYFR`, while states records do use `DYFR`);
exit 1 = clean.
