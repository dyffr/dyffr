#!/usr/bin/env bash
# repro.sh — sdk-invoke-fields-nonarray-uncaught-throw
# Exit 0 = bug REPRODUCED (non-array sync.fields throws uncaught CodecError out of app.invoke)
# Exit 1 = clean / no bug (invoke returns a structured TransportInvocationResult)
set -u
REPO="${REPO:-/home/z/my-project/dyffr-qa}"
TMP="$(mktemp -d /tmp/qa2a-fieldsXXXX)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/tgzs" "$TMP/app"

cd "$REPO/packages" || exit 1
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack --destination "$TMP/tgzs" >/dev/null 2>&1) || exit 1
done

cat > "$TMP/app/package.json" <<'EOF'
{
  "name": "tracker",
  "type": "module",
  "dependencies": { "@dyffr/sdk": "file:../tgzs/dyffr-sdk-1.0.0.tgz" },
  "overrides": {
    "@dyffr/contracts": "file:../tgzs/dyffr-contracts-1.0.0.tgz",
    "@dyffr/codec": "file:../tgzs/dyffr-codec-1.0.0.tgz",
    "@dyffr/viewsig": "file:../tgzs/dyffr-viewsig-1.0.0.tgz",
    "@dyffr/merkle": "file:../tgzs/dyffr-merkle-1.0.0.tgz",
    "@dyffr/store": "file:../tgzs/dyffr-store-1.0.0.tgz",
    "@dyffr/store-redis": "file:../tgzs/dyffr-store-redis-1.0.0.tgz",
    "@dyffr/store-s3": "file:../tgzs/dyffr-store-s3-1.0.0.tgz",
    "@dyffr/wal": "file:../tgzs/dyffr-wal-1.0.0.tgz",
    "@dyffr/gate": "file:../tgzs/dyffr-gate-1.0.0.tgz",
    "@dyffr/sdk": "file:../tgzs/dyffr-sdk-1.0.0.tgz"
  }
}
EOF

cat > "$TMP/app/probe.mjs" <<'EOF'
// Task-tracker app built per docs/dyffr.demo.md §1 shape
import { dyffr, Store } from "@dyffr/sdk";

const TaskPolicy = dyffr.bind("Task", {
  key: "id",
  identity: ["zone"],
  volatile: ["etaMin", "updatedAt"],
  secret: ["pin"],
  noise: ["reqId"],
});

const tasks = new Map([
  ["task-001", { id: "task-001", zone: "A", status: "open", etaMin: 25, updatedAt: "u1", pin: "p1", reqId: "r1" }],
  ["task-002", { id: "task-002", zone: "B", status: "open", etaMin: 40, updatedAt: "u2", pin: "p2", reqId: "r2" }],
]);
const backend = { cas: "v1", tasks };

const filters = {
  jsonSchema: { type: "object", properties: { status: { type: "string" } }, additionalProperties: false },
  "~standard": { version: 1, vendor: "t", validate: (v) => (typeof v === "object" && v ? { value: v } : { issues: [{ message: "obj" }] }) },
};

const app = dyffr.app({ name: "tracker", version: 1, store: Store.memory() })
  .authz(async () => ({ principal: "w1", scope: "picker" }))
  .entity(TaskPolicy)
  .query("tasks", {
    filters,
    fetch: async ({ ifNoneMatchCas }) => {
      if (ifNoneMatchCas === backend.cas) return { notModified: true };
      return { entities: [...tasks.values()], cas: backend.cas };
    },
  });

const probe = async (label, sync) => {
  try {
    const r = await app.invoke({ command: "tasks", args: {}, sync, traceId: "repro-fields", headers: {} });
    console.log(`${label}: returned outcome=${r.outcome} exit=${r.exitCode} code=${r.error?.code ?? "-"} hint=${(r.error?.hint ?? "").slice(0, 60)}`);
    return { threw: false, r };
  } catch (e) {
    console.log(`${label}: THREW ${e?.constructor?.name}: ${String(e?.message).slice(0, 100)}`);
    return { threw: true, e };
  }
};

// sanity: documented shape still works
const sane = await probe("fields array ", { fields: ["status"] });
if (sane.threw || sane.r.outcome !== "OK") {
  console.log("PRE-COND-FAIL: array fields no longer works");
  process.exit(1);
}

// the bug: JS-idiomatic non-array shapes crash out of the TransportApp contract
const s = await probe("fields string", { fields: "status" });
const n = await probe("fields null  ", { fields: null });
const o = await probe("fields object", { fields: { status: 1 } });

// control: baseline axes ARE validated and return structured results (asymmetry)
const sinceNum = await probe("since number ", { since: 42 });
const sinceTypedOk = !sinceNum.threw && sinceNum.r.outcome === "ERROR" && sinceNum.r.exitCode === 1 && sinceNum.r.error?.code === "INVALID_TOKEN";

const reproduced = s.threw && n.threw && o.threw && sinceTypedOk;
if (reproduced) {
  console.log("REPRODUCED: non-array sync.fields escapes app.invoke() as an uncaught CodecError while baseline axes return the documented structured exit-1 error.");
  process.exit(0);
}
console.log("CLEAN:", JSON.stringify({ s: s.threw, n: n.threw, o: o.threw, sinceTypedOk }));
process.exit(1);
EOF

cd "$TMP/app" || exit 1
npm install --offline >/dev/null 2>&1 || { echo "npm install failed"; exit 1; }
bun probe.mjs
rc=$?
exit $rc
