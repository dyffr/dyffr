import { describe, expect, test } from "bun:test";
import { type CodecInstance, type ViewOptions, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
import {
  type AxisFlags,
  type BaselineEntry,
  type EntityRecord,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { checkRacyCasPrecondition, checkVisibilityAndCas } from "../src/mutate-pipeline.core";
import type { DriverFetchResult, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";

const PartPolicy = bindEntityPolicy<EntityRecord>("Part", { key: "id", volatile: ["rev"], secret: ["token"] });

const partCrypto = {
  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`p|${fieldPath ?? ""}|${value}`))}`,
  versionId: (value: string): string => `pver:${encodeBase64Url(encodeUtf8(value))}`,
};

const partCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(PartPolicy, {
  crypto: partCrypto,
  protocolVer: PROTOCOL_VERSION,
});

const partScope = computeScope(PROTOCOL_VERSION, "putPart", {}, { principal: "p-part", scope: "writer" }, partCodec.schemaHash);

const PART_A = { id: "p-1", kind: "bolt", token: "tok-a", rev: "r1" };
const PART_B = { id: "p-2", kind: "nut", token: "tok-b", rev: "r1" };

interface PartStub {
  readonly acc: RegisteredQueryAccessor;
  readonly ctx: PipelineContext<EntityRecord>;
  input(sync?: AxisFlags): TransportInvocationInput;
  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
  tokenFor(entities: readonly EntityRecord[], cas: string, view?: ViewOptions<EntityRecord>): ParsedToken;
  baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry;
}

function makePartStub(): PartStub {
  let result: DriverFetchResult<EntityRecord> | Error = { entities: [PART_A], cas: "v1" };
  const acc: RegisteredQueryAccessor = {
    policy: PartPolicy,
    fetch: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    parseFilters: async (raw) => raw,
    hooks: {},
  };
  return {
    acc,
    ctx: {
      config: { name: "parts", version: PROTOCOL_VERSION },
      policy: PartPolicy,
      authz: async () => ({ principal: "p-part", scope: "writer" }),
    },
    input: (sync: AxisFlags = {}) => ({ command: "putPart", args: { id: "p-1" }, sync, traceId: "tr-part" }),
    setFetch: (next) => {
      result = next;
    },
    tokenFor: (entities, cas, view = {}) =>
      parseToken(
        partCodec.frame({
          scope: partScope,
          prev: null,
          curr: { state: partCodec.hashState(PROTOCOL_VERSION, entities), cas, entities },
          view,
        }).token ?? "",
      ),
    baselineFor: (entities, cas) => ({
      protocolVer: PROTOCOL_VERSION,
      scope: partScope,
      stateDigest: partCodec.hashState(PROTOCOL_VERSION, entities),
      cas,
      entities,
    }),
  };
}

const PART_TOK: ParsedToken = { scope: null, state: "cafe0123", cas: "v1", viewSig: null };

describe("sdk racy CAS precondition", () => {
  test("[SDK-003] demands --allow-racy-cas before touching the driver", async () => {
    const s = makePartStub();
    const res = await checkRacyCasPrecondition(s.ctx, s.acc, partCodec, partCrypto, PART_TOK, partScope, {}, null, "p-1", false, s.input());
    expect(res?.outcome).toBe("CONFLICT");
    expect(res?.exitCode).toBe(4);
    expect(res?.error?.code).toBe("RACY_CAS_REQUIRED");
    expect(res?.error?.hint ?? "").toContain("--allow-racy-cas");
    expect(res?.error?.expected).toBe("v1");
  });

  test("accepts notModified responses, matching CAS without baseline, and matching projected CAS", async () => {
    const s = makePartStub();
    const input = s.input({ allowRacyCas: true });
    s.setFetch({ notModified: true });
    expect(await checkRacyCasPrecondition(s.ctx, s.acc, partCodec, partCrypto, PART_TOK, partScope, {}, null, "p-1", false, input)).toBe(
      null,
    );
    s.setFetch({ entities: [{ id: "p-1", kind: "bolt", token: "tok-a", rev: "r0" }], cas: "v1" });
    expect(await checkRacyCasPrecondition(s.ctx, s.acc, partCodec, partCrypto, PART_TOK, partScope, {}, null, "p-1", false, input)).toBe(
      null,
    );
    const prev = s.baselineFor([{ id: "p-1", kind: "bolt", token: "tok-a", rev: "r0" }], "v1");
    s.setFetch({ entities: [{ id: "p-1", kind: "bolt", token: "tok-a", rev: "r7" }], cas: "v1" });
    expect(await checkRacyCasPrecondition(s.ctx, s.acc, partCodec, partCrypto, PART_TOK, partScope, {}, prev, "p-1", false, input)).toBe(
      null,
    );
  });

  test("reports divergence when live CAS or projected CAS state moved", async () => {
    const s = makePartStub();
    const input = s.input({ allowRacyCas: true });
    s.setFetch({ entities: [PART_A], cas: "v2" });
    const moved = await checkRacyCasPrecondition(s.ctx, s.acc, partCodec, partCrypto, PART_TOK, partScope, {}, null, "p-1", false, input);
    expect(moved?.outcome).toBe("CONFLICT");
    expect(moved?.error?.code).toBe("CAS_CONFLICT");
    expect(moved?.error?.expected).toBe("v1");
    expect(moved?.error?.actual).toBe("v2");
    expect(moved?.frame?.kind).toBe("snapshot");
    s.setFetch({ entities: [PART_A], cas: "v1" });
    const missing = await checkRacyCasPrecondition(
      s.ctx,
      s.acc,
      partCodec,
      partCrypto,
      PART_TOK,
      partScope,
      {},
      s.baselineFor([PART_B], "v1"),
      "p-1",
      false,
      input,
    );
    expect(missing?.error?.code).toBe("CAS_CONFLICT");
    s.setFetch({ entities: [{ id: "p-1", kind: "washer", token: "tok-a", rev: "r7" }], cas: "v1" });
    const changed = await checkRacyCasPrecondition(
      s.ctx,
      s.acc,
      partCodec,
      partCrypto,
      PART_TOK,
      partScope,
      {},
      s.baselineFor([{ id: "p-1", kind: "bolt", token: "tok-a", rev: "r7" }], "v1"),
      "p-1",
      false,
      input,
    );
    expect(changed?.error?.code).toBe("CAS_CONFLICT");
  });
});

describe("sdk visibility and CAS checks", () => {
  test("passes for signature-less tokens and hook-approved targets", async () => {
    const s = makePartStub();
    const plain = s.tokenFor([PART_A, PART_B], "v1");
    expect(plain.viewSig).toBe(null);
    expect(await checkVisibilityAndCas(s.ctx, s.acc, partCodec, plain, partScope, {}, null, "p-1", [], null, s.input())).toBe(null);
    const hooked: RegisteredQueryAccessor = { ...s.acc, hooks: { assertVisibility: async () => true } };
    const windowed = s.tokenFor([PART_A, PART_B], "v1", { after: "p-1" });
    expect(await checkVisibilityAndCas(s.ctx, hooked, partCodec, windowed, partScope, {}, null, "p-2", [], null, s.input())).toBe(null);
  });

  test("resolves window membership from the cached baseline", async () => {
    const s = makePartStub();
    const prev = s.baselineFor([PART_A, PART_B], "v1");
    const inside = s.tokenFor([PART_A, PART_B], "v1", { after: "p-1" });
    expect(await checkVisibilityAndCas(s.ctx, s.acc, partCodec, inside, partScope, {}, prev, "p-2", [], null, s.input())).toBe(null);
    const unbound = s.tokenFor([PART_A, PART_B], "v1", { after: "p-9" });
    const hidden = await checkVisibilityAndCas(s.ctx, s.acc, partCodec, unbound, partScope, {}, prev, "p-2", [], null, s.input());
    expect(hidden?.outcome).toBe("CONFLICT");
    expect(hidden?.exitCode).toBe(4);
    expect(hidden?.error?.code).toBe("HIDDEN_TARGET");
  });

  test("[VSIG-011] verifies live window bounds when no baseline is cached", async () => {
    const s = makePartStub();
    const live = [PART_A, PART_B, { id: "p-3", kind: "clip", token: "tok-c", rev: "r1" }];
    const tok = s.tokenFor([PART_A, PART_B], "v1", { after: "p-1" });
    s.setFetch({ entities: live, cas: "v1" });
    expect(await checkVisibilityAndCas(s.ctx, s.acc, partCodec, tok, partScope, {}, null, "p-3", [], null, s.input())).toBe(null);
    s.setFetch({ entities: live, cas: "v2" });
    const moved = await checkVisibilityAndCas(s.ctx, s.acc, partCodec, tok, partScope, {}, null, "p-3", [], null, s.input());
    expect(moved?.error?.code).toBe("CAS_CONFLICT");
    const unbound = s.tokenFor([PART_A], "v1", { after: "p-9" });
    s.setFetch({ entities: [PART_A], cas: "v1" });
    const missing = await checkVisibilityAndCas(s.ctx, s.acc, partCodec, unbound, partScope, {}, null, "p-1", [], null, s.input());
    expect(missing?.error?.code).toBe("CAS_CONFLICT");
    s.setFetch(new TypeError("driver offline"));
    await expect(
      checkVisibilityAndCas(
        s.ctx,
        s.acc,
        partCodec,
        s.tokenFor([PART_A, PART_B], "v1", { after: "p-1" }),
        partScope,
        {},
        null,
        "p-2",
        [],
        null,
        s.input(),
      ),
    ).rejects.toThrow("driver offline");
  });
});
