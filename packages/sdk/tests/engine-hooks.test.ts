import { describe, expect, test } from "bun:test";
import { type EntityRecord, PROTOCOL_VERSION, type TransportInvocationResult } from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import { EmptyFilterSchema, IdArgsSchema, makeThrowingStore } from "../../../scripts/test-helpers";
import { type DriverFetchResult, dyffr } from "../src/index";
import { ITEMS, ItemPolicy, buildHookApp, queryItems } from "./engine-hooks.helpers";
import { TEST_IDENTITY } from "./fixtures";

describe("sdk driver if-none-match cas", () => {
  test("[SDK-001] passes ifNoneMatchCas when tryFrameUnchanged is eligible and NotModified yields =", async () => {
    const { app, casArgs, setFetch } = buildHookApp(undefined);
    const base = await queryItems(app, { format: "compact" }, "sdk1-base");
    expect(base.exitCode).toBe(0);
    const tok = base.frame?.token ?? "";
    setFetch({ notModified: true });
    const sinceRes = await queryItems(app, { since: tok, format: "compact" }, "sdk1-since");
    expect(casArgs().at(-1)).toBe("v1");
    expect(sinceRes.exitCode).toBe(0);
    expect(sinceRes.frame?.text).toBe("=");
  });

  test("[SDK-001] omits ifNoneMatchCas for masked views on an empty cache so live entities arrive", async () => {
    const { app, casArgs, setFetch } = buildHookApp(undefined);
    const base = await queryItems(app, { format: "compact" }, "sdk2-base");
    const tok = base.frame?.token ?? "";
    expect(casArgs().at(-1)).toBe(undefined);
    const masked = await queryItems(app, { since: tok, fields: ["rev"], format: "compact" }, "sdk2-masked");
    expect(casArgs().at(-1)).toBe(undefined);
    expect(masked.exitCode).toBe(0);
    expect(masked.frame?.text).toContain("i-1");
    expect(masked.frame?.text).not.toBe("=");
    setFetch({ notModified: true });
  });

  test("[SDK-001] re-slices changed fields/budget from a warm cache without refetching", async () => {
    const store = createMemoryStore();
    const { app, casArgs, setFetch } = buildHookApp(store);
    const base = await queryItems(app, { format: "compact" }, "sdk3-base");
    expect(base.exitCode).toBe(0);
    const tok = base.frame?.token ?? "";
    setFetch({ notModified: true });
    const resliced = await queryItems(app, { since: tok, fields: ["rev"], budget: 1, format: "compact" }, "sdk3-reslice");
    expect(casArgs().at(-1)).toBe("v1");
    expect(resliced.exitCode).toBe(0);
    expect(resliced.frame === undefined).toBe(false);
    expect(casArgs().length).toBe(2);
    const coldTok = await queryItems(app, { since: tok, format: "compact" }, "sdk3-plain");
    expect(coldTok.frame?.text).toBe("=");
  });

  test("[MERKLE-004] mismatched --have never returns '=' via NotModified shortcut when CAS matches", async () => {
    const store = createMemoryStore();
    const app = dyffr
      .app({ name: "have-cas-app", version: PROTOCOL_VERSION, store })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async (params) => (params.ifNoneMatchCas === "v1" ? { notModified: true } : { entities: ITEMS, cas: "v1" }),
      });
    const base = await queryItems(app, { format: "compact" }, "have-base");
    const tok = base.frame?.token ?? "";
    const healed = await queryItems(app, { since: tok, have: "dead0000:0", format: "compact" }, "have-mismatch");
    expect(healed.exitCode).toBe(0);
    expect(healed.frame?.kind).toBe("snapshot");
    expect(healed.frame?.text).not.toBe("=");
    expect(healed.frame?.text).toContain("i-1");
  });

  test("[CODEC-017] windowed --since delta rotates State on off-window upstream delete without spurious '< N'", async () => {
    const store = createMemoryStore();
    let live: DriverFetchResult<EntityRecord> = {
      entities: [
        { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
        { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
        { id: "i-3", rev: "r1", etaMin: 60, status: "open" },
      ],
      cas: "v1",
    };
    const app = dyffr
      .app({ name: "win-up-app", version: PROTOCOL_VERSION, store })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async () => live,
      });
    const t0 = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "win-up-0");
    expect(t0.exitCode).toBe(0);
    const tok0 = t0.frame?.token ?? "";
    const prevState = parseToken(tok0).state;
    live = {
      entities: [
        { id: "i-1", rev: "r2", etaMin: 30, status: "open" },
        { id: "i-2", rev: "r2", etaMin: 45, status: "open" },
      ],
      cas: "v2",
    };
    const d1 = await queryItems(app, { since: tok0, fields: ["status"], budget: 1, format: "compact" }, "win-up-1");
    expect(d1.exitCode).toBe(0);
    expect(d1.frame?.kind).toBe("delta");
    expect(parseToken(d1.frame?.token ?? "").state).not.toBe(prevState);
    expect(d1.frame?.text).not.toMatch(/^< /m);
    expect(d1.frame?.text).toContain("1/2");
    live = {
      entities: [
        { id: "i-1", rev: "r3", etaMin: 30, status: "packed" },
        { id: "i-2", rev: "r3", etaMin: 45, status: "open" },
      ],
      cas: "v3",
    };
    const d2 = await queryItems(app, { since: d1.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" }, "win-up-2");
    expect(d2.exitCode).toBe(0);
    expect(d2.frame?.text).toContain("i-1");
    expect(d2.frame?.text).toContain('status="packed"');
    expect(d2.frame?.text).not.toMatch(/^< /m);
  });

  test("[MCP-005] uncaught driver fetch/run and store adapter exceptions return ERROR outcome", async () => {
    const badStore = makeThrowingStore();
    const caught = async (
      run: () => Promise<TransportInvocationResult>,
    ): Promise<{ threw: Error; result: TransportInvocationResult | null }> => {
      try {
        return { threw: new TypeError("unreachable"), result: await run() };
      } catch (err) {
        if (err instanceof Error) return { threw: err, result: null };
        throw new TypeError("non-Error rejection");
      }
    };

    const storeThrowApp = dyffr
      .app({ name: "err-store-app", version: PROTOCOL_VERSION, store: badStore })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async () => ({ entities: ITEMS, cas: "v1" }),
      });
    const qStore = await caught(() => queryItems(storeThrowApp, {}, "err-store"));
    expect(qStore.threw.message).toBe("unreachable");
    expect(qStore.result?.outcome).toBe("ERROR");
    expect(qStore.result?.exitCode).toBe(1);

    const fetchThrowApp = dyffr
      .app({ name: "err-fetch-app", version: PROTOCOL_VERSION, store: badStore })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        resolveScopeMeta: async () => null,
        fetch: async () => {
          throw new Error("backend 503");
        },
      })
      .mutate("patchItem", {
        args: IdArgsSchema,
        readScope: "items",
        writeScope: () => ({}),
        targetKey: (a: EntityRecord) => String(a["id"]),
        run: async () => {
          throw new Error("run 503");
        },
      });
    const qFetch = await caught(() => queryItems(fetchThrowApp, {}, "err-fetch"));
    expect(qFetch.threw.message).toBe("unreachable");
    expect(qFetch.result?.outcome).toBe("ERROR");
    expect(qFetch.result?.exitCode).toBe(1);

    const m = await caught(() =>
      fetchThrowApp.invoke({ command: "patchItem", args: { id: "i-1" }, sync: { opId: "op-err-1" }, traceId: "err-m" }),
    );
    expect(m.threw.message).toBe("unreachable");
    expect(m.result?.outcome).toBe("AMBIGUOUS_COMMIT");
    expect(m.result?.exitCode).toBe(6);
  });
});
