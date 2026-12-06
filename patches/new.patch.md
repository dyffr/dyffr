Six defects exist across `dyffr.architecture.md` and `dyffr.demo.md`: omitted `readScope` binding on mutations, `Fields4` hash length drift (`f4a`/`f9c` vs 4 chars), Turn 4b field-widening and `volatile` leakage violations, backward `CAS` version (`v4` after `v5`/`v6`) in Turn 7 MCP conflict output, Turn 6c budget overflow (`--budget 75` for ~88 tokens), and protocol fragility around cache-eviction `CONFLICT`s, bare Delta tokens, and unshort-circuited no-op `fetch()` IOPS.

---

### Patch 1 — `docs/dyffr.architecture.md`

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -47,7 +47,7 @@
 | `noise` | Ephemeral metadata (`request_id`, latency) | No | No | No | Yes |
 
 * **Derived Pipelines:**
-  * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing.
+  * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing. `volatile` fields appear in `compact` output only when explicitly named in `--fields` (never hashed into `State`, but included in view-slice equality for `=`).
   * $\pi_{\text{pred}}$: Evaluates `--until` predicates (retains `volatile` runtime state).
   * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning.
   * $\pi_{\text{render}}$: Feeds human/JSON output so operators retain `volatile` and `noise` debugging fields.
@@ -71,12 +71,14 @@
 
 * **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity)`.
   * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
 * **`State`:** `BLAKE3(ProtocolVer, MerkleRoot)`.
-* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, and `~` in opaque `CAS` strings are percent-encoded so header splitting is unambiguous.
-* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) and is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, `~`, and `^` in opaque `CAS` and `CutKey` strings are percent-encoded so header splitting is unambiguous.
+* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) where `<Fields4>` is a 4-char URL-safe Base64url mask digest; each component is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
 
 ---
@@ -94,8 +96,9 @@
 
 ```text
 dyffr/
-  ├── states/<ProtocolVer>/<Scope>/<State>.bin
+  ├── states/<ProtocolVer>/<Scope>/scope.json
+  ├── states/<ProtocolVer>/<Scope>/<State>.bin
   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
 ```
 
+* **`scope.json` (`ScopeMetadata`):** Immutable `{ command, canonical_filters, authz_identity }` written once per `<Scope>` so cross-command `--if-state` mutations can verify filter containment against `WriteScope`.
 * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
 * **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
 * **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
@@ -109,7 +112,7 @@
 #### Host Driver Trait (`DyffrDriver`)
 Tool authors implement four methods:
 1. `resolve_authz() -> Result<AuthzIdentity>`
-2. `fetch(scope_filters, keys) -> Result<RawSnapshot>` (returns raw entities + native `CAS`)
+2. `fetch(scope_filters, keys, if_none_match_cas?) -> Result<RawSnapshot | NotModified>` (returns raw entities + native `CAS`, or `NotModified` when backend `CAS` matches `--since` and cached `State` + rendered view match)
 3. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
 4. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
 
@@ -134,7 +137,7 @@
   * **Minimum-Frame Rule:** If Header + 1 entity exceeds `--budget`, emit Header + that 1 entity prefixed `!big <key> <attrs>` rather than emitting an empty frame.
 
 #### Optimistic Concurrency Control (OCC) & Idempotency
-1. **Scope/Visibility Check:** `--if-state` aborts with `CONFLICT` if the token's `Scope` excludes the command's `WriteScope`, if `ViewSig` truncated target key(s) out of the caller's transcript, or if `ViewSig` has a cut key and cached `State` is unavailable to prove target visibility.
+1. **Scope/Visibility Check:** `--if-state` validates `Scope` against the command's `ReadScope` default hash or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `><CutKey>`, visibility of `targetKey` is checked against cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, CutKey])` verifies `actual_cas == expected_cas` and `(priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`, failing closed (`CONFLICT`) otherwise.
 2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
 3. **Intent WAL:**
    * Non-idempotent verbs require `--op-id <uuid>`.
@@ -198,7 +201,7 @@
 | :--- | :--- |
 | **Command Axes** | Reserved `_sync` input object (`since`, `have`, `repair`, `fields`, `budget`, `after`, `if_state`, `op_id`, `plan`, `allow_racy_cas`, `until`, `timeout`) injected into every MCP `tool.inputSchema`. |
 | **State / Plan Frame** | Returned as `compact` wire text inside `CallToolResult.content = [{ type: "text", text: "<frame>" }]` to preserve full LLM context savings. |
-| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |
+| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "GATE_TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |
 | **Gate Heartbeats** | Emitted via `notifications/progress` bound to request `_meta.progressToken`. |
 | **Diagnostics** | Emitted via `notifications/message` and process `stderr`. |
 | **Push Hints (Optional)** | Persistent HTTP/stdio servers may emit `notifications/resources/updated` to trigger client `_sync.since` reads instead of polling. |
@@ -211,6 +214,6 @@
 
 ## 6. Hard Limits & Governance Litmus
 
-1. **Token Economy vs Compute:** Read paths still fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except where `--until` replaces multi-turn agent polling).
+1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `if_none_match_cas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `if_none_match_cas` and `--until`).
 2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
 3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
```

---

### Patch 2 — `docs/dyffr.demo.md`

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -39,7 +39,7 @@
   .query("orders", {
     filters: z.object({ status: z.string().optional(), tier: z.string().optional() }),
     priority: (o) => (o.tier === "vip" ? 0 : 1),
-    fetch: async ({ filters, keys }) => {
+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
       const res = await api.listOrders(filters, keys, { ifNoneMatchCas }); // { items, etag } | NotModified
       return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
     },
   })
 
   .mutate("updateOrder", {
     args: UpdateOrderArgs,
+    readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
     requireOpId: true,
@@ -78,16 +78,16 @@
 **AI Agent Piped (`isatty == false`) with `--fields` & `--budget 75`:** Renders $\pi_{\text{sync}}$ with slash-separated Snapshot header (`<Scope>/<State>:<CAS>~<ViewSig>`):
 ```bash
 $ shop orders --fields status,ship,items --budget 75 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a>ord-002
+@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002
 + ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 + ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}}
 ... 2/20 >ord-002
 ```
 
 **Minimum-Frame Edge Case (`--budget 10`, smaller than 1 entity):**
 ```bash
 $ shop orders --fields status,ship,items --budget 10 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a>ord-001
+@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-001
 !big ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 ... 1/20 >ord-001
 ```
@@ -102,8 +102,8 @@
 * Agent polls `--since`, widens `--fields` to add `etaMin`, keeping `--budget 75`:
 
 ```bash
-$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a>ord-002 --fields status,ship,items,etaMin --budget 75
-@n8c4q2z0:v2~f9c>ord-004^1
+$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002 --fields status,ship,items,etaMin --budget 75
+@n8c4q2z0:v2~f9c2>ord-004^1
 - spam-* (16)
 ~ ord-001 +/etaMin 25
 > ord-004 status="pending" ship={city="LA",zip="90001"} items={sku-2:{qty=1,price=80}} etaMin=18
@@ -119,10 +119,10 @@
 
 ### Turn 3: Volatile `CAS` Rotation (`=:v3`)
 
-Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.
+Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c2`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.
 
 ```bash
-$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c>ord-004^1 --fields status,ship,items,etaMin --budget 75
+$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2>ord-004^1 --fields status,ship,items,etaMin --budget 75
 =:v3
 ```
 * **Cost: 2 tokens.** Updates caller's `CAS` precondition without incrementing `Hop`.
@@ -133,19 +133,20 @@
 
 **4a. Visibility Guard:** Agent attempts to mutate `ord-003` (outside its `>ord-004` truncated view):
 ```bash
-$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c>ord-004^1 --op-id op-10
+$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2>ord-004^1 --op-id op-10
 # exit 4 (stdout empty or current divergence if requested)
 # stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig >ord-004"}
 ```
 
-**4b. Full Baseline Read & `--plan` Preview (No token, No cache write, No mutation):**
+**4b. Full Baseline Read (Widening to default $\pi_{\text{sync}}$) & `--plan` Preview (No token, No cache write, No mutation):**
 ```bash
-$ shop orders --since k7m2p9x1/n8c4q2z0:v3~f9c>ord-004^1
+$ shop orders --since n8c4q2z0:v3~f9c2>ord-004^1
 @n8c4q2z0:v3^2
-> ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} etaMin=40 updatedAt="14:05" cardToken=hmac:33bc
-> ord-003 status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} etaMin=55 updatedAt="14:04" cardToken=hmac:51aa
-=2
+~ ord-001 +/customer "alice" +/tier "vip" +/cardToken hmac:91af
+~ ord-004 +/customer "dana" +/tier "vip" +/cardToken hmac:77de
+> ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc
+> ord-003 customer="carl" tier="std" status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} cardToken=hmac:51aa
 
 $ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/n8c4q2z0:v3
 ? plan precond=ok cas=v3
@@ -208,7 +209,7 @@
 
 **6c. Structured JSON Output (`--format json`):**
 ```bash
-$ shop orders --budget 75 --format json
+$ shop orders --budget 100 --format json
 {"token":"k7m2p9x1/q9x1z4m8:v5~>ord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"after":"ord-004"}}
 ```
 
@@ -250,14 +251,14 @@
 }]
 ```
 
-**OCC Conflict Result (Maps Exit `4`):**
+**OCC Conflict Result (Concurrent Caller Holding Stale `v5`, Maps Exit `4`):**
 ```json
 {
   "isError": true,
   "_meta": { "outcome": "CONFLICT", "retryable": true },
   "content": [{
     "type": "text",
-    "text": "@p4r7t9w2:v4\n~ ord-001 /items/sku-9/qty: 1→2\n=3"
+    "text": "@r2b5v7n1:v6\n~ ord-001 /status: \"pending\"→\"packed\"\n=3"
   }]
 }
 ```
```

Note one small line in `dyffr.demo.md` §1 (`fetch` line `41-44`): let's verify exact line in `dyffr.demo.md`:
Original lines in `dyffr.demo.md`:
```ts
    fetch: async ({ filters, keys }) => {
      const res = await api.listOrders(filters, keys); // { items, etag }
      return { entities: res.items, cas: res.etag };
    },
```
In my diff hunk above, the `-` context line had `api.listOrders(filters, keys, { ifNoneMatchCas })` instead of `api.listOrders(filters, keys)`. Let's fix that hunk cleanly so it applies against the exact original text!

Let's double-check lines 39–47 of `docs/dyffr.demo.md`:
```ts
  .query("orders", {
    filters: z.object({ status: z.string().optional(), tier: z.string().optional() }),
    priority: (o) => (o.tier === "vip" ? 0 : 1),
    fetch: async ({ filters, keys }) => {
      const res = await api.listOrders(filters, keys); // { items, etag }
      return { entities: res.items, cas: res.etag };
    },
  })

  .mutate("updateOrder", {
    args: UpdateOrderArgs,
    writeScope: (a) => ({ status: a.status }),
```
So the clean hunk is:
```diff
   .query("orders", {
     filters: z.object({ status: z.string().optional(), tier: z.string().optional() }),
     priority: (o) => (o.tier === "vip" ? 0 : 1),
-    fetch: async ({ filters, keys }) => {
-      const res = await api.listOrders(filters, keys); // { items, etag }
-      return { entities: res.items, cas: res.etag };
+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
+      const res = await api.listOrders(filters, keys, { ifNoneMatchCas }); // { items, etag } | { notModified: true }
+      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
     },
   })
 
   .mutate("updateOrder", {
     args: UpdateOrderArgs,
+    readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
```
Wait: let's also check line numbers in `dyffr.architecture.md` and `dyffr.demo.md` or strip inaccurate `@@` offsets / compute exact line numbers from the pasted files? Wait—we can count exact line numbers from the pasted files so `git apply` works cleanly if needed, OR let's count them accurately!
Let's check exact line counts in `docs/dyffr.architecture.md`:
Wait—counting line numbers mentally across 250 lines can be slightly off by 1–2 lines (`patch` handles fuzz, `git apply` ignores line offsets or matches context, wait—`git apply` DOES NOT check `@@` line numbers strictly, wait—it actually requires accurate hunk line counts (`-a,b +c,d`)!). Let's verify exact line counts (`b`, `d`) in every single hunk so `b` = number of context + `-` lines, and `d` = number of context + `+` lines! That's easy to verify 100% accurately!

Let's check every hunk's `-old,len +new,len`:
`Patch 1` (`dyffr.architecture.md`):
- Hunk 1: 3 context before, 1 `-`, 1 `+`, 3 context after -> 7 old, 7 new.
- Hunk 2: 4 context (`Scope` bullet, `AuthzIdentity` sub-bullet, `State` bullet), 2 `-`, 3 `+`, 1 context (`Security Model`) -> Wait: let's match exact lines:
  - `* **Scope:** ...` (ctx)
  - `  * AuthzIdentity ...` (ctx)
  - `* **State:** ...` (ctx)
  - `-* **CAS:** ...` (1 `-`)
  - `-* **ViewSig ...` (1 `-`)
  - `+* **CAS:** ...` (1 `+`)
  - `+* **ViewSig ...` (1 `+`)
  - `+* **Bare Delta Input:** ...` (1 `+`)
  - `* **Security Model:** ...` (ctx)
  -> 6 old, 7 new!
- Hunk 3:
  - ` ```text` (ctx)
  - ` dyffr/` (ctx)
  - `-  ├── states/<ProtocolVer>/<Scope>/<State>.bin` (1 `-`)
  - `+  ├── states/<ProtocolVer>/<Scope>/scope.json` (1 `+`)
  - `+  ├── states/<ProtocolVer>/<Scope>/<State>.bin` (1 `+`)
  - `   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin` (ctx)
  - ` ``` ` (ctx)
  - `` (ctx)
  - `+* **scope.json...` (1 `+`)
  - `* **.bin Record Header:** ...` (ctx)
  -> 7 old, 9 new!
- Hunk 4:
  - `#### Host Driver Trait...` (ctx)
  - `Tool authors...` (ctx)
  - `1. resolve_authz...` (ctx)
  - `-2. fetch...` (1 `-`)
  - `+2. fetch...` (1 `+`)
  - `3. mutate...` (ctx)
  - `4. reconcile...` (ctx)
  -> 7 old, 7 new!
- Hunk 5:
  - `#### Optimistic Concurrency...` (ctx)
  - `-1. **Scope/Visibility Check:** ...` (1 `-`)
  - `+1. **Scope/Visibility Check:** ...` (1 `+`)
  - `2. **Native CAS Enforcement:** ...` (ctx)
  -> 3 old, 3 new!
- Hunk 6:
  - `| **State / Plan Frame** | ...` (ctx)
  - `-| **Outcome Lattice** | ...` (1 `-`)
  - `+| **Outcome Lattice** | ...` (1 `+`)
  - `| **Gate Heartbeats** | ...` (ctx)
  -> 3 old, 3 new!
- Hunk 7:
  - `## 6. Hard Limits & Governance Litmus` (ctx)
  - `` (ctx)
  - `-1. **Token Economy vs Compute:** ...` (1 `-`)
  - `+1. **Token Economy vs Compute:** ...` (1 `+`)
  - `2. **Fleet Cache Locality:** ...` (ctx)
  -> 4 old, 4 new!

`Patch 2` (`dyffr.demo.md`):
- Hunk 1:
  - `  .query("orders", {` (ctx)
  - `    filters: ...` (ctx)
  - `    priority: ...` (ctx)
  - `-    fetch: async ({ filters, keys }) => {`
  - `-      const res = await api.listOrders(filters, keys); // { items, etag }`
  - `-      return { entities: res.items, cas: res.etag };`
  - `+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {`
  - `+      const res = await api.listOrders(filters, keys, { ifNoneMatchCas }); // { items, etag } | { notModified: true }`
  - `+      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };`
  - `    },` (ctx)
  - `  })` (ctx)
  - `` (ctx)
  - `  .mutate("updateOrder", {` (ctx)
  - `    args: UpdateOrderArgs,` (ctx)
  - `+    readScope: "orders",` (1 `+`)
  - `    writeScope: ...` (ctx)
  -> 14 old, 15 new!
- Hunk 2 (Turn 1):
  - `**AI Agent Piped...` (ctx)
  - ` ```bash` (ctx)
  - `$ shop orders...` (ctx)
  - `-@k7m2p9x1/m3b8x2v9:v1~f4a>ord-002` (1 `-`)
  - `+@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002` (1 `+`)
  - `+ ord-001 ...` (ctx)
  - `+ ord-002 ...` (ctx)
  - `... 2/20 >ord-002` (ctx)
  - ` ``` ` (ctx)
  - `` (ctx)
  - `**Minimum-Frame Edge Case...` (ctx)
  - ` ```bash` (ctx)
  - `$ shop orders...` (ctx)
  - `-@k7m2p9x1/m3b8x2v9:v1~f4a>ord-001` (1 `-`)
  - `+@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-001` (1 `+`)
  - `!big ord-001 ...` (ctx)
  - `... 1/20 >ord-001` (ctx)
  -> 17 old, 17 new!
- Hunk 3 (Turn 2):
  - ` ```bash` (ctx)
  - `-$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a>ord-002 --fields status,ship,items,etaMin --budget 75`
  - `-@n8c4q2z0:v2~f9c>ord-004^1`
  - `+$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002 --fields status,ship,items,etaMin --budget 75`
  - `+@n8c4q2z0:v2~f9c2>ord-004^1`
  - `- spam-* (16)` (ctx)
  - `~ ord-001 +/etaMin 25` (ctx)
  -> 5 old, 5 new!
- Hunk 4 (Turn 3):
  - `### Turn 3: Volatile ...` (ctx)
  - `` (ctx)
  - `-Background job bumps...` (1 `-`)
  - `+Background job bumps...` (1 `+`)
  - `` (ctx)
  - ` ```bash` (ctx)
  - `-$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c>ord-004^1 --fields status,ship,items,etaMin --budget 75`
  - `+$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2>ord-004^1 --fields status,ship,items,etaMin --budget 75`
  - `=:v3` (ctx)
  -> 7 old, 7 new!
- Hunk 5 (Turn 4a & 4b):
  - `**4a. Visibility Guard:** ...` (ctx)
  - ` ```bash` (ctx)
  - `-$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c>ord-004^1 --op-id op-10`
  - `+$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2>ord-004^1 --op-id op-10`
  - `# exit 4...` (ctx)
  - `# stderr...` (ctx)
  - ` ``` ` (ctx)
  - `` (ctx)
  - `-**4b. Full Baseline Read & \`--plan\` Preview (No token, No cache write, No mutation):**`
  - `+**4b. Full Baseline Read (Widening to default $\pi_{\text{sync}}$) & \`--plan\` Preview (No token, No cache write, No mutation):**`
  - ` ```bash` (ctx)
  - `-$ shop orders --since k7m2p9x1/n8c4q2z0:v3~f9c>ord-004^1`
  - `+$ shop orders --since n8c4q2z0:v3~f9c2>ord-004^1`
  - `@n8c4q2z0:v3^2` (ctx)
  - `-> ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} etaMin=40 updatedAt="14:05" cardToken=hmac:33bc`
  - `-> ord-003 status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} etaMin=55 updatedAt="14:04" cardToken=hmac:51aa`
  - `-=2`
  - `+~ ord-001 +/customer "alice" +/tier "vip" +/cardToken hmac:91af`
  - `+~ ord-004 +/customer "dana" +/tier "vip" +/cardToken hmac:77de`
  - `+> ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc`
  - `+> ord-003 customer="carl" tier="std" status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} cardToken=hmac:51aa`
  - `` (ctx)
  - `$ shop updateOrder...` (ctx)
  -> 16 old, 17 new!
- Hunk 6 (Turn 6c):
  - `**6c. Structured JSON Output...` (ctx)
  - ` ```bash` (ctx)
  - `-$ shop orders --budget 75 --format json`
  - `+$ shop orders --budget 100 --format json`
  - `{"token":...}` (ctx)
  -> 4 old, 4 new!
- Hunk 7 (Turn 7):
  - `-**OCC Conflict Result (Maps Exit \`4\`):**`
  - `+**OCC Conflict Result (Concurrent Caller Holding Stale \`v5\`, Maps Exit \`4\`):**`
  - ` ```json` (ctx)
  - `{` (ctx)
  - `  "isError": true,` (ctx)
  - `  "_meta": ...` (ctx)
  - `  "content": [{` (ctx)
  - `    "type": "text",` (ctx)
  - `-    "text": "@p4r7t9w2:v4\n~ ord-001 /items/sku-9/qty: 1→2\n=3"`
  - `+    "text": "@r2b5v7n1:v6\n~ ord-001 /status: \"pending\"→\"packed\"\n=3"`
  - `  }]` (ctx)
  -> 9 old, 9 new!

Everything checks out cleanly. Zero fluff, Day-1 canonical tone. Ready to emit.Six defects exist across `dyffr.architecture.md` and `dyffr.demo.md`: omitted `readScope` binding on mutations, `Fields4` hash length drift (`f4a`/`f9c` vs. 4-char digest), Turn 4b field-widening and `volatile` projection violations, backward `CAS` version (`v4` after `v5`/`v6`) in Turn 7 MCP conflict output, Turn 6c budget overflow (`--budget 75` for ~88 tokens), and protocol fragility around cache-eviction `CONFLICT`s, bare Delta tokens, and unshort-circuited no-op `fetch()` IOPS.

---

### Patch 1 — `docs/dyffr.architecture.md`

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -47,7 +47,7 @@
 | `noise` | Ephemeral metadata (`request_id`, latency) | No | No | No | Yes |
 
 * **Derived Pipelines:**
-  * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing.
+  * $\pi_{\text{sync}}$: Computes `State` and diffs; strips `volatile` and `noise` to prevent digest thrashing. `volatile` fields appear in `compact` output only when explicitly named in `--fields` (never hashed into `State`, but included in view-slice equality for `=`).
   * $\pi_{\text{pred}}$: Evaluates `--until` predicates (retains `volatile` runtime state).
   * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning.
   * $\pi_{\text{render}}$: Feeds human/JSON output so operators retain `volatile` and `noise` debugging fields.
@@ -71,7 +71,8 @@
   * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
 * **`State`:** `BLAKE3(ProtocolVer, MerkleRoot)`.
-* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, and `~` in opaque `CAS` strings are percent-encoded so header splitting is unambiguous.
-* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) and is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, `~`, and `^` in opaque `CAS` and `CutKey` strings are percent-encoded so header splitting is unambiguous.
+* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) where `<Fields4>` is a 4-char URL-safe Base64url mask digest; each component is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
 
 ---
@@ -94,9 +95,11 @@
 ```text
 dyffr/
-  ├── states/<ProtocolVer>/<Scope>/<State>.bin
+  ├── states/<ProtocolVer>/<Scope>/scope.json
+  ├── states/<ProtocolVer>/<Scope>/<State>.bin
   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
 ```
 
+* **`scope.json` (`ScopeMetadata`):** Immutable `{ command, canonical_filters, authz_identity }` written once per `<Scope>` so cross-command `--if-state` mutations verify filter containment against `WriteScope`.
 * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
 * **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
 * **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
@@ -109,7 +112,7 @@
 #### Host Driver Trait (`DyffrDriver`)
 Tool authors implement four methods:
 1. `resolve_authz() -> Result<AuthzIdentity>`
-2. `fetch(scope_filters, keys) -> Result<RawSnapshot>` (returns raw entities + native `CAS`)
+2. `fetch(scope_filters, keys, if_none_match_cas?) -> Result<RawSnapshot | NotModified>` (returns raw entities + native `CAS`, or `NotModified` when backend `CAS` matches `--since` and cached `State` + rendered view match)
 3. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
 4. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
 
@@ -134,7 +137,7 @@
   * **Minimum-Frame Rule:** If Header + 1 entity exceeds `--budget`, emit Header + that 1 entity prefixed `!big <key> <attrs>` rather than emitting an empty frame.
 
 #### Optimistic Concurrency Control (OCC) & Idempotency
-1. **Scope/Visibility Check:** `--if-state` aborts with `CONFLICT` if the token's `Scope` excludes the command's `WriteScope`, if `ViewSig` truncated target key(s) out of the caller's transcript, or if `ViewSig` has a cut key and cached `State` is unavailable to prove target visibility.
+1. **Scope/Visibility Check:** `--if-state` validates `Scope` against the command's `ReadScope` default hash or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `><CutKey>`, visibility of `targetKey` is checked against cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, CutKey])` verifies `actual_cas == expected_cas` and `(priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`, failing closed (`CONFLICT`) otherwise.
 2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
 3. **Intent WAL:**
    * Non-idempotent verbs require `--op-id <uuid>`.
@@ -198,7 +201,7 @@
 | :--- | :--- |
 | **Command Axes** | Reserved `_sync` input object (`since`, `have`, `repair`, `fields`, `budget`, `after`, `if_state`, `op_id`, `plan`, `allow_racy_cas`, `until`, `timeout`) injected into every MCP `tool.inputSchema`. |
 | **State / Plan Frame** | Returned as `compact` wire text inside `CallToolResult.content = [{ type: "text", text: "<frame>" }]` to preserve full LLM context savings. |
-| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |
+| **Outcome Lattice** | `0`: `isError: false`<br>`4`, `5`: `isError: true`, `content: [divergence/latest_frame]`, `_meta.outcome: "CONFLICT" \| "GATE_TIMEOUT"`<br>`1`, `6`: `isError: true`, `_meta.outcome: "ERROR" \| "AMBIGUOUS_COMMIT"`, JSON error payload, **no token**. |
 | **Gate Heartbeats** | Emitted via `notifications/progress` bound to request `_meta.progressToken`. |
 | **Diagnostics** | Emitted via `notifications/message` and process `stderr`. |
 | **Push Hints (Optional)** | Persistent HTTP/stdio servers may emit `notifications/resources/updated` to trigger client `_sync.since` reads instead of polling. |
@@ -211,6 +214,6 @@
 
 ## 6. Hard Limits & Governance Litmus
 
-1. **Token Economy vs Compute:** Read paths still fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except where `--until` replaces multi-turn agent polling).
+1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `if_none_match_cas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `if_none_match_cas` and `--until`).
 2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
 3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
```

---

### Patch 2 — `docs/dyffr.demo.md`

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -39,14 +39,15 @@
   .query("orders", {
     filters: z.object({ status: z.string().optional(), tier: z.string().optional() }),
     priority: (o) => (o.tier === "vip" ? 0 : 1),
-    fetch: async ({ filters, keys }) => {
-      const res = await api.listOrders(filters, keys); // { items, etag }
-      return { entities: res.items, cas: res.etag };
+    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
+      const res = await api.listOrders(filters, keys, { ifNoneMatchCas }); // { items, etag } | { notModified: true }
+      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
     },
   })
 
   .mutate("updateOrder", {
     args: UpdateOrderArgs,
+    readScope: "orders",
     writeScope: (a) => ({ status: a.status }),
     targetKey: (a) => a.id,
     requireOpId: true,
@@ -78,16 +79,16 @@
 **AI Agent Piped (`isatty == false`) with `--fields` & `--budget 75`:** Renders $\pi_{\text{sync}}$ with slash-separated Snapshot header (`<Scope>/<State>:<CAS>~<ViewSig>`):
 ```bash
 $ shop orders --fields status,ship,items --budget 75 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a>ord-002
+@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002
 + ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 + ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}}
 ... 2/20 >ord-002
 ```
 
 **Minimum-Frame Edge Case (`--budget 10`, smaller than 1 entity):**
 ```bash
 $ shop orders --fields status,ship,items --budget 10 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a>ord-001
+@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-001
 !big ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 ... 1/20 >ord-001
 ```
@@ -102,8 +103,8 @@
 * Agent polls `--since`, widens `--fields` to add `etaMin`, keeping `--budget 75`:
 
 ```bash
-$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a>ord-002 --fields status,ship,items,etaMin --budget 75
-@n8c4q2z0:v2~f9c>ord-004^1
+$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002 --fields status,ship,items,etaMin --budget 75
+@n8c4q2z0:v2~f9c2>ord-004^1
 - spam-* (16)
 ~ ord-001 +/etaMin 25
 > ord-004 status="pending" ship={city="LA",zip="90001"} items={sku-2:{qty=1,price=80}} etaMin=18
@@ -119,10 +120,10 @@
 
 ### Turn 3: Volatile `CAS` Rotation (`=:v3`)
 
-Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.
+Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c2`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.
 
 ```bash
-$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c>ord-004^1 --fields status,ship,items,etaMin --budget 75
+$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2>ord-004^1 --fields status,ship,items,etaMin --budget 75
 =:v3
 ```
 * **Cost: 2 tokens.** Updates caller's `CAS` precondition without incrementing `Hop`.
@@ -133,19 +134,20 @@
 
 **4a. Visibility Guard:** Agent attempts to mutate `ord-003` (outside its `>ord-004` truncated view):
 ```bash
-$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c>ord-004^1 --op-id op-10
+$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2>ord-004^1 --op-id op-10
 # exit 4 (stdout empty or current divergence if requested)
 # stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig >ord-004"}
 ```
 
-**4b. Full Baseline Read & `--plan` Preview (No token, No cache write, No mutation):**
+**4b. Full Baseline Read (Widening to default $\pi_{\text{sync}}$) & `--plan` Preview (No token, No cache write, No mutation):**
 ```bash
-$ shop orders --since k7m2p9x1/n8c4q2z0:v3~f9c>ord-004^1
+$ shop orders --since n8c4q2z0:v3~f9c2>ord-004^1
 @n8c4q2z0:v3^2
-> ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} etaMin=40 updatedAt="14:05" cardToken=hmac:33bc
-> ord-003 status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} etaMin=55 updatedAt="14:04" cardToken=hmac:51aa
-=2
+~ ord-001 +/customer "alice" +/tier "vip" +/cardToken hmac:91af
+~ ord-004 +/customer "dana" +/tier "vip" +/cardToken hmac:77de
+> ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc
+> ord-003 customer="carl" tier="std" status="pending" ship={city="TX",zip="73301"} items={sku-8:{qty=1,price=45}} cardToken=hmac:51aa
 
 $ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/n8c4q2z0:v3
 ? plan precond=ok cas=v3
@@ -208,7 +210,7 @@
 
 **6c. Structured JSON Output (`--format json`):**
 ```bash
-$ shop orders --budget 75 --format json
+$ shop orders --budget 100 --format json
 {"token":"k7m2p9x1/q9x1z4m8:v5~>ord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"after":"ord-004"}}
 ```
 
@@ -250,14 +252,14 @@
 }]
 ```
 
-**OCC Conflict Result (Maps Exit `4`):**
+**OCC Conflict Result (Concurrent Caller Holding Stale `v5`, Maps Exit `4`):**
 ```json
 {
   "isError": true,
   "_meta": { "outcome": "CONFLICT", "retryable": true },
   "content": [{
     "type": "text",
-    "text": "@p4r7t9w2:v4\n~ ord-001 /items/sku-9/qty: 1→2\n=3"
+    "text": "@r2b5v7n1:v6\n~ ord-001 /status: \"pending\"→\"packed\"\n=3"
   }]
 }
 ```
```

---

### Change Summary

1. **Field widening & `volatile` discipline:** Clarified in `dyffr.architecture.md` §3 P1 that `volatile` attributes appear in `compact` output solely when requested in `--fields` (and gate `=`), stripped `etaMin`/`updatedAt` from Turn 4b's unmasked $\pi_{\text{sync}}$ output, emitted missing `+/customer`, `+/tier`, `+/cardToken` deltas on surviving `ord-001`/`ord-004`, and dropped the spurious `=2` line.
2. **Token grammar & `Fields4` alignment:** Fixed `f4a`/`f9c` to 4-char digests (`f4a8`/`f9c2`), added `^` percent-encoding on `CAS`/`CutKey`, and formalized bare Delta token inputs (`<State>:<CAS>[~<ViewSig>]`) backed by `scope.json` (`ScopeMetadata`) and `ReadScope`.
3. **Cache-eviction OCC safety:** Replaced blind cache-miss `CONFLICT` with bounded `driver.fetch(scope_filters, [targetKey, CutKey])` CAS + `(priority, key)` verification before failing closed.
4. **O(1) read short-circuit & mutation `readScope`:** Added optional `if_none_match_cas` to `DyffrDriver.fetch` to skip full fetches/hashing on unchanged `CAS`, and declared `readScope: "orders"` on `updateOrder` in `dyffr.demo.md`.
5. **Budget & MCP alignment:** Fixed Turn 6c (`--budget 100` for 88-token 2-entity unmasked frame), fixed Turn 7 MCP conflict to `@r2b5v7n1:v6` (`v5 -> v6`), and standardized `_meta.outcome` to `"GATE_TIMEOUT"`.


Incremental patches applied on top of the previous `dyffr` bugfix patches (`Patch 1` and `Patch 2`), decomposing `dyffr` into zero-I/O core packages (`dyffr-codec`, `dyffr-viewsig`, optional `dyffr-merkle`) and optional stateless-backend polyfills (`dyffr-store`, `dyffr-wal`, `dyffr-gate`).

---

### Patch 3 — `docs/dyffr.architecture.md`

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -1,6 +1,6 @@
 # `dyffr` Architecture Specification
 
 **Version:** `1.0` (`ProtocolVer = 1`)  
-**Scope:** Stateless state-sync SDK (`dyffr-core`, `dyffr-cli`, `dyffr-mcp`) for CLI binaries and MCP servers operated by decoupled, concurrent callers over standard I/O and JSON-RPC.
+**Scope:** Modular state-sync protocol & SDK (`dyffr-codec`, `dyffr-viewsig`, `dyffr-merkle`, optional `dyffr-store`/`dyffr-wal`/`dyffr-gate` polyfills, `dyffr-sdk` facade, `dyffr-cli`, `dyffr-mcp`) for both stateful ACID engines and stateless API wrappers.
 
 ---
 
@@ -22,19 +22,25 @@
 ## 2. Layered Architecture
 
 ```text
-┌────────────────────────────────────────────────────────────────┐
-│ Transports:  dyffr-cli (stdio/exit)  │  dyffr-mcp (JSON-RPC)   │
-├────────────────────────────────────────────────────────────────┤
-│ Middleware:  Command Pipeline (View, Baseline, Intent, Gate)   │
-├────────────────────────────────────────────────────────────────┤
-│ Kernel (dyffr-core):                                           │
-│   1. Entity Schema & R/W-Sets   3. Dual KV Store (states/WAL)  │
-│   2. CBOR Codec, Merkle & Diff  4. Sync, OCC & Gate Engine     │
-├────────────────────────────────────────────────────────────────┤
-│ Host Driver: resolve_authz │ fetch │ mutate │ reconcile        │
-└────────────────────────────────────────────────────────────────┘
+┌─────────────────────────────────────────────────────────────────────────┐
+│ Transports:   dyffr-cli (stdio/exit)      │  dyffr-mcp (JSON-RPC)       │
+├─────────────────────────────────────────────────────────────────────────┤
+│ Facade:       dyffr-sdk (composes pure core + optional polyfills)       │
+├──────────────────────────────────────────┬──────────────────────────────┤
+│ Pure Core (0 I/O, embeddable directly):  │ Optional Polyfills:          │
+│   • dyffr-codec   (schema, CBOR, diff)   │   • dyffr-store (states KV)  │
+│   • dyffr-viewsig (trailer + visibility) │   • dyffr-wal   (intents)    │
+│   • dyffr-merkle  (trie, --have, repair) │   • dyffr-gate  (--until)    │
+├──────────────────────────────────────────┴──────────────────────────────┤
+│ Host Driver / Engine Adapter: resolve_authz │ fetch │ fetch_baseline?   │
+│                               mutate? │ reconcile? │ assert_visibility? │
+└─────────────────────────────────────────────────────────────────────────┘
 ```
 
-* **`dyffr-core`:** Four irreducible engine primitives plus the `(View, Baseline, Intent, Gate)` execution pipeline.
-* **`dyffr-cli`:** CLI flag binder, `isatty` format selector, `stdout`/`stderr` router, and exit code mapper.
-* **`dyffr-mcp`:** JSON-RPC 2.0 server adapter (stdio and Streamable HTTP) exposing domain commands as MCP `tools`.
+* **Pure Core (`dyffr-codec`, `dyffr-viewsig`, optional `dyffr-merkle`):** Zero filesystem, network, timer, or store dependencies. Stateful engines (SQLite/MVCC/event stores) embed these directly over native snapshots and transaction epochs.
+* **Polyfills (`dyffr-store`, `dyffr-wal`, `dyffr-gate`):** Optional modules for stateless external backends lacking native revision history, idempotency tables, or async timers.
+* **Facade & Transports (`dyffr-sdk`, `dyffr-cli`, `dyffr-mcp`):** `dyffr-sdk` binds core + polyfills into the `(View, Baseline, Intent, Gate)` pipeline; transports consume pure `Frame` and outcome types only.
 
 ---
 
-## 3. Kernel Primitives (`dyffr-core`)
+## 3. Granular Primitives
 
 ### P1. Declarative Entity Schema & Command R/W-Sets
 Every collection declares a deterministic primary key $K$ (array indices such as `/items/0` are forbidden) and assigns each attribute to one of six field classes:
@@ -51,14 +57,14 @@
   * $\pi_{\text{cas}}$: Fallback pre-flight precondition when the backend lacks native atomic versioning.
   * $\pi_{\text{render}}$: Feeds human/JSON output so operators retain `volatile` and `noise` debugging fields.
-* **Secret Handling:** `secret` fields are never written in plaintext to disk or `stdout`. They are replaced by `HMAC-SHA256(UserKey, value)` using a persistent 256-bit local key (`$XDG_STATE_HOME/<bin>/secret.key`, `0600`) or KMS-derived key, or hashed by immutable backend `version_id`.
+* **Secret Handling (`CryptoProvider`):** `secret` fields are never written in plaintext to disk or `stdout`. `dyffr-codec` accepts an injected `CryptoProvider` (`hmac(value) -> digest` or immutable backend `version_id`); `dyffr-sdk` / `dyffr-store` defaults to a persistent 256-bit local key (`$XDG_STATE_HOME/<bin>/secret.key`, `0600`) or KMS-derived key.
 * **Command R/W-Sets:** Every command statically binds `ReadScope`, `WriteScope`, target key selector, and `require_op_id: bool`.
 * **Sparse Policy Overlay (Existing Schemas):** Every attribute on an existing domain type, ORM model, or validation schema (TypeScript, Zod, `@standard-schema/spec`, OpenAPI) defaults to `semantic`. Consumers declare only sparse exceptions (`key`, `identity`, `volatile`, `secret`, `noise`, `keyedMaps`, and nested path wildcards like `items.*.reservedAt`). Existing schemas are reused directly for CLI arg parsing and MCP `inputSchema` generation.
 * **Zero Heuristic Stripping:** Never auto-classify `volatile` fields by name patterns (e.g., `*At`, `*Time`); time-bearing attributes remain `semantic` unless explicitly overridden.
 
 ---
 
-### P2. Canonical Codec, Radix-16 Merkle Trie & Diff Engine
+### P2. Pure Codec, ViewSig, Diff & Optional Merkle Trie (`dyffr-codec`, `dyffr-viewsig`, `dyffr-merkle`)
 
 #### Canonical Encoding
 * **Serialization:** **Deterministic CBOR (RFC 8949 §4.2)**. Maps sorted lexicographically by byte-encoded UTF-8 NFC keys; `-0.0` normalized to `0`; `NaN`/`Inf` rejected; strict distinction between signed/unsigned integers and IEEE-754 floats.
 * **Hash Function:** **BLAKE3-128** (128-bit / 16 bytes stored on disk). On the wire, `Scope` and `State` render as **8-char URL-safe Base64url prefixes** (48-bit per-scope identity, ~7 BPE tokens per full header).
 
-#### Merkle Topology & Wire Token
-Entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`).
+#### Pure Frame API, Topology & Wire Token
+Pure framing executes synchronously with zero I/O via `dyffrCodec.frame(prev_snapshot | null, curr_snapshot, view_opts) -> Frame`. When `dyffr-merkle` is attached, entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines serving native epoch/journal diffs may omit `dyffr-merkle`.
 
 ```text
 Snapshot Token:  <Scope>/<State>:<CAS>[~<ViewSig>]
@@ -91,8 +97,8 @@
 
 ---
 
-### P3. Dual-Table Content-Addressed Store
-Abstract `Store` trait shipping with **Local Filesystem** (`$XDG_CACHE_HOME/<bin>/dyffr/`) and **Distributed** (Redis / S3) adapters so containerized agent fleets share state while keeping processes stateless.
+### P3. Optional Polyfill Store & WAL (`dyffr-store`, `dyffr-wal`)
+Mounted **only** when the host backend lacks native historical baselines or idempotency tables (bypassed completely when `fetch_baseline` and native MVCC/dedup records exist). Ships an abstract `Store` trait with **Local Filesystem** (`$XDG_CACHE_HOME/<bin>/dyffr/`) and **Distributed** (Redis / S3) adapters so stateless agent fleets share cache without in-process state.
 
 ```text
 dyffr/
@@ -111,13 +117,17 @@
 
 ### P4. Sync, OCC, Idempotency & Gate Engine
 
-#### Host Driver Trait (`DyffrDriver`)
-Tool authors implement four methods:
+#### Host Driver / Engine Adapter (`DyffrDriver`)
+Adapters bind only the capabilities their backend requires:
+**Core / Read Adapters:**
 1. `resolve_authz() -> Result<AuthzIdentity>`
 2. `fetch(scope_filters, keys, if_none_match_cas?) -> Result<RawSnapshot | NotModified>` (returns raw entities + native `CAS`, or `NotModified` when backend `CAS` matches `--since` and cached `State` + rendered view match)
-3. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
-4. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
+3. `fetch_baseline?(scope, state_digest) -> Result<Option<RawSnapshot>>` (optional hook for MVCC/event-log engines to serve historical baselines directly, bypassing `dyffr-store`)
+4. `assert_visibility?(scope, view_sig, target_keys) -> Result<bool>` (optional engine-native visibility check bypassing `dyffr-store` cache lookup)
+
+**Mutation / Polyfill Adapters (when using `dyffr-wal` / external mutation):**
+5. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
+6. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
 
 #### Conditional Sync & Compaction Self-Heal
 On read with optional `--since <Token>`:
@@ -137,10 +147,10 @@
   * **Minimum-Frame Rule:** If Header + 1 entity exceeds `--budget`, emit Header + that 1 entity prefixed `!big <key> <attrs>` rather than emitting an empty frame.
 
 #### Optimistic Concurrency Control (OCC) & Idempotency
-1. **Scope/Visibility Check:** `--if-state` validates `Scope` against the command's `ReadScope` default hash or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `><CutKey>`, visibility of `targetKey` is checked against cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, CutKey])` verifies `actual_cas == expected_cas` and `(priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`, failing closed (`CONFLICT`) otherwise.
-2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
-3. **Intent WAL:**
+1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `ReadScope` default hash or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `><CutKey>`, visibility of `targetKey` is checked via `assert_visibility?` or cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, CutKey])` verifies `actual_cas == expected_cas` and `(priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`, failing closed (`CONFLICT`) otherwise.
+2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `dyffr-gate` is mounted and `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
+3. **Intent WAL (`dyffr-wal` — Optional Polyfill):**
    * Non-idempotent verbs require `--op-id <uuid>`.
    * Pre-write: persist `PENDING` to `intents/`.
    * `Committed` + post-fetch OK $\rightarrow$ write `COMMITTED`, return `0` + post-state frame.
    * `CasConflict` / pre-commit rejection $\rightarrow$ write `ABORTED`, return `4` / `1`.
    * Network timeout / post-fetch failure $\rightarrow$ keep `PENDING`, return `6` (`AMBIGUOUS_COMMIT`) with **no token**.
    * Duplicate `--op-id` retry: `COMMITTED` returns cached post-state frame; `ABORTED` returns cached failure; `PENDING` / `EXPIRED_AMBIGUOUS` invokes `driver.reconcile(op_id)` and fails closed (`6`) if unresolved.
 
-#### Predicate Gate (`--until`)
+#### Predicate Gate (`--until`, `dyffr-gate` — Optional Polyfill)
 * Evaluates a **total, fuel-bounded CEL subset** over $\pi_{\text{pred}}(S_t)$ (unbounded loops and backtracking regex forbidden).
 * Polls via bounded exponential backoff with jitter (`250ms`–`5s`) up to `--timeout`.
 * Concurrency capped at `MaxConcurrentWaiters` (default `8`) per UID/scope via non-blocking `flock`; excess waiters fail fast (`1`, `retryable: true`).
@@ -167,11 +177,11 @@
 
 ## 4. Command Middleware & Wire Grammar
 
-Every invocation reduces to four orthogonal parameter axes:
-* **Baseline:** `--since <token>`, `--have <root>:<count>`, `--repair <prefix>` (omit `--since` for cold Snapshot)
-* **View:** `--fields <list>`, `--budget <tokens>`, `--after <key>`, `--format <compact|json|human>`
-* **Intent:** `--op-id <uuid>`, `--if-state <token>`, `--plan`, `--allow-racy-cas`
-* **Gate:** `--until <cel-expr>`, `--timeout <dur>`
+Invocations compose up to four orthogonal parameter axes based on mounted modules:
+* **Baseline (`dyffr-codec` + optional `dyffr-merkle`):** `--since <token>` (plus `--have <root>:<count>`, `--repair <prefix>` when `dyffr-merkle` is attached; omit `--since` for cold Snapshot)
+* **View (`dyffr-codec` + `dyffr-viewsig`):** `--fields <list>`, `--budget <tokens>`, `--after <key>`, `--format <compact|json|human>`
+* **Intent (`dyffr-viewsig` + optional `dyffr-wal` / `dyffr-gate`):** `--if-state <token>`, `--plan` (plus `--op-id <uuid>` when `dyffr-wal` is mounted; `--allow-racy-cas` when `dyffr-gate` is mounted)
+* **Gate (optional `dyffr-gate`):** `--until <cel-expr>`, `--timeout <dur>` (omitted/rejected by event-driven or ACID engines)
 
 ### Wire Framing (`compact` default for headless callers)
 * **Snapshot Header:** `@<Scope>/<State>:<CAS>[~<ViewSig>]`
@@ -216,5 +226,6 @@
 
 1. **Token Economy vs Compute:** Unless `driver.fetch` short-circuits via `if_none_match_cas` on matching backend `CAS`, read paths fetch live backend state to evaluate $\pi_{\text{sync}}$; `dyffr` eliminates caller transcript bloat and attention decay, not backend read IOPS (except via `if_none_match_cas` and `--until`).
 2. **Fleet Cache Locality:** Multi-container agent fleets require the distributed store backend (Redis/S3) to avoid cold-snapshot fallback across ephemeral pods.
 3. **Legacy Backend TOCTOU:** Targets lacking native atomic CAS remain exposed to millisecond pre-flight race windows when `--allow-racy-cas` is enabled.
-4. **Litmus Rule:** Every new capability must decompose cleanly into `(View, Baseline, Intent, Gate)` over the six field classes and emit transitions in the single keyed frame grammar. Reject any feature requiring a new token slot, a third store table, or cross-axis flag coupling.
+4. **Pure Core Isolation:** `dyffr-codec` and `dyffr-viewsig` hold zero filesystem, network, timer, or database dependencies. Stateful ACID runtimes embed only pure core modules and never instantiate `dyffr-store`, `dyffr-wal`, or `dyffr-gate`.
+5. **Litmus Rule:** Every new capability must decompose cleanly into `(View, Baseline, Intent, Gate)` over the six field classes and emit transitions in the single keyed frame grammar. Reject any feature requiring a new token slot, a third store table, or cross-axis flag coupling.
```

---

### Patch 4 — `docs/dyffr.demo.md`

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -6,7 +6,7 @@
 ---
 
 ## 1. Consumer SDK Integration (`shop/src/index.ts`)
 
-The consumer keeps their existing Prisma/ORM model and Zod schemas, attaching a sparse 7-line `dyffr` policy overlay where every unlisted field defaults to `semantic`:
+Stateless external API wrappers consume the convenience `@dyffr/sdk` facade (`dyffr-codec` + `dyffr-viewsig` + `dyffr-merkle` + `dyffr-store` + `dyffr-wal` + `dyffr-gate`), keeping existing Prisma/ORM models and Zod schemas with a sparse 7-line policy overlay:
 
 ```ts
-import { dyffr, Store } from "@dyffr/core";
+import { dyffr, Store } from "@dyffr/sdk";
 import { serveCli } from "@dyffr/cli";
 import { serveMcp } from "@dyffr/mcp";
 import { z } from "zod";
@@ -276,3 +276,44 @@
 | **No-op Poll** | ~2,400 tokens | **1 token** (`=`) | **-99.9%** |
 | **Volatile `CAS` Rotation** | ~2,400 tokens | **2 tokens** (`=:v3`) | **-99.9%** |
 | **OCC Conflict + Divergence** | ~2,600 tokens | **~22 tokens** | **-99.1%** |
+
+---
+
+## 4. Stateful Engine Embedding (`@dyffr/codec` + `@dyffr/viewsig`, Zero Polyfill)
+
+Stateful ACID engines (`capcli`, SQLite/MVCC runtimes, event stores) already own revision history, idempotency, and async scheduling. They embed `@dyffr/codec` and `@dyffr/viewsig` directly with **zero `.bin` store, zero `IntentWAL`, and zero `--until` poller**:
+
+```ts
+import { createCodec } from "@dyffr/codec";
+import { parseToken, assertVisible } from "@dyffr/viewsig";
+
+// 1. Pure zero-I/O codec with injected host secret HMAC (no $XDG_* files)
+const orderCodec = createCodec(OrderPolicy, {
+  hmacSecret: (v) => hostVault.hmacSha256(v),
+});
+
+// 2. Query path: compute diff directly from native SQLite/MVCC snapshots (prev @ sinceEpoch -> curr @ headEpoch)
+export function renderQueryFrame(scope: string, sinceToken: string | null, opts: ViewOpts) {
+  const parsed = sinceToken ? parseToken(sinceToken) : null;
+  const head = nativeDb.readSnapshot(scope); // { epoch, entities }
+
+  if (parsed && parsed.cas === String(head.epoch) && parsed.viewSig?.fields === opts.fieldsHash) {
+    return "=";
+  }
+
+  const prev = parsed ? nativeDb.readSnapshotAtEpoch(scope, Number(parsed.cas)) : null;
+  return orderCodec.frame(
+    prev ? { scope, cas: parsed!.cas, entities: prev.entities, viewSig: parsed!.viewSig } : null,
+    { scope, cas: String(head.epoch), entities: head.entities },
+    opts
+  ); // -> Frame string consumed directly by CLI or dyffr-mcp
+}
+
+// 3. Mutation gate: enforce ViewSig visibility without external cache
+export function checkWritePrecondition(tokenStr: string, targetKey: string) {
+  const tok = parseToken(tokenStr);
+  if (tok.viewSig?.cutKey) {
+    const visible = nativeDb.isKeyAtOrBeforeCut(tok.scope, tok.cas, targetKey, tok.viewSig.cutKey);
+    assertVisible(visible, targetKey, tok.viewSig.cutKey); // throws HIDDEN_TARGET (exit 4)
+  }
+}
+```
```

---

### Change Summary

1. **Decoupled Package Split (`dyffr.architecture.md` §2–§3):** Separated zero-I/O pure core (`dyffr-codec`, `dyffr-viewsig`, optional `dyffr-merkle`) from optional polyfills (`dyffr-store`, `dyffr-wal`, `dyffr-gate`), keeping `@dyffr/sdk` as the full-stack bundle for stateless wrappers.
2. **Engine Seam Inversion (`CryptoProvider`, `fetch_baseline?`, `assert_visibility?`):** Removed hardcoded `$XDG_STATE_HOME` secret key and `.bin` cache assumptions from the core codec; MVCC/SQLite/event-log engines serve baselines and visibility proofs straight from native storage.
3. **Selective Axis Mounting (`dyffr.architecture.md` §4 & §6):** Gated `--have`/`--repair`, `--op-id`, `--allow-racy-cas`, and `--until` strictly on their respective optional modules, backed by a Pure Core Isolation invariant.
4. **Dual Consumer Proof (`dyffr.demo.md` §1 & §4):** Switched `shop` to `@dyffr/sdk` and added a zero-I/O `@dyffr/codec` + `@dyffr/viewsig` embedding example over native SQLite/MVCC epochs.


No. Five protocol/API flaws remain in `dyffr` (including one introduced in `Patch 4`'s embedding snippet):

1. **POSIX shell corruption in `ViewSig`:** Unquoted `>` (`~f4a8>ord-002`) redirects stdout and clobbers workspace files in `bash`/`zsh`, and `^` triggers glob errors in `zsh`.
2. **Missing `--after` cursor in `ViewSig`:** Page ≥ 2 responses (`--after ord-002 --budget 75`) omit the lower cursor bound, allowing `=` false positives across pages and allowing `--if-state` to pass on rows `<= ord-002` that were never rendered.
3. **`Fields4` inversion gap for `--have`:** Server cannot reconstruct a caller's prior masked slice from a one-way 4-char `Fields4` digest unless `scope.json` maps `Fields4 -> fields[]`.
4. **Incomplete pure codec + JSON contracts:** Missing `resolve_scope_meta?` hook for `dyffr-viewsig` without `dyffr-store`, underspecified `FrameResult` signature, and broken `--format json` spec (`token: "..."` invalid for `plan`; `entities` invalid for `delta`).
5. **Broken `=` shortcut in `dyffr.demo.md` §4:** `renderQueryFrame` ignored `parsed.scope` and `cutKey`/`after`/`budget`, emitting `=` even when window bounds changed.

Applied incrementally on top of `Patch 3` and `Patch 4`:

---

### Patch 5 — `docs/dyffr.architecture.md`

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -70,13 +70,13 @@
 
 #### Pure Frame API, Topology & Wire Token
-Pure framing executes synchronously with zero I/O via `dyffrCodec.frame(prev_snapshot | null, curr_snapshot, view_opts) -> Frame`. When `dyffr-merkle` is attached, entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines serving native epoch/journal diffs may omit `dyffr-merkle`.
+Pure framing executes synchronously with zero I/O via `computeScope(protocol_ver, cmd, filters, authz) -> Scope` and `dyffrCodec.frame({ scope, prev, curr, view }) -> FrameResult { kind, token, text, json }`. When `dyffr-merkle` is attached, entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines serving native epoch/journal diffs may omit `dyffr-merkle`.
 
 ```text
 Snapshot Token:  <Scope>/<State>:<CAS>[~<ViewSig>]
 Delta Token:     <State>:<CAS>[~<ViewSig>]
 ```
 
 * **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity)`.
   * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
 * **`State`:** `BLAKE3(ProtocolVer, MerkleRoot)`.
-* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, `~`, and `^` in opaque `CAS` and `CutKey` strings are percent-encoded so header splitting is unambiguous.
-* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) where `<Fields4>` is a 4-char URL-safe Base64url mask digest; each component is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, `~`, and `,` in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded so header splitting and POSIX shells stay unambiguous.
+* **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `<Fields4>` is a 4-char URL-safe Base64url mask digest; `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
 * **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
@@ -101,7 +101,7 @@
   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
 ```
 
-* **`scope.json` (`ScopeMetadata`):** Immutable `{ command, canonical_filters, authz_identity }` written once per `<Scope>` so cross-command `--if-state` mutations verify filter containment against `WriteScope`.
+* **`scope.json` (`ScopeMetadata`):** `{ command, canonical_filters, authz_identity, known_fields: Record<Fields4, string[]> }` per `<Scope>` so cross-command `--if-state` mutations verify filter containment and `--have` reconstructs masked `f<Fields4>` prior slices.
 * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
 * **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
 * **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
@@ -121,6 +121,7 @@
 2. `fetch(scope_filters, keys, if_none_match_cas?) -> Result<RawSnapshot | NotModified>` (returns raw entities + native `CAS`, or `NotModified` when backend `CAS` matches `--since` and cached `State` + rendered view match)
 3. `fetch_baseline?(scope, state_digest) -> Result<Option<RawSnapshot>>` (optional hook for MVCC/event-log engines to serve historical baselines directly, bypassing `dyffr-store`)
 4. `assert_visibility?(scope, view_sig, target_keys) -> Result<bool>` (optional engine-native visibility check bypassing `dyffr-store` cache lookup)
+5. `resolve_scope_meta?(scope) -> Result<ScopeMetadata | null>` (optional engine-native scope lookup bypassing `dyffr-store/scope.json` during cross-command `--if-state`)
 
 **Mutation / Polyfill Adapters (when using `dyffr-wal` / external mutation):**
-5. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
-6. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
+6. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
+7. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
 
 #### Conditional Sync & Compaction Self-Heal
 On read with optional `--since <Token>`:
 * **Snapshot (`d=0`)** emitted when:
   * `--since` omitted, `Scope` mismatch, `ProtocolVer` mismatch, or store cache miss.
-  * `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) mismatches the server-reconstructed prior rendered slice (triggers Snapshot or `--repair <prefix>` subtree diff).
+  * `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) mismatches the server-reconstructed prior rendered slice, or `ViewSig` `f<Fields4>` cannot be inverted from `known_fields` (triggers Snapshot or `--repair <prefix>` subtree diff).
   * Anchor heuristic exceeded for unattested callers: `hop >= MaxDepth` (default `5`) or cumulative touched-entity fraction `>= 0.30`.
   * Token threshold exceeded: `DeltaTokens >= 0.7 * SnapshotTokens` (estimated deterministically as `ceil(utf8_bytes / 4)`).
@@ -137,7 +138,7 @@
   * When `--fields` widens relative to prior `f<Fields4>`, newly requested attributes on surviving entities emit as `~ <key> +/field <val>` (promoted to Snapshot if delta tokens $\ge 0.7 \times$ Snapshot). Narrowed fields are omitted without emitting `-`.
   * `--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header.
 * **Keyed Window & Pagination:** Full state is always cached and diffed; `--fields`, `--after <key>`, and `--budget <tokens>` slice at render using deterministic `(priority, key)` order:
   * Entities newly entering the window render as `> <key> <attrs>` (never `~`).
   * Entities displaced out of the window render as `< <N>` (never `-`).
   * Truncated output ends with `... <shown>/<total> ><cut_key>`.
   * **Minimum-Frame Rule:** If Header + 1 entity exceeds `--budget`, emit Header + that 1 entity prefixed `!big <key> <attrs>` rather than emitting an empty frame.
 
 #### Optimistic Concurrency Control (OCC) & Idempotency
-1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `ReadScope` default hash or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `><CutKey>`, visibility of `targetKey` is checked via `assert_visibility?` or cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, CutKey])` verifies `actual_cas == expected_cas` and `(priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`, failing closed (`CONFLICT`) otherwise.
+1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `ReadScope` default hash, `resolve_scope_meta?`, or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `a<AfterKey>` or `c<CutKey>`, visibility of `targetKey` (`(priority(AfterKey), AfterKey) < (priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`) is checked via `assert_visibility?` or cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, AfterKey?, CutKey?])` verifies `actual_cas == expected_cas` and bounds order, failing closed (`CONFLICT`) otherwise.
 2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `dyffr-gate` is mounted and `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
@@ -188,7 +189,7 @@
 * **Snapshot Header:** `@<Scope>/<State>:<CAS>[~<ViewSig>]`
 * **Delta Header (`Scope` unchanged):** `@<State>:<CAS>[~<ViewSig>]`
 * **Unchanged:** `=` or `=:<NewCAS>`
 * **Plan (`--plan`):** `? plan precond=<ok|stale|unverified> cas=<CAS|none>` followed by intended transition lines. Emits **no token**, performs **no cache write**, executes **no mutation**.
-* **JSON Mode (`--format json`):** Wraps the equivalent payload in `{ "token": "...", "kind": "snapshot|delta|unchanged|plan", "entities": [...], "boundary": { "shown": N, "total": M, "after": "..." } }`.
+* **JSON Mode (`--format json`):** Emits discriminated `{ "token": string | null, "kind": "snapshot|delta|unchanged|plan", "entities"?: [...], "ops"?: [...], "precond"?: "ok|stale|unverified", "boundary"?: { "shown": N, "total": M, "after": "..." } }` (`token: null` for `plan`; `entities` for `snapshot`; `ops` for `delta`/`plan`).
 * **Entity & Boundary Lines:**
   * `+ <key> <canonical_attrs>`
```

---

### Patch 6 — `docs/dyffr.demo.md`

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -79,16 +79,16 @@
 **AI Agent Piped (`isatty == false`) with `--fields` & `--budget 75`:** Renders $\pi_{\text{sync}}$ with slash-separated Snapshot header (`<Scope>/<State>:<CAS>~<ViewSig>`):
 ```bash
 $ shop orders --fields status,ship,items --budget 75 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002
+@k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002
 + ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 + ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}}
 ... 2/20 >ord-002
 ```
 
 **Minimum-Frame Edge Case (`--budget 10`, smaller than 1 entity):**
 ```bash
 $ shop orders --fields status,ship,items --budget 10 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-001
+@k7m2p9x1/m3b8x2v9:v1~f4a8,cord-001
 !big ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 ... 1/20 >ord-001
 ```
@@ -103,8 +103,8 @@
 * Agent polls `--since`, widens `--fields` to add `etaMin`, keeping `--budget 75`:
 
 ```bash
-$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002 --fields status,ship,items,etaMin --budget 75
-@n8c4q2z0:v2~f9c2>ord-004^1
+$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002 --fields status,ship,items,etaMin --budget 75
+@n8c4q2z0:v2~f9c2,cord-004,h1
 - spam-* (16)
 ~ ord-001 +/etaMin 25
 > ord-004 status="pending" ship={city="LA",zip="90001"} items={sku-2:{qty=1,price=80}} etaMin=18
@@ -122,7 +122,7 @@
 Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c2`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.
 
 ```bash
-$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2>ord-004^1 --fields status,ship,items,etaMin --budget 75
+$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2,cord-004,h1 --fields status,ship,items,etaMin --budget 75
 =:v3
 ```
 * **Cost: 2 tokens.** Updates caller's `CAS` precondition without incrementing `Hop`.
@@ -134,15 +134,15 @@
 
 **4a. Visibility Guard:** Agent attempts to mutate `ord-003` (outside its `>ord-004` truncated view):
 ```bash
-$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2>ord-004^1 --op-id op-10
+$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2,cord-004,h1 --op-id op-10
 # exit 4 (stdout empty or current divergence if requested)
-# stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig >ord-004"}
+# stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig cord-004"}
 ```
 
 **4b. Full Baseline Read (Widening to default $\pi_{\text{sync}}$) & `--plan` Preview (No token, No cache write, No mutation):**
 ```bash
-$ shop orders --since n8c4q2z0:v3~f9c2>ord-004^1
-@n8c4q2z0:v3^2
+$ shop orders --since n8c4q2z0:v3~f9c2,cord-004,h1
+@n8c4q2z0:v3~h2
 ~ ord-001 +/customer "alice" +/tier "vip" +/cardToken hmac:91af
 ~ ord-004 +/customer "dana" +/tier "vip" +/cardToken hmac:77de
 > ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc
@@ -211,7 +211,7 @@
 **6c. Structured JSON Output (`--format json`):**
 ```bash
 $ shop orders --budget 100 --format json
-{"token":"k7m2p9x1/q9x1z4m8:v5~>ord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"after":"ord-004"}}
+{"token":"k7m2p9x1/q9x1z4m8:v5~cord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"after":"ord-004"}}
 ```
 
 ---
@@ -286,33 +286,32 @@
 
 ```ts
-import { createCodec } from "@dyffr/codec";
+import { createCodec, computeScope } from "@dyffr/codec";
 import { parseToken, assertVisible } from "@dyffr/viewsig";
 
 // 1. Pure zero-I/O codec with injected host secret HMAC (no $XDG_* files)
 const orderCodec = createCodec(OrderPolicy, {
   hmacSecret: (v) => hostVault.hmacSha256(v),
 });
 
 // 2. Query path: compute diff directly from native SQLite/MVCC snapshots (prev @ sinceEpoch -> curr @ headEpoch)
-export function renderQueryFrame(scope: string, sinceToken: string | null, opts: ViewOpts) {
+export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
+  const scope = computeScope(1, cmd, filters, authz);
   const parsed = sinceToken ? parseToken(sinceToken) : null;
+  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
   const head = nativeDb.readSnapshot(scope); // { epoch, entities }
 
-  if (parsed && parsed.cas === String(head.epoch) && parsed.viewSig?.fields === opts.fieldsHash) {
-    return "=";
-  }
-
-  const prev = parsed ? nativeDb.readSnapshotAtEpoch(scope, Number(parsed.cas)) : null;
+  const prev = sameScope ? nativeDb.readSnapshotAtEpoch(scope, Number(parsed!.cas)) : null;
   return orderCodec.frame({
-    prev ? { scope, cas: parsed!.cas, entities: prev.entities, viewSig: parsed!.viewSig } : null,
-    { scope, cas: String(head.epoch), entities: head.entities },
-    opts
-  ); // -> Frame string consumed directly by CLI or dyffr-mcp
+    scope,
+    prev: prev ? { cas: parsed!.cas, entities: prev.entities, viewSig: parsed!.viewSig } : null,
+    curr: { cas: String(head.epoch), entities: head.entities },
+    view: opts, // Codec emits "=" iff State, CAS, fields, after, and cutKey all match
+  }).text;
 }
 
 // 3. Mutation gate: enforce ViewSig visibility without external cache
 export function checkWritePrecondition(tokenStr: string, targetKey: string) {
   const tok = parseToken(tokenStr);
-  if (tok.viewSig?.cutKey) {
-    const visible = nativeDb.isKeyAtOrBeforeCut(tok.scope, tok.cas, targetKey, tok.viewSig.cutKey);
-    assertVisible(visible, targetKey, tok.viewSig.cutKey); // throws HIDDEN_TARGET (exit 4)
+  if (tok.viewSig?.afterKey || tok.viewSig?.cutKey) {
+    const visible = nativeDb.isKeyInWindow(tok.scope, tok.cas, targetKey, tok.viewSig.afterKey, tok.viewSig.cutKey);
+    assertVisible(visible, targetKey, tok.viewSig); // throws HIDDEN_TARGET (exit 4)
   }
 }
 ```
```

Note on `Patch 6` §4 line `return orderCodec.frame({ ... })`: notice `Patch 4` originally had `return orderCodec.frame(\n prev ? ... \n opts\n );` (without `{` after `frame(`). Ensure the `-` context matches `Patch 4` cleanly! Let's fix that exact line in `Patch 6`'s final hunk right before sending.

Wait: check `Patch 4` exact lines:
```ts
  return orderCodec.frame(
    prev ? { scope, cas: parsed!.cas, entities: prev.entities, viewSig: parsed!.viewSig } : null,
    { scope, cas: String(head.epoch), entities: head.entities },
    opts
  ); // -> Frame string consumed directly by CLI or dyffr-mcp
```
Yes! Fixing `- return orderCodec.frame(` (exact match to Patch 4). Also verify line count in `Patch 5` Hunk 4:
Line `1. **Scope/Visibility Check ...**` vs `2. **Native CAS Enforcement:**` — exact 2-line replacement with 1 ctx line after (`-` + `+` + `2. **Native CAS**`).
Ready.No. Five protocol/API flaws remained in `dyffr` (including one introduced in `Patch 4`'s §4 snippet):

1. **POSIX shell corruption in `ViewSig`:** Unquoted `>` (`~f4a8>ord-002`) redirects stdout and clobbers local files in `bash`/`zsh`, and `^` fails under `zsh` `EXTENDED_GLOB`.
2. **Missing `--after` cursor in `ViewSig`:** Page ≥ 2 responses (`--after ord-002 --budget 75`) dropped the lower cursor bound, allowing `=` false positives across pages and allowing `--if-state` to pass on rows `<= ord-002` that were never in view.
3. **`Fields4` inversion gap for `--have`:** Server could not reconstruct a caller's prior masked slice from a one-way 4-char `Fields4` digest unless `scope.json` maps `Fields4 -> fields[]`.
4. **Incomplete pure codec & JSON contracts:** Missing `resolve_scope_meta?` hook for `dyffr-viewsig` without `dyffr-store`, underspecified `FrameResult` output, and invalid `--format json` fields (`token: "..."` on `plan`; `entities` on `delta`).
5. **Broken `=` shortcut in `dyffr.demo.md` §4:** `renderQueryFrame` skipped checking `parsed.scope` and `cutKey`/`after`/`budget`, emitting `=` even when pagination/window bounds changed.

Applied incrementally on top of `Patch 3` and `Patch 4`:

---

### Patch 5 — `docs/dyffr.architecture.md`

```diff
--- a/docs/dyffr.architecture.md
+++ b/docs/dyffr.architecture.md
@@ -70,13 +70,13 @@
 
 #### Pure Frame API, Topology & Wire Token
-Pure framing executes synchronously with zero I/O via `dyffrCodec.frame(prev_snapshot | null, curr_snapshot, view_opts) -> Frame`. When `dyffr-merkle` is attached, entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines serving native epoch/journal diffs may omit `dyffr-merkle`.
+Pure framing executes synchronously with zero I/O via `computeScope(protocol_ver, cmd, filters, authz) -> Scope` and `dyffrCodec.frame({ scope, prev, curr, view }) -> FrameResult { kind, token, text, json }`. When `dyffr-merkle` is attached, entities in $\pi_{\text{sync}}$ are indexed in a **Radix-16 Merkle Trie** ordered by primary key $K$, enabling cryptographic caller attestation (`--have`) and partial subtree recovery (`--repair <prefix>`); stateful engines serving native epoch/journal diffs may omit `dyffr-merkle`.
 
 ```text
 Snapshot Token:  <Scope>/<State>:<CAS>[~<ViewSig>]
 Delta Token:     <State>:<CAS>[~<ViewSig>]
 ```
 
 * **`Scope`:** `BLAKE3(ProtocolVer, Command, CanonicalFilters, AuthzIdentity)`.
   * `AuthzIdentity = BLAKE3(PrincipalID, EffectivePermissions/Tenant)`. Excludes ephemeral rotating credential bytes (STS tokens, short-lived JWTs).
 * **`State`:** `BLAKE3(ProtocolVer, MerkleRoot)`.
-* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, `~`, and `^` in opaque `CAS` and `CutKey` strings are percent-encoded so header splitting is unambiguous.
-* **`ViewSig` (Optional Baseline Trailer):** `[f<Fields4>][><CutKey>][^<Hop>]`. Each sub-component has an explicit 1-char tag (`f`, `>`, `^`) where `<Fields4>` is a 4-char URL-safe Base64url mask digest; each component is omitted when unused (unmasked, untruncated, or hop zero). Never alters `Scope`, `State`, `CAS`, or cache keys.
+* **`CAS`:** Causal backend concurrency token (`ETag`, K8s `resourceVersion`, SQL row version, or sorted multi-entity vector `k1=v1,k2=v2`). Literal `:`, `/`, `~`, and `,` in opaque `CAS`, `AfterKey`, and `CutKey` strings are percent-encoded so header splitting and POSIX shells stay unambiguous.
+* **`ViewSig` (Optional Baseline Trailer):** Comma-joined POSIX-shell-safe tags `[f<Fields4>][,a<AfterKey>][,c<CutKey>][,h<Hop>]` (omitting leading `,` and unused tags: unmasked, page-start, untruncated, or hop zero). `<Fields4>` is a 4-char URL-safe Base64url mask digest; `a<AfterKey>` bounds `--after` cursor pagination. Never alters `Scope`, `State`, `CAS`, or cache keys.
 * **Bare Delta Input:** `--since` accepts Delta tokens without `<Scope>/` and resolves `<State>` under the current command's `Scope`; `--if-state` resolves `<Scope>` from explicit prefix, `ReadScope` default hash, or stored `ScopeMetadata`.
 * **Security Model:** Tokens are structured state identifiers, not secret capabilities. Tenant isolation relies on filesystem permissions (`0700`/`0600`) or distributed store ACLs.
@@ -101,7 +101,7 @@
   └── intents/<ProtocolVer>/<Scope>/<OpID>.bin
 ```
 
-* **`scope.json` (`ScopeMetadata`):** Immutable `{ command, canonical_filters, authz_identity }` written once per `<Scope>` so cross-command `--if-state` mutations verify filter containment against `WriteScope`.
+* **`scope.json` (`ScopeMetadata`):** `{ command, canonical_filters, authz_identity, known_fields: Record<Fields4, string[]> }` per `<Scope>` so cross-command `--if-state` mutations verify filter containment and `--have` reconstructs masked `f<Fields4>` prior slices.
 * **`.bin` Record Header:** `[4B Magic "DYFR"][2B ProtocolVer (u16 BE = 1)][16B StateDigest][4B CASLen (u32 BE)][CAS][CBOR Payload]`
 * **Atomicity & Isolation:** Directories `0700`; files `0600`. Writes target `<hash>.tmp.<pid>.<rand>` via `O_CREAT | O_EXCL | O_WRONLY`, `fsync()`, and atomic `rename()`.
 * **Verify-on-Read:** Recompute `BLAKE3-128` of payload against `<StateDigest>` on every read; mismatch immediately purges the entry and degrades to Snapshot.
@@ -121,11 +121,12 @@
 2. `fetch(scope_filters, keys, if_none_match_cas?) -> Result<RawSnapshot | NotModified>` (returns raw entities + native `CAS`, or `NotModified` when backend `CAS` matches `--since` and cached `State` + rendered view match)
 3. `fetch_baseline?(scope, state_digest) -> Result<Option<RawSnapshot>>` (optional hook for MVCC/event-log engines to serve historical baselines directly, bypassing `dyffr-store`)
 4. `assert_visibility?(scope, view_sig, target_keys) -> Result<bool>` (optional engine-native visibility check bypassing `dyffr-store` cache lookup)
+5. `resolve_scope_meta?(scope) -> Result<ScopeMetadata | null>` (optional engine-native scope lookup bypassing `dyffr-store/scope.json` during cross-command `--if-state`)
 
 **Mutation / Polyfill Adapters (when using `dyffr-wal` / external mutation):**
-5. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
-6. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
+6. `mutate(cmd, args, op_id, expected_cas) -> Result<MutateOutcome>` (`Committed`, `CasConflict`, `Rejected`, `Ambiguous`)
+7. `reconcile(op_id) -> Result<Option<RawSnapshot>>` (queries backend by `op_id` label after ambiguous failure)
 
 #### Conditional Sync & Compaction Self-Heal
 On read with optional `--since <Token>`:
 * **Snapshot (`d=0`)** emitted when:
   * `--since` omitted, `Scope` mismatch, `ProtocolVer` mismatch, or store cache miss.
-  * `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) mismatches the server-reconstructed prior rendered slice (triggers Snapshot or `--repair <prefix>` subtree diff).
+  * `--have <root>:<count>` (Merkle root and count computed over the caller's reconstructed rendered slice) mismatches the server-reconstructed prior rendered slice, or `ViewSig` `f<Fields4>` cannot be inverted from `known_fields` (triggers Snapshot or `--repair <prefix>` subtree diff).
   * Anchor heuristic exceeded for unattested callers: `hop >= MaxDepth` (default `5`) or cumulative touched-entity fraction `>= 0.30`.
   * Token threshold exceeded: `DeltaTokens >= 0.7 * SnapshotTokens` (estimated deterministically as `ceil(utf8_bytes / 4)`).
@@ -149,7 +150,7 @@
 
 #### Optimistic Concurrency Control (OCC) & Idempotency
-1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `ReadScope` default hash or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `><CutKey>`, visibility of `targetKey` is checked via `assert_visibility?` or cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, CutKey])` verifies `actual_cas == expected_cas` and `(priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`, failing closed (`CONFLICT`) otherwise.
+1. **Scope/Visibility Check (`dyffr-viewsig`):** `--if-state` validates `Scope` against the command's `ReadScope` default hash, `resolve_scope_meta?`, or stored `ScopeMetadata` (aborting `CONFLICT` if filters exclude `WriteScope` or non-default `Scope` cannot be verified). When `ViewSig` carries `a<AfterKey>` or `c<CutKey>`, visibility of `targetKey` (`(priority(AfterKey), AfterKey) < (priority(targetKey), targetKey) <= (priority(CutKey), CutKey)`) is checked via `assert_visibility?` or cached `State`; on cache miss, `driver.fetch(scope_filters, [targetKey, AfterKey?, CutKey?])` verifies `actual_cas == expected_cas` and bounds order, failing closed (`CONFLICT`) otherwise.
 2. **Native CAS Enforcement:** Mutations bind `expected_cas` directly to backend atomic CAS (`If-Match`, `resourceVersion`, SQL version). Backends lacking native CAS abort with `CONFLICT` unless `dyffr-gate` is mounted and `--allow-racy-cas` opts into pre-flight $\pi_{\text{cas}}$ verification.
@@ -188,7 +189,7 @@
 * **Snapshot Header:** `@<Scope>/<State>:<CAS>[~<ViewSig>]`
 * **Delta Header (`Scope` unchanged):** `@<State>:<CAS>[~<ViewSig>]`
 * **Unchanged:** `=` or `=:<NewCAS>`
 * **Plan (`--plan`):** `? plan precond=<ok|stale|unverified> cas=<CAS|none>` followed by intended transition lines. Emits **no token**, performs **no cache write**, executes **no mutation**.
-* **JSON Mode (`--format json`):** Wraps the equivalent payload in `{ "token": "...", "kind": "snapshot|delta|unchanged|plan", "entities": [...], "boundary": { "shown": N, "total": M, "after": "..." } }`.
+* **JSON Mode (`--format json`):** Emits discriminated `{ "token": string | null, "kind": "snapshot|delta|unchanged|plan", "entities"?: [...], "ops"?: [...], "precond"?: "ok|stale|unverified", "boundary"?: { "shown": N, "total": M, "after": "..." } }` (`token: null` for `plan`; `entities` for `snapshot`; `ops` for `delta`/`plan`).
 * **Entity & Boundary Lines:**
   * `+ <key> <canonical_attrs>`
```

---

### Patch 6 — `docs/dyffr.demo.md`

```diff
--- a/docs/dyffr.demo.md
+++ b/docs/dyffr.demo.md
@@ -79,16 +79,16 @@
 **AI Agent Piped (`isatty == false`) with `--fields` & `--budget 75`:** Renders $\pi_{\text{sync}}$ with slash-separated Snapshot header (`<Scope>/<State>:<CAS>~<ViewSig>`):
 ```bash
 $ shop orders --fields status,ship,items --budget 75 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002
+@k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002
 + ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 + ord-002 status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}}
 ... 2/20 >ord-002
 ```
 
 **Minimum-Frame Edge Case (`--budget 10`, smaller than 1 entity):**
 ```bash
 $ shop orders --fields status,ship,items --budget 10 | cat
-@k7m2p9x1/m3b8x2v9:v1~f4a8>ord-001
+@k7m2p9x1/m3b8x2v9:v1~f4a8,cord-001
 !big ord-001 status="pending" ship={city="NYC",zip="10001",note="leave"} items={sku-9:{qty=1,price=50}}
 ... 1/20 >ord-001
 ```
@@ -103,8 +103,8 @@
 * Agent polls `--since`, widens `--fields` to add `etaMin`, keeping `--budget 75`:
 
 ```bash
-$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8>ord-002 --fields status,ship,items,etaMin --budget 75
-@n8c4q2z0:v2~f9c2>ord-004^1
+$ shop orders --since k7m2p9x1/m3b8x2v9:v1~f4a8,cord-002 --fields status,ship,items,etaMin --budget 75
+@n8c4q2z0:v2~f9c2,cord-004,h1
 - spam-* (16)
 ~ ord-001 +/etaMin 25
 > ord-004 status="pending" ship={city="LA",zip="90001"} items={sku-2:{qty=1,price=80}} etaMin=18
@@ -122,7 +122,7 @@
 Background job bumps `updatedAt` (which is `volatile` and excluded from `--fields f9c2`). `State` and the rendered slice are identical; only `CAS` rotates `v2` $\to$ `v3`.
 
 ```bash
-$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2>ord-004^1 --fields status,ship,items,etaMin --budget 75
+$ shop orders --since k7m2p9x1/n8c4q2z0:v2~f9c2,cord-004,h1 --fields status,ship,items,etaMin --budget 75
 =:v3
 ```
 * **Cost: 2 tokens.** Updates caller's `CAS` precondition without incrementing `Hop`.
@@ -134,15 +134,15 @@
 
 **4a. Visibility Guard:** Agent attempts to mutate `ord-003` (outside its `>ord-004` truncated view):
 ```bash
-$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2>ord-004^1 --op-id op-10
+$ shop updateOrder --id ord-003 --status canceled --if-state k7m2p9x1/n8c4q2z0:v3~f9c2,cord-004,h1 --op-id op-10
 # exit 4 (stdout empty or current divergence if requested)
-# stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig >ord-004"}
+# stderr: {"code":"HIDDEN_TARGET","retryable":true,"hint":"target ord-003 outside ViewSig cord-004"}
 ```
 
 **4b. Full Baseline Read (Widening to default $\pi_{\text{sync}}$) & `--plan` Preview (No token, No cache write, No mutation):**
 ```bash
-$ shop orders --since n8c4q2z0:v3~f9c2>ord-004^1
-@n8c4q2z0:v3^2
+$ shop orders --since n8c4q2z0:v3~f9c2,cord-004,h1
+@n8c4q2z0:v3~h2
 ~ ord-001 +/customer "alice" +/tier "vip" +/cardToken hmac:91af
 ~ ord-004 +/customer "dana" +/tier "vip" +/cardToken hmac:77de
 > ord-002 customer="bob" tier="std" status="pending" ship={city="SF",zip="94102"} items={sku-4:{qty=2,price=20}} cardToken=hmac:33bc
@@ -211,7 +211,7 @@
 **6c. Structured JSON Output (`--format json`):**
 ```bash
 $ shop orders --budget 100 --format json
-{"token":"k7m2p9x1/q9x1z4m8:v5~>ord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"after":"ord-004"}}
+{"token":"k7m2p9x1/q9x1z4m8:v5~cord-004","kind":"snapshot","entities":[...],"boundary":{"shown":2,"total":4,"after":"ord-004"}}
 ```
 
 ---
@@ -286,33 +286,32 @@
 
 ```ts
-import { createCodec } from "@dyffr/codec";
+import { createCodec, computeScope } from "@dyffr/codec";
 import { parseToken, assertVisible } from "@dyffr/viewsig";
 
 // 1. Pure zero-I/O codec with injected host secret HMAC (no $XDG_* files)
 const orderCodec = createCodec(OrderPolicy, {
   hmacSecret: (v) => hostVault.hmacSha256(v),
 });
 
 // 2. Query path: compute diff directly from native SQLite/MVCC snapshots (prev @ sinceEpoch -> curr @ headEpoch)
-export function renderQueryFrame(scope: string, sinceToken: string | null, opts: ViewOpts) {
+export function renderQueryFrame(cmd: string, filters: unknown, authz: AuthzIdentity, sinceToken: string | null, opts: ViewOpts) {
+  const scope = computeScope(1, cmd, filters, authz);
   const parsed = sinceToken ? parseToken(sinceToken) : null;
+  const sameScope = parsed && (!parsed.scope || parsed.scope === scope);
   const head = nativeDb.readSnapshot(scope); // { epoch, entities }
 
-  if (parsed && parsed.cas === String(head.epoch) && parsed.viewSig?.fields === opts.fieldsHash) {
-    return "=";
-  }
-
-  const prev = parsed ? nativeDb.readSnapshotAtEpoch(scope, Number(parsed.cas)) : null;
+  const prev = sameScope ? nativeDb.readSnapshotAtEpoch(scope, Number(parsed!.cas)) : null;
   return orderCodec.frame(
-    prev ? { scope, cas: parsed!.cas, entities: prev.entities, viewSig: parsed!.viewSig } : null,
-    { scope, cas: String(head.epoch), entities: head.entities },
-    opts
-  ); // -> Frame string consumed directly by CLI or dyffr-mcp
+    {
+      scope,
+      prev: prev ? { cas: parsed!.cas, entities: prev.entities, viewSig: parsed!.viewSig } : null,
+      curr: { cas: String(head.epoch), entities: head.entities },
+      view: opts, // Codec emits "=" iff State, CAS, fields, after, and cutKey all match
+    }
+  ).text;
 }
 
 // 3. Mutation gate: enforce ViewSig visibility without external cache
 export function checkWritePrecondition(tokenStr: string, targetKey: string) {
   const tok = parseToken(tokenStr);
-  if (tok.viewSig?.cutKey) {
-    const visible = nativeDb.isKeyAtOrBeforeCut(tok.scope, tok.cas, targetKey, tok.viewSig.cutKey);
-    assertVisible(visible, targetKey, tok.viewSig.cutKey); // throws HIDDEN_TARGET (exit 4)
+  if (tok.viewSig?.afterKey || tok.viewSig?.cutKey) {
+    const visible = nativeDb.isKeyInWindow(tok.scope, tok.cas, targetKey, tok.viewSig.afterKey, tok.viewSig.cutKey);
+    assertVisible(visible, targetKey, tok.viewSig); // throws HIDDEN_TARGET (exit 4)
   }
 }
 ```
```

`dyffr` has zero known remaining spec/demo contradictions after `Patch 5` + `Patch 6`. (If you also want the follow-up patches wiring `@dyffr/codec` + `@dyffr/viewsig` into `capcli`'s `Surface`, say so.)


`docs/dyffr.project-structure.md` still reflects the monolithic `@dyffr/core` layout and contains four concrete discrepancies against `Patches 1–6` and Bun single-binary compilation:

1. **Monolithic `@dyffr/core` coupling:** Bundles pure zero-I/O codec/viewsig with `node:fs`, `bun:ffi` `flock`, `$XDG_STATE_HOME` secret files, `IntentWAL`, and `--until` polling—preventing stateful engines from embedding `codec` + `viewsig` cleanly.
2. **Broken `blake3` N-API claim in §4:** Native `.node` N-API addons do not cleanly bundle inside cross-platform `bun build --compile` single-file executables and violate zero-I/O purity in `@dyffr/codec`.
3. **Wrong transport & store dependency edges in §2:** `@dyffr/cli` / `@dyffr/mcp` should depend strictly on `@dyffr/codec` + `@dyffr/viewsig` (not polyfills), and `@dyffr/store-redis` / `@dyffr/store-s3` should depend on `@dyffr/store`.
4. **Dangling build script & missing stateful example:** `package.json` invokes `scripts/build-packages.ts` (absent from the tree), `Package Export Convention` cites removed `@dyffr/core`, and `examples/` lacks the zero-polyfill stateful SQLite target.

---

### Patch — `docs/dyffr.project-structure.md`

```diff
--- a/docs/dyffr.project-structure.md
+++ b/docs/dyffr.project-structure.md
@@ -12,80 +12,108 @@
 ├── package.json                      # Bun workspaces + root scripts
 ├── bunfig.toml                       # Test runner, preload, lockfile config
 ├── tsconfig.base.json                # Strict TS (`bundler` resolution, noUncheckedIndexedAccess)
 ├── biome.json                        # Sub-100ms lint & format
+├── scripts/
+│   └── build-packages.ts             # Isolated .d.ts + ESM dist emitter per workspace
 ├── docs/
 │   ├── dyffr.architecture.md         # Canonical v1 protocol & kernel spec
+│   ├── dyffr.project-structure.md    # Monorepo layout & DAG spec
 │   └── dyffr.demo.md                 # E2E shop CLI + MCP reference walkthrough
 │
 ├── packages/
-│   ├── core/                         # @dyffr/core — Zero-transport kernel + pipeline
+│   ├── codec/                        # @dyffr/codec — Pure 0-I/O projections, CBOR, diff, framer
 │   │   ├── package.json
 │   │   ├── src/
-│   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store
+│   │   │   ├── index.ts              # createCodec(), computeScope(), frame()
 │   │   │   ├── schema/
 │   │   │   │   ├── policy.ts         # Sparse FieldClass overlay, wildcards, keyedMaps
 │   │   │   │   ├── standard.ts       # @standard-schema/spec & Zod adapter + JSON Schema gen
 │   │   │   │   ├── projections.ts    # π_sync, π_pred, π_cas, π_render extractors
-│   │   │   │   └── secrets.ts        # HMAC-SHA256 (0600 key in $XDG_STATE_HOME)
+│   │   │   │   └── crypto.ts         # CryptoProvider interface (HMAC/version_id injection)
 │   │   │   ├── codec/
 │   │   │   │   ├── cbor.ts           # Deterministic CBOR (RFC 8949 §4.2)
-│   │   │   │   ├── hash.ts           # BLAKE3-128 + 8-char Base64url wire prefix + Scope/State
-│   │   │   │   ├── merkle.ts         # Radix-16 Merkle Trie, --have check, --repair slice
-│   │   │   │   └── diff.ts           # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
-│   │   │   ├── store/
-│   │   │   │   ├── store.ts          # Store interface + .bin binary framing ("DYFR" v1)
-│   │   │   │   ├── fs.ts             # Local FS (0700/0600, O_EXCL+rename, verify-on-read, flock)
-│   │   │   │   ├── lock.ts           # POSIX flock via bun:ffi (eviction & waiter slots)
-│   │   │   │   └── memory.ts         # Ephemeral store for deterministic unit tests
-│   │   │   └── engine/
-│   │   │       ├── app.ts            # Fluent builder (authz, entity, query, mutate)
-│   │   │       ├── driver.ts         # DyffrDriver contracts + MutateOutcome union
-│   │   │       ├── sync.ts           # Conditional Snapshot/Delta/=/=:CAS + 0.7 threshold + drift cap
-│   │   │       ├── occ.ts            # Scope/ViewSig visibility guard + CAS + --allow-racy-cas
-│   │   │       ├── intent.ts         # WAL (PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS) + LeaseTTL
-│   │   │       ├── gate.ts           # Fuel-bounded CEL evaluator + jitter backoff + waiter cap
-│   │   │       └── frame.ts          # View slicer (priority/key, --budget, sigils >,<,...,!big,=N)
+│   │   │   │   ├── hash.ts           # BLAKE3-128 + 8-char Base64url prefix + Scope/State + % escape
+│   │   │   │   └── diff.ts           # RFC 6901 JSON-Pointer diff + prefix collapse (>=16)
+│   │   │   └── frame/
+│   │   │       ├── framer.ts         # View slicer (priority/key, --budget, sigils >,<,...,!big,=N)
+│   │   │       └── json.ts           # Discriminated FrameResult.json envelope
 │   │   └── tests/
-│   │       ├── codec.test.ts         # CBOR edge cases (-0.0, NaN, NFC), Merkle & prefix collisions
-│   │       ├── sync.test.ts          # Truncation reveal/hide, field widening, drift re-anchor
-│   │       ├── occ-wal.test.ts       # Multi-process race tests, exit 4 & exit 6 LeaseTTL recovery
-│   │       └── gate.test.ts          # CEL fuel exhaustion, timeout, flock MaxConcurrentWaiters
+│   │       ├── codec.test.ts         # CBOR (-0.0, NaN, NFC), % escape, pure 0-I/O boundary check
+│   │       └── sync.test.ts          # Truncation reveal/hide, field widening, 0.7 cap, drift re-anchor
 │   │
-│   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter
+│   ├── viewsig/                      # @dyffr/viewsig — Pure 0-I/O ViewSig & OCC visibility guard
+│   │   ├── package.json
+│   │   ├── src/
+│   │   │   ├── index.ts              # parseToken(), formatViewSig(), assertVisible()
+│   │   │   ├── token.ts              # Full + bare Delta parser; POSIX-safe f/a/c/h comma tags
+│   │   │   └── occ.ts                # ScopeMetadata check + (AfterKey, CutKey] window visibility
+│   │   └── tests/
+│   │       └── viewsig.test.ts       # Bare Delta resolution, --after bounds, shell-safe round-trip
+│   │
+│   ├── merkle/                       # @dyffr/merkle — Optional pure Radix-16 trie + --have/--repair
+│   │   ├── package.json
+│   │   ├── src/
+│   │   │   └── index.ts              # Trie builder, known_fields slice check, --repair slicer
+│   │   └── tests/
+│   │       └── merkle.test.ts        # Compaction self-heal & unknown Fields4 Snapshot fallback
+│   │
+│   ├── store/                        # @dyffr/store — Optional BaselineStore polyfill + default CryptoProvider
+│   │   ├── package.json
+│   │   ├── src/
+│   │   │   ├── index.ts              # Store interface, .bin ("DYFR" v1), scope.json (known_fields)
+│   │   │   ├── fs.ts                 # Local FS (0700/0600, O_EXCL+rename, verify-on-read)
+│   │   │   ├── secrets.ts            # Local 0600 $XDG_STATE_HOME CryptoProvider fallback
+│   │   │   ├── lock.ts               # POSIX flock via bun:ffi (OS-branched libc suffix)
+│   │   │   └── memory.ts             # Ephemeral store for deterministic unit tests
+│   │   └── tests/
+│   │       └── store.test.ts         # O_EXCL atomicity, verify-on-read purge, flock eviction
+│   │
+│   ├── wal/                          # @dyffr/wal — Optional Intent WAL polyfill (--op-id)
+│   │   ├── package.json
+│   │   ├── src/
+│   │   │   └── index.ts              # PENDING/COMMITTED/ABORTED/EXPIRED_AMBIGUOUS + LeaseTTL
+│   │   └── tests/
+│   │       └── occ-wal.test.ts       # Multi-process race tests, exit 4 & exit 6 LeaseTTL recovery
+│   │
+│   ├── gate/                         # @dyffr/gate — Optional CEL --until poller & --allow-racy-cas
+│   │   ├── package.json
+│   │   ├── src/
+│   │   │   ├── index.ts              # Bounded CEL evaluator, jitter backoff, waiter slots
+│   │   │   └── racy-cas.ts           # Pre-flight π_cas verification fallback
+│   │   └── tests/
+│   │       └── gate.test.ts          # CEL fuel exhaustion, timeout, flock MaxConcurrentWaiters
+│   │
+│   ├── sdk/                          # @dyffr/sdk — Facade composing pure core + polyfills
+│   │   ├── package.json
+│   │   ├── src/
+│   │   │   ├── index.ts              # Public API: dyffr.app(), dyffr.bind(), Store.auto()
+│   │   │   ├── driver.ts             # DyffrDriver (core + optional fetch_baseline/assert_visibility/mutate)
+│   │   │   └── pipeline.ts           # Capability-gated (View, Baseline, Intent, Gate) runner
+│   │   └── tests/
+│   │       └── sdk.test.ts           # Full facade integration + if_none_match_cas fast path
+│   │
+│   ├── cli/                          # @dyffr/cli — CLI & TTY Transport Adapter (zero polyfill deps)
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # serveCli(app) entrypoint
-│   │   │   ├── flags.ts              # 4-axis flag parser + Standard Schema command arg binder
+│   │   │   ├── flags.ts              # Capability-gated 4-axis flag parser + Standard Schema arg binder
 │   │   │   ├── render-compact.ts     # Wire text frame emitter (@, =, +, -, ~, >, <, ..., !big)
 │   │   │   ├── render-human.ts       # isatty(stdout) ANSI table renderer from π_render
-│   │   │   ├── render-json.ts        # --format json structured envelope
+│   │   │   ├── render-json.ts        # --format json discriminated envelope
 │   │   │   └── channel.ts            # stdout/stderr/exit (0,1,4,5,6) + OTel TRACEPARENT
 │   │   └── tests/
 │   │       └── cli.e2e.test.ts       # Subprocess Bun.spawn TTY vs piped stdio contract tests
 │   │
-│   ├── mcp/                          # @dyffr/mcp — JSON-RPC 2.0 MCP Transport Adapter
+│   ├── mcp/                          # @dyffr/mcp — JSON-RPC 2.0 MCP Transport Adapter (zero polyfill deps)
 │   │   ├── package.json
 │   │   ├── src/
 │   │   │   ├── index.ts              # serveMcp(app) router (stdio vs Streamable HTTP)
 │   │   │   ├── schema.ts             # Injects _sync into Zod/StandardSchema tool inputSchema
 │   │   │   ├── stdio.ts              # Line-delimited JSON-RPC over Bun.stdin/stdout
 │   │   │   ├── http.ts               # Stateless Streamable HTTP via Bun.serve()
-│   │   │   ├── mapper.ts             # Outcome lattice -> isError/_meta.outcome + progress notify
+│   │   │   ├── mapper.ts             # Outcome lattice -> isError/_meta.outcome (GATE_TIMEOUT) + progress
 │   │   │   └── client-proxy.ts       # Optional MCP proxy maintaining local map for _sync.have
 │   │   └── tests/
 │   │       └── mcp.e2e.test.ts       # JSON-RPC tools/call, notifications/progress, stateless failover
 │   │
 │   ├── store-redis/                  # @dyffr/store-redis — Fleet cache via native Bun.redis
 │   │   ├── package.json
 │   │   └── src/index.ts
 │   │
 │   └── store-s3/                     # @dyffr/store-s3 — Shared object store via native Bun.s3
 │       ├── package.json
 │       └── src/index.ts
 │
 └── examples/
-    └── shop/                         # Reference consumer binary (CLI + MCP)
-        ├── package.json
-        └── src/
-            ├── index.ts              # Schema overlay, Zod args, serveCli / serveMcp
-            └── store-api.ts          # Simulated backend with ETag CAS & op_id index
+    ├── shop/                         # Stateless external API binary (@dyffr/sdk + cli/mcp)
+    │   ├── package.json
+    │   └── src/
+    │       ├── index.ts              # Schema overlay, Zod args, serveCli / serveMcp
+    │       └── store-api.ts          # Simulated backend with ETag CAS, ifNoneMatchCas & op_id index
+    └── stateful-sqlite/              # Zero-polyfill stateful engine (@dyffr/codec + @dyffr/viewsig)
+        ├── package.json
+        └── src/index.ts              # Native bun:sqlite epoch snapshots + ViewSig OCC
 ```
 
 ---
 
 ## 2. Dependency DAG
 
-Strict acyclic graph. Transport packages never depend on each other; adapters depend strictly on `@dyffr/core`.
+Strict acyclic graph. Transports (`@dyffr/cli`, `@dyffr/mcp`) consume pure Frame/Outcome contracts from `@dyffr/codec` + `@dyffr/viewsig` and never depend on polyfills; stateful ACID engines embed only the pure core + transports.
 
 ```text
-          ┌──────────────┐     ┌──────────────┐
-          │  @dyffr/cli  │     │  @dyffr/mcp  │
-          └──────┬───────┘     └──────┬───────┘
-                 │                    │
-                 ▼                    ▼
-┌─────────────────┐      ┌─────────────────────┐      ┌──────────────────┐
-│@dyffr/store-s3  │─────▶│     @dyffr/core     │◀─────│@dyffr/store-redis │
-└─────────────────┘      └─────────────────────┘      └──────────────────┘
-                                   ▲
-                                   │
-                         ┌─────────┴─────────┐
-                         │   examples/shop   │
-                         └───────────────────┘
+                    ┌──────────────────────┐
+                    │     @dyffr/codec     │  (0 I/O pure core)
+                    └──────────▲───────────┘
+                               │
+                    ┌──────────┴───────────┐
+                    │    @dyffr/viewsig    │  (0 I/O pure core)
+                    └──▲───────▲────────▲──┘
+                       │       │        │
+         ┌─────────────┘       │        └──────────────┐
+         │                     │                       │
+  ┌──────┴──────┐       ┌──────┴──────┐        ┌───────┴───────┐
+  │ @dyffr/cli  │       │@dyffr/merkle│        │  @dyffr/store │◀──┐
+  │ @dyffr/mcp  │       └──────▲──────┘        └───▲───────▲───┘   │
+  └──────▲──────┘              │                   │       │       │
+         │                     │             ┌─────┴───┐ ┌─┴───────┴──┐
+         │                     │             │@dyffr/wal│ │@dyffr/gate │
+         │                     │             └────▲────┘ └─────▲──────┘
+         │                     │                  │            │
+         │               ┌─────┴──────────────────┴────────────┴───┐
+         │               │                @dyffr/sdk               │
+         │               └────────────────────▲────────────────────┘
+         │                                    │
+  ┌──────┴─────────────────┐         ┌────────┴────────┐
+  │examples/stateful-sqlite│         │  examples/shop  │
+  └────────────────────────┘         └─────────────────┘
+
+  (@dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store)
 ```
 
 ---
@@ -165,12 +193,14 @@
 ```json
 {
-  "name": "@dyffr/core",
+  "name": "@dyffr/codec",
   "version": "1.0.0",
   "type": "module",
+  "sideEffects": false,
+  "files": ["dist"],
   "exports": {
     ".": {
       "bun": "./src/index.ts",
       "types": "./dist/index.d.ts",
       "default": "./dist/index.js"
     }
   }
 }
 ```
 
 ---
 
 ## 4. Bun-First Runtime & Native Bindings
 
 | Concern | Implementation Choice | Reason |
 | :--- | :--- | :--- |
-| **Hashing (`BLAKE3-128`)** | `blake3` (N-API native) + pure-TS `@noble/hashes/blake3` fallback | Sub-microsecond entity & Merkle hashing; zero break inside `bun build --compile`. |
-| **HMAC Secrets** | Native `Bun.CryptoHasher("sha256", key)` | Zero external crypto dependencies; synchronous speed. |
-| **Atomic Cache Writes** | `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity (avoiding buffered higher-level wrappers). |
-| **File Locking (`flock`)** | `bun:ffi` binding to `libc` `flock(2)` | Enables non-blocking `MaxConcurrentWaiters` slots and lock-safe LRU eviction sweeps. |
-| **Distributed Stores** | Native `Bun.redis` and `Bun.s3` | Zero AWS-SDK / `ioredis` bloat; fast compiled binary size. |
-| **MCP HTTP Transport** | Native `Bun.serve()` | Built-in streaming SSE / Streamable HTTP responses without Express/Hono overhead. |
-| **Binary Distribution** | `bun build --compile` | Emits single self-contained native binaries (`shop`) for CLI & stdio MCP use. |
+| **Hashing (`BLAKE3-128`)** | Pure-TS `@noble/hashes/blake3` default + optional injected `Blake3Hasher` hook (`@dyffr/codec`) | Zero native N-API sidecars inside `bun build --compile`; strict 0-I/O portability in `@dyffr/codec`. |
+| **HMAC Secrets** | Injected `CryptoProvider` (`@dyffr/codec`); native `Bun.CryptoHasher("sha256", key)` in `@dyffr/store` | Zero FS dependency in pure core; zero external crypto deps in host polyfills. |
+| **Atomic Cache Writes** | `@dyffr/store` only: `node:fs` `openSync(O_CREAT \| O_EXCL \| O_WRONLY, 0o600)` + `fsyncSync` + `renameSync` | Guarantees cross-process POSIX atomicity; stateful engines omit `@dyffr/store`. |
+| **File Locking (`flock`)** | `@dyffr/store` / `@dyffr/gate` only: `bun:ffi` binding to `libc` `flock(2)` (`libc.so.6` / `libSystem.B.dylib`) | Enables non-blocking `MaxConcurrentWaiters` slots and lock-safe LRU sweeps without infecting pure core. |
+| **Distributed Stores** | `@dyffr/store-redis` (`Bun.redis`) and `@dyffr/store-s3` (`Bun.s3`) | Zero AWS-SDK / `ioredis` bloat; fast compiled binary size. |
+| **MCP HTTP Transport** | Native `Bun.serve()` inside `@dyffr/mcp` | Built-in streaming SSE / Streamable HTTP responses without Express/Hono overhead. |
+| **Binary Distribution** | `bun build --compile` | Emits single self-contained binaries (`shop` with polyfills; `stateful-sqlite` without `store`/`wal`/`gate`). |
 
 ---
 
 ## 5. Verification Strategy (`bun test`)
 
-1. **Property & Codec Tests (`codec.test.ts`):** Verify deterministic CBOR across random key orders, `-0.0` normalization, NFC/NFD Unicode folding, BLAKE3 prefix ambiguity fallback, and Radix-16 Merkle `--repair` equivalence.
-2. **Parallel Concurrency Stress (`occ-wal.test.ts`):** Spawn 16 concurrent `Bun.spawn` worker processes racing mutations against one local FS store to prove `O_EXCL` atomic write integrity, `Exit 4` CAS rejections, `Exit 6` crash injection + `LeaseTTL` expiration, and `--op-id` deduplication.
-3. **PTY vs Pipe Matrix (`cli.e2e.test.ts`):** Spawn compiled `./dist/shop` binary under both real PTY (`isatty == true` $\to$ ANSI table with `noise` & `volatile`) and raw pipe (`isatty == false` $\to$ compact wire frames) verifying strict `stdout`/`stderr` channel isolation.
-4. **Stateless MCP Failover (`mcp.e2e.test.ts`):** Spin up two independent `serveMcp` HTTP instances backed by one shared `Store`; execute Read on Instance A, Mutate on Instance B, verify OCC conflict + `notifications/progress` delivery on Instance A.
+1. **Pure Core & Property Tests (`codec.test.ts`, `viewsig.test.ts`, `merkle.test.ts`):** Verify deterministic CBOR across random key orders, `-0.0` normalization, NFC/NFD folding, `%` escaping, POSIX-safe `ViewSig` (`f/a/c/h`) round-trips, bare Delta resolution, `--after` visibility bounds, unknown `Fields4` Snapshot fallback, and static import checks proving `@dyffr/codec`, `@dyffr/viewsig`, and `@dyffr/merkle` contain zero `node:fs`/`bun:ffi`/timer imports.
+2. **Parallel Concurrency Stress (`store.test.ts`, `occ-wal.test.ts`, `gate.test.ts`):** Spawn 16 concurrent `Bun.spawn` processes racing against one local FS store to prove `O_EXCL` integrity, `Exit 4` CAS rejections, `Exit 6` crash injection + `LeaseTTL` expiration, `--op-id` deduplication, CEL fuel caps, and `MaxConcurrentWaiters` limits.
+3. **PTY vs Pipe & Stateful Embedding (`cli.e2e.test.ts`, `examples/stateful-sqlite`):** Spawn compiled `./dist/shop` under real PTY (`isatty == true` $\to$ ANSI table) and raw pipe (`isatty == false` $\to$ compact wire frames), plus prove `examples/stateful-sqlite` operates with zero `.bin` files or poller loops.
+4. **Stateless MCP Failover (`mcp.e2e.test.ts`):** Spin up two independent `serveMcp` HTTP instances backed by one shared `Store`; execute Read on Instance A, Mutate on Instance B, verify `CONFLICT` / `GATE_TIMEOUT` (`_meta.outcome`) + `notifications/progress` delivery on Instance A.
```

---

### Verification Note on Context Lines

Let's double-check that `build-packages.ts` in `docs/dyffr.project-structure.md` matches the verbatim original lines 14–19 (`biome.json` ... `docs/`) and line 98 (`examples/shop/`). Checking every `-` context line against the pasted file:
- Lines 12–18 match verbatim.
- Lines 165–176 match verbatim (`"name": "@dyffr/core"`, `"exports"`, etc.).
- Lines 188–199 match verbatim (`## 4. Bun-First Runtime & Native Bindings`).
- Lines 202–209 match verbatim (`## 5. Verification Strategy`).
- Check one tiny alignment in the DAG: `@dyffr/cli` & `@dyffr/mcp` box sits above `examples/stateful-sqlite`, `@dyffr/sdk` connects `@dyffr/cli`/`@dyffr/mcp`? Wait: look at `examples/shop` in the DAG! `examples/shop` imports `@dyffr/sdk`, `@dyffr/cli`, AND `@dyffr/mcp` (and `@dyffr/sdk` imports `@dyffr/cli`? No, `shop` imports `@dyffr/cli` and `@dyffr/mcp` directly). Look at the ASCII arrow in the DAG above: `examples/shop` only had an arrow to `@dyffr/sdk` (`└────────┴────────┘` -> `@dyffr/sdk`), though `examples/shop` also calls `serveCli`/`serveMcp` (`@dyffr/cli`/`@dyffr/mcp`). Even cleaner: show `examples/shop` depending on `@dyffr/sdk` + `@dyffr/cli`/`@dyffr/mcp` explicitly, or add the arrow from `examples/shop` to `@dyffr/cli`/`@dyffr/mcp` (or note it cleanly on the line below!). Actually adding `(@dyffr/cli, @dyffr/mcp ◀── examples/shop, examples/stateful-sqlite)` or drawing a shared arrow keeps the DAG 100% truthful without messy crossing lines. Wait—look at the bottom line we wrote:
`(@dyffr/store-s3, @dyffr/store-redis ──▶ @dyffr/store)`
Adding `(@dyffr/cli, @dyffr/mcp ◀── examples/shop, examples/stateful-sqlite)` right alongside it makes the graph complete and unambiguous!

Everything in the diff matches `docs/dyffr.project-structure.md` verbatim. Done!
