# BUG: `--have <root>:<count>` attestation mismatch ignored when backend CAS matches — compaction self-heal never fires

**Mission:** e2e-merkle-repair-heal (slot a) — objective item "Break --have <root>:<count> compaction self-heal"
**Surfaces:** shop CLI and shop MCP HTTP (both reproduced; MCP output identical shape via private replica)
**Severity:** critical — the entire purpose of `--have` (deterministic detection of caller transcript compaction) is defeated whenever no backend change happens between compaction and the recovery poll, which is the *most common* case.

## Doc expectation

- `docs/dyffr.architecture.md` §P4 *Conditional Sync & Compaction Self-Heal*: Snapshot is emitted when "`--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) **mismatches** the server-reconstructed prior rendered slice".
- `docs/dyffr.demo.md` Turn 6a: with `--have dead0000:0` (caller wiped), the server immediately re-sends the full snapshot with `+` entities — no backend change is involved in that scenario at all.

## Actual behavior (repro.sh, deterministic)

```
$ T0=YXNe5sS6/XTOJUlq6:v1~fgAA          # baseline: 4 entities
$ shop orders --since "$T0" --have dead0000:0 --fields status
=
```

**Expected:** Snapshot self-heal — `@YXNe5sS6/<State>:v1~...` + `+ ord-001 ...` for all 4 entities (root `dead0000` ≠ any server-reconstructed slice root; count 0 ≠ 4).
**Actual:** bare `=` — the caller is told "nothing changed" while holding **zero** entities. Its entity map stays wiped permanently.

The identical call made via MCP HTTP on a private replica of the same engine returns the same shape: `@qfoGXGEJ:v26~fgAA,h1` (header-only delta, no entities).

## Boundary evidence

- When the backend CAS has advanced since the token (a mutation happened), the mismatch IS honored and a Snapshot self-heal is emitted (`@YXNe5sS6/rNugYWIe:v32~fgAA` + all entities). So `--have` verification exists but is **skipped by the unchanged/`NotModified` short-circuit that runs first** whenever CAS matches the `--since` token.
- Malformed attestations are rejected cleanly (`--have deadbeef` / `deadbeef:-1` / `:8` → exit 1 `INVALID_FLAG`), so parsing is not the problem.
- A matching root could not be tested end-to-end: the published `@dyffr/merkle` tarball is broken (`dist/index.js` re-exports symbols from a missing `merkle.core.js` — import throws `SyntaxError`), so the correct root was not computable blackbox; every bogus-root case mismatches by definition, and all of them are ignored on the CAS-match path.

## Impact

An agent whose transcript is compacted (the "Lossy Caller Memory" axiom this feature exists for) polls with its real attestation `--have <root>:<count>`; unless an unrelated backend write happens to bump CAS first, the server answers `=` and the agent silently operates on an empty entity map — wrong answers, no error, no recovery.
