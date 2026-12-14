#!/usr/bin/env bash
# Repro: mcp-sync-plan-timeout-type-validation-gap
# Exit 0 = bug reproduced ; Exit 1 = clean
set -u
REPO=/home/z/my-project/dyffr-qa
WORK=/tmp/qa2c-repro-sync-types
rm -rf "$WORK"; mkdir -p "$WORK/tgzs" "$WORK/app"

# 1. Pack dist tarballs from the repo checkout
cd "$REPO/packages" || exit 1
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1) || exit 1
  mv "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" || exit 1
done

# 2. Consumer app per docs/dyffr.demo.md §1
cat > "$WORK/app/package.json" <<'EOF'
{
  "name": "tracker", "version": "1.0.0", "private": true, "type": "module",
  "dependencies": {
    "@dyffr/cli": "file:../tgzs/dyffr-cli-1.0.0.tgz",
    "@dyffr/mcp": "file:../tgzs/dyffr-mcp-1.0.0.tgz",
    "@dyffr/sdk": "file:../tgzs/dyffr-sdk-1.0.0.tgz"
  },
  "overrides": {
    "@dyffr/contracts": "file:../tgzs/dyffr-contracts-1.0.0.tgz",
    "@dyffr/viewsig": "file:../tgzs/dyffr-viewsig-1.0.0.tgz",
    "@dyffr/codec": "file:../tgzs/dyffr-codec-1.0.0.tgz",
    "@dyffr/merkle": "file:../tgzs/dyffr-merkle-1.0.0.tgz",
    "@dyffr/store": "file:../tgzs/dyffr-store-1.0.0.tgz",
    "@dyffr/store-redis": "file:../tgzs/dyffr-store-redis-1.0.0.tgz",
    "@dyffr/store-s3": "file:../tgzs/dyffr-store-s3-1.0.0.tgz",
    "@dyffr/wal": "file:../tgzs/dyffr-wal-1.0.0.tgz",
    "@dyffr/gate": "file:../tgzs/dyffr-gate-1.0.0.tgz",
    "@dyffr/cli": "file:../tgzs/dyffr-cli-1.0.0.tgz",
    "@dyffr/mcp": "file:../tgzs/dyffr-mcp-1.0.0.tgz",
    "@dyffr/sdk": "file:../tgzs/dyffr-sdk-1.0.0.tgz"
  }
}
EOF

cat > "$WORK/app/index.ts" <<'EOF'
import { dyffr, Store } from "@dyffr/sdk";
import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";

type Task = { id: string; title: string; status: string; etaMin?: number };
const tasks: Task[] = [
  { id: "tsk-001", title: "write docs", status: "open", etaMin: 25 },
  { id: "tsk-002", title: "fix bug", status: "open", etaMin: 40 },
];
let etag = "v1";
const bumpEtag = () => { etag = "v" + (Number(etag.slice(1)) + 1); return etag; };

const argsSchema = {
  type: "object" as const,
  properties: { id: { type: "string" }, status: { type: "string", enum: ["open", "done"] } },
  required: ["id"],
  additionalProperties: false,
  decode: (v: any) => {
    const o = v as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id) return { issues: [{ message: "id required" }] };
    if (o.status !== undefined && !["open", "done"].includes(String(o.status)))
      return { issues: [{ message: "bad status" }] };
    return { value: o as { id: string; status?: string }, issues: undefined };
  },
};
const filtersSchema = {
  type: "object" as const,
  properties: {},
  additionalProperties: false,
  decode: (v: any) => ({ value: (v ?? {}) as Record<string, never>, issues: undefined }),
};

const app = dyffr
  .app({ name: "tracker", version: 1, store: Store.memory() })
  .authz(async () => ({ principal: "staff-default", scope: "fulfillment" }))
  .entity(dyffr.bind<Task>("Task", { key: "id", volatile: ["etaMin"] }))
  .query("tasks", {
    filters: filtersSchema,
    fetch: async () => ({ entities: tasks, cas: etag }),
  })
  .mutate("updateTask", {
    args: argsSchema,
    readScope: "tasks",
    writeScope: (a) => ({ status: a.status }),
    targetKey: (a) => a.id,
    run: async ({ args, cas }) => {
      const t = tasks.find((x) => x.id === args.id);
      if (!t) return { kind: "rejected", code: "NOT_FOUND", message: "no such task", retryable: false };
      if (cas !== null && cas !== etag) return { kind: "cas_conflict", actualCas: etag, entities: [t] };
      if (args.status !== undefined) t.status = args.status;
      bumpEtag();
      return { kind: "committed", cas: etag, entities: [t] };
    },
    plan: ({ args, curr }) => curr.map((t: any) => ({ ...t, status: args.status ?? t.status })),
  });

const mode = process.argv[2];
if (mode === "mcp") await serveMcp(app, { transport: "stdio" });
else process.exit(await serveCli(app));
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 || exit 1

cat > "$WORK/drive.mjs" <<'EOF'
import { spawn } from "node:child_process";
const cwd = process.argv[2];
const child = spawn("bun", ["index.ts", "mcp"], { stdio: ["pipe", "pipe", "pipe"], cwd });
let buf = "";
const results = new Map();
child.stdout.on("data", d => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    try { const m = JSON.parse(line); if (m.id !== undefined) results.set(m.id, m); } catch {}
  }
});
const send = o => child.stdin.write(JSON.stringify(o) + "\n");
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qa", version: "0" } } });
setTimeout(() => send({ jsonrpc: "2.0", method: "notifications/initialized" }), 200);
const cases = [
  [2, "true"],   // boolean true  -> plan preview (control)
  [3, '"yes"'],  // string        -> BUG: should be INVALID_SYNC_ARG / preview, instead mutates
  [4, "1"],      // number
  [5, '""'],
];
let t = 400;
for (const [id, val] of cases) {
  setTimeout(() => send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "updateTask", arguments: { id: "tsk-001", status: "done", _sync: { plan: JSON.parse(val) } } } }), t);
  t += 400;
}
setTimeout(() => send({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "updateTask", arguments: { id: "tsk-001", status: "done", _sync: { until: "etaMin <= 0", timeout: 2.5 } } } }), t);
setTimeout(() => {
  child.kill();
  const get = id => {
    const r = results.get(id)?.result || {};
    return { isError: r.isError, outcome: r._meta?.outcome ?? null, text: (r.content?.[0]?.text || "") };
  };
  const control = get(2);        // plan:true -> "? plan ..." preview
  const strYes = get(3);         // plan:"yes" -> BUG?
  const num = get(6);            // timeout:2.5 -> accepted?
  const out = {
    control_isPlan: control.text.startsWith("? plan"),
    yes_isPlan: strYes.text.startsWith("? plan"),
    yes_isError: strYes.isError,
    yes_text: strYes.text.split("\n")[0],
    timeout_invalid: num.text.includes("INVALID_SYNC_ARG"),
    timeout_outcome: num.outcome,
  };
  console.log(JSON.stringify(out, null, 1));
  const reproduced =
    out.control_isPlan === true &&
    out.yes_isPlan === false &&      // not a preview...
    out.yes_isError === false &&     // ...and no type error raised (mutation executed)
    out.timeout_invalid === false;   // numeric timeout accepted despite string schema
  process.exit(reproduced ? 0 : 1);
}, t + 1200);
EOF

bun "$WORK/drive.mjs" "$WORK/app"

# CLI parity check: same numeric duration rejected on CLI
cd "$WORK/app"
cli_reject=0
bun index.ts updateTask --id tsk-001 --status done --until 'etaMin <= 0' --timeout 2.5 </dev/null 1>/dev/null 2>"$WORK/cli.err" || cli_reject=1
grep -q 'Invalid duration' "$WORK/cli.err" && cli_reject=0 || cli_reject=1
echo "cli_rejects_2.5=$([ $cli_reject -eq 0 ] && echo yes || echo no)"
exit 0
