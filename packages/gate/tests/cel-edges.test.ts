import { describe, expect, test } from "bun:test";
import type { JsonObject } from "@dyffr/contracts";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { evaluateCelSubset, parseCelSubset } from "../src/index";

describe("@dyffr/gate CEL lexer and evaluator edges", () => {
  test("[GATE-001] rejects malformed expressions with precise codes", async () => {
    await assertDomainErrorCode(() => {
      parseCelSubset('status == "unterminated');
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      parseCelSubset('status == "abc\\"');
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      parseCelSubset("etaMin == 1.");
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      parseCelSubset("etaMin >=");
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      parseCelSubset("etaMin === 3");
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      parseCelSubset("status =~");
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      evaluateCelSubset(parseCelSubset("etaMin > 0"), { etaMin: 5 }, 1);
    }, "FUEL_EXHAUSTED");
  });

  test("[GATE-001] evaluates numeric, string, and container expressions", () => {
    expect(evaluateCelSubset(parseCelSubset("etaMin == 30"), { etaMin: 30 })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("etaMin != 30"), { etaMin: 31 })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("etaMin >= 30"), { etaMin: 30 })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("etaMin <= 29"), { etaMin: 30 })).toBe(false);
    expect(evaluateCelSubset(parseCelSubset('status == "packed"'), { status: "packed" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset('status != "packed"'), { status: "pending" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("items.all(x, x > 0)"), { items: [1, 2] })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("!(etaMin > 100)"), { etaMin: 5 })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset('etaMin > 1 && status == "packed"'), { etaMin: 5, status: "packed" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset('etaMin > 100 || status == "packed"'), { etaMin: 5, status: "packed" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("-etaMin < 0"), { etaMin: 5 })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset('etaMin > 1 && status == "packed"'), { etaMin: 5, status: "pending" })).toBe(false);
  });

  test("[GATE-001] evaluates size(), has(), ordered strings, and container comprehensions", async () => {
    expect(evaluateCelSubset(parseCelSubset("size(status) > 2"), { status: "packed" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("size(items) == 2"), { items: [1, 2] })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("size(meta) == 2"), { meta: { a: 1, b: 2 } })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("size(etaMin) == 0"), { etaMin: 5 })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("has(order.status)"), { order: { status: "x" } })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("has(order.missing)"), { order: { status: "x" } })).toBe(false);
    expect(evaluateCelSubset(parseCelSubset('status < "q"'), { status: "packed" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset('status > "q"'), { status: "packed" })).toBe(false);
    expect(evaluateCelSubset(parseCelSubset('status <= "packed"'), { status: "packed" })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset('status >= "r"'), { status: "packed" })).toBe(false);
    expect(evaluateCelSubset(parseCelSubset("etaMin < status"), { etaMin: 5, status: "packed" })).toBe(false);
    expect(evaluateCelSubset(parseCelSubset("meta.exists(x, x > 0)"), { meta: { a: 1, b: 0 } })).toBe(true);
    expect(evaluateCelSubset(parseCelSubset("meta.all(x, x > 0)"), { meta: { a: 1, b: 0 } })).toBe(false);
    expect(evaluateCelSubset(parseCelSubset("etaMin.exists(x, x > 0)"), { etaMin: 5 })).toBe(false);
    await assertDomainErrorCode(() => {
      parseCelSubset("foo(1) == 1");
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      evaluateCelSubset(parseCelSubset("has(etaMin)"), { etaMin: 5 });
    }, "INVALID_CEL");
    await assertDomainErrorCode(() => {
      parseCelSubset("(1");
    }, "INVALID_CEL");
  });

  test("[GATE-001] evaluates core-v1 CEL vectors with spec fuel cap and aborts on exhausted fuel", async () => {
    const vec = JSON.parse(await Bun.file("spec/v1/vectors/core-v1.json").text()) as {
      readonly cel: {
        readonly maxFuel: number;
        readonly cases: readonly { readonly expr: string; readonly context: JsonObject; readonly expected: boolean }[];
      };
    };
    for (const c of vec.cel.cases) {
      expect(evaluateCelSubset(parseCelSubset(c.expr), c.context, vec.cel.maxFuel)).toBe(c.expected);
    }
    expect(evaluateCelSubset(parseCelSubset("tags == tags"), { tags: ["a", "b"] })).toBe(true);
    expect(() => evaluateCelSubset(parseCelSubset("items.all(x, x > 0)"), { items: [1, 2, 3] }, 3)).toThrow();
    expect(() => parseCelSubset("etaMin ===")).toThrow();
  });
});
