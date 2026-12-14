# tb-have-mismatch-no-selfheal — `--have` attestation mismatch never triggers Snapshot self-heal

## (a) Doc/spec expectation

`dyffr.architecture.md` §P4, "Conditional Sync & Compaction Self-Heal" (line ~146):

> **Snapshot (`d=0`)** emitted when: ... `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) **mismatches the server-reconstructed prior rendered slice**, or a `d<Fields4>` tag cannot be inverted ...

`dyffr.demo.md` §6a ("Compaction Recovery") shows the canonical walkthrough: a caller with a wiped entity map sends `--have dead0000:0` and receives a full snapshot (`@...` + `+` lines) as deterministic self-heal.

## (b) Actual observed behavior

The server accepts **any** `--have` value and answers `=` (unchanged) — wrong root + wrong count, wrong root + right count, and right root + wrong count all yield `=`:

```bash
$ TOK=$(shop orders --format json | python3 -c "import json,sys; print(json.load(sys.stdin)['token'])")
$ echo $TOK
YXNe5sS6/4sBGbpM9:v2
$ shop orders --since "$TOK" --have 69xEW2KX:20    # correct SDK-computed root+count
=
$ shop orders --since "$TOK" --have dead0000:0     # demo §6a "wiped transcript" root
=
$ shop orders --since "$TOK" --have deadbeef:20    # wrong root, right count
=
$ shop orders --since "$TOK" --have 69xEW2KX:19    # right root, wrong count
=
```

Identical behavior over MCP HTTP on both live replicas:

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"since":"YXNe5sS6/4sBGbpM9:v2","have":"dead0000:0"}}}}
→ content[0].text == "="   (isError: false)
```

Malformed attestations are still rejected (`--have "69xEW2KX:20junk"` → `INVALID_FLAG` error), and `--repair <prefix>` / bare `--have` without `--since` work correctly, so the `--have` axis is parsed but the mismatch comparison is inert. Interop evidence: the SDK (`@dyffr/merkle` `computeAttestation`) computes a root the server is consistent with (`69xEW2KX:20` → `=`), so the failure is not a hasher divergence — the server simply never emits Snapshot on mismatch.

## (c) Severity

**major** — the core compaction-recovery guarantee is broken: an LLM caller whose transcript lost entities (the exact scenario `--have` exists for) keeps receiving `=` forever and silently diverges from server state. Both `dyffr-mcp` client-proxy auto-`_sync.have` recovery and manual `--have` attestation are rendered no-ops.

## (d) Minimal explanation

The `--have` root/count comparison against the server-reconstructed prior rendered slice is either not implemented or its mismatch branch never escalates to Snapshot. Repro: `qa/findings/tb-have-mismatch-no-selfheal/repro.sh` (exercises shop CLI + HTTP MCP replica).
