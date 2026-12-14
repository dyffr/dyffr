import { describe, expect, test } from "bun:test";
import { bindEntityPolicy } from "@dyffr/codec";
import { withTempDir } from "../../../scripts/test-invariants";
import { GateError, waitForGate } from "../src/index";

describe("@dyffr/gate waiter", () => {
  test("[GATE-002] --until polls with jittered exponential backoff and progress events", async () => {
    const policy = bindEntityPolicy("O", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["items.*.token"] });
    const pollTimes: number[] = [];
    const progress: string[] = [];
    const gaps: number[] = [];
    let lastPollAt: number | null = null;
    const result = await waitForGate(
      {
        scope: "backoff",
        expr: "etaMin <= 15",
        timeoutMs: 5000,
        policy,
        crypto: { hmac: () => "hmac:x" },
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
    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
    let polls = 0;
    const timedOut = await waitForGate(
      {
        scope: "backoff-timeout",
        expr: "etaMin <= 5",
        timeoutMs: 60,
        policy,
        crypto: { hmac: () => "hmac:x" },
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
    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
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
            policy,
            crypto: { hmac: () => "hmac:x" },
            poll: async () => {
              await held;
              return { cas: "v1", entities: [{ id: "1", ok: true }] };
            },
          },
          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
        );
      });
      let limitErr: unknown = null;
      try {
        await waitForGate(
          {
            scope: "cap8",
            expr: "ok == true",
            timeoutMs: 100,
            policy,
            crypto: { hmac: () => "hmac:x" },
            poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
          },
          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
        );
      } catch (err) {
        limitErr = err;
      }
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
          policy,
          crypto: { hmac: () => "hmac:x" },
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
    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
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
            policy,
            crypto: { hmac: () => "hmac:x" },
            poll: async () => {
              await held;
              return { cas: "v1", entities: [{ id: "1", ok: true }] };
            },
          },
          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
        );
      });

      for (const distinctScope of ["orders_eu", "orders*eu"] as const) {
        const res = await waitForGate(
          {
            scope: distinctScope,
            expr: "ok == true",
            timeoutMs: 200,
            policy,
            crypto: { hmac: () => "hmac:x" },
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
