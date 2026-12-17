# BUG: OCC CAS enforcement is racy for concurrent CLI writers and absent for cross-surface (CLI vs HTTP) writers — silent lost updates with false success frames

**Mission:** e2e-occ-viewsig-race (slot b, Task 3-b)
**Surfaces:** shop CLI (`/tmp/qa-session/world/bin/shop`) + shop MCP HTTP replica `http://127.0.0.1:47100/mcp`
**Severity:** critical — two mutations carrying the *same* precondition token both return `exit 0`; one committed mutation is silently lost and the loser emits a success frame describing state that never persisted.

## Doc expectation

- `docs/dyffr.demo.md` Turn 4c: a second writer holding a stale `--if-state` gets `exit 4` with `{"code":"CAS_CONFLICT","expected":"v3","actual":"v4"}` — i.e. CAS is checked against the backend `txRev` at commit time.
- `docs/dyffr.architecture.md` §"Native CAS Enforcement": "Mutations bind `expectedCas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version)." §245's TOCTOU carve-out applies only to *"targets lacking native atomic CAS"* using `--allow-racy-cas`; the shop backend is a stateful store with a global `rev` (`$W/db/backend-state.json`), i.e. native CAS.
- Linearizability across concurrent CLI + HTTP writers on shared state is the mission invariant.

## Actual behavior (two independent violations)

### Violation 1 — two concurrent CLI writers with identical `--if-state` BOTH commit (exit 0), one write silently lost

Both writers were launched simultaneously with the **same** precondition token `YXNe5sS6/a7sEOyeN:v22~cord-004` (targets `ord-002`):

```
A: shop updateOrder --id ord-002 --status packed  --if-state $TOK --op-id qa-doc-A  -> exit 0
B: shop updateOrder --id ord-002 --status shipped --if-state $TOK --op-id qa-doc-B  -> exit 0
```

Frames emitted:

```
A.frame: @YXNe5sS6/mS8p-bg1:v23   + ord-002 ... status="packed"
B.frame: @YXNe5sS6/a7sEOyeN:v23   + ord-002 ... status="shipped"
final backend read: @YXNe5sS6/mS8p-bg1:v23  !big ord-002 status="packed"
```

Writer B returned **exit 0** with a "success" frame claiming `ord-002 status="shipped"` at `v23`, but the backend holds `status="packed"` (A's write). B's frame even reuses the *pre-mutation* state digest `a7sEOyeN` with the new CAS `v23`. Per demo Turn 4c, B must get `exit 4 CAS_CONFLICT`. Sequential stale-token writes DO conflict (control: `{"code":"CAS_CONFLICT","expected":"v2","actual":"v3"}`), so the check exists but is bypassed under concurrency. Reproduced 3/3 additional runs (`codes: A=0 B=0` every run), and also with `--allow-racy-cas` on both writers (`racy codes: A=0 B=0`). The HTTP replica participating in the same 3-way race *correctly* returned `outcome":"CONFLICT"`, so the defect is in the CLI write path's read-modify-write (no atomic CAS at commit).

### Violation 2 — HTTP write with a token minted BEFORE an intervening committed CLI write succeeds (silent cross-surface lost update), 5/5 deterministic

Sequence on shared world state, all within ~1s, repeated 5 times:

```
1. HTTP read (47100) -> TOKH=YXNe5sS6/WWo-HS53:v5~fiAA
2. CLI commit: shop updateOrder --id spam-04 --status shipped --if-state <fresh CLI token> --op-id qa-x-cli-N  -> exit 0
3. HTTP write (47100) with TOKH: updateOrder spam-04 status=canceled, _sync.if_state=TOKH
   -> isError:false (NO CONFLICT), frame @YXNe5sS6/WWo-HS53:v6
4. CLI read: spam-04 status="canceled"  <-- step-2 "shipped" commit lost
```

Raw outputs (try1; identical pattern in all 5 tries):

```
try1 TOKH=YXNe5sS6/o1vJ63RI:v4~fiAA cliOK=1 http=> None @YXNe5sS6/WWo-HS53:v5 | + ord-001 ... final=canceled
```

The step-3 write's precondition (`:v4`/`:v5`) was already stale w.r.t. the backend (`$W/db/backend-state.json` `rev` = 25+ while the replica's CAS sits at `v4`/`v5`), yet it was accepted and silently overwrote the committed CLI write. Root cause consistent with the sibling finding `qa/findings/mcp-http-replica-desync/` (replicas keep an in-memory CAS counter not coupled to the shared backend `rev`); this report adds the **OCC consequence**: the stale precondition is *accepted*, producing a cross-surface lost update with a false-success frame — not merely stale reads.

Corroborating divergence at one instant, identical entity data (verified: 47100 entity set == CLI entity set, 20/20), three different State digests for the same `Scope` `YXNe5sS6`:

```
47100: @YXNe5sS6/o1vJ63RI:v4~fiAA
47101: @YXNe5sS6/TKCab9sX:v4~fiAA   (serves stale entities: ord-001 shipped vs canceled)
CLI  : @YXNe5sS6/lkggN8zT:v4~fiAA
```

## Repro

`repro.sh` in this directory (self-contained; exits 0 when the bug reproduces, 1 when clean). It runs both violations with retry loops (world state is shared with other QA agents, so each attempt re-captures fresh tokens).
