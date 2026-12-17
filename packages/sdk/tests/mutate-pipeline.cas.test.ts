import { describe, expect, test } from "bun:test";
import type { ParsedToken } from "@dyffr/contracts";
import { checkRacyCasPrecondition, checkVisibilityAndCas } from "../src/mutate-pipeline.core";
import type { RegisteredQueryAccessor } from "../src/sdk.types";
import { TEST_CRYPTO } from "./fixtures";
import {
  WIDGET_A,
  WIDGET_B,
  baselineFor,
  makeAcc,
  makeCtx,
  tokenFor,
  widgetCodec,
  widgetInput,
  widgetScope,
} from "./mutate-pipeline.helpers";

describe("sdk racy CAS and visibility guards", () => {
  const RACY_TOK: ParsedToken = { scope: null, state: "cafe0123", cas: "v1", viewSig: null };

  test("[SDK-003] demands --allow-racy-cas, accepts matching CAS/projected CAS, and reports divergence", async () => {
    const f = makeAcc();
    const needFlag = await checkRacyCasPrecondition(
      makeCtx(),
      f.acc,
      widgetCodec,
      TEST_CRYPTO,
      RACY_TOK,
      widgetScope,
      {},
      null,
      "w-1",
      false,
      widgetInput(),
    );
    expect(needFlag?.error?.code).toBe("RACY_CAS_REQUIRED");
    expect(needFlag?.error?.hint ?? "").toContain("--allow-racy-cas");

    const racyIn = widgetInput({ allowRacyCas: true });
    f.setFetch({ notModified: true });
    expect(
      await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn),
    ).toBe(null);
    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t0" }], cas: "v1" });
    expect(
      await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn),
    ).toBe(null);
    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t7" }], cas: "v1" });
    expect(
      await checkRacyCasPrecondition(
        makeCtx(),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        RACY_TOK,
        widgetScope,
        {},
        baselineFor([WIDGET_A], "v1"),
        "w-1",
        false,
        racyIn,
      ),
    ).toBe(null);

    f.setFetch({ entities: [WIDGET_A], cas: "v2" });
    const moved = await checkRacyCasPrecondition(
      makeCtx(),
      f.acc,
      widgetCodec,
      TEST_CRYPTO,
      RACY_TOK,
      widgetScope,
      {},
      null,
      "w-1",
      false,
      racyIn,
    );
    expect(moved?.error?.code === "CAS_CONFLICT" && moved?.error?.actual === "v2").toBe(true);
    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
    expect(
      (
        await checkRacyCasPrecondition(
          makeCtx(),
          f.acc,
          widgetCodec,
          TEST_CRYPTO,
          RACY_TOK,
          widgetScope,
          {},
          baselineFor([WIDGET_B], "v1"),
          "w-1",
          false,
          racyIn,
        )
      )?.error?.code,
    ).toBe("CAS_CONFLICT");
    f.setFetch({ entities: [{ ...WIDGET_A, kind: "omega" }], cas: "v1" });
    expect(
      (
        await checkRacyCasPrecondition(
          makeCtx(),
          f.acc,
          widgetCodec,
          TEST_CRYPTO,
          RACY_TOK,
          widgetScope,
          {},
          baselineFor([WIDGET_A], "v1"),
          "w-1",
          false,
          racyIn,
        )
      )?.error?.code,
    ).toBe("CAS_CONFLICT");
  });

  test("[VSIG-011] verifies baseline, hook, and live window bounds on visibility checks", async () => {
    const f = makeAcc();
    const plain = tokenFor([WIDGET_A, WIDGET_B], "v1");
    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, plain, widgetScope, {}, null, "w-1", [], null, widgetInput())).toBe(
      null,
    );
    const hooked: RegisteredQueryAccessor = { ...f.acc, hooks: { assertVisibility: async () => true } };
    expect(
      await checkVisibilityAndCas(
        makeCtx(),
        hooked,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        null,
        "w-2",
        [],
        null,
        widgetInput(),
      ),
    ).toBe(null);

    const prev = baselineFor([WIDGET_A, WIDGET_B], "v1");
    expect(
      await checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        prev,
        "w-2",
        [],
        null,
        widgetInput(),
      ),
    ).toBe(null);
    expect(
      (
        await checkVisibilityAndCas(
          makeCtx(),
          f.acc,
          widgetCodec,
          tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-9" }),
          widgetScope,
          {},
          prev,
          "w-2",
          [],
          null,
          widgetInput(),
        )
      )?.error?.code,
    ).toBe("HIDDEN_TARGET");

    const live = [WIDGET_A, WIDGET_B, { id: "w-3", kind: "gamma", note: "secret-c", updatedAt: "t1" }];
    f.setFetch({ entities: live, cas: "v1" });
    expect(
      await checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        null,
        "w-3",
        [],
        null,
        widgetInput(),
      ),
    ).toBe(null);
    f.setFetch({ entities: live, cas: "v2" });
    expect(
      (
        await checkVisibilityAndCas(
          makeCtx(),
          f.acc,
          widgetCodec,
          tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
          widgetScope,
          {},
          null,
          "w-3",
          [],
          null,
          widgetInput(),
        )
      )?.error?.code,
    ).toBe("CAS_CONFLICT");
    f.setFetch(new TypeError("driver offline"));
    await expect(
      checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        null,
        "w-2",
        [],
        null,
        widgetInput(),
      ),
    ).rejects.toThrow("driver offline");
  });
});
