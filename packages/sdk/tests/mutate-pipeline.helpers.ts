import { type CodecInstance, type ViewOptions, bindEntityPolicy } from "@dyffr/codec";
import type {
  AxisFlags,
  BaselineEntry,
  CompiledEntityPolicy,
  EntityRecord,
  JsonObject,
  ParsedToken,
  TransportInvocationInput,
} from "@dyffr/contracts";
import type { MutateHandlerDef, PipelineContext } from "../src/sdk.types";
import { type IdArgs, IdArgsSchema, type QueryAccessorStub, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";

export const WidgetPolicy: CompiledEntityPolicy<EntityRecord> = bindEntityPolicy<EntityRecord>(
  "Widget",
  { key: "id", volatile: ["updatedAt"], secret: ["note"] },
  ["id", "kind", "note", "updatedAt"],
);

const harness = makeCodecHarness(WidgetPolicy, "putWidget");
export const widgetCodec: CodecInstance<EntityRecord> = harness.codec;
export const widgetScope: string = harness.scope;
export const tokenFor: (entities: readonly EntityRecord[], cas: string, view?: ViewOptions<EntityRecord>) => ParsedToken = harness.tokenFor;
export const baselineFor: (entities: readonly EntityRecord[], cas: string) => BaselineEntry = harness.baselineFor;

export const WIDGET_A: EntityRecord = { id: "w-1", kind: "alpha", note: "secret-a", updatedAt: "t1" };
export const WIDGET_B: EntityRecord = { id: "w-2", kind: "beta", note: "secret-b", updatedAt: "t2" };

export function makeAcc(): QueryAccessorStub {
  return makeAccessorStub(WidgetPolicy, { entities: [WIDGET_A], cas: "v1" });
}

export function makeCtx(gateDir?: string): PipelineContext<EntityRecord> {
  const opts: { readonly gateDir?: string } = gateDir === undefined ? {} : { gateDir };
  return makePipelineCtx(WidgetPolicy, "widgets", opts);
}

export function widgetInput(sync: AxisFlags = {}, args: JsonObject = { id: "w-1" }): TransportInvocationInput {
  return { command: "putWidget", args, sync, traceId: "tr-widget" };
}

export function widgetDef(
  run: MutateHandlerDef<EntityRecord, IdArgs>["run"],
  plan?: MutateHandlerDef<EntityRecord, IdArgs>["plan"],
): MutateHandlerDef<EntityRecord, IdArgs> {
  return { args: IdArgsSchema, readScope: "wscope", writeScope: () => ({}), targetKey: (a: IdArgs) => a.id, run, plan };
}
