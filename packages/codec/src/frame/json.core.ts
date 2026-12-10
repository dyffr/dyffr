import {
  type DiffOp,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type JsonObject,
  type JsonValue,
  type PrecondStatus,
  compareUtf8,
  encodeUtf8,
  isJsonArray,
} from "@dyffr/contracts";

const IDENT_KEY_RE = /^[A-Za-z0-9_.-]+$/;

function formatMapKey(key: string): string {
  return IDENT_KEY_RE.test(key) ? key : JSON.stringify(key);
}

export function estimateTokensCore(text: string): number {
  return Math.ceil(encodeUtf8(text).length / 4);
}

function formatAttrValueCore(value: JsonValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  if (isJsonArray(value)) return `[${value.map(formatAttrValueCore).join(",")}]`;
  const parts = Object.entries(value)
    .toSorted(([a], [b]) => compareUtf8(a, b))
    .map(([k, v]) => `${formatMapKey(k)}=${formatAttrValueCore(v)}`);
  return `{${parts.join(",")}}`;
}

function formatEntityAttrsCore(entity: JsonObject, keyField: string): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(entity).toSorted(([a], [b]) => compareUtf8(a, b))) {
    if (k !== keyField) parts.push(`${formatMapKey(k)}=${formatAttrValueCore(v)}`);
  }
  return parts.join(" ");
}

export function formatDiffOpLineCore(op: DiffOp, keyField: string): string {
  switch (op.kind) {
    case "add": {
      const attrs = formatEntityAttrsCore(op.attrs, keyField);
      return attrs.length > 0 ? `+ ${op.key} ${attrs}` : `+ ${op.key}`;
    }
    case "remove":
      return `- ${op.key}`;
    case "collapse":
      return `- ${op.prefix}* (${String(op.count)})`;
    case "replace":
      return `~ ${op.key} ${op.pointer}: ${formatAttrValueCore(op.prev)}\u2192${formatAttrValueCore(op.next)}`;
    case "insert":
      return `~ ${op.key} +${op.pointer} ${formatAttrValueCore(op.value)}`;
    case "delete":
      return `~ ${op.key} -${op.pointer}`;
    case "reveal": {
      const attrs = formatEntityAttrsCore(op.attrs, keyField);
      return attrs.length > 0 ? `> ${op.key} ${attrs}` : `> ${op.key}`;
    }
    case "hide":
      return `< ${String(op.count)}`;
  }
}

export function formatBoundaryLineCore(boundary: FrameBoundary, upstreamTruncated: boolean, escapePart: (v: string) => string): string {
  const plus = upstreamTruncated ? "+" : "";
  return `... ${String(boundary.shown)}/${String(boundary.total)}${plus} >${escapePart(boundary.after)}`;
}

export function formatSnapshotLinesCore(
  header: string,
  entities: readonly JsonObject[],
  keyField: string,
  minimumBig: boolean,
): readonly string[] {
  const lines: string[] = [header];
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    if (entity === undefined) continue;
    const key = typeof entity[keyField] === "string" ? entity[keyField] : "";
    const sigil = minimumBig && i === 0 ? "!big" : "+";
    const attrs = formatEntityAttrsCore(entity, keyField);
    lines.push(attrs.length > 0 ? `${sigil} ${key} ${attrs}` : `${sigil} ${key}`);
  }
  return lines;
}

export function formatPlanLineCore(precond: PrecondStatus, cas: string | null, escapePart: (v: string) => string): string {
  const casPart = cas === null ? "none" : escapePart(cas);
  return `? plan precond=${precond} cas=${casPart}`;
}

export function buildFrameJsonCore(envelope: FrameJsonEnvelope): string {
  const out: Record<string, JsonValue> = {
    token: envelope.token,
    kind: envelope.kind,
  };
  if (envelope.entities !== undefined) out["entities"] = envelope.entities;
  if (envelope.ops !== undefined) out["ops"] = envelope.ops.map(opToJson);
  if (envelope.precond !== undefined) out["precond"] = envelope.precond;
  if (envelope.boundary !== undefined) {
    const b: Record<string, JsonValue> = { shown: envelope.boundary.shown, total: envelope.boundary.total };
    if (envelope.boundary.has_more !== undefined) b["has_more"] = envelope.boundary.has_more;
    b["after"] = envelope.boundary.after;
    out["boundary"] = b;
  }
  return JSON.stringify(out);
}

function opToJson(op: DiffOp): JsonObject {
  switch (op.kind) {
    case "add":
      return { kind: "add", key: op.key, attrs: op.attrs };
    case "remove":
      return { kind: "remove", key: op.key };
    case "collapse":
      return { kind: "collapse", prefix: op.prefix, count: op.count };
    case "replace":
      return { kind: "replace", key: op.key, pointer: op.pointer, prev: op.prev, next: op.next };
    case "insert":
      return { kind: "insert", key: op.key, pointer: op.pointer, value: op.value };
    case "delete":
      return { kind: "delete", key: op.key, pointer: op.pointer };
    case "reveal":
      return { kind: "reveal", key: op.key, attrs: op.attrs };
    case "hide":
      return { kind: "hide", count: op.count };
  }
}
