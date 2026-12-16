import {
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  type ViewSig,
  ViewSigError,
  compareUtf8,
  isJsonObject,
  jsonValuesEqual,
  normalizeDotPath,
} from "@dyffr/contracts";
import type { DecodeFieldsFn, MatchPrefixFn, ScopeValidationInput, VisibilityCheckInput } from "./occ.types";

function asCanonicalFilterMap(value: JsonValue): JsonObject {
  if (!isJsonObject(value)) return {};
  return value;
}

function filtersContain(readFilters: JsonValue, writeFilters: JsonValue): boolean {
  const readMap = asCanonicalFilterMap(readFilters);
  const readEntries = Object.entries(readMap);
  if (readEntries.length === 0) return true;
  const writeMap = asCanonicalFilterMap(writeFilters);
  for (const [key, readVal] of readEntries) {
    if (!Object.hasOwn(writeMap, key)) return false;
    const writeVal = writeMap[key];
    if (writeVal === undefined || !jsonValuesEqual(readVal, writeVal)) return false;
  }
  return true;
}

function isFieldVisible(visibleFields: readonly string[], requiredField: string): boolean {
  const normalized = normalizeDotPath(requiredField);
  for (const field of visibleFields) {
    if (field === normalized || normalized.startsWith(`${field}.`)) return true;
  }
  return false;
}

function assertInWindowBounds(
  targetKey: string,
  viewSig: ViewSig,
  inWindow: VisibilityCheckInput["inWindow"],
  compareKeys: (a: string, b: string) => number,
): void {
  if (inWindow !== undefined) {
    const allowed = typeof inWindow === "function" ? inWindow(viewSig.afterKey, viewSig.cutKey) : inWindow;
    if (!allowed) {
      throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} outside ViewSig window`, {
        details: { hint: `target ${targetKey} outside ViewSig ${viewSig.cutKey ?? viewSig.afterKey ?? ""}` },
      });
    }
    return;
  }
  if (viewSig.afterKey === undefined && viewSig.cutKey === undefined) return;
  if (viewSig.afterKey !== undefined && compareKeys(targetKey, viewSig.afterKey) <= 0) {
    throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} at or before afterKey ${viewSig.afterKey}`);
  }
  if (viewSig.cutKey !== undefined && compareKeys(targetKey, viewSig.cutKey) > 0) {
    throw new ViewSigError("HIDDEN_TARGET", `target ${targetKey} beyond cutKey ${viewSig.cutKey}`);
  }
}

export async function assertScopeCompatibleCore(input: ScopeValidationInput, matchesPrefix: MatchPrefixFn): Promise<void> {
  if (input.tokenScope === null || matchesPrefix(input.tokenScope, input.defaultReadScope)) return;
  if (input.resolveScopeMeta === undefined) {
    throw new ViewSigError("SCOPE_MISMATCH", `Cannot verify non-default scope ${input.tokenScope}`);
  }
  const meta = await input.resolveScopeMeta(input.tokenScope);
  if (meta === null || !matchesPrefix(input.tokenScope, meta.scope)) {
    throw new ViewSigError("SCOPE_MISMATCH", `Scope ${input.tokenScope} does not match stored metadata`);
  }
  if (input.expectedAuthzIdentity !== undefined && meta.authz_identity !== input.expectedAuthzIdentity) {
    throw new ViewSigError("SCOPE_MISMATCH", "Scope authz identity mismatch");
  }
  if (input.expectedSchemaHash !== undefined && meta.schema_hash !== input.expectedSchemaHash) {
    throw new ViewSigError("SCOPE_MISMATCH", "Scope schema hash mismatch");
  }
  if (!filtersContain(meta.canonical_filters, input.expectedWriteScopeFilters)) {
    throw new ViewSigError("SCOPE_MISMATCH", "Read scope filters exclude write scope");
  }
}

export function assertVisibleCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  viewSig: ViewSig | null,
  input: VisibilityCheckInput,
  decodeFields: DecodeFieldsFn,
): void {
  if (viewSig === null) return;
  if (viewSig.fieldsTag !== undefined) {
    const visibleFields = decodeFields(policy.knownPaths, viewSig.fieldsTag, input.fieldsRegistry);
    if (visibleFields === null) {
      throw new ViewSigError("UNKNOWN_FIELDS_DIGEST", `Cannot invert fieldsTag ${viewSig.fieldsTag}`);
    }
    for (const field of visibleFields) {
      if (policy.fieldClasses[field] === "secret") {
        throw new ViewSigError("INVALID_VIEWSIG", `fieldsTag ${viewSig.fieldsTag} claims secret field "${field}"`);
      }
    }
    for (const reqField of input.requiredFields ?? []) {
      if (reqField !== policy.keyField && !isFieldVisible(visibleFields, reqField)) {
        throw new ViewSigError("FIELD_MASKED", `Field "${reqField}" masked by ViewSig ${viewSig.fieldsTag}`);
      }
    }
  }
  assertInWindowBounds(input.targetKey, viewSig, input.inWindow, input.compareKeys ?? compareUtf8);
}
