#!/usr/bin/env bash
# rp-after-cutkey-encoding-page-overlap — exit 0 = reproduced, exit 1 = clean
set -u
ROOT=/home/z/my-project/dyffr-qa
WORK=$(mktemp -d /tmp/qa3a-repro1-XXXXXX)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tgzs" "$WORK/app"

cd "$ROOT/packages"
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1)
  cp "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" 2>/dev/null
done

cat > "$WORK/app/package.json" <<'EOF'
{
  "name": "repro1", "version": "1.0.0", "type": "module",
  "dependencies": { "@dyffr/sdk": "file:../tgzs/dyffr-sdk-1.0.0.tgz" },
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

cat > "$WORK/app/app.mjs" <<'EOF'
import { dyffr, Store } from "@dyffr/sdk";
const byId = new Map();
let revN = 0;
const mk = (id, extra = {}) => ({ id, site: "w1", assignee: id === "slash/key" ? "verylongoperatorname" : "op", status: "pending", tier: "std",
  ship: { city: "C", zip: "00000", note: null }, etaMin: 5, updatedAt: 1, items: {}, cardToken: "ct", reqId: "r" });
const ok = (v) => ({ value: v });
const Filters = { "~standard": { version: 1, vendor: "qa", validate: ok },
  jsonSchema: { type: "object", properties: { status: { type: "string" } } } };
const app = dyffr.app({ name: "wh", version: 1, store: Store.memory() })
  .authz(async () => ({ principal: "p", scope: "fulfillment" }))
  .entity(dyffr.bind("Task", { key: "id", identity: ["site", "assignee"], volatile: ["etaMin", "updatedAt"],
    secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } }))
  .query("tasks", { filters: Filters,
    fetch: async () => ({ entities: [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), cas: "v" + revN }) })
  .mutate("noop", { args: Filters, readScope: "tasks", writeScope: () => ({}), targetKey: () => "x",
    run: async () => ({ kind: "committed", cas: "v" + revN }) });
globalThis.__app = app;
for (const k of ["a", "b", "slash/key", "z"]) byId.set(k, mk(k));
EOF

cat > "$WORK/app/probe.mjs" <<'EOF'
import "./app.mjs";
const app = globalThis.__app;
const inv = (sync) => app.invoke({ command: "tasks", args: {}, sync, traceId: "r1", headers: {} })
  .then(r => { if (r.error) throw new Error("invoke error " + JSON.stringify(r.error)); return JSON.parse(r.frame.json); });

// Page 1: budget small enough to cut at "slash/key"
const p1 = await inv({ fields: ["status", "assignee"], budget: 48 });
const boundary = p1.boundary;
const cutLine = p1.token.split("~")[1]; // ViewSig trailer
console.log("page1 boundary:", JSON.stringify(boundary));
console.log("page1 token  :", p1.token);
if (!boundary || boundary.after !== "slash/key") {
  console.log("FAIL: page 1 did not cut at 'slash/key'");
  process.exit(1);
}
const rawKey = boundary.after;                    // JSON envelope: raw key
const printedCut = cutLine.split(",").pop().replace(/^c/, ""); // cut tag as printed in compact boundary line `... n/m ><cut_key>`
console.log("JSON boundary.after (raw)     :", JSON.stringify(rawKey));
console.log("compact '><cut_key>' (encoded):", JSON.stringify(printedCut));

// Control: raw key continuation must exclude the cut entity
const pRaw = await inv({ fields: ["status", "assignee"], after: rawKey });
const rawIds = pRaw.entities.map(e => e.id);
console.log("page2 with RAW after:", JSON.stringify(rawIds));

// Bug: verbatim printed cut_key fed back as --after re-delivers the cut entity
const pEnc = await inv({ fields: ["status", "assignee"], after: printedCut });
const encIds = pEnc.entities.map(e => e.id);
console.log("page2 with PRINTED cut_key as after:", JSON.stringify(encIds));

if (encIds.includes("slash/key")) {
  console.log("REPRODUCED: printed cut_key 'slash%2Fkey' fed back as --after re-delivers 'slash/key' (page overlap); raw key does not:", JSON.stringify(rawIds));
  process.exit(0);
}
console.log("CLEAN: printed cut_key round-trips identically to raw key");
process.exit(1);
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 && bun probe.mjs
exit $?
