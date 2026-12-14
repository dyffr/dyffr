# BUG: Intent WAL resolves `--op-id` intents by **filename only** — forged / foreign-version / garbage `<OpID>.bin` files in `intents/1/<Scope>/` silently hijack mutation outcomes

**Mission:** `e2e-protocol-ver-isolation` (agent slot 3-c)
**Surface:** `shop` CLI (`/tmp/qa-session/world/bin/shop`), preset `default`
**Severity:** High (local cache-poisoning → silent wrong mutation results / sticky DoS on any op-id)

## Doc expectation

`docs/dyffr.architecture.md` §P3 / §P4.3:

> `intents/<ProtocolVer>/<Scope>/<OpID>.bin`
> **Single Version Knob:** `ProtocolVer = 1` governs ... cache paths ... Cross-version rolling deployments **isolate cleanly by path** and degrade cross-version tokens to Snapshot.
> * Duplicate `--op-id` retry: `COMMITTED` returns cached post-state frame; `ABORTED` returns cached failure; ...

Intent records are keyed by `<OpID>` and carry the op-id **inside** the record (observed
CBOR fields: `opId`, `protocolVer`, `expectedCas`, `leaseExpiresAtMs`, `resultFrameJson`).
The record's embedded `opId` is never cross-checked against the requested `--op-id`
filename, and a file whose header ProtocolVer ≠ 1 sitting in the **ver-1** intents
directory is *not* ignored (no path isolation): it fail-closes the mutation.

## Actual output (captured live)

**A. Forged ver-1 COMMITTED record → silent wrong success (exit 0, mutation never executed).**
`op-poison-3e.bin` = byte-identical copy of the COMMITTED record `op-r3.bin`
(embedded `opId:"op-r3"`, `expectedCas:"v2"`, `protocolVer:1`, resultFrameJson for
`ord-003`). A *fresh* mutation under this op-id returns op-r3's cached frame
(the replay triggers when the caller's `--if-state` CAS matches the forged record's
`expectedCas` — attacker-known, since the attacker authors the file):

```
$ shopw updateOrder --id spam-16 --city T5CITY --if-state "YXNe5sS6/5XML992E:v2" --op-id op-poison-3e
@-hqCWMqN:v3~h1
~ ord-003 /status: "pending"→"packed"
# EXIT=0        <-- caller asked to change spam-16; got exit 0 + an ord-003 frame; spam-16 untouched
```

**B. Foreign ProtocolVer header inside the ver-1 intents dir → sticky fail-closed DoS.**
`op-poison-3d.bin` = copy of a PENDING record with only the 2-byte header ProtocolVer
flipped `00 01 → 00 02`:

```
$ shopw updateOrder --id spam-16 --city T4CITY --if-state "...:v13" --op-id op-poison-3d
?! op-poison-3d
# EXIT=6  stderr: {"code":"AMBIGUOUS_COMMIT",...,"op_id":"op-poison-3d","hint":"reconcile or cold read"}
$ # retry -> EXIT=6 again (sticky); delete the file -> fresh execution works (EXIT=0)
```

**C. Garbage file** named `op-poison-3f.bin` (200 random bytes) → same sticky `EXIT=6`
`?! op-poison-3f`, `AMBIGUOUS_COMMIT`.

Record dump proving the embedded op-id differs from the filename used in A:

```
b'DYFI\x00\x01\x00\x00\x01\x92\x82x 99fedc99...\xa9kexpectedCasbv2pleaseExpiresAtMs
\x1b...\x64opIdeop-r3kprotocolVer\x01oresultFrameJsonx\x89{"token":"-hqCWMqN:v3~h1",...'
   ^embedded opId = "op-r3" while invoked as --op-id op-poison-3e
```

## Expected

1. Intent lookup must validate the record's embedded `opId` (and ideally a BLAKE3
   verify-on-read of the payload, mirroring the states path) and treat a mismatch as
   absent/corrupt (purge + fresh execution), never replay another op's cached frame with exit 0.
2. Strict path isolation: records whose header `ProtocolVer ≠ 1` in the ver-1 directory
   should be ignored (or purged), not promote a fresh op-id into `AMBIGUOUS_COMMIT` exit 6.

## State-cache isolation probes that HELD (no bug)

* Poisoned `states/2/<Scope>/<State>.bin` (header ver flipped to 2, payload corrupted):
  `--since` of the corresponding ver-1 token produced the normal ver-1 delta; the ver-2
  file was never read, purged, or written (header still `00 02` after run). ✔
* ver-1 state file removed + poisoned ver-2-only copy present → clean **Snapshot fallback**,
  exit 0, ver-2 file untouched. ✔
* Fresh mutation with an op-id poisoned only under `intents/2/` executed fresh in the
  ver-1 path (exit 0); writes stay in `intents/1/` and `states/1/` exclusively. ✔
