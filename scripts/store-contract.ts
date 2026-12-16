import { describe, expect, test } from "bun:test";
import {
  type BaselineEntry,
  type BaselineStore,
  type EntityRecord,
  type IntentRecord,
  type IntentStore,
  type JsonObject,
  type JsonValue,
  PROTOCOL_VERSION,
  type ScopeMetadata,
  blake3Digest,
  encodeBase64Url,
  encodeCbor,
} from "@dyffr/contracts";

export interface BaselineContractHarness {
  readonly baselines: BaselineStore;
  readonly corruptBaseline?: (scope: string, stateDigest: string) => Promise<void>;
  readonly cleanup?: () => Promise<void>;
}

export interface IntentContractHarness {
  readonly intents: IntentStore;
  readonly cleanup?: () => Promise<void>;
}

export function sampleEntry(
  scope: string,
  cas: string,
  entities: readonly EntityRecord[] = [{ id: "1" }],
  digestOverride?: string,
): BaselineEntry {
  return {
    protocolVer: PROTOCOL_VERSION,
    scope,
    stateDigest: digestOverride ?? encodeBase64Url(blake3Digest(encodeCbor(cborSampleValue(entities)), 16)),
    cas,
    entities,
  };
}

function cborSampleValue(entities: readonly EntityRecord[]): JsonValue {
  return [PROTOCOL_VERSION, entities.map(cborEntityValue)];
}

function cborEntityValue(entity: EntityRecord): JsonObject {
  const clean: { [key: string]: JsonValue } = {};
  for (const [key, value] of Object.entries(entity)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

export function runBaselineStoreContract(label: string, setup: () => Promise<BaselineContractHarness>): void {
  describe(`${label} BaselineStore contract`, () => {
    test("round-trips baselines, resolves 8-char prefixes, degrades ambiguous prefixes, and reads scope meta", async () => {
      const h = await setup();
      try {
        const scope = "k7m2p9x1abcdefgh123456";
        const s1 = "m3b8x2v9abcdefgh12345w";
        const s2 = "m3b8x2v9zzzzzzzz12345w";
        await h.baselines.putBaseline(sampleEntry(scope, "v1", [{ id: "ord-1" }], s1));

        expect((await h.baselines.getBaseline(PROTOCOL_VERSION, scope, s1))?.cas).toBe("v1");
        expect((await h.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), s1.slice(0, 8)))?.cas).toBe("v1");
        expect(await h.baselines.getBaseline(PROTOCOL_VERSION, "ghostscopecount9", s1)).toBeNull();
        expect(await h.baselines.getBaseline(PROTOCOL_VERSION, scope, "nonexistent00000000000")).toBeNull();

        const meta: ScopeMetadata = {
          scope,
          command: "orders",
          canonical_filters: { tier: "vip" },
          authz_identity: "staff",
          schema_hash: "sh-1",
          known_fields: { ab12: ["id", "status"] },
        };
        await h.baselines.putScopeMeta(PROTOCOL_VERSION, scope, meta);
        expect((await h.baselines.getScopeMeta(PROTOCOL_VERSION, scope))?.command).toBe("orders");
        expect((await h.baselines.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8)))?.canonical_filters).toStrictEqual({ tier: "vip" });
        expect(await h.baselines.getScopeMeta(PROTOCOL_VERSION, "zz9")).toBeNull();

        if (h.corruptBaseline !== undefined) {
          await h.corruptBaseline(scope, s1);
          expect(await h.baselines.getBaseline(PROTOCOL_VERSION, scope, s1)).toBeNull();
        }

        await h.baselines.putBaseline(sampleEntry(scope, "v1", [{ id: "1" }], s1));
        await h.baselines.putBaseline(sampleEntry(scope, "v2", [{ id: "2" }], s2));
        expect(await h.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), s1.slice(0, 8))).toBeNull();
      } finally {
        await h.cleanup?.();
      }
    });
  });
}

export function runIntentStoreContract(label: string, setup: () => Promise<IntentContractHarness>): void {
  describe(`${label} IntentStore contract`, () => {
    test("deduplicates concurrent pending inserts and preserves committed finalization", async () => {
      const h = await setup();
      try {
        const scope = "k7m2p9x1abcdefgh123456";
        const record: IntentRecord = {
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-contract-1",
          status: "PENDING",
          expectedCas: "v1",
          leaseExpiresAtMs: Date.now() + 10_000,
        };
        expect(await h.intents.putIntentPending(record)).toBe(true);
        expect(await h.intents.putIntentPending(record)).toBe(false);
        expect((await h.intents.getIntent(PROTOCOL_VERSION, scope, "op-contract-1"))?.status).toBe("PENDING");
        expect(await h.intents.getIntent(PROTOCOL_VERSION, scope, "op-404")).toBeNull();

        const race = await Promise.all(
          Array.from({ length: 8 }, () => h.intents.putIntentPending({ ...record, opId: "op-contract-race" })),
        );
        expect(race.filter(Boolean).length).toBe(1);

        await h.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-contract-1", {
          status: "COMMITTED",
          resultToken: "sc/st:v2",
          resultFrameText: "@sc/st:v2",
        });
        await h.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-contract-1", { status: "ABORTED" });
        const done = await h.intents.getIntent(PROTOCOL_VERSION, scope, "op-contract-1");
        expect(done?.status).toBe("COMMITTED");
        expect(done?.resultFrameText).toBe("@sc/st:v2");
      } finally {
        await h.cleanup?.();
      }
    });
  });
}
