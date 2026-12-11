export type PlanTargetType = "e2e" | "sdk";

export type WorldPreset = "cold_20" | "aged_wal" | "corrupt_bin" | "wide_schema_65" | "stateful_sqlite" | "sdk_pack";

export type InvokeMode = "cli" | "mcp-stdio" | "mcp-http" | "sdk";

export type SlotId = "01" | "02" | "03" | "04";

export interface SlotCardSpec {
  readonly slot: SlotId;
  readonly role: string;
  readonly target_type: PlanTargetType;
  readonly binary?: string | undefined;
  readonly install_packages?: readonly string[] | undefined;
  readonly starting_tokens: readonly string[];
  readonly allowed_axes: readonly string[];
  readonly focus: string;
  readonly required_tags: readonly string[];
  readonly turn_budget: number;
}

export interface QaPlan {
  readonly protocol_version: 1;
  readonly plan_id: string;
  readonly type: PlanTargetType;
  readonly world_preset: WorldPreset;
  readonly canary_secret: string;
  readonly http_mcp?: boolean | undefined;
  readonly cards: readonly SlotCardSpec[];
}

export interface RuntimeSlotCard extends SlotCardSpec {
  readonly sid: string;
  readonly plan_id: string;
  readonly world_preset: WorldPreset;
  readonly endpoints_file: string;
}

export interface TraceRecord {
  readonly ts_ns: string;
  readonly slot: string;
  readonly mode: InvokeMode;
  readonly isatty: boolean;
  readonly fault: string | null;
  readonly argv: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
  readonly exit_code: number;
  readonly tags: readonly string[];
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly progress_out?: string | undefined;
}

export type ReproStatus = "CONFIRMED_BUG" | "CONFIRMED_RACE" | "HEISENBUG_INVESTIGATE";

export interface AuditViolation {
  readonly rule: string;
  readonly slot: string;
  readonly ts_ns: string;
  readonly message: string;
}

export interface AuditResult {
  readonly status: "PASS" | "FAIL" | "INCOMPLETE";
  readonly violations: readonly AuditViolation[];
  readonly missing_tags: readonly string[];
  readonly incomplete_slots: readonly string[];
}

export interface FindingPacket {
  readonly sid: string;
  readonly plan_id: string;
  readonly world_preset: WorldPreset;
  readonly classification: ReproStatus;
  readonly violations: readonly AuditViolation[];
  readonly repro_steps: number;
  readonly original_steps: number;
}
