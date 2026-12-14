# gate-waiter-scope-name-collision — gate waiter cap is keyed on a *sanitized* scope name, so distinct scopes collide on the same 8 flock slots

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:176` (Predicate Gate):

> * Concurrency capped at `MaxConcurrentWaiters` (default `8`) **per UID/scope** via non-blocking `flock`; excess waiters fail fast (`1`, `retryable: true`).

The cap is contractually scoped: an unrelated scope's waiters must never consume (or be blocked by)
another scope's slot budget. `qa/qa-map.json` mission `e2e-gate-cel-stampede` likewise frames the
invariant as ">8 flock waiter slots" **per scope/UID**.

## (b) Actual observed behavior

Shipped `@dyffr/gate` 1.0.0 derives the waiter slot lock-file key by sanitizing the scope string
(`scope.replace(/[^A-Za-z0-9_-]/g, "_")` → `lockDir/<safeScope>.slot-N.lock`). Distinct scope names
that sanitize to the same key — e.g. `"orders/eu"`, `"orders_eu"`, `"orders*eu"` — therefore share
one pool of 8 lock files. Once 8 waiters hold slots on scope `"orders/eu"`, a caller gating a
mutation on the **unrelated** scope `"orders_eu"` (zero waiters of its own) fails fast with
`WAITER_LIMIT_EXCEEDED` (exit 1) in ~2ms, while a caller on a truly independent scope (`"orders"`)
proceeds normally. This breaks the "per UID/scope" cap: cross-scope false contention, and a trivial
cross-tenant/cross-pipeline starvation vector (saturate one scope name to deny gate access to every
scope name that sanitizes to the same key).

Real output of `repro.sh` (packed tarballs from this repo checkout, offline npm install, bun):

```text
colliding-scope-probe: ERROR code=WAITER_LIMIT_EXCEEDED elapsed=2ms
distinct-scope-control: GATE_TIMEOUT elapsed=4003ms
REPRODUCED: distinct scope 'orders_eu' failed WAITER_LIMIT_EXCEEDED while unrelated scope 'orders' proceeded
```

Verified twice from clean state (verdict `0` both runs). Additional probe: a third distinct scope
name `"orders*eu"` also fails fast (`WAITER_LIMIT_EXCEEDED, elapsed=3ms`) when `"orders/eu"` is
saturated — confirming the collision is the sanitizer, not the specific character pair.

Scope values reach this code straight from consumer-defined `readScope` strings (SDK mutate
pipeline `runGateStep(... scope: readScope ...)`), so any consumer using path-like scope names
(`"orders/eu"` vs `"orders_eu"`) is exposed.

## (c) Repro steps

```bash
bash /home/z/my-project/dyffr-qa/qa/findings/gate-waiter-scope-name-collision/repro.sh
```

The script packs the `@dyffr/*` tarballs, installs them offline into a scratch app, starts 8
`waitForGate` holders on scope `"orders/eu"` (predicate never satisfied → they hold their slots for
the full 4s window), then probes scope `"orders_eu"` (expected: gets a slot → 4s gate timeout;
observed: `WAITER_LIMIT_EXCEEDED` in ~2ms) and, as a control, scope `"orders"` (gets a slot → 4s
gate timeout). Exit 0 = reproduced; exit 1 = clean.
