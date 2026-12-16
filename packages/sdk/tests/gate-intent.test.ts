import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bindEntityPolicy } from "@dyffr/codec";
import { type AuthzIdentity, type EntityRecord, PROTOCOL_VERSION, type TransportApp } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { EmptyFilterSchema, IdArgsSchema } from "../../../scripts/test-helpers";
import { type DriverFetchResult, dyffr } from "../src/index";

const TaskPolicy = bindEntityPolicy<EntityRecord>("Task", { key: "id", volatile: ["updatedAt"] }, ["id", "etaMin", "status", "updatedAt"]);

const TASK_PENDING: readonly EntityRecord[] = [{ id: "t-1", etaMin: 20, status: "pending", updatedAt: "u1" }];

const TASK_ETA_MOVED: readonly EntityRecord[] = [{ id: "t-1", etaMin: 12, status: "pending", updatedAt: "u1" }];

const IDENTITY: AuthzIdentity = { principal: "p-gate", scope: "gate-scope" };

function buildGateApp(): {
  readonly app: TransportApp;
  setLive(next: DriverFetchResult<EntityRecord>): void;
  commitCount(): number;
} {
  let live: DriverFetchResult<EntityRecord> = { entities: TASK_PENDING, cas: "v3" };
  let commits = 0;
  const app = dyffr
    .app({ name: "gate-app", version: PROTOCOL_VERSION })
    .authz(async () => IDENTITY)
    .entity(TaskPolicy)
    .query("tasks", {
      filters: EmptyFilterSchema,
      fetch: async () => live,
    })
    .mutate("bumpTask", {
      args: IdArgsSchema,
      readScope: "tasks",
      writeScope: () => ({}),
      targetKey: (a: EntityRecord) => String(a["id"]),
      run: async ({ cas }) => {
        if (cas !== "v4") {
          return { kind: "cas_conflict", actualCas: "v4", entities: TASK_ETA_MOVED };
        }
        commits += 1;
        return { kind: "committed", cas: "v5", entities: [] };
      },
    });
  return {
    app,
    setLive: (next) => {
      live = next;
    },
    commitCount: () => commits,
  };
}

describe("sdk gate-then-intent composition", () => {
  test("[GATE-004] satisfied --until re-verifies stale --if-state cas and aborts the mutation pre-commit", async () => {
    const gate = buildGateApp();
    const base = await gate.app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "gate-base" });
    expect(base.exitCode).toBe(0);
    const tok = base.frame?.token ?? "";
    expect(tok.split(":")[1]).toContain("v3");
    gate.setLive({ entities: TASK_ETA_MOVED, cas: "v4" });
    const raced = await gate.app.invoke({
      command: "bumpTask",
      args: { id: "t-1" },
      sync: { until: "etaMin <= 15", timeoutMs: 400, ifState: tok, opId: "op-gate-race", format: "compact" },
      traceId: "gate-race",
    });
    expect(raced.outcome).toBe("CONFLICT");
    expect(raced.exitCode).toBe(4);
    expect(raced.error?.code).toBe("CAS_CONFLICT");
    expect(raced.error?.expected).toBe("v3");
    expect(raced.error?.actual).toBe("v4");
    expect(raced.frame?.text ?? "").toContain("t-1");
    expect(raced.frame?.text).toContain("etaMin=12");
    expect(gate.commitCount()).toBe(0);
  });

  test("[GATE-004] gate timeout still wins when --until never converges", async () => {
    const gate = buildGateApp();
    const base = await gate.app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "gate-to-base" });
    const tok = base.frame?.token ?? "";
    const timedOut = await gate.app.invoke({
      command: "bumpTask",
      args: { id: "t-1" },
      sync: { until: "etaMin <= 5", timeoutMs: 30, ifState: tok, opId: "op-gate-to" },
      traceId: "gate-to",
    });
    expect(timedOut.outcome).toBe("GATE_TIMEOUT");
    expect(timedOut.exitCode).toBe(5);
    expect(gate.commitCount()).toBe(0);
  });

  test("[GATE-006] GATE_TIMEOUT frame emits anchored canonical StateDigest usable for subsequent delta --since", async () => {
    const gate = buildGateApp();
    const base = await gate.app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "gate-anchor-base" });
    const realTok = base.frame?.token ?? "";
    const timedOut = await gate.app.invoke({
      command: "bumpTask",
      args: { id: "t-1" },
      sync: { until: "etaMin <= 5", timeoutMs: 30, ifState: realTok, opId: "op-gate-anchor", format: "compact" },
      traceId: "gate-anchor-to",
    });
    expect(timedOut.outcome).toBe("GATE_TIMEOUT");
    const gtTok = timedOut.frame?.token ?? "";
    expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);

    gate.setLive({ entities: TASK_ETA_MOVED, cas: "v4" });
    const afterChange = await gate.app.invoke({
      command: "tasks",
      args: {},
      sync: { since: gtTok, format: "compact" },
      traceId: "gate-anchor-next",
    });
    expect(afterChange.exitCode).toBe(0);
    expect(afterChange.frame?.kind).toBe("delta");
    expect(afterChange.frame?.text ?? "").toContain("~ t-1 /etaMin: 20→12");
  });

  test("[GATE-007] GATE_TIMEOUT latest-observed frame preserves ViewSig field mask without leaking masked attributes", async () => {
    const gate = buildGateApp();
    gate.setLive({
      entities: [...TASK_PENDING, { id: "t-2", etaMin: 99, status: "open", updatedAt: "u1" }],
      cas: "v3",
    });
    const masked = await gate.app.invoke({
      command: "tasks",
      args: {},
      sync: { fields: ["status"], budget: 1, format: "compact" },
      traceId: "gate-mask-base",
    });
    const maskedTok = masked.frame?.token ?? "";
    const timedOut = await gate.app.invoke({
      command: "bumpTask",
      args: { id: "t-1" },
      sync: { until: "etaMin <= 5", timeoutMs: 30, ifState: maskedTok, opId: "op-gate-mask", format: "compact" },
      traceId: "gate-mask-to",
    });
    expect(timedOut.outcome).toBe("GATE_TIMEOUT");
    expect(timedOut.exitCode).toBe(5);
    expect(timedOut.frame?.text ?? "").not.toContain("etaMin=");
    expect(timedOut.frame?.text ?? "").not.toContain("t-2");
    expect(parseToken(timedOut.frame?.token ?? "").viewSig?.fieldsTag).toBe(parseToken(maskedTok).viewSig?.fieldsTag);
    expect(parseToken(timedOut.frame?.token ?? "").viewSig?.cutKey).toBe("t-1");
  });

  test("[GATE-008] docs/dyffr.landing-copy.md Turn 5b aligns with pre-commit gate-before-intent semantics", async () => {
    const docPath = join(import.meta.dir, "../../../docs/dyffr.landing-copy.md");
    expect(existsSync(docPath)).toBe(true);
    const copy = readFileSync(docPath, "utf8");
    const turn5bBlock = copy.slice(copy.indexOf("# 5b."), copy.indexOf("# 5c."));
    expect(turn5bBlock).not.toContain("AMBIGUOUS_COMMIT");
    expect(turn5bBlock).not.toContain("?! op-9");
    expect(turn5bBlock.includes("GATE_TIMEOUT") || turn5bBlock.includes("exit 5")).toBe(true);

    const gate = buildGateApp();
    const unsat = await gate.app.invoke({
      command: "bumpTask",
      args: { id: "t-1" },
      sync: { until: "etaMin <= 5", timeoutMs: 30, opId: "op-turn5b-unsat", format: "compact" },
      traceId: "gate-turn5b-unsat",
    });
    expect(unsat.outcome).toBe("GATE_TIMEOUT");
    expect(unsat.exitCode).toBe(5);
    expect(unsat.frame?.token).not.toBe(null);
    expect(gate.commitCount()).toBe(0);
  });
});
