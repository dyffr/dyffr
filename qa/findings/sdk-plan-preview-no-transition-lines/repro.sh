#!/usr/bin/env bash
# repro.sh — sdk-plan-preview-no-transition-lines
# Exit 0 = bug REPRODUCED (plan preview emits zero transition lines on the documented app shape)
# Exit 1 = clean / no bug
set -u
REPO="${REPO:-/home/z/my-project/dyffr-qa}"
TMP="$(mktemp -d /tmp/qa2a-planXXXX)"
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
// Task-tracker app built per docs/dyffr.demo.md §1 shape (NO undocumented `plan` hook)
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
const argsSchema = {
  jsonSchema: { type: "object", properties: { id: { type: "string" }, status: { type: "string" } }, required: ["id"], additionalProperties: false },
  "~standard": {
    version: 1, vendor: "t",
    validate: (v) => {
      if (typeof v !== "object" || v === null) return { issues: [{ message: "expected object" }] };
      if (v.id === undefined) return { issues: [{ message: "missing id" }] };
      if (v.status !== undefined && typeof v.status !== "string") return { issues: [{ message: "status must be string" }] };
      return { value: { id: v.id, ...(v.status === undefined ? {} : { status: v.status }) } };
    },
  },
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
  })
  .mutate("updateTask", {
    args: argsSchema,
    readScope: "tasks",
    writeScope: (a) => ({ status: a.status }),
    targetKey: (a) => a.id,
    requireOpId: true,
    run: async ({ args, cas }) => {
      const t = tasks.get(args.id);
      if (!t) return { kind: "rejected", code: "NOT_FOUND", message: "no such task", retryable: false };
      if (cas !== null && cas !== backend.cas) return { kind: "cas_conflict", actualCas: backend.cas, entities: [t] };
      t.status = args.status; backend.cas = "v2";
      return { kind: "committed", cas: backend.cas, entities: [t] };
    },
    reconcile: async () => null,
  });

const inv = (sync, args = {}, command = "tasks") =>
  app.invoke({ command, args, sync, traceId: "repro-plan", headers: {} });

const cold = await inv({});
if (cold.outcome !== "OK" || !cold.frame?.token) {
  console.log("PRE-COND-FAIL: cold query did not yield a token:", cold.outcome, JSON.stringify(cold.error));
  process.exit(1);
}

const plan = await inv({ plan: true, ifState: cold.frame.token }, { id: "task-001", status: "done" }, "updateTask");
console.log("plan outcome:", plan.outcome, "exit:", plan.exitCode, "kind:", plan.frame?.kind, "token:", plan.frame?.token);
console.log("plan text:", JSON.stringify(plan.frame?.text));
console.log("plan json:", JSON.stringify(plan.frame?.json));

// Bug conditions:
//  1) plan path returns OK with a plan frame and precond=ok (so the path itself works), AND
//  2) frame text contains ZERO intended transition lines (no `~ ` / `+ ` / `- ` body lines),
//     while docs/dyffr.architecture.md:203 + demo Turn 4b promise transitions after the header.
const ok1 = plan.outcome === "OK" && plan.exitCode === 0 && plan.frame?.kind === "plan" && plan.frame?.token === null;
const bodyLines = (plan.frame?.text ?? "").split("\n").slice(1).filter((l) => l.trim().length > 0);
const ok2 = bodyLines.length === 0;
const ok3 = /precond=ok/.test(plan.frame?.text ?? "");
const untouched = tasks.get("task-001").status === "open" && backend.cas === "v1";

if (ok1 && ok2 && ok3 && untouched) {
  console.log("REPRODUCED: plan frame is header-only (`? plan precond=ok cas=v1`) with zero intended transition lines on the documented app shape.");
  process.exit(0);
}
console.log("CLEAN:", JSON.stringify({ ok1, ok2, ok3, untouched }));
process.exit(1);
EOF

cd "$TMP/app" || exit 1
npm install --offline >/dev/null 2>&1 || { echo "npm install failed"; exit 1; }
bun probe.mjs
rc=$?
exit $rc
