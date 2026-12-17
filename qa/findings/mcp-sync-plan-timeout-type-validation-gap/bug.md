# mcp-sync-plan-timeout-type-validation-gap — `_sync.plan` accepts non-boolean values and silently EXECUTES the mutation instead of previewing; `_sync.timeout` accepts numbers despite advertised `string` schema

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:229` (§5.2 MCP mapping table):

> `| **Command Axes** | Reserved `_sync` input object (`since`, `have`, `repair`, `fields`, `budget`, `after`, `if_state`, `op_id`, `plan`, `allow_racy_cas`, `until`, `timeout`) injected into every MCP `tool.inputSchema`. |`

The injected `inputSchema` is the type contract an MCP client (and the LLM driving it) codes against. On the shipped server, `tools/list` advertises for a mutate tool:

```
"_sync": { "type": "object", "properties": { ...
  "if_state": { "type": "string" }, "op_id": { "type": "string" },
  "plan": { "type": "boolean" }, ...
  "timeout": { "type": "string" }, ... } }
```

`docs/dyffr.architecture.md:203` — plan semantics:

> `**Plan (`--plan`):** `? plan precond=<ok|stale|unverified> cas=<CAS|none>` followed by intended transition lines. Emits **no token**, performs **no cache write**, executes **no mutation**.`

`docs/dyffr.demo.md:256-261` (Turn 7) — `_sync.timeout` is a **string** duration:

> `"until": "etaMin <= 15", "timeout": "10s"`

## (b) Actual observed behavior

Consumer app per demo §1 (`tracker`, packed dist tarballs, bun 1.3.14). For every *other* `_sync` key the runtime type-checks strictly against the advertised schema (`if_state:123`, `since:123`, `op_id:123`, `budget:"30"`, `fields:"status"`, `until:123`, `have:123` all → `isError:true` `INVALID_SYNC_ARG`). Two keys do not:

**1. `_sync.plan` accepts any non-boolean value, drops the plan preview, and silently performs the real mutation:**

| `_sync.plan` value | response |
| :--- | :--- |
| `true` | `isError:false`, text `? plan precond=unverified cas=v1` + transition lines (correct preview, no mutation) |
| `"yes"` | `isError:false`, text `@…:v2` **post-state commit frame — mutation executed** |
| `1` | same — mutation executed |
| `""` | same — mutation executed |
| `null` | same — mutation executed |

No `INVALID_SYNC_ARG` is returned for any of them (contrast with the strict type-checking of every other key). A client/LLM that intends a dry-run preview with the string `"true"` (a natural serialization mistake) gets a **real committed mutation** with no error.

**2. `_sync.timeout` accepts a bare number although the advertised schema says `"type": "string"`:**

```
input: "_sync":{"until":"etaMin <= 0","timeout":2.5}
result: isError:true, _meta.outcome:"GATE_TIMEOUT"   (gate ran; no INVALID_SYNC_ARG)
```

The same value on the CLI is rejected: `--timeout 2.5` → `exit 1`, `{"code":"INVALID_FLAG",...,"hint":"Invalid duration \"2.5\""}` — so the numeric value's unit (ms) is a server-side guess unavailable to the CLI contract.

## (c) Repro steps

`bash repro.sh` (exit 0 = reproduced; exit 1 = clean). Manual:

1. Build the demo-§1-style consumer app from the packed tarballs (`npm install --offline`).
2. stdio session: `initialize` → `tools/call updateTask {_sync:{plan:"true"}}` → observe committed post-state frame (`@…:v2`) instead of the documented `? plan …` preview frame and instead of `INVALID_SYNC_ARG`.
3. Repeat with `plan:"yes"`, `1`, `""`, `null` — all execute the mutation.
4. `tools/call updateTask {_sync:{until:"etaMin <= 0", timeout:2.5}}` → `GATE_TIMEOUT` result, not `INVALID_SYNC_ARG`; the equivalent CLI `--timeout 2.5` exits 1 with `INVALID_FLAG`.
