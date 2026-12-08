export { UnimplementedError } from "@dyffr/codec";
export { dyffr, executeMutatePipeline, executeQueryPipeline } from "./app.wire";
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
