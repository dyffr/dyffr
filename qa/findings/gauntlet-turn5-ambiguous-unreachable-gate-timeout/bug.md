# BUG: Gauntlet Turn 5b/5c is unreachable as documented — an unsatisfied `--until` gate blocks pre-commit, so the flagship "socket drop → `?! op-9` exit 6 → exact retry reconciles, patch applied exactly once" crash-recovery flow can never occur; unsatisfied gated writes instead end in `exit 5 GATE_TIMEOUT` **with a token emitted**

**Agent:** blackbox slot 03 (Task L-c — landing-copy Turns 4–6 / Five Silent Killers / Pick-Your-Layer)
**Surface:** shop CLI (`$W/bin/shop`), fault hook `DYFFR_QA_FAULT=drop_after_commit`
**Severity:** minor — the documented flagship crash-roulette scenario produces a different exit code, a token where zero token is promised, and never reaches AMBIGUOUS_COMMIT/reconcile; doc-vs-doc contradiction that hides the landing copy's headline crash-recovery demo

## DOC PREMISE (exact quotes)

- `docs/dyffr.landing-copy.md:136-141` (Turn 5b):
  > `# 5b. Agent adopts e10, gates on tempC <= 75; socket drops`
  > `$ fleet patch n-01 --ver 1.9 --op-id op-9 --if-state a9f2k1x8/k8v3m1p4:e10 --until 'tempC <= 75' --timeout 15s`
  > `?! op-9`
  > `# exit 6 (AMBIGUOUS_COMMIT) | ZERO token emitted`
  (In the gauntlet `tempC=88` for `n-01`, so the gate predicate is **unsatisfied** — landing-copy.md:55, :83.)
- `docs/dyffr.landing-copy.md:143-148` (Turn 5c): `# 5c. Exact retry reconciles WAL -> zero duplicate patch` → `exit 0` with `~ n-01 /ver: "1.8.1"→"1.9"`.
- `docs/dyffr.landing-copy.md:45` (Crash Roulette killer): "Dropped sockets return `?! <op_id>` (`Exit 6`, zero token). Re-running the same `--op-id` reconciles the backend instead of firing twice."
- `docs/dyffr.demo.md:186-203` shows the same flow: socket "resets mid-response **after commit**", Intent WAL left `PENDING`, identical retry reconciles with the patch applied.
- Counter-premise in `docs/dyffr.architecture.md:177`: "`--until` waits for predicate convergence, then checks `--if-state` CAS immediately before executing the mutation" — the gate composes **prior** to Intent commit, which makes the documented commit-despite-unsatisfied-gate flow impossible.

## OBSERVED (real output; standalone repro.sh exits 0)

Exact documented mapping (`etaMin=25`, gate `etaMin <= 15` = unsatisfied, `--timeout 5s`, `DYFFR_QA_FAULT=drop_after_commit`):

```
$ shop updateOrder --id ord-001 --status shipped --op-id op-9 \
    --if-state YXNe5sS6/<…>:v1 --until 'etaMin <= 15' --timeout 5s
@YXNe5sS6/4DojjWYJ:v1
+ ord-001 cardToken="hmac:…" customer="alice" … status="pending" tier="vip"
# exit 5 | {"code":"GATE_TIMEOUT","retryable":true,"hint":"Timed out waiting for etaMin <= 15"}
```

- **exit 5, not 6**; a **token frame is emitted** on the primary channel where the landing copy promises `?! op-9` with ZERO token; no `AMBIGUOUS_COMMIT`; backend `rev` unchanged (mutation never committed, so `drop_after_commit` can never fire); intent WAL untouched.
- The "exact retry" (5c) with the same `--op-id` repeats `GATE_TIMEOUT` — there is no `PENDING` intent to reconcile, so "reconciles WAL → zero duplicate patch" is unreachable for this flow.
- **Control** (identical command, satisfiable predicate `etaMin <= 99`): `?! op-10`, `exit 6`, `{"code":"AMBIGUOUS_COMMIT",…,"op_id":"op-10"}`, zero token, commit recorded — the crash-roulette machinery itself works exactly as promised once the gate converges.
- The same satisfiable-gate flow over MCP HTTP (`tools/call`) correctly maps to `_meta.outcome:"AMBIGUOUS_COMMIT"` with no token, and a CLI retry of the HTTP-written `PENDING` intent reconciles with no double-fire (rev not re-bumped; intent promoted to COMMITTED).

## IMPACT

The Five Silent Killers "Crash Roulette" and gauntlet Turn 5b→5c as scripted by the landing copy cannot be reproduced by any agent following the docs: they observe `exit 5 GATE_TIMEOUT` + a Latest-Observed-Frame token and conclude the promise is broken, while the actual divergence is the pre-commit gate semantics (architecture.md:177) contradicting the landing/demo narrative (commit-then-gate). No double-fire or corruption observed; filed so triage can resolve the doc-vs-doc conflict.

## REPRO

`repro.sh` in this directory (standalone; own scratch `$DYFFR_QA_DB` seed + fresh cache; exit 0 = reproduced). Case A (unsatisfied gate + fault) must yield exit 5 `GATE_TIMEOUT` with a token frame and untouched backend rev; control Case B (satisfied gate + fault) must yield exit 6 `?! <op_id>` with zero token.
