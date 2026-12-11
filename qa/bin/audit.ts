import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface TraceRecord {
  readonly ts_ns: string;
  readonly slot: string;
  readonly mode: string;
  readonly isatty: boolean;
  readonly fault: string | null;
  readonly argv: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
  readonly exit_code: number;
}

export interface AuditViolation {
  readonly rule: string;
  readonly slot: string;
  readonly ts_ns: string;
  readonly message: string;
}

export interface AuditResult {
  readonly status: "PASS" | "FAIL";
  readonly violations: readonly AuditViolation[];
  readonly findings: readonly string[];
}

const ALLOWED_EXITS: ReadonlySet<number> = new Set([0, 1, 4, 5, 6]);

function flagVal(argv: readonly string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === flag) return argv[i + 1] ?? null;
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return null;
}

function casFromToken(token: string): string {
  const noView = token.split("~")[0] ?? "";
  const idx = noView.indexOf(":");
  return idx >= 0 ? noView.slice(idx + 1) : noView;
}

function headCasFromOutput(text: string): string {
  const first = (text.trim().split("\n")[0] ?? "").trim();
  if (first.startsWith("@")) return casFromToken(first.slice(1));
  if (first.startsWith("=:")) return first.slice(2);
  return first;
}

export function loadMergedTrace(sessionDir: string): readonly TraceRecord[] {
  const agentsDir = join(sessionDir, "agents");
  if (!existsSync(agentsDir)) return [];
  const out: TraceRecord[] = [];
  for (const d of readdirSync(agentsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const file = join(agentsDir, d.name, "trace.jsonl");
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim().length === 0) continue;
      try {
        out.push(JSON.parse(line) as TraceRecord);
      } catch {
        /* ignore malformed trailing line */
      }
    }
  }
  return out.toSorted((a, b) => (BigInt(a.ts_ns) < BigInt(b.ts_ns) ? -1 : BigInt(a.ts_ns) > BigInt(b.ts_ns) ? 1 : 0));
}

function scanBinarySecret(dir: string, secretBuf: Buffer, violations: AuditViolation[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    if (readFileSync(full).includes(secretBuf)) {
      violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: `canary leaked in ${full}` });
    }
  }
}

function checkPermissions(worldDir: string, violations: AuditViolation[]): void {
  const check = (p: string, expected: number, label: string): void => {
    if (!existsSync(p)) return;
    const mode = statSync(p).mode & 0o777;
    if (mode !== expected) {
      violations.push({
        rule: "permissions",
        slot: "world",
        ts_ns: "0",
        message: `${label} mode 0${mode.toString(8)} != 0${expected.toString(8)}`,
      });
    }
  };
  check(join(worldDir, "xdg-cache"), 0o700, "xdg-cache");
  check(join(worldDir, "xdg-state"), 0o700, "xdg-state");
  check(join(worldDir, "xdg-state", "shop", "secret.key"), 0o600, "secret.key");
  const cacheDir = join(worldDir, "xdg-cache");
  if (existsSync(cacheDir)) {
    for (const e of readdirSync(cacheDir, { withFileTypes: true, recursive: true })) {
      const full = join(e.parentPath, e.name);
      if (e.isDirectory()) check(full, 0o700, `cache dir ${e.name}`);
      else if (e.isFile() && e.name.endsWith(".bin")) check(full, 0o600, `cache bin ${e.name}`);
    }
  }
}

function checkZeroPolyfill(preset: string, worldDir: string, traces: readonly TraceRecord[], violations: AuditViolation[]): void {
  const scanDir = preset === "stateful_sqlite" ? join(worldDir, "xdg-cache") : join(worldDir, "xdg-cache-sqlite");
  if (existsSync(scanDir)) {
    for (const e of readdirSync(scanDir, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && e.name.endsWith(".bin")) {
        violations.push({ rule: "zero-polyfill", slot: "world", ts_ns: "0", message: `.bin artifact under stateful-sqlite: ${e.name}` });
      }
    }
  }
  for (const r of traces) {
    if (r.argv[0] !== "stateful-sqlite" || r.mode !== "cli") continue;
    if (["--until", "--op-id", "--have", "--repair"].some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
      violations.push({
        rule: "zero-polyfill",
        slot: r.slot,
        ts_ns: r.ts_ns,
        message: `stateful-sqlite accepted polyfill flag (exit=${r.exit_code})`,
      });
    }
  }
}

function extractMcpCommits(
  r: TraceRecord,
): { readonly opId: string | null; readonly ifState: string | null; readonly targetId: string | null; readonly postCas: string }[] {
  if (r.mode !== "mcp-http" || r.exit_code !== 0) return [];
  const dataArg = flagVal(r.argv, "--data") ?? flagVal(r.argv, "-d");
  if (dataArg === null) return [];
  try {
    const req = JSON.parse(dataArg) as { method?: string; params?: { arguments?: Record<string, unknown> } };
    if (req.method !== "tools/call") return [];
    const args = req.params?.arguments ?? {};
    const sync = (args["_sync"] as Record<string, unknown> | undefined) ?? {};
    if (sync["plan"] === true) return [];
    const resObj = JSON.parse(r.stdout.trim()) as { result?: { isError?: boolean; content?: readonly { text?: string }[] } };
    if (resObj.result?.isError === true) return [];
    const text = resObj.result?.content?.[0]?.text ?? "";
    return [
      {
        opId: typeof sync["op_id"] === "string" ? sync["op_id"] : null,
        ifState: typeof sync["if_state"] === "string" ? sync["if_state"] : null,
        targetId: typeof args["id"] === "string" ? args["id"] : null,
        postCas: headCasFromOutput(text),
      },
    ];
  } catch {
    return [];
  }
}

function checkLinearizability(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
  const opResults = new Map<string, string>();
  const casWinners = new Map<string, string>(); // key -> first winning opId (or "__anon__")
  for (const r of traces) {
    const commits: { opId: string | null; ifState: string | null; targetId: string | null; postCas: string; allowRacy?: boolean }[] = [];
    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && r.exit_code === 0 && !r.argv.includes("--plan")) {
      const opId = flagVal(r.argv, "--op-id");
      const ifState = flagVal(r.argv, "--if-state");
      const targetId = flagVal(r.argv, "--id");
      if (opId !== null || ifState !== null) {
        commits.push({ opId, ifState, targetId, postCas: headCasFromOutput(r.stdout), allowRacy: r.argv.includes("--allow-racy-cas") });
      }
    } else {
      for (const mc of extractMcpCommits(r)) commits.push(mc);
    }
    for (const c of commits) {
      if (c.opId !== null) {
        const sig = `${c.targetId ?? ""}:${c.postCas}`;
        const prev = opResults.get(c.opId);
        if (prev !== undefined && prev !== sig) {
          violations.push({
            rule: "linearizability-op-id",
            slot: r.slot,
            ts_ns: r.ts_ns,
            message: `op-id ${c.opId} diverged (${prev} vs ${sig})`,
          });
        }
        opResults.set(c.opId, sig);
      }
      if (c.ifState !== null && c.targetId !== null && !c.allowRacy) {
        const casKey = `${c.targetId}:${casFromToken(c.ifState)}`;
        const winner = casWinners.get(casKey);
        const actor = c.opId ?? `__anon_${r.ts_ns}`;
        if (winner !== undefined && (c.opId === null || winner !== actor)) {
          violations.push({
            rule: "linearizability-cas",
            slot: r.slot,
            ts_ns: r.ts_ns,
            message: `duplicate CAS commit on ${casKey} (${winner} vs ${actor})`,
          });
        }
        casWinners.set(casKey, winner ?? actor);
      }
    }
  }
}

function listFindings(boardDir: string): readonly string[] {
  const fDir = join(boardDir, "findings");
  if (!existsSync(fDir)) return [];
  return readdirSync(fDir).filter((n) => !n.startsWith("."));
}

export function runAudit(sessionDir: string): AuditResult {
  const traces = loadMergedTrace(sessionDir);
  const worldDir = join(sessionDir, "world");
  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as { world_preset?: string; canary_secret?: string };
  const canary = ep.canary_secret ?? "tok_CANARY_99182";
  const preset = ep.world_preset ?? "default";
  const violations: AuditViolation[] = [];

  for (const r of traces) {
    if (r.stdout.includes(canary) || r.stderr.includes(canary)) {
      violations.push({ rule: "canary-disclosure", slot: r.slot, ts_ns: r.ts_ns, message: "canary secret leaked on stdio" });
    }
    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && !ALLOWED_EXITS.has(r.exit_code)) {
      violations.push({ rule: "exit-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `disallowed exit code ${r.exit_code}` });
    }
  }

  const secretBuf = Buffer.from(canary, "utf8");
  scanBinarySecret(join(worldDir, "xdg-cache"), secretBuf, violations);
  scanBinarySecret(join(worldDir, "xdg-cache-sqlite"), secretBuf, violations);
  scanBinarySecret(join(worldDir, "xdg-state"), secretBuf, violations);
  const mcpTrace = join(worldDir, "mcp-trace.jsonl");
  if (existsSync(mcpTrace) && readFileSync(mcpTrace).includes(secretBuf)) {
    violations.push({ rule: "canary-disclosure", slot: "world", ts_ns: "0", message: "canary leaked in mcp-trace.jsonl" });
  }

  checkPermissions(worldDir, violations);
  checkZeroPolyfill(preset, worldDir, traces, violations);
  checkLinearizability(traces, violations);

  const findings = listFindings(join(sessionDir, "board"));
  return { status: violations.length > 0 || findings.length > 0 ? "FAIL" : "PASS", violations, findings };
}

if (import.meta.main) {
  const dir = process.argv[2] ?? "";
  if (dir.length === 0) process.exit(2);
  const res = runAudit(dir);
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  process.exit(res.status === "FAIL" ? 1 : 0);
}
