# gate-timeout "Latest Observed Frame" carries an unanchored State digest — next changed poll degrades to a full ~861-token snapshot (token-economy regression)

**Severity:** major
**Area:** shop CLI — GATE_TIMEOUT outcome frame (exit 5) / baseline anchoring / token economy
**Slot:** agent-01 (L-a, landing-copy token economy + 4-Second Proof)

## DOC PREMISE

- `dyffr.architecture.md:185` (Outcome Lattice): exit `5` `GATE_TIMEOUT` primary channel = **"Latest Observed Frame (`@...` or `=`)"** — the exit-5 stdout frame is a first-class wire frame, not a diagnostic. Its header follows the wire grammar `@<Scope>/<State>:<CAS>` where `<State>` is a `StateDigest` (`dyffr.architecture.md:82`: `hashState(protocolVer, entities) -> StateDigest`), which callers reuse as a `--since` anchor (exactly as `dyffr.demo.md:97-100` and `:143` re-use prior frame headers as `--since`).
- `dyffr.architecture.md:145`: delta path requires a resolvable prior baseline — "Snapshot (`d=0`) emitted when: `--since` omitted, `Scope` mismatch, `ProtocolVer` mismatch, or **store cache miss**."
- `dyffr.architecture.md:108/134`: `BaselineCache` is "keyed strictly by `(ProtocolVer, Scope, StateDigest)`"; `dyffr.architecture.md:155`: "**Full state is always cached and diffed**" — every emitted frame's `<State>` must be an anchor the codec can diff from.
- Token-economy promise being measured: `dyffr.landing-copy.md:187-190` (read/poll savings rows, −98%…−99.9%) and the 4-Second Proof block (`dyffr.landing-copy.md:23-35`) all assume delta framing works off the frame the server itself emitted.

## OBSERVED (world-01, `shop` CLI, deterministic)

1. Canonical anchor read (no changes since):
```
$ shop orders | head -1
@YXNe5sS6/GCL2jgbj:v9          # canonical StateDigest at CAS v9 = GCL2jgbj
```
2. Gated mutation whose predicate can never satisfy (`etaMin <= 0`, `--timeout 2s`) -> exit 5, stdout "Latest Observed Frame":
```
$ shop updateOrder --id ord-003 --status canceled --if-state YXNe5sS6/GCL2jgbj:v9 \
    --op-id gt-x --until 'etaMin <= 0' --timeout 2s
# exit 5 | stdout head:
@YXNe5sS6/X0KtsYcX:v9          # <-- different StateDigest, SAME CAS v9, zero backend mutations in between
```
   Backend is verifiably unchanged (poll `--since YXNe5sS6/GCL2jgbj:v9` -> `=`), yet the gate-timeout frame asserts a **different StateDigest for the same CAS**. No baseline is stored under `X0KtsYcX` (only the O(1) unchanged fast path masks this — it never reads the baseline cache).
3. Immediate no-change poll from the poisoned anchor: `=` (O(1) path; defect invisible).
4. After **one** real upstream change (ord-004 `ship.city` LA->Dallas, rev 9->10):
```
$ shop orders --since YXNe5sS6/X0KtsYcX:v9      # gate-timeout anchor
@YXNe5sS6/Z7Znq6qB:v10
+ ord-001 ... + ord-002 ... + ord-003 ... + ord-004 ship={city="Dallas",...} + spam-01 ... + spam-16
# FULL 20-entity snapshot: 3440 bytes -> 861 tokens (ceil(bytes/4))

$ shop orders --since YXNe5sS6/GCL2jgbj:v9      # honest anchor, same change
@YXNe5sS6/Z7Znq6qB:v10~h1
~ ord-004 /ship/city: "LA"→"Dallas"
# delta: 47 bytes -> 12 tokens
```
   **861 tok vs 12 tok — a 72× token blow-up on the turn immediately following any GATE_TIMEOUT**, caused solely by holding the frame the server itself emitted at exit 5.

Measured via documented estimator (`dyffr.architecture.md:148`: "estimated deterministically as `ceil(utf8_bytes / 4)`").

## IMPACT

- Every `GATE_TIMEOUT` (slow/unsatisfiable `--until` gates are a normal agent pattern; landing-copy Turn 5b showcases gated writes) hands the caller a header whose `State` digest is not an anchorable baseline. The caller's next poll after any backend change costs a full `d=0` snapshot instead of a delta — directly violating the "Never re-send unchanged state" / 1-token-poll economics the landing page sells, with no error and no way for the caller to detect it (the immediate `=` looks healthy).
- Compounds the already-filed `gate-timeout-frame-ignores-fieldmask` (same exit-5 frame, different invariant: that finding is field-visibility leakage; this one is StateDigest/baseline-anchor integrity -> token-cost regression).

## REPRO

`repro.sh` (standalone, sets its own env from `$W`, exit 0 = bug reproduced, <10s):
1. read canonical anchor (digest `D_real` at CAS v);
2. gated mutation `--until 'etaMin <= 0' --timeout 2s` -> exit 5 frame digest `D_gt`;
3. assert backend unchanged (`--since D_real` -> `=`) and `D_gt != D_real`;
4. apply one real upstream change (ord-004 city, rev+1);
5. `--since D_gt` -> >=20 `+` lines (full snapshot) while `--since D_real` -> >=1 `~` delta.

## ORCHESTRATOR VERIFICATION (2026-12-14)
Re-verified exit 0 on a freshly seeded pristine world after fixing the repro's upstream-change leg (the original raw `orders.json` edit + `backend-state.json` bump never became visible because `backend-state.json` only exists after a committed mutation; the repro now commits a real CLI mutation as the warehouse-tablet actor). Observed on fresh seed: gate-timeout anchor `…/sd6UVYP-:v1` → full 20-entity snapshot (3,439 B) after ONE committed upstream change, while the canonical anchor at the same CAS emitted `~ ord-004 /status: "pending"→"packed"`. Additional evidence: the exit-5 frame's StateDigest was observed **constant** (`Lkyta2Rk`) across runs whose canonical pre-gate digests differed — consistent with the digest being computed over an empty/partial projection rather than the live π_sync entity set.
