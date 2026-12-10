import { describe, expect, test } from "bun:test";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { CliFlagError } from "../src/cli.types";
import { parseCliArgs, renderHumanTable, resolveProgressFd } from "../src/index";

const app = createShopApp();

async function assertFlagError(fn: () => unknown, code: string): Promise<void> {
  await assertDomainErrorCode(() => {
    try {
      fn();
    } catch (err) {
      if (err instanceof CliFlagError) throw err;
      throw err instanceof Error ? err : new TypeError("non-Error thrown");
    }
  }, code);
}

describe("@dyffr/cli flag parsing", () => {
  test("coerces typed args from schema, kebab-case, and inline values", () => {
    const inv = parseCliArgs(app, ["updateOrder", "--id", "ord-001", "--status=packed", "--qty", "3", "--city", "Boston"], false);
    expect(inv.command?.name).toBe("updateOrder");
    expect(inv.args["id"]).toBe("ord-001");
    expect(inv.args["status"]).toBe("packed");
    expect(inv.args["qty"]).toBe(3);
    expect(inv.args["city"]).toBe("Boston");
    const boolFlag = parseCliArgs(app, ["updateOrder", "--id", "o1", "--plan", "--allow-racy-cas"], false);
    expect(boolFlag.sync.plan).toBe(true);
    expect(boolFlag.sync.allowRacyCas).toBe(true);
    const axis = parseCliArgs(app, ["orders", "--status", "packed", "--fields=status,tier", "--budget=500", "--format", "json"], false);
    expect(axis.sync.fields).toStrictEqual(["status", "tier"]);
    expect(axis.sync.budget).toBe(500);
    expect(axis.sync.format).toBe("json");
    expect(axis.sync.plan).toBe(undefined);
  });

  test("rejects malformed flags with precise error codes", async () => {
    await assertFlagError(() => parseCliArgs(app, ["updateOrder", "--bogus", "x"], false), "UNKNOWN_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["updateOrder", "--id"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["updateOrder", "--id", "o1", "--qty", "abc"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["updateOrder", "--id", "o1", "--qty", "2.5"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["updateOrder", "--id", "o1", "--status", "bogus"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["orders", "--budget", "0"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["orders", "--budget", "-3"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["orders", "--have", "badformat"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["orders", "--fields", ",,"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["orders", "--format", "xml"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["orders", "--timeout", "notaduration"], false), "INVALID_FLAG");
    await assertFlagError(() => parseCliArgs(app, ["bogusCommand"], false), "UNKNOWN_COMMAND");
    await assertFlagError(() => parseCliArgs(app, [], false), "INVALID_FLAG");
  });

  test("handles array and object flags plus boolean arg conventions", async () => {
    const inv = parseCliArgs(app, ["updateOrder", "--id", "ord-001", "--status", "packed"], false);
    expect(inv.sync.ifState).toBe(undefined);
    const ifState = parseCliArgs(app, ["updateOrder", "--id", "o1", "--if-state=abc/def:v1", "--op-id", "op-9"], false);
    expect(ifState.sync.ifState).toBe("abc/def:v1");
    expect(ifState.sync.opId).toBe("op-9");
    const after = parseCliArgs(app, ["orders", "--after", "ord-005", "--repair", "prefix"], false);
    expect(after.sync.after).toBe("ord-005");
    expect(after.sync.repair).toBe("prefix");
    const since = parseCliArgs(app, ["orders", "--since", "abc/def:v1"], false);
    expect(since.sync.since).toBe("abc/def:v1");
  });

  test("renders inferred table columns for query results", () => {
    const out = renderHumanTable([
      { id: "a", status: "pending" },
      { id: "b", status: "packed" },
    ]);
    expect(out.split("\n").length).toBe(3);
    expect(out).toContain("a");
    expect(out).toContain("packed");
    expect(resolveProgressFd()).toBeNull();
  });
});
