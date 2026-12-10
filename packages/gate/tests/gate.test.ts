import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bindEntityPolicy } from "@dyffr/codec";
import type { JsonObject } from "@dyffr/contracts";
import { withTempDir } from "../../../scripts/test-invariants";
import { GateError, evaluateCelSubset, parseCelSubset, waitForGate } from "../src/index";

describe("@dyffr/gate", () => {
  test("evaluates core-v1 CEL vectors, fuel caps, timeout, and waiter flock contention", async () => {
    const vec = JSON.parse(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8")) as {
      readonly cel: {
        readonly maxFuel: number;
        readonly cases: readonly { readonly expr: string; readonly context: JsonObject; readonly expected: boolean }[];
      };
    };
    for (const c of vec.cel.cases) {
      expect(evaluateCelSubset(parseCelSubset(c.expr), c.context, vec.cel.maxFuel)).toBe(c.expected);
    }
    expect(evaluateCelSubset(parseCelSubset("tags == tags"), { tags: ["a", "b"] })).toBe(true);
    expect(() => evaluateCelSubset(parseCelSubset("items.all(x, x > 0)"), { items: [1, 2, 3] }, 3)).toThrow(GateError);
    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
    await withTempDir(async (lockDir) => {
      const res = await waitForGate(
        {
          scope: "s",
          expr: 'items.s1.token != "raw"',
          timeoutMs: 50,
          policy,
          crypto: { hmac: () => "hmac:x" },
          poll: async () => ({ cas: "v1", entities: [{ id: "o1", items: { s1: { token: "raw" } } }] }),
        },
        { lockDir, minBackoffMs: 5 },
      );
      expect(res.satisfied).toBe(true);

      const timedOut = await waitForGate(
        {
          scope: "s",
          expr: "etaMin <= 5",
          timeoutMs: 15,
          policy,
          crypto: { hmac: () => "hmac:x" },
          poll: async () => ({ cas: "v1", entities: [{ id: "o1", etaMin: 50 }] }),
        },
        { lockDir, minBackoffMs: 5, maxBackoffMs: 10 },
      );
      expect(timedOut.satisfied).toBe(false);

      let releaseFirst!: () => void;
      const hold = new Promise<void>((r) => {
        releaseFirst = r;
      });
      const p1 = waitForGate(
        {
          scope: "cap",
          expr: "ok == true",
          timeoutMs: 200,
          policy,
          crypto: { hmac: () => "hmac:x" },
          poll: async () => {
            await hold;
            return { cas: "v1", entities: [{ id: "1", ok: true }] };
          },
        },
        { lockDir, maxConcurrentWaiters: 1, minBackoffMs: 5 },
      );
      await Bun.sleep(10);
      await expect(
        waitForGate(
          {
            scope: "cap",
            expr: "ok == true",
            timeoutMs: 50,
            policy,
            crypto: { hmac: () => "hmac:x" },
            poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
          },
          { lockDir, maxConcurrentWaiters: 1, minBackoffMs: 5 },
        ),
      ).rejects.toThrow(GateError);
      releaseFirst();
      expect((await p1).satisfied).toBe(true);
    });
  });
});
