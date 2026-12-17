import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type JsonObject, PROTOCOL_VERSION, type StandardSchemaLike } from "@dyffr/contracts";
import { EmptyFilterSchema, makeEntityArgsSchema } from "../../../scripts/test-helpers";
import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";

const pkgsDir = join(import.meta.dir, "../..");

function distEntryUrl(pkg: string): string {
  const p = join(pkgsDir, pkg, "dist/index.js");
  expect(existsSync(p)).toBe(true);
  return pathToFileURL(p).href;
}

describe("packaged dist bundle smoke & linkage", () => {
  test("[DIST-003] [DIST-004] [DIST-005] [DIST-006] [DIST-007] [DIST-008] compiled dist bundles link codec, viewsig, and sdk end-to-end", async () => {
    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
    const cliDist = (await import(distEntryUrl("cli"))) as typeof import("@dyffr/cli");

    const closedPolicy = codecDist.bindEntityPolicy("Order", {
      key: "id",
      volatile: ["etaMin"],
      knownPaths: ["id", "customer", "status", "etaMin"],
    });
    expect(codecDist.exportPolicyIr(closedPolicy).isClosedSchema).toBe(true);
    const codec = codecDist.createCodec(closedPolicy, { crypto: { hmac: () => "hmac:x" } });
    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
    const snap = codec.frame({
      scope: codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash),
      prev: null,
      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
      view: { fields: ["status"] },
    });
    const tok = viewsigDist.parseToken(snap.token ?? "");
    expect(() =>
      viewsigDist.assertVisible(closedPolicy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true }),
    ).not.toThrow();
    expect(() =>
      viewsigDist.assertVisible(closedPolicy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true }),
    ).toThrow(/masked/i);

    const openPolicy = codecDist.bindEntityPolicy("Order", {
      key: "id",
      identity: ["customer", "tier"],
      volatile: ["etaMin", "updatedAt"],
      secret: ["cardToken"],
      noise: ["reqId"],
      keyedMaps: { items: "sku" },
    });
    const openCodec = codecDist.createCodec(openPolicy, { crypto: { hmac: () => "hmac:x" } });
    const openScope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, openCodec.schemaHash);
    const o1 = {
      id: "o1",
      customer: "alice",
      tier: "vip",
      status: "pending",
      etaMin: 25,
      updatedAt: 111,
      cardToken: "t1",
      items: { "sku-9": { qty: 1, price: 50 } },
    };
    const o1b = { ...o1, status: "shipped" };
    const openDelta = openCodec.frame({
      scope: openScope,
      prev: { state: openCodec.hashState(PROTOCOL_VERSION, [o1]), cas: "v1", entities: [o1], viewSig: null },
      curr: { state: openCodec.hashState(PROTOCOL_VERSION, [o1b]), cas: "v2", entities: [o1b], upstreamTruncated: false },
      view: { fields: ["status", "items"] },
    });
    expect(openDelta.kind).toBe("delta");
    expect(openDelta.text).toContain('~ o1 /status: "pending"→"shipped"');

    await withTempDir(async (dir) => {
      const specOnlyFilters: StandardSchemaLike<JsonObject> = {
        "~standard": {
          version: 1 as const,
          vendor: "spec-only",
          validate: (value) => ({
            value: typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {},
          }),
        },
      };
      for (const [idx, store] of [
        sdkDist.Store.memory({ binName: "dist-mem" }),
        sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }),
      ].entries()) {
        let status = "pending";
        let rev = 1;
        let runs = 0;
        let throwCas = false;
        const app = sdkDist.dyffr
          .app({ name: `dist-smoke-${String(idx)}`, version: PROTOCOL_VERSION, store })
          .authz(async () => ({ principal: "p", scope: "s" }))
          .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"], keyedMaps: { items: "sku" } }))
          .query("orders", {
            filters: idx === 0 ? specOnlyFilters : EmptyFilterSchema,
            fetch: async () => ({
              entities: [{ id: "ord-001", status, etaMin: 10, items: { "sku-9": { qty: 1, price: 50 } } }],
              cas: `v${String(rev)}`,
            }),
          })
          .mutate("updateOrder", {
            args: makeEntityArgsSchema(["status"]),
            readScope: "orders",
            writeScope: (a) => ({ status: a["status"] }),
            targetKey: (a) => String(a["id"]),
            requireOpId: true,
            reconcile: async () => null,
            run: async ({ args }) => {
              if (throwCas) {
                throw Object.assign(new Error("cas mismatch"), { code: "CAS_CONFLICT", actual: `v${String(rev)}` });
              }
              runs += 1;
              status = String(args["status"] ?? "packed");
              rev += 1;
              return {
                kind: "committed",
                entities: [{ id: "ord-001", status, etaMin: 10, items: { "sku-9": { qty: 1, price: 50 } } }],
                cas: `v${String(rev)}`,
              } as const;
            },
          });
        const q1 = await app.invoke({
          command: "orders",
          args: {},
          sync: { fields: ["status", "items"], budget: 75, format: "compact" },
          traceId: "d1",
        });
        expect(q1.outcome).toBe("OK");
        const mut = await app.invoke({
          command: "updateOrder",
          args: { id: "ord-001", status: "packed" },
          sync: { opId: "op-dist-1" },
          traceId: "d2",
        });
        expect(mut.outcome === "OK" && mut.exitCode === 0).toBe(true);
        const replay = await app.invoke({
          command: "updateOrder",
          args: { id: "ord-001", status: "packed" },
          sync: { opId: "op-dist-1" },
          traceId: "d2b",
        });
        expect(replay.outcome === "OK" && runs === 1).toBe(true);
        const q2 = await app.invoke({
          command: "orders",
          args: {},
          sync: { since: q1.frame?.token ?? "", fields: ["status", "items"], budget: 75, format: "compact" },
          traceId: "d3",
        });
        expect(q2.frame?.kind === "delta" && (q2.frame?.text ?? "").includes("~ ord-001 /status:")).toBe(true);
        status = "shipped";
        rev += 1;
        throwCas = true;
        const drvCas = await app.invoke({
          command: "updateOrder",
          args: { id: "ord-001", status: "canceled" },
          sync: { ifState: q2.frame?.token ?? "", opId: "op-dist-2" },
          traceId: "d4",
        });
        expect(drvCas.outcome === "CONFLICT" && drvCas.exitCode === 4).toBe(true);
        expect(
          drvCas.error?.code === "CAS_CONFLICT" && drvCas.error?.retryable === true && drvCas.error?.actual === `v${String(rev)}`,
        ).toBe(true);
        expect(drvCas.frame?.kind === "delta" && (drvCas.frame?.text ?? "").includes("~ ord-001 /status:")).toBe(true);
        const badFields = await app.invoke({
          command: "orders",
          args: {},
          sync: JSON.parse('{"fields":"status"}') as Parameters<typeof app.invoke>[0]["sync"],
          traceId: "d5",
        });
        expect(badFields.outcome === "ERROR" && badFields.exitCode === 1).toBe(true);

        if (idx === 0) {
          const chunks: string[] = [];
          const origWrite = process.stdout.write;
          process.stdout.write = ((chunk: string) => {
            chunks.push(String(chunk));
            return true;
          }) as typeof process.stdout.write;
          try {
            expect(await cliDist.serveCli(app, { argv: ["orders"], isTty: true })).toBe(0);
          } finally {
            process.stdout.write = origWrite;
          }
          expect(chunks.join("")).toContain("\u001b[");
        }
      }
    });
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
