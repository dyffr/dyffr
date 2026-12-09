import type { EntityRecord, JsonObject } from "@dyffr/contracts";

export interface OrderedItem<TEntity extends EntityRecord> {
  readonly key: string;
  readonly priority: number;
  readonly raw: TEntity;
  readonly sync: JsonObject;
  readonly render: JsonObject;
  readonly selected: JsonObject;
}
