import { describe, expect, test } from "bun:test";
import { CodecError, bindEntityPolicy } from "@dyffr/codec";
import {
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  PROTOCOL_VERSION,
  type StandardSchemaLike,
  type StandardSchemaResult,
  type TransportInvocationResult,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { type IdArgs, IdArgsSchema, captureThrown, expectRejection } from "../../../scripts/test-helpers";
import { withTempDir } from "../../../scripts/test-invariants";
import { Store, dyffr } from "../src/index";

const EdgePolicy = bindEntityPolicy<EntityRecord>("Edge", { key: "id" });

const digestOf = (seed: string): string => encodeBase64Url(encodeUtf8(seed.padEnd(16, "0").slice(0, 16)));

const EdgeFilters: JsonSchemaSpec<{ readonly mode?: string | undefined }> = {
  type: "object",
  properties: { mode: { type: "string" } },
  decode: (v: JsonObject): StandardSchemaResult<{ readonly mode?: string | undefined }> =>
    v["mode"] === "full" ? { value: { mode: "full" } } : { issues: [{ message: "mode must be full", path: ["mode"] }] },
};

async function expectConflict(result: Promise<TransportInvocationResult>, code: string): Promise<TransportInvocationResult> {
  const res = await result;
  expect(res.error?.code).toBe(code);
  return res;
}

describe("sdk store factory", () => {
  test("[AXIOM-001] auto lazily wires fs baselines, intents, and crypto round the same store", async () => {
    await withTempDir(async (dir) => {
      const bundle = Store.auto("edge-app", { cacheDir: `${dir}/cache`, stateDir: `${dir}/state` });
      const entry = {
        protocolVer: PROTOCOL_VERSION,
        scope: "edge-scope",
        stateDigest: digestOf("edge-digest-16"),
        cas: "v3",
        entities: [{ id: "e-1", kind: "std" }],
      };
      await bundle.baselines.putBaseline(entry);
      const fetched = await bundle.baselines.getBaseline(PROTOCOL_VERSION, "edge-scope", digestOf("edge-digest-16"));
      expect(fetched?.cas).toBe("v3");
      expect(fetched?.entities).toStrictEqual([{ id: "e-1", kind: "std" }]);
      await bundle.baselines.putScopeMeta(PROTOCOL_VERSION, "edge-scope", {
        scope: "edge-scope",
        command: "edges",
        canonical_filters: {},
        authz_identity: "authz-e",
        schema_hash: "hash-e",
        known_fields: { dE1: ["id"] },
      });
      const meta = await bundle.baselines.getScopeMeta(PROTOCOL_VERSION, "edge-scope");
      expect(meta?.command).toBe("edges");
      const sweep = bundle.baselines.sweep;
      if (sweep === undefined) throw new TypeError("fs sweep required");
      expect(await sweep(1024, 1000)).toBe(0);
      const intents = bundle.intents;
      if (intents === null) throw new TypeError("fs intents required");
      const inserted = await intents.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope: "edge-scope",
        opId: "op-e1",
        status: "PENDING",
        expectedCas: null,
        leaseExpiresAtMs: Date.now() + 5000,
      });
      expect(inserted).toBe(true);
      const pending = await intents.getIntent(PROTOCOL_VERSION, "edge-scope", "op-e1");
      expect(pending?.status).toBe("PENDING");
      await intents.finalizeIntent(PROTOCOL_VERSION, "edge-scope", "op-e1", { status: "COMMITTED" });
      const finalized = await intents.getIntent(PROTOCOL_VERSION, "edge-scope", "op-e1");
      expect(finalized?.status).toBe("COMMITTED");
      const digest = bundle.crypto.hmac("value", "path");
      expect(digest).toBe(bundle.crypto.hmac("value", "path"));
      expect(digest).toBe(bundle.crypto.hmac("value", "path").slice(0, digest.length));
      const versioned = bundle.crypto.versionId?.("value") ?? "";
      expect(versioned).toBe(bundle.crypto.hmac("value"));
      expect(versioned.length).toBeGreaterThan(0);
      expect(digest === bundle.crypto.hmac("value", "other")).toBe(false);
      const again = Store.auto("edge-app", { cacheDir: `${dir}/cache`, stateDir: `${dir}/state` });
      const cached = await again.baselines.getBaseline(PROTOCOL_VERSION, "edge-scope", digestOf("edge-digest-16"));
      expect(cached?.cas).toBe("v3");
    });
  });

  test("fs and memory factories expose equivalent baseline operations", async () => {
    await withTempDir(async (dir) => {
      const fsBundle = Store.fs({ binName: "edge-fs", cacheDir: `${dir}/cache`, stateDir: `${dir}/state` });
      const memBundle = Store.memory({ withIntents: false });
      for (const bundle of [fsBundle, memBundle]) {
        const sweep = bundle.baselines.sweep;
        if (sweep !== undefined) await sweep(1024, 1000);
        await bundle.baselines.putBaseline({
          protocolVer: PROTOCOL_VERSION,
          scope: "plain-scope",
          stateDigest: digestOf("plain-digest-16"),
          cas: "v1",
          entities: [],
        });
        const hit = await bundle.baselines.getBaseline(PROTOCOL_VERSION, "plain-scope", digestOf("plain-digest-16"));
        expect(hit?.cas).toBe("v1");
        expect(await bundle.baselines.getBaseline(PROTOCOL_VERSION, "missing-scope", digestOf("plain-digest-16"))).toBe(null);
        expect(await bundle.baselines.getScopeMeta(PROTOCOL_VERSION, "plain-scope")).toBe(null);
      }
      expect(memBundle.intents).toBe(null);
    });
  });
});

describe("sdk app builder edges", () => {
  test("reports unknown commands without invoking pipelines", async () => {
    const app = dyffr.app({ name: "edge-app", version: PROTOCOL_VERSION, capabilities: { wal: false } });
    const res = await app.invoke({ command: "doesNotExist", args: {}, sync: {}, traceId: "tr-unknown" });
    expect(res.outcome).toBe("ERROR");
    expect(res.exitCode).toBe(1);
    expect(res.error?.code).toBe("UNKNOWN_COMMAND");
    expect(res.error?.hint ?? "").toBe("Unknown command: doesNotExist");
  });

  test("refuses mutations that need op-id when WAL capability is off", () => {
    const build = (): unknown =>
      dyffr
        .app({ name: "edge-app", version: PROTOCOL_VERSION, capabilities: { wal: false } })
        .entity(EdgePolicy)
        .mutate("patchEdge", {
          args: IdArgsSchema,
          readScope: "edges",
          writeScope: () => ({}),
          targetKey: (a: IdArgs) => a.id,
          requireOpId: true,
          run: async () => ({ kind: "committed", cas: "v1", entities: [] }),
        });
    const thrown = captureThrown(build);
    expect(thrown instanceof CodecError).toBe(true);
    expect((thrown as CodecError).code).toBe("INVALID_POLICY");
    expect((thrown as Error).message).toContain("op-id");
  });

  test("rejects invocations before an authz handler is configured", async () => {
    const app = dyffr
      .app({ name: "edge-authz", version: PROTOCOL_VERSION })
      .entity(EdgePolicy)
      .query("edges", {
        filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
        fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
      });
    const err = await expectRejection(() => app.invoke({ command: "edges", args: {}, sync: {}, traceId: "tr-authz" }));
    expect(err instanceof CodecError).toBe(true);
    expect((err as Error).message).toContain("authz handler not configured");
    expect((err as CodecError).code).toBe("UNAUTHENTICATED");
  });

  test("surfaces filter decode failures as INVALID_ARGS with a scope hint", async () => {
    const app = dyffr
      .app({ name: "edge-filters", version: PROTOCOL_VERSION, capabilities: { wal: false } })
      .authz(async () => ({ principal: "p-edge", scope: "ops" }))
      .entity(EdgePolicy)
      .query("edges", {
        filters: EdgeFilters,
        fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
      })
      .mutate("patchEdge", {
        args: IdArgsSchema,
        readScope: "edges",
        writeScope: () => ({}),
        targetKey: (a: IdArgs) => a.id,
        run: async () => ({ kind: "committed", cas: "v2", entities: [] }),
      });
    const res = await expectConflict(
      app.invoke({ command: "patchEdge", args: { id: "e-1" }, sync: {}, traceId: "tr-filters" }),
      "INVALID_ARGS",
    );
    expect(res.error?.hint ?? "").toContain("requires filters");
  });

  test("[SDK-007] accepts spec-conformant @standard-schema/v1 filters without optional jsonSchema property", async () => {
    const specOnlyFilters: StandardSchemaLike<JsonObject> = {
      "~standard": {
        version: 1,
        vendor: "legacy-api",
        validate: (value) => ({ value: typeof value === "object" && value !== null ? (value as JsonObject) : {} }),
      },
    };
    const app = dyffr
      .app({ name: "std-only", version: PROTOCOL_VERSION, capabilities: { wal: false } })
      .authz(async () => ({ principal: "p-std", scope: "ops" }))
      .entity(EdgePolicy)
      .query("edges", {
        filters: specOnlyFilters,
        fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
      })
      .mutate("patchEdge", {
        args: specOnlyFilters,
        readScope: "edges",
        writeScope: () => ({}),
        targetKey: (a) => String(a["id"] ?? "e-1"),
        run: async () => ({ kind: "committed", cas: "v2", entities: [{ id: "e-1" }] }),
      });
    const res = await app.invoke({ command: "edges", args: {}, sync: { format: "compact" }, traceId: "tr-std-only" });
    expect(res.outcome).toBe("OK");
    expect(res.exitCode).toBe(0);
    expect(app.commands.every((c) => typeof c.inputSchema === "object" && c.inputSchema !== null)).toBe(true);
    const mut = await app.invoke({
      command: "patchEdge",
      args: { id: "e-1" },
      sync: { ifState: res.frame?.token ?? "" },
      traceId: "tr-std-mut",
    });
    expect(mut.outcome === "OK" && mut.exitCode === 0).toBe(true);
  });
});
