import { describe, expect, test } from "bun:test";
import { type EntityRecord, PROTOCOL_VERSION, type ParsedToken, type TransportProgressEvent } from "@dyffr/contracts";
import { type IdArgs, unwrapStep } from "../../../scripts/test-helpers";
import { withTempDir } from "../../../scripts/test-invariants";
import {
  assertTokenScope,
  checkVisibilityAndCas,
  resolveIfToken,
  resolveMutateRequest,
  runGateStep,
  runPlanMode,
} from "../src/mutate-pipeline.core";
import type { MutateHandlerDef, RegisteredQueryAccessor } from "../src/sdk.types";
import { TEST_CRYPTO, commitEmpty } from "./fixtures";
import {
  WIDGET_A,
  WIDGET_B,
  baselineFor,
  makeAcc,
  makeCtx,
  tokenFor,
  widgetCodec,
  widgetDef,
  widgetInput,
  widgetScope,
} from "./mutate-pipeline.helpers";

describe("sdk mutate-pipeline gate step", () => {
  test("returns null without --until and when the gate expression is satisfied", async () => {
    await withTempDir(async (dir) => {
      const f = makeAcc();
      expect(await runGateStep(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, "wscope", {}, "w-1", widgetInput())).toBe(null);
      const progress: TransportProgressEvent[] = [];
      const ok = await runGateStep(
        makeCtx(`${dir}/locks-ok`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "true", timeoutMs: 200 }),
        (event) => progress.push(event),
      );
      expect(ok).toBe(null);
    });
  });

  test("emits GATE_TIMEOUT frame with progress events once the deadline passes", async () => {
    await withTempDir(async (dir) => {
      const f = makeAcc();
      const progress: TransportProgressEvent[] = [];
      const res = await runGateStep(
        makeCtx(`${dir}/locks-cel`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "false", timeoutMs: 15 }),
        (event) => progress.push(event),
      );
      expect(res?.outcome).toBe("GATE_TIMEOUT");
      expect(res?.exitCode).toBe(5);
      expect(res?.error?.code).toBe("GATE_TIMEOUT");
      expect(res?.error?.retryable).toBe(true);
      expect(res?.error?.hint ?? "").toContain("Timed out");
      expect(res?.frame?.kind).toBe("snapshot");
      expect(progress.length).toBeGreaterThan(0);
      expect(progress[0]?.message ?? "").toContain("gate poll");
    });
  });

  test("maps GateError to an error result and rethrows non-gate driver failures", async () => {
    await withTempDir(async (dir) => {
      const f = makeAcc();
      const bad = await runGateStep(
        makeCtx(`${dir}/locks-to`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "===", timeoutMs: 100 }),
      );
      expect(bad?.outcome).toBe("ERROR");
      expect(bad?.exitCode).toBe(1);
      expect(bad?.error?.code).toBe("INVALID_CEL");
      f.setFetch(new TypeError("driver exploded"));
      const rejected = runGateStep(
        makeCtx(`${dir}/locks-throw`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "true", timeoutMs: 100 }),
      );
      await expect(rejected).rejects.toThrow("driver exploded");
    });
  });
});

describe("sdk live window write guard", () => {
  test("[VSIG-011] priority windows pass in-bound targets and fail closed past the cut key", async () => {
    const f = makeAcc();
    const prioAcc: RegisteredQueryAccessor = { ...f.acc, priority: (e) => (e["kind"] === "alpha" ? 0 : 1) };
    const windowed = tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1", budget: 1 });
    expect(windowed.viewSig?.afterKey).toBe("w-1");
    f.setFetch({ entities: [WIDGET_A, WIDGET_B], cas: "v1" });
    const inside = await checkVisibilityAndCas(
      makeCtx(),
      prioAcc,
      widgetCodec,
      windowed,
      widgetScope,
      {},
      null,
      "w-2",
      [],
      null,
      widgetInput(),
    );
    expect(inside).toBe(null);
    const hidden = await checkVisibilityAndCas(
      makeCtx(),
      prioAcc,
      widgetCodec,
      windowed,
      widgetScope,
      {},
      null,
      "w-1",
      [],
      null,
      widgetInput(),
    );
    expect(hidden?.outcome).toBe("CONFLICT");
    expect(hidden?.exitCode).toBe(4);
    expect(hidden?.error?.code).toBe("HIDDEN_TARGET");
    const unbound = tokenFor([WIDGET_A], "v1", { after: "w-9" });
    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
    const missing = await checkVisibilityAndCas(
      makeCtx(),
      prioAcc,
      widgetCodec,
      unbound,
      widgetScope,
      {},
      null,
      "w-1",
      [],
      null,
      widgetInput(),
    );
    expect(missing?.error?.code).toBe("CAS_CONFLICT");
  });
});

describe("sdk plan mode", () => {
  test("frames ok, unverified, and stale preconditions", async () => {
    const f = makeAcc();
    const tok = tokenFor([WIDGET_A], "v1");
    f.setFetch({ notModified: true });
    const ok = await runPlanMode(
      widgetDef(commitEmpty),
      { id: "w-1" },
      f.acc,
      widgetCodec,
      tok,
      baselineFor([WIDGET_A], "v1"),
      {},
      "w-1",
      "compact",
    );
    expect(ok.outcome).toBe("OK");
    expect(ok.exitCode).toBe(0);
    expect(ok.frame?.text ?? "").toContain("precond=ok");
    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
    const unverified = await runPlanMode(widgetDef(commitEmpty), { id: "w-1" }, f.acc, widgetCodec, null, null, {}, "w-1", "compact");
    expect(unverified.frame?.text ?? "").toContain("precond=unverified");
    f.setFetch({ entities: [WIDGET_A], cas: "v9" });
    const stale = await runPlanMode(widgetDef(commitEmpty), { id: "w-1" }, f.acc, widgetCodec, tok, null, {}, "w-1", "compact");
    expect(stale.frame?.text ?? "").toContain("precond=stale");
  });
});

describe("sdk mutate request resolution", () => {
  test("rejects invalid args, missing op-id, and unknown read scope", async () => {
    const f = makeAcc();
    const registry = new Map([["wscope", f.acc]]);
    const badArgs = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({}, {}));
    expect(badArgs.error?.error?.code).toBe("INVALID_ARGS");
    const required: MutateHandlerDef<EntityRecord, IdArgs> = { ...widgetDef(commitEmpty), requireOpId: true };
    const noOpId = await resolveMutateRequest(required, registry, widgetInput());
    expect(noOpId.error?.error?.code).toBe("MISSING_OP_ID");
    expect(noOpId.error?.error?.hint ?? "").toContain("--op-id");
    const unknownScope = await resolveMutateRequest(widgetDef(commitEmpty), new Map(), widgetInput());
    expect(unknownScope.error?.error?.code).toBe("INVALID_POLICY");
    expect(unknownScope.error?.error?.hint ?? "").toContain("wscope");
  });

  test("resolves args and accessor for a well-formed request", async () => {
    const f = makeAcc();
    const registry = new Map([["wscope", f.acc]]);
    const ok = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({ opId: "op-ok" }));
    expect(unwrapStep(ok)?.args).toStrictEqual({ id: "w-1" });
    expect(unwrapStep(ok)?.queryAcc).toBe(f.acc);
  });

  test("parse and reject --if-state tokens", () => {
    expect(unwrapStep(resolveIfToken(widgetInput()))).toBe(null);
    const tok =
      widgetCodec.frame({
        scope: widgetScope,
        prev: null,
        curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, [WIDGET_A]), cas: "v1", entities: [WIDGET_A] },
        view: {},
      }).token ?? "";
    const parsed = resolveIfToken(widgetInput({ ifState: tok }));
    expect(unwrapStep(parsed)?.cas).toBe("v1");
    expect(unwrapStep(parsed)?.state.length).toBeGreaterThan(0);
    const bad = resolveIfToken(widgetInput({ ifState: "nope" }));
    expect(bad.error?.error?.code).toBe("INVALID_TOKEN");
    expect(bad.error?.outcome).toBe("ERROR");
  });

  test("assertTokenScope passes default scopes and conflicts on unverifiable scopes", async () => {
    const nullScope: ParsedToken = { scope: null, state: "deadbeef", cas: "v1", viewSig: null };
    expect(await assertTokenScope(nullScope, "wscope", {}, "auth-1", "hash-1", async () => null, "tr-scope-1")).toBe(null);
    const foreign: ParsedToken = { scope: "aaaaaaaaaaaaaaaaaaaa", state: "deadbeef", cas: "v1", viewSig: null };
    const conflict = await assertTokenScope(foreign, "wscope", {}, "auth-1", "hash-1", async () => null, "tr-scope-2");
    expect(conflict?.outcome).toBe("CONFLICT");
    expect(conflict?.exitCode).toBe(4);
    expect(conflict?.error?.code).toBe("SCOPE_MISMATCH");
    expect(conflict?.error?.hint ?? "").toContain("metadata");
  });
});
