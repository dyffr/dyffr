# `landing-hero-copy.md`

# Your agent isn't hallucinating.
# You're drowning it in stale JSON.

Every raw tool call dumps ~2,400 dead tokens into an
append-only context window. Attention rots O(N²).
Timestamp churn triggers false re-reads.
Dropped sockets double-fire mutations.
Compaction wipes state silently.

**`dyffr`** fixes all four at the wire level.
Stateless framing, OCC, idempotency, and Merkle
self-heal over CLI and MCP.

**2,400 tokens → `=` (1 token).**

`[ npm i @dyffr/codec ]`  `[ npm i @dyffr/sdk ]`
```

---

## The 4-Second Proof

```text
# Raw JSON polling
2,400 tok/call. Full re-dump on every timestamp tick.

# dyffr compact frame (headless)
Turn 1 (budget 55):  @a9f2k1x8/m4c7p2v0:e1~f3a1,cn-02
Turn 2 (no change):  =                         (1 tok)
Turn 3 (noise tick): =:e9                      (2 tok)
Turn 4 (CAS clash):  Exit 4 + exact 10-token diff
Turn 5 (net drop):   ?! op-9 -> retry -> reconciled
```

---

## Five Silent Killers Deleted

* **Quadratic Attention Rot:** Never re-send unchanged state. Emit `=` (1 token) or RFC 6901 field deltas (`~ k /ver: "1.8"→"1.9"`).
* **Volatile Churn:** Split attributes into 6 classes (`key`, `identity`, `semantic`, `volatile`, `secret`, `noise`). `updatedAt` bumps `CAS`, never `State` (`=:e9`).
* **Blind-Spot Writes:** `--if-state` checks `ViewSig` bounds before touching the DB. Mutating an entity outside a truncated slice aborts with `HIDDEN_TARGET` (`Exit 4`).
* **Silent Context Amnesia:** `--have <merkle>:<count>` detects wiped or compacted transcripts on the next read and snaps back to Snapshot.
* **Crash Roulette:** Dropped sockets return `?! <op_id>` (`Exit 6`, zero token). Re-running the same `--op-id` reconciles the backend instead of firing twice.

---

## Multi-Turn Gauntlet: `fleet` (GPU Rollout)

**Actors:** Autonomous Ops Agent, Autoscaler, On-Call SRE.
**Schema:** `key: id` | `identity: zone` | `semantic: status, ver`
`volatile: tempC, updatedAt` | `secret: sshKey` | `noise: traceId`
**Priority:** `status == "degraded" ? 0 : 1`
**Fleet:** 24 nodes (`n-01` degraded; `n-02..08`, `tmp-01..16` ready).

### Turn 1 — Priority Slice & Token Budget
Agent caps context at 55 tokens and asks only for `status,ver`:

```text
$ fleet nodes --fields status,ver --budget 55
@a9f2k1x8/m4c7p2v0:e1~f3a1,cn-02
+ n-01 status="degraded" ver="1.8"
+ n-02 status="ready" ver="1.8"
... 2/24 >n-02
```

* `secret` & `noise` stay off the wire.
* `cn-02` locks the exact cut boundary inside the token.

---

### Turn 2 — Concurrency, Priority Jump & Field Widening
Between turns:
1. Autoscaler kills all 16 `tmp-*` nodes (never seen by agent).
2. `n-07` degrades (jumps to priority `0`).
3. Agent adds `tempC` to `--fields` and polls `--since`:

```text
$ fleet nodes --fields status,ver,tempC --budget 55 \
  --since a9f2k1x8/m4c7p2v0:e1~f3a1,cn-02
@r7x2q9b1:e2~f7c4,cn-07,h1
~ n-01 +/tempC 88
> n-07 status="degraded" ver="1.8" tempC=71
< 1
... 2/8 >n-07
```

* `~ n-01 +/tempC 88`: widens cleanly without diffing fake changes.
* `> n-07`: promoted into view (`>` never `+`).
* `< 1`: `n-02` displaced out of window (never falsely marked `-`).
* Off-window `tmp-*` deletes stay silent; total updates `24 → 8`.

---

### Turn 3 — Telemetry Storm Immunity (`=:e9`)
Daemon hammers `updatedAt` 50× (`CAS` `e2 → e9`).
Rendered slice (`n-01`, `n-07`, `tempC`) is unchanged:

```text
$ fleet nodes --fields status,ver,tempC --budget 55 \
  --since a9f2k1x8/r7x2q9b1:e2~f7c4,cn-07,h1
=:e9
```

* **2 tokens.** `Hop` freezes at `h1`. Zero context rot.

---

### Turn 4 — Blind-Spot Write Blocked (`Exit 4`)
Agent tries draining `n-03`, which sits outside `cn-07`:

```text
$ fleet drain n-03 --op-id op-7 \
  --if-state a9f2k1x8/r7x2q9b1:e9~f7c4,cn-07,h1
# exit 4 | stdout: (empty)
# stderr: {"code":"HIDDEN_TARGET","retryable":true}
```

* Blocked statelessly in `dyffr-viewsig`. Zero DB mutation.

---

### Turn 5 — OCC Diff + Gate (`--until`) + Crash Reconcile
Agent patches visible `n-01` (`ver → 1.9`).
SRE bumps `ver` (`1.8 → 1.8.1`) milliseconds earlier:

```text
# 5a. OCC collision returns exact divergence
$ fleet patch n-01 --ver 1.9 --op-id op-8 \
  --if-state a9f2k1x8/r7x2q9b1:e9~f7c4,cn-07,h1
@k8v3m1p4:e10
~ n-01 /ver: "1.8"→"1.8.1"
# exit 4 | stderr: CAS_CONFLICT (e9 -> e10)

# 5b. Agent adopts e10, gates on unsatisfied tempC <= 75 -> pre-commit timeout
$ fleet patch n-01 --ver 1.9 --op-id op-9 \
  --if-state a9f2k1x8/k8v3m1p4:e10 \
  --until 'tempC <= 75' --timeout 15s
@k8v3m1p4:e10
+ n-01 status="degraded" ver="1.8.1" tempC=88 ...
# exit 5 (GATE_TIMEOUT) | latest observed frame, zero mutation

# 5c. Gate converges -> socket drops mid-reply -> identical retry reconciles WAL
$ fleet patch n-01 --ver 1.9 --op-id op-9 \
  --if-state a9f2k1x8/k8v3m1p4:e10
@w5p9z2x1:e11
~ n-01 /ver: "1.8.1"→"1.9"
# exit 0
```

---

### Turn 6 — Amnesia Self-Heal (`--have`) & Bulk Collapse
Transcript compacts; proxy local map resets (`dead0000:0`):

```text
# 6a. Merkle mismatch forces clean Snapshot
$ fleet nodes --since a9f2k1x8/w5p9z2x1:e11 \
  --have 0000dead:0
@a9f2k1x8/w5p9z2x1:e11
+ n-01 zone="us-e" status="degraded" ver="1.9" sshKey=hmac:91af
...

# 6b. Later: 16 staging nodes purged (0 remain)
$ fleet nodes --since a9f2k1x8/w5p9z2x1:e11
@p3m8n1q4:e12~h1
- stg-* (16)
```

---

## Pick Your Layer (Zero Lock-In)

**Already run Postgres, SQLite, or an event store?**
Mount **Pure Core** (`@dyffr/codec` + `@dyffr/viewsig`).
Zero I/O, zero `.bin` cache, zero WAL, zero poller.

**Wrapping a stateless REST/GraphQL API?**
Mount **`@dyffr/sdk`**. Adds disk/Redis/S3 baselines,
idempotency WAL, Merkle repair, and `--until` gates.

**One App → TTY + Pipe + MCP (stdio / Streamable HTTP).**
Humans get ANSI tables with debug `noise`.
Agents get 1-token `=` polls, OCC diffs, and crash recovery.

```text
Read  (24 nodes, budget):  ~2,400 tok → ~48 tok  (-98.0%)
Poll  (idle):              ~2,400 tok → 1 tok    (-99.9%)
Poll  (volatile noise):    ~2,400 tok → 2 tok    (-99.9%)
Write (OCC clash):         ~2,600 tok → ~18 tok  (-99.3%)
```
```

---

```text
# WhatsApp Quick-Paste (Zero Markdown Friction)

*Your agent isn't hallucinating. You're drowning it in stale JSON.*

Raw tool calls dump ~2,400 dead tokens every poll. Context bloats O(N²). Timestamps force fake diffs. Dropped sockets double-fire writes.

*dyffr* replaces raw state dumps with 1-token sync + OCC + crash recovery:

• Idle poll: `=` (1 token)
• Timestamp churn: `=:e9` (2 tokens)
• Field change: `~ n-01 /ver: "1.8"→"1.9"`
• Out-of-slice write: blocked pre-flight (`HIDDEN_TARGET`)
• Dropped socket: `?! op-9` -> identical retry reconciles safely
• Context compacted: `--have` Merkle check self-heals

Pure zero-I/O core for ACID engines (`@dyffr/codec`), or full SDK (`@dyffr/sdk`) with store/WAL/gate over CLI + MCP.

2,400 tokens → 1 token. Stop paying the JSON tax.
