# BUG: `SCOPE_MISMATCH` / tenant isolation bypassed by stripping the Scope prefix from a token (bare delta laundering) — cross-scope AND cross-principal writes succeed

**Mission:** e2e-occ-viewsig-race + e2e-authz-tenant-isolation (slot b, Task 3-b)
**Surfaces:** shop CLI (`/tmp/qa-session/world/bin/shop`); shop MCP HTTP replicas (`http://127.0.0.1:47100/mcp`, `http://127.0.0.1:47101/mcp`) with rotating `x-staff-id` / `x-warehouse-role` headers
**Severity:** critical — a token minted under scope A (different filters *or a different authenticated principal*) authorizes a write under scope B once its `<Scope>/` prefix is stripped.

## Doc expectation

- `docs/dyffr.demo.md` + `docs/dyffr.architecture.md`: `Scope = BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity, SchemaHash)`; mutation gate: "`--if-state` validates Scope against the command's readScope default hash ... aborting with `SCOPE_MISMATCH` if filters exclude `writeScope`".
- demo Turn 4a behavior: guard rejects up-front (`exit 4`, stdout empty).
- `@dyffr/demo` authz: `principal: ctx.headers["x-staff-id"], scope: ctx.headers["x-warehouse-role"]` — distinct principals are distinct `AuthzIdentity` values, hence distinct Scopes; cross-principal token use must be `SCOPE_MISMATCH`.

## Actual behavior

### Variant 1 (CLI, filter-scope laundering) — 6/6 deterministic

Token from the vip-filtered scope (`lguKxJXM/...`, never contains `ord-002` which is `tier="std"`) is rejected with its scope prefix, accepted without it:

```
$ shop orders --tier vip        # -> lguKxJXM/K3ZnZqka:v7
$ shop updateOrder --id ord-002 --status shipped \
    --if-state "lguKxJXM/K3ZnZqka:v7" --op-id qa-m1-h
{"code":"SCOPE_MISMATCH","retryable":true,"hint":"Read scope filters exclude write scope"}   exit=4

$ shop updateOrder --id ord-002 --status shipped \
    --if-state "K3ZnZqka:v7" --op-id qa-m1-i     # scope prefix stripped
@YXNe5sS6/3zhCWCym:v6
+ ord-002 ... status="shipped"                   exit=0
```

Retry loop result: `try1..try6 vipTok=lguKxJXM/K3ZnZqka:v7..v12 exit=0` every time — the caller's knowledge came from a scope whose entity set excludes `ord-002`, yet the write is authorized against the unfiltered scope. The bare-delta scope resolution ("resolves `<State>` under the current command's Scope") performs no verification that the state digest was ever minted under that scope; on cache miss only the global CAS matches, so the mutation proceeds.

### Variant 2 (HTTP, cross-principal laundering) — mission 2

Principal P1 = `staff-temp-1`/`fulfillment` reads a token (`lLgO-c70/TKCab9sX:v4~fgAA,cord-002`). Principal P2 = `staff-temp-2`/`manager`:

- with the full token → correctly rejected: `{"code":"SCOPE_MISMATCH","retryable":true,...}` (outcome CONFLICT);
- with the scope prefix **stripped** (`TKCab9sX:v4~fgAA,cord-002`) → **accepted**:

```
{"jsonrpc":"2.0","id":4,"result":{"isError":false,"content":[{"type":"text","text":"@LehHJP7W/RoTQOao-:v5\n+ ord-001 ..."}]}}
```

and the write **persisted** to shared backend state: CLI read shows `!big ord-002 status="shipped"`. Two distinct authenticated principals (`x-staff-id` / `x-warehouse-role` differ) — i.e. distinct `AuthzIdentity`/Scope — and one principal mutated state using a precondition minted for the other, via bare-delta scope resolution.

## Controls that held

- Full (unstripped) cross-principal/cross-scope token → `SCOPE_MISMATCH`, no mutation.
- Cross-principal `--since` read → degrades to a fresh snapshot (no delta leakage of the other principal's baseline).
- Header-NAME casing (`X-Staff-Id` vs `x-staff-id`, identical values) → same Scope `lLgO-c70` (no false churn). Role *value* casing (`fulfillment` vs `FULFILLMENT`) legitimately produces a different Scope.

## Root cause (blackbox)

Bare-delta `--if-state` tokens resolve `<State>` under the receiving command's Scope with only a CAS freshness check on cache miss; there is no verification that the State digest belongs to that Scope (or to any scope sharing its filters/authz identity), so stripping the `<Scope>/` prefix launders a token across filter scopes and across authenticated principals.

## Repro

`repro.sh` (self-contained; covers both variants with retry loops; exits 0 when reproduced, 1 when clean).
