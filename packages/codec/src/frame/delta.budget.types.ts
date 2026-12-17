import type { EntityRecord } from "@dyffr/contracts";
import type { DeltaDeps } from "./delta.types";
import type { OrderedItem } from "./slicer.types";

interface BudgetWindowResult {
  readonly shown: readonly OrderedItem<EntityRecord>[];
  readonly cutKey: string | undefined;
  readonly minimumBig: boolean;
  readonly truncated: boolean;
}

export function fitBudgetWindow<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  afterSliced: readonly OrderedItem<EntityRecord>[],
  upstreamTruncated: boolean,
  budget: number | undefined,
  buildTextFor: (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean) => string,
): BudgetWindowResult {
  if (budget === undefined || afterSliced.length === 0) {
    const hasMore = upstreamTruncated;
    return {
      shown: afterSliced,
      cutKey: hasMore ? afterSliced[afterSliced.length - 1]?.key : undefined,
      minimumBig: false,
      truncated: hasMore,
    };
  }
  let accepted = 0;
  for (let i = 0; i < afterSliced.length; i++) {
    const candidate = afterSliced.slice(0, i + 1);
    const lastKey = candidate[candidate.length - 1]?.key;
    const hasMore = candidate.length < afterSliced.length || upstreamTruncated;
    if (estimateFrameTokens(deps, buildTextFor(candidate, hasMore ? lastKey : undefined, false)) <= budget) {
      accepted = i + 1;
      continue;
    }
    if (i === 0) return { shown: candidate, cutKey: lastKey, minimumBig: true, truncated: true };
    break;
  }
  const shown = afterSliced.slice(0, accepted);
  const hasMore = shown.length < afterSliced.length || upstreamTruncated;
  return { shown, cutKey: hasMore ? shown[shown.length - 1]?.key : undefined, minimumBig: false, truncated: hasMore };
}

function estimateFrameTokens<TEntity extends EntityRecord>(deps: DeltaDeps<TEntity>, text: string): number {
  let total = 0;
  for (const line of text.split("\n")) {
    let tokens = deps.estimateTokens(line);
    if (line.startsWith("+ ") || line.startsWith("!big ")) tokens += 3;
    total += tokens;
  }
  return total;
}
