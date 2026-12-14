# sdk-plan-preview-no-transition-lines — `--plan` preview emits zero intended transition lines unless the consumer supplies an undocumented `plan` hook (demo §1 app shape cannot reproduce demo Turn 4b)

## (a) Doc/spec expectation

`docs/dyffr.architecture.md:203` (§4 Wire Framing) defines the plan frame as header **plus transitions**:

> **Plan (`--plan`):** `? plan precond=<ok|stale|unverified> cas=<CAS|none>` followed by intended transition lines. Emits **no token**, performs **no cache write**, executes **no mutation**.

`docs/dyffr.demo.md:168-172` (Turn 4b) shows the walkthrough on the app defined in demo §1 (the ONLY app definition the docs give):

```bash
$ shop updateOrder --id ord-001 --add-sku sku-7 --qty 1 --city Boston --if-state k7m2p9x1/n8c4q2z0:v3
? plan precond=ok cas=v3
~ ord-001 +/items/sku-7 {qty=1,price=30}
~ ord-001 /ship/city: "NYC"→"Boston"
```

The documented app definition (`docs/dyffr.demo.md:57-68`, §1) declares **no** plan-computation hook — only `args`, `readScope`, `writeScope`, `targetKey`, `requireOpId`, `run`, `reconcile`:

> `.mutate("updateOrder", { args: UpdateOrderArgs, readScope: "orders", writeScope: (a) => ({ status: a.status }), targetKey: (a) => a.id, requireOpId: true, run: ..., reconcile: ... })`

No `plan` callback / option appears anywhere in `docs/*.md` (grep for `plan:` returns nothing; the only plan mentions are the `--plan` flag, the wire-grammar line above, and the `_sync.plan` MCP key).

## (b) Actual observed behavior

A consumer app built exactly per demo §1 (task-tracker analog of the Order app: sparse `dyffr.bind` overlay, Zod-style Standard Schema args, `requireOpId: true`, `run` + `reconcile`, **no `plan` key**) gets a header-only plan frame with **zero transition lines**:

```
[nohook] plan: OK 0 tok: null
? plan precond=ok cas=v1
[nohook] backend untouched: true cas: v1
```

`precond=ok`/`stale`/`unverified`, `token:null`, no cache write and no mutation are all correct — but the "intended transition lines" promised by the wire grammar are missing. The consumer cannot preview what a mutation will do.

Supplying an **undocumented** `plan` hook on the mutate handler (discovered only by reading the shipped `.d.ts` of `@dyffr/sdk`: `MutateHandlerDef.plan?: (params: { args, curr }) => EntityRecord[]`) makes the transitions appear:

```
[hook] plan: OK 0 tok: null
? plan precond=ok cas=v1
~ task-001 /status: "open"→"done"
```

So the SDK requires a consumer-supplied `plan` projection to render the documented output; without it, plan previews are silently empty (exit 0, no hint, no error). A consumer following only the public docs gets an empty preview and has no way to discover the hook.

## (c) Impact

- Demo Turn 4b is not reproducible through the documented integration shape.
- Plan previews — the safety feature for `--plan` before committing — show nothing for every app built per the docs, encouraging blind commits.
- Exit 0 with an empty frame (instead of an error or hint) hides the misconfiguration.

## (d) Minimal explanation

The SDK's mutate pipeline renders plan transitions only from the undocumented optional `plan` handler; docs never mention it, and the demo walkthrough (which omits it) still promises transition lines. Either the SDK should derive transitions from `writeScope`/driver, or the docs must document the required `plan` hook.

## (e) Severity

**major (consumer-facing demo contract)** — documented wire-grammar output unreachable from the documented app definition.
