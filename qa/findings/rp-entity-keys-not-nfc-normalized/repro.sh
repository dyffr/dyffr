#!/usr/bin/env bash
# rp-entity-keys-not-nfc-normalized — exit 0 = reproduced, exit 1 = clean
set -u
ROOT=/home/z/my-project/dyffr-qa
WORK=$(mktemp -d /tmp/qa3a-repro3-XXXXXX)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tgzs" "$WORK/app"

cd "$ROOT/packages"
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1)
  cp "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" 2>/dev/null
done

cat > "$WORK/app/package.json" <<'EOF'
{
  "name": "repro3", "version": "1.0.0", "type": "module",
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
const mk = (id, extra = {}) => ({ id, site: "w1", assignee: "op", status: "pending", tier: "std",
  ship: { city: "C", zip: "00000", note: null }, etaMin: 5, updatedAt: 1, items: {}, cardToken: "ct", reqId: "r", ...extra });
const ok = (v) => ({ value: v });
const Filters = { "~standard": { version: 1, vendor: "qa", validate: ok },
  jsonSchema: { type: "object", properties: { status: { type: "string" } } } };
const app = dyffr.app({ name: "wh", version: 1, store: Store.memory() })
  .authz(async () => ({ principal: "p", scope: "fulfillment" }))
  .entity(dyffr.bind("Task", { key: "id", identity: ["site", "assignee"], volatile: ["etaMin", "updatedAt"],
    secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } }))
  .query("tasks", { filters: Filters,
    fetch: async () => ({ entities: [...byId.values()], cas: "v" + revN }) })
  .mutate("noop", { args: Filters, readScope: "tasks", writeScope: () => ({}), targetKey: () => "x",
    run: async () => ({ kind: "committed", cas: "v" + revN }) });
globalThis.__app = app; globalThis.__byId = byId; globalThis.__mk = mk;
globalThis.__reset = () => { byId.clear(); revN = 0; };
EOF

cat > "$WORK/app/probe.mjs" <<'EOF'
import "./app.mjs";
const app = globalThis.__app;
const inv = (sync) => app.invoke({ command: "tasks", args: {}, sync, traceId: "r3", headers: {} })
  .then(r => { if (r.error) return { ERR: r.error }; return { ...JSON.parse(r.frame.json), text: r.frame.text }; });
let hits = [];

// (1) NFC-normalized UTF-8 order must put "café-1" (NFC) before "café-2" (NFD): both normalize to "café-" + '1'<'2'.
globalThis.__reset();
globalThis.__byId.set("caf\u00E9-1", globalThis.__mk("caf\u00E9-1", { status: "nfc-one" }));   // NFC
globalThis.__byId.set("cafe\u0301-2", globalThis.__mk("cafe\u0301-2", { status: "nfd-two" })); // NFD
const o = await inv({ fields: ["status"] });
console.log("(1) rendered order:", o.entities.map(e => JSON.stringify(e.id)).join(" -> "));
if (o.entities[0].id === "cafe\u0301-2" && o.entities[1].id === "caf\u00E9-1") {
  console.log("(1) REPRODUCED: entity keys ordered by raw (unnormalized) bytes, not UTF-8 NFC byte order");
  hits.push("nfc-order");
} else {
  console.log("(1) order matches NFC byte order (café-1 first)");
}

// (2) Two DISTINCT entities whose keys are NFC-equivalent both render -> two text lines with identical-looking keys.
globalThis.__reset();
globalThis.__byId.set("caf\u00E9", globalThis.__mk("caf\u00E9", { status: "nfc-entity" }));
globalThis.__byId.set("cafe\u0301", globalThis.__mk("cafe\u0301", { status: "nfd-entity" }));
const d = await inv({ fields: ["status"] });
console.log("(2) backend entities:", 2, "| frame entities:", d.entities.length);
console.log("(2) frame lines:", d.text.split("\n").slice(1).map(l => JSON.stringify(l)).join(" | "));
if (d.entities.length === 2) {
  console.log("(2) REPRODUCED: NFC-equivalent duplicate entity keys pass through unguarded (caller key maps collapse them)");
  hits.push("nfc-dup-entities");
}

// (3) Control: the identical NFC-equivalent input on keyedMaps sub-keys IS rejected.
globalThis.__reset();
globalThis.__byId.set("t1", globalThis.__mk("t1", { items: { "caf\u00E9": { qty: 1, price: 1 }, "cafe\u0301": { qty: 2, price: 2 } } }));
const c = await inv({ fields: ["items"] });
console.log("(3) keyedMaps control:", JSON.stringify(c.ERR || "no error"));
if (!(c.ERR && c.ERR.code === "INVALID_CBOR" && /Duplicate NFC key/.test(c.ERR.hint || ""))) {
  console.log("(3) FAIL: control did not reproduce the keyedMaps NFC rejection");
  process.exit(1);
}

if (hits.length > 0) { console.log("REPRODUCED:", hits.join(" + ")); process.exit(0); }
console.log("CLEAN");
process.exit(1);
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 && bun probe.mjs
exit $?
