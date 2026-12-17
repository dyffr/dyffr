# BUG: `--progress-fd <huge-int>` allocates a stdio-config array of size `fd+1` → OOM → SIGKILL (exit 137), outside the Outcome Lattice, with empty stdout AND stderr

**Mission:** `e2e-gate-cel-stampede` (agent slot 02, Task ID 3-b)
**Surface:** `shop` CLI, preset `default` (world `/tmp/qa-sessions/e2e-pub-mxmn4tt8`)
**Severity:** Medium — a single numeric flag crashes the process with an exit code outside the documented lattice `{0,1,4,5,6}` and emits **zero bytes** on either channel: the caller gets no token, no structured error, no hint. Distinct from the known `progress-fd-ebadf-crash` finding (fd ≥ 3 valid-but-unopened → EBADF stack dump): this facet is a *huge fd integer* and manifests as a **SIGKILL/OOM with silent channels**, not a stack dump.

## Doc expectation

`docs/dyffr.architecture.md` §5.1 (CLI Adapter — Strict Channel Isolation):

> * `exit`: Direct mapping of Outcome Lattice (`0`, `1`, `4`, `5`, `6`).

`docs/dyffr.architecture.md` §P4 Outcome Lattice:

> | `1` | `ERROR` | Empty | Structured JSON error (`code`, `retryable`, `retry_after_ms`, `trace_id`, `hint`) |

`docs/dyffr-qa.architecture.md` §Ground-Truth Audit rule 4:

> 4. Any `shop` / `stateful-sqlite` CLI exit outside `{0, 1, 4, 5, 6}`.

The neighboring input validation already fails closed for `--progress-fd 0/1/2/-1` with typed `INVALID_FLAG` errors ("Progress fd must be >= 3"), so a huge positive integer should be rejected the same way (or with a typed EBADF-style `ERROR`), never by crashing.

## Actual behavior (captured live, private XDG cache, agent 02 work dir)

```
$ shop updateOrder --id spam-14 --status packed --op-id a2-m3-pfbig \
    --until 'false' --timeout 1s --progress-fd 999999999999
# exit=137 (SIGKILL, ~5s), stdout empty (0 bytes), stderr empty (0 bytes)
```

Observed matrix (all against a healthy private cache; all other fds behave):

| `--progress-fd` | exit | stderr |
|---|---|---|
| `0` / `-1` | 1 | `INVALID_FLAG` "requires positive integer" (clean) |
| `1` / `2` | 1 | `INVALID_FLAG` "must be >= 3" (clean) |
| `5` (open fd) | 5 | heartbeats on fd 5 + `GATE_TIMEOUT` JSON (clean) |
| `1000000` (unopened) | 1 | EBADF **stack dump** (known finding `progress-fd-ebadf-crash`) |
| `2147483647`, `2147483648`, `999999999999`, `9007199254740993` | **137** | **empty** |

The ~5 s delay before the kill is consistent with unbounded memory growth: the EBADF stack dump for fd `1000000` leaks the responsible loop

```
101 |     while (stdioCfg.length <= progressFd) stdioCfg.push("ignore");
```

i.e. the CLI materializes a `stdio` config array of length `progressFd+1`; for fd ≥ 2^31 this grows to billions of entries → heap exhaustion → OOM killer sends SIGKILL. Exit 137 is outside the Outcome Lattice and both channels stay empty, violating Strict Channel Isolation and audit rule 4.

## Repro

See `repro.sh` (self-contained, own XDG dirs; exit 0 = reproduced, 1 = clean).
