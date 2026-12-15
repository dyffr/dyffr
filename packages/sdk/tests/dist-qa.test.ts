import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { EmptyFilterSchema, makeEntityArgsSchema } from "../../../scripts/test-helpers";
import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";

const pkgsDir = join(import.meta.dir, "../..");

function distEntryUrl(pkg: string): string {
  const p = join(pkgsDir, pkg, "dist/index.js");
  expect(existsSync(p)).toBe(true);
  return pathToFileURL(p).href;
}

describe("packaged dist bundle smoke & linkage", () => {
  test("[DIST-003] [DIST-004] [DIST-005] [DIST-006] compiled dist bundles link codec, viewsig, and sdk end-to-end", async () => {
    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");

    const closedPolicy = codecDist.bindEntityPolicy("Order", {
      key: "id",
      volatile: ["etaMin"],
      knownPaths: ["id", "customer", "status", "etaMin"],
    } as Parameters<typeof codecDist.bindEntityPolicy>[1]);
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

    await withTempDir(async (dir) => {
      let status = "pending";
      let rev = 1;
      const app = sdkDist.dyffr
        .app({
          name: "dist-smoke",
          version: PROTOCOL_VERSION,
          store: sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }),
        })
        .authz(async () => ({ principal: "p", scope: "s" }))
        .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
        .query("orders", {
          filters: EmptyFilterSchema,
          fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
        })
        .mutate("updateOrder", {
          args: makeEntityArgsSchema(["status"]),
          readScope: "orders",
          writeScope: (a) => ({ status: a["status"] }),
          targetKey: (a) => String(a["id"]),
          requireOpId: true,
          run: async ({ args }) => {
            status = String(args["status"] ?? "packed");
            rev += 1;
            return { kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` } as const;
          },
        });
      const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "d1" });
      const mut = await app.invoke({
        command: "updateOrder",
        args: { id: "ord-001", status: "packed" },
        sync: { opId: "op-dist-1" },
        traceId: "d2",
      });
      expect(mut.outcome === "OK" && mut.exitCode === 0).toBe(true);
      const q2 = await app.invoke({
        command: "orders",
        args: {},
        sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" },
        traceId: "d3",
      });
      expect(q2.frame?.kind === "delta" && (q2.frame?.text ?? "").includes("~ ord-001 /status:")).toBe(true);
      const casThrow = await app.invoke({
        command: "updateOrder",
        args: { id: "ord-001", status: "shipped" },
        sync: { ifState: q1.frame?.token ?? "", opId: "op-dist-2" },
        traceId: "d4",
      });
      expect(casThrow.outcome === "CONFLICT" && casThrow.error?.code === "CAS_CONFLICT").toBe(true);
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
