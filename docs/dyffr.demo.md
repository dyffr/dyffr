# `dyffr` End-to-End Demo (`ProtocolVer = 1`)

**Scenario:** Multi-caller Online Store Order & Fulfillment CLI/MCP server (**`shop`**).  
**Actors:** Human Operator (TTY), Warehouse Tablet (concurrent upstream writer), AI Fulfillment Agent (headless CLI & MCP).

---

## 1. Consumer SDK Integration (`shop/src/index.ts`)

Stateless external API wrappers consume the convenience `@dyffr/sdk` facade (`dyffr-codec` + `dyffr-viewsig` + `dyffr-merkle` + `dyffr-store` + `dyffr-wal` + `dyffr-gate`), keeping existing Prisma/ORM models and Zod schemas with a sparse 7-line policy overlay:

```ts
import { dyffr, Store } from "@dyffr/sdk";
import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { z } from "zod";
import type { Order as PrismaOrder } from "@prisma/client";
import { api } from "./store-api";

// 1. Sparse Policy Overlay over existing ORM type (unlisted fields default to `semantic`)
const OrderPolicy = dyffr.bind<PrismaOrder>("Order", {
  key:       "id",
  identity:  ["customer", "tier"],             // "vip" | "std"
  volatile:  ["etaMin", "updatedAt"],          // stripped from π_sync; queryable in --until
  secret:    ["cardToken"],                    // HMAC'd in π_sync/cache; masked in TTY
  noise:     ["reqId"],                        // TTY-only debugging; excluded from all hashes
  keyedMaps: { items: "sku" },                 // nested map keyed by sub-key `sku`
});

// 2. Existing Zod input schemas reused directly for CLI flags & MCP inputSchema
const UpdateOrderArgs = z.object({
  id:     z.string(),
  status: z.enum(["pending", "packed", "shipped", "canceled"]).optional(),
  addSku: z.string().optional(),
  qty:    z.number().int().positive().optional(),
  city:   z.string().optional(),
});

// 3. App Definition (4 orthogonal axes enforced by SDK)
const app = dyffr
  .app({ name: "shop", version: 1, store: Store.auto("shop") })
  .authz(async (ctx) => ({
    principal: ctx.headers["x-staff-id"] ?? "staff-default",
    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
  }))
  .entity(OrderPolicy)

  .query("orders", {
    filters: z.object({ status: z.string().optional(), tier: z.string().optional() }),
    priority: (o) => (o.tier === "vip" ? 0 : 1),
    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
      const res = await api.listOrders(filters, keys, { ifNoneMatchCas }); // { items, etag } | { notModified: true }
      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
    },
  })

  .mutate("updateOrder", {
    args: UpdateOrderArgs,
    readScope: "orders",
    writeScope: (a) => ({ status: a.status }),
    targetKey: (a) => a.id,
    requireOpId: true,
    run: async ({ args, cas, opId }) =>
      api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
    reconcile: async ({ opId }) => {
      const found = await api.findOrderByOpId(opId);
      return found ? { entities: [found.order], cas: found.etag } : null;
    },
  });

// 4. Dual-Mode Entrypoint (CLI + MCP sharing identical store & OCC)
if (process.argv[2] === "mcp") {
  await serveMcp(app); // stdio or Streamable HTTP
} else {
  process.exit(await serveCli(app));
}
```

---

## 2. Full Execution Walkthrough

Initial backend state contains 20 orders: `ord-001` (`tier="vip"`), `ord-002`..`ord-004` (`tier="std"`), and `spam-01`..`spam-16` (`tier="std"`).

---

### Turn 1: `isatty` Auto-Switch, `--budget`, `--fields`, & Oversized Rule

**Human in Terminal (`isatty == true`):** Renders $\pi_{\text{render}}$ (retains `etaMin` and `reqId` for debugging):
```bash
$ shop orders
 ID       CUSTOMER  TIER  STATUS   ITEMS        ETA   REQ_ID
 ord-001  alice     vip   pending  sku-9 x1     25m   req_a81f
 ord-002  bob       std   pending  sku-4 x2     40m   req_c92b
```

**AI Agent Piped (`isatty == false`) with `--fields` & `--budget 75`:** Renders $\pi_{\text{sync}}$ with slash-separated Snapshot header (`<Scope>/<State>:<CAS>~<ViewSig>`):
```bash
$ shop orders --fields status,ship,items --budget 75 | cat
@k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002
+ ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
+ ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}}
... 2/20 >ord-002
```

**Minimum-Frame Edge Case (`--budget 10`, smaller than 1 entity):**
```bash
$ shop orders --fields status,ship,items --budget 10 | cat
@k7m2p9x1/m3b8x2v9:v1~f4a8,cord-001
!big ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
... 1/20 >ord-001
```

---

### Turn 2: Priority Reveal (`>`), Displacement (`<`), Field Widening, & Bulk Collapse

Between turns:
* `spam-01`..`spam-16` purge off-window (total drops `20` $\to$ `4`; suppressed from delta ops because caller's prior `cord-002` slice never received `spam-*`).
* `ord-004` upgrades to `tier="vip"` (priority `0`), sorting `(0, ord-001)`, `(0, ord-004)`, `(1, ord-002)`, `(1, ord-003)`.
* Agent polls `--since`, widens `--fields` to add `etaMin`, keeping `--budget 75`:

```bash
$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002 --fields status,ship,items,etaMin --budget 75
@n8c4q2z0:v2~f9c2,cord-004,h1
~ ord-001 +/etaMin 25
> ord-004 status="pending" ship={city="LA",zip="90001"} items={sku-2:{qty=1,price=80}} etaMin=18
< 1
... 2/4 >ord-004
```
* `Scope` omitted in delta header (`:` only, no `/`).
* `ord-001` gains `+/etaMin` cleanly without false diffing.
* `ord-004` enters window as `>` (revealed), displacing `ord-002` out of window (`< 1`, not deleted).
* Off-window `spam-*` deletes stay silent to preserve `--have` slice parity, while `boundary` updates cleanly (`2/4`).

---

### Turn 3: Volatile `CAS` Rotation (`=:v3`)

Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c2`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.

```bash
$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2,cord-004,h1 --fields status,ship,items,etaMin --budget 75
=:v3
```
* **Cost: 2 tokens.** Because `etaMin` is `volatile` and `--budget` is set, the frame runs loaded-baseline slice equality (bypassing O(1) `tryFrameUnchanged`), confirms `etaMin` is unchanged (`updatedAt` rotated `CAS`), and updates caller's `CAS` without incrementing `Hop`.

---

### Turn 4: Hidden-Target Guard, `--plan` Preview, & OCC Conflict (`Exit 4`)

**4a. Visibility Guard:** Agent attempts to mutate `ord-003` (outside its `,cord-004` truncated view):
```bash
$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2,cord-004,h1 --op-id op-10
# exit 4 (stdout empty; pre-flight ViewSig visibility guard)
# stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig cord-004"}
```

**4b. Full Baseline Read (Widening to default $\pi_{\text{sync}}$) & `--plan` Preview (No token, No cache write, No mutation):**
```bash
$ shop orders --since n8c4q2z0:v3~f9c2,cord-004,h1
@n8c4q2z0:v3~h2
~ ord-001 +/customer "alice" +/tier "vip" +/cardToken hmac:91af
~ ord-004 +/customer "dana" +/tier "vip" +/cardToken hmac:77de
> ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc
> ord-003 customer="carl" tier="std" status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} cardToken=hmac:51aa

$ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/n8c4q2z0:v3
? plan precond=ok cas=v3
~ ord-001 +/items/sku-7 {qty=1,price=30}
~ ord-001 /ship/city: "NYC"→"Boston"
```

**4c. Real OCC Conflict (`Exit 4`):** Warehouse tablet updates `ord-001` (`qty: 1→2`, deletes `/ship/note`) right before agent's mutation executes:
```bash
$ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/n8c4q2z0:v3 --op-id op-11
@p4r7t9w2:v4
~ ord-001 /items/sku-9/qty: 1→2
~ ord-001 -/ship/note
# exit 4 (CONFLICT)
# stderr: {"code":"CAS_CONFLICT","expected":"v3","actual":"v4","retryable":true}
```

---

### Turn 5: Gate (`--until`) + Ambiguous Crash (`Exit 6`) + `--op-id` Reconciliation

Agent accepts `v4`, gates on `etaMin <= 15` (`--until`), and sends the mutation. Network socket resets mid-response after commit.

```bash
# 1. Socket drops after write dispatched
$ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/p4r7t9w2:v4 --op-id op-12 --until 'etaMin <= 15' --timeout 20s
?! op-12
# exit 6 (AMBIGUOUS_COMMIT) -> ZERO token emitted
# stderr: {"code":"AMBIGUOUS_COMMIT","op_id":"op-12","retryable":false,"hint":"reconcile or cold read"}

# 2. Agent retries IDENTICAL --op-id op-12 -> Intent WAL sees PENDING -> calls driver.reconcile("op-12")
$ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/p4r7t9w2:v4 --op-id op-12
@q9x1z4m8:v5
~ ord-001 +/items/sku-7 {qty=1,price=30}
~ ord-001 /ship/city: "NYC"→"Boston"
# exit 0 (Intent promoted PENDING -> COMMITTED; zero duplicate SKU added)
```

---

### Turn 6: Compaction Recovery (`--have`), Subtree `--repair`, & `--format json`

**6a. Context Compaction (`--have` Attestation Mismatch):**
Transcript compacted; MCP proxy detects wiped entity map (`--have dead0000:0`) and forces immediate Snapshot self-heal:
```bash
$ shop orders --since k7m2p9x1/q9x1z4m8:v5 --have dead0000:0
@k7m2p9x1/q9x1z4m8:v5
+ ord-001 customer="alice" tier="vip" status="pending" ship={city="Boston",zip="10001"} items={sku-9:{qty=2,price=50},sku-7:{qty=1,price=30}} cardToken=hmac:91af
+ ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc
+ ord-003 customer="carl" tier="std" status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} cardToken=hmac:51aa
+ ord-004 customer="dana" tier="vip" status="pending" ship={city="LA",zip="90001"} items={sku-2:{qty=1,price=80}} cardToken=hmac:77de
```

**6b. Scoped Subtree Repair (`--repair`):**
```bash
$ shop orders --repair ord-001
@k7m2p9x1/q9x1z4m8:v5
+ ord-001 customer="alice" tier="vip" status="pending" ship={city="Boston",zip="10001"} items={sku-9:{qty=2,price=50},sku-7:{qty=1,price=30}} cardToken=hmac:91af
```

**6c. Structured JSON Output (`--format json`):**
```bash
$ shop orders --budget 100 --format json
{"token":"k7m2p9x1/q9x1z4m8:v5~cord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"has_more":true,"after":"ord-004"}}
```

**6d. Bulk Tombstone Collapse (On Unwindowed Baseline):**
Assuming an unwindowed baseline (`@k7m2p9x1/s1a2b3c4:v6`, 20 orders including `spam-01`..`spam-16`), purging all 16 `spam-*` rows while zero `spam-*` survive collapses tombstones cleanly:
```bash
$ shop orders --since k7m2p9x1/s1a2b3c4:v6
@q9x1z4m8:v7~h1
- spam-* (16)
```

---

### Turn 7: Embedded MCP Server (`shop mcp`)

Zero extra code. Same `app` serves JSON-RPC 2.0 over stdio or Streamable HTTP:

**`tools/call` Request (Gate + OCC + Idempotency):**
```json
{
  "method": "tools/call",
  "params": {
    "name": "updateOrder",
    "arguments": {
      "id": "ord-001",
      "status": "packed",
      "_sync": {
        "if_state": "k7m2p9x1/q9x1z4m8:v5",
        "op_id": "op-13",
        "until": "etaMin <= 15",
        "timeout": "10s"
      }
    },
    "_meta": { "progressToken": "prog-88" }
  }
}
```

**Gate Progress Notification (Server $\rightarrow$ Client while polling):**
```json
{
  "method": "notifications/progress",
  "params": { "progressToken": "prog-88", "progress": 1, "message": "gate poll: etaMin=16" }
}
```

**Success Result:**
```json
{
  "isError": false,
  "content": [{
    "type": "text",
    "text": "@r2b5v7n1:v6\n~ ord-001 /status: \"pending\"→\"packed\""
  }]
}
```

**OCC Conflict Result (Concurrent Caller Holding Stale `v5`, Maps Exit `4`):**
```json
{
  "isError": true,
  "_meta": { "outcome": "CONFLICT", "retryable": true },
  "content": [{
    "type": "text",
    "text": "@r2b5v7n1:v6\n~ ord-001 /status: \"pending\"→\"packed\""
  }]
}
```

---

## 3. Context Token Economics

| Operation | Traditional Raw JSON | `dyffr` Compact Frame | Savings |
| :--- | :--- | :--- | :--- |
| **Header overhead** | N/A | **7 tokens** (`@k7m2p9x1/m3b8x2v9:v1`) | — |
| **20-order Read + Budget** | ~2,400 tokens | **~58 tokens** (`--budget 75`) | **-97.6%** |
| **No-op Poll** | ~2,400 tokens | **1 token** (`=`) | **-99.9%** |
| **Volatile `CAS` Rotation** | ~2,400 tokens | **2 tokens** (`=:v3`) | **-99.9%** |
| **OCC Conflict + Divergence** | ~2,600 tokens | **~22 tokens** | **-99.1%** |

---

## 4. Stateful Engine Embedding (`@dyffr/codec` + `@dyffr/viewsig`, Zero Polyfill)

Stateful ACID engines (SQLite/KV/event stores, Surface read adapters) already own write durability, idempotency, and scheduling. They embed `@dyffr/codec` and `@dyffr/viewsig` directly using a `BaselineCache` keyed strictly by `(scope, state_digest)`—with **zero `.bin` store, zero `IntentWAL`, and zero `--until` poller**:

```ts
import { createCodec, computeScope, MemoryBaselineRing } from "@dyffr/codec";
import { ViewSigError } from "@dyffr/contracts";
import { parseToken, assertVisible } from "@dyffr/viewsig";

// 1. Pure zero-I/O codec with injected host secret HMAC and bounded in-memory baseline ring
const orderCodec = createCodec(OrderPolicy, {
  crypto: { hmac: (v) => hostVault.hmacSha256(v) },
});
const baselines = new MemoryBaselineRing({ maxEntriesPerScope: 8 });

// 2. Query path: O(1) unchanged check -> StateDigest baseline lookup -> upstream-truncation-aware frame
export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
  const scope = computeScope(1, cmd, filters, authz, orderCodec.schemaHash);
  const parsed = sinceToken ? parseToken(sinceToken) : null;
  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
  const head = nativeDb.readSnapshot(scope); // { txRev, entities, upstreamTruncated }
  const currState = orderCodec.hashState(1, head.entities);

  if (sameScope) {
    const unchanged = orderCodec.tryFrameUnchanged({
      scope,
      since: parsed!,
      currState,
      currCas: String(head.txRev),
      view: opts,
    });
    if (unchanged) return unchanged.text; // "=" or "=:txRev" without reading baselines
  }

  const prevEntities = sameScope ? baselines.get(1, scope, parsed!.state) : null;
  baselines.put(1, scope, currState, head.entities);

  return orderCodec.frame({
    scope,
    prev: prevEntities ? { state: parsed!.state, cas: parsed!.cas, entities: prevEntities, viewSig: parsed!.viewSig } : null,
    curr: { state: currState, cas: String(head.txRev), entities: head.entities, upstreamTruncated: head.upstreamTruncated },
    view: opts, // Statelessly inverts f<Fields> bitset via OrderPolicy (zero scope.json needed)
  }).text;
}

// 3. Mutation gate: self-contained scope, CAS, & ViewSig visibility check returning typed domain errors
export function checkWritePrecondition(expectedScope: string, tokenStr: string, targetKey: string, requiredFields: string[]) {
  const tok = parseToken(tokenStr);
  if (tok.scope && tok.scope !== expectedScope) throw new ViewSigError("SCOPE_MISMATCH");
  if (String(nativeDb.currentTxRev(expectedScope)) !== tok.cas) throw new ViewSigError("CAS_CONFLICT"); // nativeDb.currentTxRev must be scoped strictly per expectedScope
  assertVisible(OrderPolicy, tok.viewSig, {
    targetKey,
    requiredFields,
    inWindow: (afterKey, cutKey) => nativeDb.isKeyInWindow(expectedScope, targetKey, afterKey, cutKey),
  }); // Throws typed ViewSigError { code: "HIDDEN_TARGET" | "FIELD_MASKED" }
}
```
