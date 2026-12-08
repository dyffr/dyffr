export { UnimplementedError } from "@dyffr/codec";
export { dyffr } from "./app.wire";
export { executeMutatePipeline, executeQueryPipeline } from "./pipeline.wire";
export type {
  AppBuilderConfig,
  DriverFetchParams,
  DriverFetchResult,
  DriverMutateParams,
  DriverNotModified,
  DriverReadHooks,
  DriverSnapshot,
  DyffrAppBuilder,
  DyffrDriver,
  DyffrNamespace,
  MutateHandlerDef,
  MutateRunParams,
  PipelineContext,
  QueryHandlerDef,
  RegisteredQueryAccessor,
  RequestAuthContext,
  SdkApp,
  StoreAutoOptions,
  StoreFactory,
} from "./sdk.types";
export { Store } from "./store.wire";
