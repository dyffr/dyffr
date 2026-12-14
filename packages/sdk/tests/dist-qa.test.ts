import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type EntityRecord, type JsonObject, type JsonSchemaSpec, PROTOCOL_VERSION, type StandardSchemaResult } from "@dyffr/contracts";
import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";

const pkgsDir = join(import.meta.dir, "../..");

function distEntryUrl(pkg: string): string {
  const p = join(pkgsDir, pkg, "dist/index.js");
  expect(existsSync(p)).toBe(true);
  return pathToFileURL(p).href;
}

const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
  type: "object",
  properties: {},
  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
};

describe("packaged dist QA regressions", () => {
  test("[DIST-003] compiled dist @dyffr/codec and @dyffr/sdk emit ~ transition deltas on upstream changes", async () => {
    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
    const policy = codecDist.bindEntityPolicy("Order", {
      key: "id",
      identity: ["customer", "tier"],
      volatile: ["etaMin", "updatedAt"],
      secret: ["cardToken"],
      noise: ["reqId"],
      keyedMaps: { items: "sku" },
    });
    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:test" } });
    const e1: EntityRecord = { id: "o1", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 1, cardToken: "t1" };
    const e2: EntityRecord = { ...e1, status: "shipped" };
    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
    const st1 = codec.hashState(PROTOCOL_VERSION, [e1]);
    const delta = codec.frame({
      scope,
      prev: { state: st1, cas: "v1", entities: [e1], viewSig: null },
      curr: { state: codec.hashState(PROTOCOL_VERSION, [e2]), cas: "v2", entities: [e2] },
      view: { fields: ["status"] },
    });
    expect(delta.kind).toBe("delta");
    expect(delta.text).toContain('~ o1 /status: "pending"→"shipped"');

    let status = "pending";
    let rev = 1;
    const app = sdkDist.dyffr
      .app({ name: "dist-delta", version: PROTOCOL_VERSION, store: sdkDist.Store.memory() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
      .query("orders", {
        filters: EmptyFilterSchema,
        fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
      });
    const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "dd-1" });
    status = "shipped";
    rev = 2;
    const q2 = await app.invoke({
      command: "orders",
      args: {},
      sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" },
      traceId: "dd-2",
    });
    expect(q2.frame?.kind).toBe("delta");
    expect(q2.frame?.text ?? "").toContain("~ ord-001 /status:");
  });

  test("[DIST-004] compiled dist @dyffr/sdk first mutation commits and returns exit 0 frame without walRes crash", async () => {
    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
      type: "object",
      properties: { id: { type: "string" }, status: { type: "string" } },
      required: ["id"],
      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
    };
    await withTempDir(async (dir) => {
      for (const store of [
        sdkDist.Store.memory(),
        sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }),
      ] as const) {
        let status = "pending";
        let rev = 1;
        const app = sdkDist.dyffr
          .app({ name: "dist-mut", version: PROTOCOL_VERSION, store })
          .authz(async () => ({ principal: "p", scope: "s" }))
          .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
          .query("orders", {
            filters: EmptyFilterSchema,
            fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
          })
          .mutate("updateOrder", {
            args: TaskArgs,
            readScope: "orders",
            writeScope: (a) => ({ status: a["status"] }),
            targetKey: (a) => String(a["id"]),
            requireOpId: true,
            run: async ({ args }) => {
              status = String(args["status"] ?? "packed");
              rev += 1;
              return { kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` } as const;
            },
            reconcile: async () =>
              ({ kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }) as const,
          });
        const first = await app.invoke({
          command: "updateOrder",
          args: { id: "ord-001", status: "packed" },
          sync: { opId: "op-dist-first" },
          traceId: "df-1",
        });
        expect(first.outcome).toBe("OK");
        expect(first.exitCode).toBe(0);
      }
    });
  });

  test("[DIST-005] compiled dist @dyffr/codec + @dyffr/viewsig handle closed knownPaths without UNKNOWN_FIELDS_DIGEST", async () => {
    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
    const configWithKnown = JSON.parse(
      JSON.stringify({
        key: "id",
        volatile: ["etaMin"],
        knownPaths: ["id", "customer", "status", "etaMin"],
      }),
    ) as Parameters<typeof codecDist.bindEntityPolicy>[1];
    const policy = codecDist.bindEntityPolicy("Order", configWithKnown);
    expect(codecDist.exportPolicyIr(policy).isClosedSchema).toBe(true);
    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:x" } });
    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
    const snap = codec.frame({
      scope,
      prev: null,
      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
      view: { fields: ["status"] },
    });
    const tok = viewsigDist.parseToken(snap.token ?? "");
    expect(() =>
      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true }),
    ).not.toThrow();
    expect(() =>
      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true }),
    ).toThrow(/masked/i);
  });

  test("[DIST-006] [DIST-007] [DIST-008] compiled dist @dyffr/sdk maps driver CAS throw, volatile rotation, and priority guard", async () => {
    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
      type: "object",
      properties: { id: { type: "string" }, status: { type: "string" } },
      required: ["id"],
      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
    };
    let rows: EntityRecord[] = [
      { id: "tsk-001", shift: "night", status: "pending", site: { bay: "bay-padding-1" }, updatedAt: "u1" },
      { id: "bulk-01", shift: "day", status: "pending", site: { bay: "bay-padding-2" }, updatedAt: "u1" },
    ];
    let rev = 1;
    const app = sdkDist.dyffr
      .app({ name: "dist-guards", version: PROTOCOL_VERSION, store: sdkDist.Store.memory() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(sdkDist.dyffr.bind("Task", { key: "id", identity: ["shift"], volatile: ["updatedAt"] }))
      .query("tasks", {
        filters: EmptyFilterSchema,
        priority: (t) => (t["shift"] === "night" ? 0 : 1),
        fetch: async () => ({ entities: rows, cas: `v${String(rev)}` }),
      })
      .mutate("updateTask", {
        args: TaskArgs,
        readScope: "tasks",
        writeScope: (a) => ({ status: a["status"] }),
        targetKey: (a) => String(a["id"]),
        requireOpId: true,
        run: async ({ cas }) => {
          if (cas !== `v${String(rev)}`) {
            const err = new Error("cas") as Error & { code: string; actual: string };
            err.code = "CAS_CONFLICT";
            err.actual = `v${String(rev)}`;
            throw err;
          }
          rev += 1;
          return { kind: "committed", entities: rows, cas: `v${String(rev)}` } as const;
        },
      });

    const winCutTsk = await app.invoke({ command: "tasks", args: {}, sync: { budget: 1, format: "compact" }, traceId: "dg-1" });
    const blindWrite = await app.invoke({
      command: "updateTask",
      args: { id: "bulk-01", status: "staged" },
      sync: { ifState: winCutTsk.frame?.token ?? "", opId: "op-dg-blind" },
      traceId: "dg-2",
    });
    expect(blindWrite.exitCode).toBe(4);
    expect(blindWrite.error?.code).toBe("HIDDEN_TARGET");

    const staleTok = winCutTsk.frame?.token ?? "";
    rev = 2;
    const casThrow = await app.invoke({
      command: "updateTask",
      args: { id: "tsk-001", status: "packed" },
      sync: { ifState: staleTok, opId: "op-dg-cas" },
      traceId: "dg-3",
    });
    expect(casThrow.outcome).toBe("CONFLICT");
    expect(casThrow.exitCode).toBe(4);
    expect(casThrow.error?.code).toBe("CAS_CONFLICT");

    const full = await app.invoke({
      command: "tasks",
      args: {},
      sync: { fields: ["status"], budget: 75, format: "compact" },
      traceId: "dg-4",
    });
    rows = rows.map((r) => ({ ...r, updatedAt: "u2" }));
    rev = 3;
    const volPoll = await app.invoke({
      command: "tasks",
      args: {},
      sync: { since: full.frame?.token ?? "", fields: ["status"], budget: 75, format: "compact" },
      traceId: "dg-5",
    });
    expect(volPoll.frame?.text).toBe("=:v3");
  });

  test("[DIST-009] [DIST-010] Node-supported dist bundles import cleanly and dist .d.ts relative imports end in .js", async () => {
    const nodeBin = Bun.which("node");
    expect(nodeBin).not.toBeNull();
    if (nodeBin === null) return;
    for (const nodePkg of ["contracts", "viewsig", "codec", "merkle", "cli"] as const) {
      const url = distEntryUrl(nodePkg);
      const res = await spawnCliWithOptions(
        [nodeBin, "-e", `import(${JSON.stringify(url)}).then((m)=>{if(Object.keys(m).length===0)process.exit(2);})`],
        { timeoutMs: 5000 },
      );
      expect(res.exitCode).toBe(0);
    }

    const specRe = /\bfrom\s+["'](\.[^"']+)["']/g;
    for (const pkg of ["contracts", "viewsig", "codec", "merkle", "store", "store-redis", "store-s3", "wal", "gate", "cli", "mcp", "sdk"]) {
      const distDir = join(pkgsDir, pkg, "dist");
      expect(existsSync(distDir)).toBe(true);
      const files = readdirSync(distDir, { recursive: true })
        .map((f) => String(f))
        .filter((f) => f.endsWith(".d.ts"));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const content = readFileSync(join(distDir, file), "utf8");
        for (const match of content.matchAll(specRe)) {
          const spec = match[1] ?? "";
          expect(/\.(?:js|mjs|cjs)$/.test(spec)).toBe(true);
        }
      }
    }
  });
});
