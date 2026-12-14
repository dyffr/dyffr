import { describe, expect, test } from "bun:test";
import { type CodecInstance, type ViewOptions, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
import {
  type AxisFlags,
  type BaselineEntry,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  PROTOCOL_VERSION,
  type ParsedToken,
  type StandardSchemaResult,
  type TransportInvocationInput,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { formatToken, parseToken } from "@dyffr/viewsig";
import { checkVisibilityAndCas, runPlanMode } from "../src/mutate-pipeline.core";
import type { DriverFetchResult, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";

interface WidgetArgs extends EntityRecord {
  readonly id: string;
}

const WidgetArgsSchema: JsonSchemaSpec<WidgetArgs> = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<WidgetArgs> =>
    typeof v["id"] === "string" && v["id"].length > 0
      ? { value: { id: v["id"] } }
      : { issues: [{ message: "id is required", path: ["id"] }] },
};

const WidgetPolicy = bindEntityPolicy<EntityRecord>("Widget", { key: "id", volatile: ["updatedAt"], secret: ["note"] }, [
  "id",
  "kind",
  "note",
  "updatedAt",
]);

const widgetCrypto = {
  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`${fieldPath ?? ""}|${value}`))}`,
  versionId: (value: string): string => `ver:${encodeBase64Url(encodeUtf8(value))}`,
};

const widgetCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(WidgetPolicy, {
  crypto: widgetCrypto,
  protocolVer: PROTOCOL_VERSION,
});

const WIDGET_A = { id: "w-1", kind: "alpha", note: "secret-a", updatedAt: "t1" };
const WIDGET_B = { id: "w-2", kind: "beta", note: "secret-b", updatedAt: "t2" };

const widgetScope = computeScope(PROTOCOL_VERSION, "putWidget", {}, { principal: "p-widget", scope: "staff" }, widgetCodec.schemaHash);

interface FetchStub {
  readonly acc: RegisteredQueryAccessor;
  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
}

function makeAcc(): FetchStub {
  let result: DriverFetchResult<EntityRecord> | Error = { entities: [WIDGET_A], cas: "v1" };
  const acc: RegisteredQueryAccessor = {
    policy: WidgetPolicy,
    fetch: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    parseFilters: async (raw) => raw,
    hooks: {},
  };
  return {
    acc,
    setFetch: (next) => {
      result = next;
    },
  };
}

function makeCtx(gateDir?: string): PipelineContext<EntityRecord> {
  return {
    config: {
      name: "widgets",
      version: PROTOCOL_VERSION,
      gate: gateDir === undefined ? undefined : { lockDir: gateDir, minBackoffMs: 1, maxBackoffMs: 2 },
    },
    policy: WidgetPolicy,
    authz: async () => ({ principal: "p-widget", scope: "staff" }),
  };
}

function widgetInput(sync: AxisFlags = {}, args: JsonObject = { id: "w-1" }): TransportInvocationInput {
  return { command: "putWidget", args, sync, traceId: "tr-widget" };
}

function frameWidgets(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}) {
  return widgetCodec.frame({
    scope: widgetScope,
    prev: null,
    curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, entities), cas, entities },
    view,
  });
}

function tokenFor(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}): ParsedToken {
  return parseToken(frameWidgets(entities, cas, view).token ?? "");
}

function baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry {
  return {
    protocolVer: PROTOCOL_VERSION,
    scope: widgetScope,
    stateDigest: widgetCodec.hashState(PROTOCOL_VERSION, entities),
    cas,
    entities,
  };
}

const commitEmpty = async (): Promise<{
  readonly kind: "committed";
  readonly cas: string;
  readonly entities: readonly EntityRecord[];
}> => ({
  kind: "committed",
  cas: "v2",
  entities: [],
});

describe("sdk mutate request resolution (companion)", () => {
  test("[VSIG-016] priority window guard obeys (priority, key) order even when lexical key order inverts it", async () => {
    const tskTop = { id: "tsk-001", kind: "night", note: "s1", updatedAt: "t1" };
    const bulkLow = { id: "bulk-01", kind: "day", note: "s2", updatedAt: "t1" };
    const entities = [tskTop, bulkLow];
    const f = makeAcc();
    f.setFetch({ entities, cas: "v1" });
    const prioAcc: RegisteredQueryAccessor = { ...f.acc, priority: (e) => (e["kind"] === "night" ? 0 : 1) };
    const state = widgetCodec.hashState(PROTOCOL_VERSION, entities);
    const base = baselineFor(entities, "v1");

    const cutBulk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "bulk-01", hop: 0 } }));
    const cutTsk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "tsk-001", hop: 0 } }));

    for (const prev of [null, base] as const) {
      const allowHighPrio = await checkVisibilityAndCas(
        makeCtx(),
        prioAcc,
        widgetCodec,
        cutBulk,
        widgetScope,
        {},
        prev,
        "tsk-001",
        [],
        null,
        widgetInput({}, { id: "tsk-001" }),
      );
      expect(allowHighPrio).toBe(null);

      const blockLowPrio = await checkVisibilityAndCas(
        makeCtx(),
        prioAcc,
        widgetCodec,
        cutTsk,
        widgetScope,
        {},
        prev,
        "bulk-01",
        [],
        null,
        widgetInput({}, { id: "bulk-01" }),
      );
      expect(blockLowPrio?.outcome).toBe("CONFLICT");
      expect(blockLowPrio?.exitCode).toBe(4);
      expect(blockLowPrio?.error?.code).toBe("HIDDEN_TARGET");
    }
  });

  test("[VSIG-017] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
    const f = makeAcc();
    const prevEntities = [WIDGET_A, WIDGET_B];
    const currEntities = [
      { ...WIDGET_A, kind: "alpha-v2" },
      { ...WIDGET_B, kind: "beta-secret-v2" },
    ];
    f.setFetch({ entities: currEntities, cas: "v2" });
    const cutFirst = tokenFor(prevEntities, "v1", { fields: ["kind"], budget: 1 });
    const conflict = await checkVisibilityAndCas(
      makeCtx(),
      f.acc,
      widgetCodec,
      cutFirst,
      widgetScope,
      {},
      baselineFor(prevEntities, "v1"),
      "w-1",
      ["kind"],
      null,
      widgetInput(),
    );
    expect(conflict?.outcome).toBe("CONFLICT");
    expect(conflict?.error?.code).toBe("CAS_CONFLICT");
    expect(conflict?.frame?.text ?? "").not.toContain("w-2");
  });

  test("[SDK-005] plan mode emits intended transition lines without requiring an undocumented plan hook", async () => {
    const f = makeAcc();
    const tok = tokenFor([WIDGET_A], "v1");
    f.setFetch({ notModified: true });
    const defNoHook = {
      args: WidgetArgsSchema,
      readScope: "wscope",
      writeScope: (a: WidgetArgs & { readonly kind?: string }) => ({ kind: a.kind }),
      targetKey: (a: WidgetArgs) => a.id,
      run: commitEmpty,
    };
    const planned = await runPlanMode(
      defNoHook,
      { id: "w-1", kind: "omega" },
      f.acc,
      widgetCodec,
      tok,
      baselineFor([WIDGET_A], "v1"),
      {},
      "w-1",
      "compact",
    );
    expect(planned.outcome).toBe("OK");
    expect(planned.frame?.text ?? "").toContain("? plan precond=ok cas=v1");
    const bodyLines = (planned.frame?.text ?? "")
      .split("\n")
      .slice(1)
      .filter((l) => l.trim().length > 0);
    expect(bodyLines.length).toBeGreaterThan(0);
  });
});
