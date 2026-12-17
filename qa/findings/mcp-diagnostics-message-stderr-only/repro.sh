#!/usr/bin/env bash
# Repro: mcp-diagnostics-message-stderr-only
# Exit 0 = bug reproduced (notifications/message never in-band, only on stderr)
# Exit 1 = clean (notifications/message delivered in-band)
set -u
REPO=/home/z/my-project/dyffr-qa
WORK=/tmp/qa2c-repro-diag
rm -rf "$WORK"; mkdir -p "$WORK/tgzs" "$WORK/app"

# 1. Pack dist tarballs from the repo checkout
cd "$REPO/packages" || exit 1
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1) || exit 1
  mv "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" || exit 1
done

# 2. Consumer app (tracker) per docs/dyffr.demo.md §1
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
  });

const mode = process.argv[2];
if (mode === "mcp") await serveMcp(app, { transport: "stdio" });
else if (mode === "http") {
  const h: any = await serveMcp(app, { transport: "http", port: 4631, hostname: "127.0.0.1" });
  console.error(`listening ${h.url}`);
} else process.exit(await serveCli(app));
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 || exit 1

# 3. stdio drive: error call + gated call => diagnostics must be in-band per docs
cat > "$WORK/drive.mjs" <<'EOF'
import { spawn } from "node:child_process";
const child = spawn("bun", ["index.ts", "mcp"], { stdio: ["pipe", "pipe", "pipe"], cwd: process.argv[2] });
let out = "", err = "";
child.stdout.on("data", d => out += d);
child.stderr.on("data", d => err += d);
const send = o => child.stdin.write(JSON.stringify(o) + "\n");
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qa", version: "0" } } });
setTimeout(() => send({ jsonrpc: "2.0", method: "notifications/initialized" }), 200);
setTimeout(() => send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nosuchtool", arguments: {} } }), 400);
setTimeout(() => send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "tasks", arguments: { _sync: { plan: true } } } }), 900);
setTimeout(() => {
  child.kill();
  const inBand = (out.match(/notifications\/message/g) || []).length;
  const onStderr = (err.match(/notifications\/message/g) || []).length;
  console.log(JSON.stringify({ inBand, onStderr }));
  // reproduced iff diagnostics appear ONLY on stderr, never in-band
  process.exit(inBand === 0 && onStderr > 0 ? 0 : 1);
}, 1600);
EOF

stdio_verdict=1
bun "$WORK/drive.mjs" "$WORK/app" > "$WORK/stdio.json" 2>/dev/null && stdio_verdict=0
cat "$WORK/stdio.json"

# 4. HTTP: SSE error call must contain no notifications/message
( cd "$WORK/app" && TRACKER_PORT=4631 bun index.ts http > "$WORK/http.log" 2>&1 & echo $! > "$WORK/http.pid" )
sleep 1.5
curl -s -X POST http://127.0.0.1:4631/mcp -H 'content-type: application/json' -H 'accept: text/event-stream' \
  -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"nosuchtool","arguments":{}}}' > "$WORK/sse.txt"
kill "$(cat "$WORK/http.pid")" 2>/dev/null
sleep 0.3

http_verdict=1
if ! grep -q 'notifications/message' "$WORK/sse.txt"; then http_verdict=0; fi
echo "http sse notifications/message present: $(grep -c 'notifications/message' "$WORK/sse.txt")"
echo "server stderr diagnostics lines: $(grep -c 'notifications/message' "$WORK/http.log")"

# reproduced = stdio-only-on-stderr AND http-sse-absent
if [ "$stdio_verdict" -eq 0 ] && [ "$http_verdict" -eq 0 ]; then
  echo "REPRODUCED"; exit 0
fi
echo "CLEAN"; exit 1
