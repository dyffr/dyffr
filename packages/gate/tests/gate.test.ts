import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bindEntityPolicy } from "@dyffr/codec";
import { isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import { withTempDir } from "../../../scripts/test-invariants";
import { GateError, evaluateCelSubset, parseCelSubset, waitForGate } from "../src/index";

describe("@dyffr/gate", () => {
  test("evaluates core-v1 CEL vectors, fuel caps, timeout, and waiter flock contention", async () => {
    const vec = parseJsonValue(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8"));
    if (vec === null || !isJsonObject(vec)) throw new TypeError("invalid core-v1 cel vectors");
    const cel = vec["cel"] ?? null;
    if (!isJsonObject(cel)) throw new TypeError("invalid core-v1 cel vectors");
    const maxFuel = cel["maxFuel"];
    const cases = cel["cases"] ?? null;
    if (typeof maxFuel !== "number" || !isJsonArray(cases)) throw new TypeError("invalid core-v1 cel case list");
    for (const c of cases) {
      if (!isJsonObject(c)) continue;
      const expr = c["expr"];
      const ctx = c["context"] ?? null;
      const expected = c["expected"];
      if (typeof expr === "string" && isJsonObject(ctx) && typeof expected === "boolean") {
        expect(evaluateCelSubset(parseCelSubset(expr), ctx, maxFuel)).toBe(expected);
      }
    }
    expect(evaluateCelSubset(parseCelSubset("tags == tags"), { tags: ["a", "b"] })).toBe(true);
    expect(() => evaluateCelSubset(parseCelSubset("items.all(x, x > 0)"), { items: [1, 2, 3] }, 3)).toThrow(GateError);
    expect(() => parseCelSubset("etaMin ===")).toThrow(GateError);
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
