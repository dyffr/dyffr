import type { JsonObject, JsonValue } from "@dyffr/contracts";

function formatCell(value: JsonValue | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return JSON.stringify(value);
}

function collectColumns(entities: readonly JsonObject[], explicit?: readonly string[]): readonly string[] {
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const cols: string[] = [];
  for (const entity of entities) {
    for (const key of Object.keys(entity)) {
      if (!cols.includes(key)) cols.push(key);
    }
  }
  return cols;
}

export function renderHumanTableCore(entities: readonly JsonObject[], columns?: readonly string[], terminalWidth?: number): string {
  if (entities.length === 0) return "(empty)";
  const cols = collectColumns(entities, columns);
  const maxColWidth = Math.max(12, Math.floor(((terminalWidth ?? 100) - cols.length * 2) / cols.length));
  const truncate = (s: string): string => (s.length > maxColWidth ? `${s.slice(0, maxColWidth - 1)}…` : s);
  const widths = cols.map((col) => {
    let maxW = col.length;
    for (const entity of entities) {
      const len = truncate(formatCell(entity[col])).length;
      if (len > maxW) maxW = len;
    }
    return maxW;
  });
  const header = `\u001b[1;36m ${cols.map((col, idx) => col.toUpperCase().padEnd(widths[idx] ?? col.length)).join("  ")}\u001b[0m`;
  const rows = entities.map(
    (entity) => ` ${cols.map((col, idx) => truncate(formatCell(entity[col])).padEnd(widths[idx] ?? col.length)).join("  ")}`,
  );
  return [header, ...rows].join("\n");
}
