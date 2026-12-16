import { describe, expect, test } from "bun:test";
import { bindEntityPolicy } from "@dyffr/codec";
import type { JsonObject } from "@dyffr/contracts";
import { captureThrown, loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
import { assertDomainErrorCode, withTempDir } from "../../../scripts/test-invariants";
import { GateError, evaluateCelSubset, parseCelSubset, waitForGate } from "../src/index";

const GATE_POLICY = bindEntityPolicy("O", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["items.*.token"] });
const GATE_CRYPTO = makeMockCrypto("gate");

describe("@dyffr/gate CEL lexer and evaluator", () => {
  test("[GATE-001] rejects malformed CEL and evaluates operators, functions, comprehensions, and core-v1 vectors", async () => {
    for (const badExpr of [
      'status == "unterminated',
      'status == "abc\\"',
      "etaMin == 1.",
      "etaMin >=",
      "etaMin === 3",
      "status =~",
      "foo(1) == 1",
      "(1",
    ]) {
      await assertDomainErrorCode(() => {
        parseCelSubset(badExpr);
      }, "INVALID_CEL");
    }
    await assertDomainErrorCode(() => {
      evaluateCelSubset(parseCelSubset("etaMin > 0"), { etaMin: 5 }, 1);
    }, "FUEL_EXHAUSTED");
    await assertDomainErrorCode(() => {
      evaluateCelSubset(parseCelSubset("has(etaMin)"), { etaMin: 5 });
    }, "INVALID_CEL");
    expect(() => evaluateCelSubset(parseCelSubset("items.all(x, x > 0)"), { items: [1, 2, 3] }, 3)).toThrow();

    const cases: readonly [string, JsonObject, boolean][] = [
      ["etaMin == 30", { etaMin: 30 }, true],
      ["etaMin != 30", { etaMin: 31 }, true],
      ["etaMin >= 30", { etaMin: 30 }, true],
      ["etaMin <= 29", { etaMin: 30 }, false],
      ['status == "packed"', { status: "packed" }, true],
      ['status != "packed"', { status: "pending" }, true],
      ["items.all(x, x > 0)", { items: [1, 2] }, true],
      ["!(etaMin > 100)", { etaMin: 5 }, true],
      ['etaMin > 1 && status == "packed"', { etaMin: 5, status: "packed" }, true],
      ['etaMin > 100 || status == "packed"', { etaMin: 5, status: "packed" }, true],
      ["-etaMin < 0", { etaMin: 5 }, true],
      ['etaMin > 1 && status == "packed"', { etaMin: 5, status: "pending" }, false],
      ["size(status) > 2", { status: "packed" }, true],
      ["size(items) == 2", { items: [1, 2] }, true],
      ["size(meta) == 2", { meta: { a: 1, b: 2 } }, true],
      ["size(etaMin) == 0", { etaMin: 5 }, true],
      ["has(order.status)", { order: { status: "x" } }, true],
      ["has(order.missing)", { order: { status: "x" } }, false],
      ['status < "q"', { status: "packed" }, true],
      ['status > "q"', { status: "packed" }, false],
      ['status <= "packed"', { status: "packed" }, true],
      ['status >= "r"', { status: "packed" }, false],
      ["etaMin < status", { etaMin: 5, status: "packed" }, false],
      ["meta.exists(x, x > 0)", { meta: { a: 1, b: 0 } }, true],
      ["meta.all(x, x > 0)", { meta: { a: 1, b: 0 } }, false],
      ["etaMin.exists(x, x > 0)", { etaMin: 5 }, false],
      ["tags == tags", { tags: ["a", "b"] }, true],
    ];
    for (const [expr, ctx, expected] of cases) expect(evaluateCelSubset(parseCelSubset(expr), ctx)).toBe(expected);

    const vec = loadCoreVectors() as {
      readonly cel: {
        readonly maxFuel: number;
        readonly cases: readonly { readonly expr: string; readonly context: JsonObject; readonly expected: boolean }[];
      };
    };
    for (const c of vec.cel.cases) expect(evaluateCelSubset(parseCelSubset(c.expr), c.context, vec.cel.maxFuel)).toBe(c.expected);
  });
});

describe("@dyffr/gate waiter", () => {
  test("[GATE-002] --until polls with jittered exponential backoff and progress events", async () => {
    const pollTimes: number[] = [];
    const progress: string[] = [];
    const gaps: number[] = [];
    let lastPollAt: number | null = null;
    const result = await waitForGate(
      {
        scope: "backoff",
        expr: "etaMin <= 15",
        timeoutMs: 5000,
        policy: GATE_POLICY,
        crypto: GATE_CRYPTO,
        poll: async () => {
          const now = Date.now();
          if (lastPollAt !== null) gaps.push(now - lastPollAt);
          lastPollAt = now;
          pollTimes.push(now);
          const etaMin = pollTimes.length === 3 ? 14 : 20;
          return { cas: "v1", entities: [{ id: "o1", etaMin, reqId: `req-${pollTimes.length}` }] };
        },
        onProgress: (event) => {
          progress.push(event.message);
        },
      },
      { minBackoffMs: 20, maxBackoffMs: 80 },
    );
    expect(result.satisfied).toBe(true);
    expect(result.polls).toBe(3);
    expect(progress.length).toBe(2);
    const firstGap = gaps[0] ?? 0;
    const secondGap = gaps[1] ?? 0;
    expect(firstGap).toBeGreaterThanOrEqual(14);
    expect(firstGap).toBeLessThanOrEqual(26);
    expect(secondGap).toBeGreaterThan(firstGap);
    expect(secondGap).toBeLessThanOrEqual(110);
  });

  test("[GATE-002] timeout emits the latest observed state frame with satisfied=false", async () => {
    let polls = 0;
    const timedOut = await waitForGate(
      {
        scope: "backoff-timeout",
        expr: "etaMin <= 5",
        timeoutMs: 60,
        policy: GATE_POLICY,
        crypto: GATE_CRYPTO,
        poll: async () => {
          polls += 1;
          return { cas: "v9", entities: [{ id: "o1", etaMin: 50 }] };
        },
      },
      { minBackoffMs: 10, maxBackoffMs: 25 },
    );
    expect(timedOut.satisfied).toBe(false);
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(timedOut.cas).toBe("v9");
    expect(timedOut.entities[0]?.["etaMin"]).toBe(50);
  });

  test("[GATE-003] flock caps concurrent waiters at MaxConcurrentWaiters=8 with fail-fast and slot reuse", async () => {
    await withTempDir(async (lockDir) => {
      const releases: Array<() => void> = [];
      const waiters = Array.from({ length: 8 }, () => {
        let release!: () => void;
        const held = new Promise<void>((resolveHold) => {
          release = resolveHold;
        });
        releases.push(release);
        return waitForGate(
          {
            scope: "cap8",
            expr: "ok == true",
            timeoutMs: 5000,
            policy: GATE_POLICY,
            crypto: GATE_CRYPTO,
            poll: async () => {
              await held;
              return { cas: "v1", entities: [{ id: "1", ok: true }] };
            },
          },
          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
        );
      });
      const limitErr = await (async () => {
        try {
          await waitForGate(
            {
              scope: "cap8",
              expr: "ok == true",
              timeoutMs: 100,
              policy: GATE_POLICY,
              crypto: GATE_CRYPTO,
              poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
            },
            { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
          );
          return null;
        } catch (err) {
          return err;
        }
      })();
      void captureThrown;
      expect(limitErr).toBeInstanceOf(GateError);
      expect((limitErr as GateError).code).toBe("WAITER_LIMIT_EXCEEDED");
      expect((limitErr as GateError).retryable).toBe(true);
      const firstWaiter = waiters[0];
      const releaseFirst = releases[0];
      if (firstWaiter === undefined || releaseFirst === undefined) throw new TypeError("missing first waiter slot");
      releaseFirst();
      expect((await firstWaiter).satisfied).toBe(true);
      const retry = await waitForGate(
        {
          scope: "cap8",
          expr: "ok == true",
          timeoutMs: 100,
          policy: GATE_POLICY,
          crypto: GATE_CRYPTO,
          poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
        },
        { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
      );
      expect(retry.satisfied).toBe(true);
      for (const release of releases) release();
      const settled = await Promise.allSettled(waiters);
      for (const outcome of settled) expect(outcome.status).toBe("fulfilled");
    });
  });

  test("[GATE-005] distinct scopes with colliding sanitized characters do not share flock waiter slots", async () => {
    await withTempDir(async (lockDir) => {
      const releases: Array<() => void> = [];
      const holders = Array.from({ length: 8 }, () => {
        let release!: () => void;
        const held = new Promise<void>((resolveHold) => {
          release = resolveHold;
        });
        releases.push(release);
        return waitForGate(
          {
            scope: "orders/eu",
            expr: "ok == true",
            timeoutMs: 5000,
            policy: GATE_POLICY,
            crypto: GATE_CRYPTO,
            poll: async () => {
              await held;
              return { cas: "v1", entities: [{ id: "1", ok: true }] };
            },
          },
          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
        );
      });

      const ninthErr = await waitForGate(
        {
          scope: "orders/eu",
          expr: "ok == true",
          timeoutMs: 100,
          policy: GATE_POLICY,
          crypto: GATE_CRYPTO,
          poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
        },
        { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
      ).catch((e) => e);
      expect((ninthErr as GateError).code).toBe("WAITER_LIMIT_EXCEEDED");

      for (const distinctScope of ["orders_eu", "orders*eu", "orders:eu"] as const) {
        const res = await waitForGate(
          {
            scope: distinctScope,
            expr: "ok == true",
            timeoutMs: 200,
            policy: GATE_POLICY,
            crypto: GATE_CRYPTO,
            poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
          },
          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
        );
        expect(res.satisfied).toBe(true);
      }

      for (const release of releases) release();
      await Promise.allSettled(holders);
    });
  });
});
