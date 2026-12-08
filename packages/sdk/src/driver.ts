import type { AuthzIdentity, EntityRecord, ProtocolVersion } from "@dyffr/codec";
import type { ScopeMetadata, ViewSig } from "@dyffr/viewsig";
import type { MutateOutcome } from "@dyffr/wal";

export interface DriverSnapshot<TEntity extends EntityRecord = EntityRecord> {
  readonly entities: readonly TEntity[];
  readonly cas: string;
  readonly upstreamTruncated?: boolean | undefined;
}

export interface DriverNotModified {
  readonly notModified: true;
}

export type DriverFetchResult<TEntity extends EntityRecord = EntityRecord> = DriverSnapshot<TEntity> | DriverNotModified;

export interface DriverFetchParams<TFilters extends EntityRecord = EntityRecord> {
  readonly filters: TFilters;
  readonly keys?: readonly string[] | undefined;
  readonly ifNoneMatchCas?: string | undefined;
}

export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
  readonly cmd: string;
  readonly args: TArgs;
  readonly opId: string | null;
  readonly expectedCas: string | null;
}

export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
}

export interface DyffrDriver<
  TEntity extends EntityRecord = EntityRecord,
  TFilters extends EntityRecord = EntityRecord,
  TArgs extends EntityRecord = EntityRecord,
> extends DriverReadHooks<TEntity> {
  readonly resolveAuthz: () => Promise<AuthzIdentity>;
  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
  readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
  readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
}
