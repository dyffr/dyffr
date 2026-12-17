import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface TraceRecord {
  readonly ts_ns: string;
  readonly slot: string;
  readonly mode: string;
  readonly isatty: boolean;
  readonly fault: string | null;
  readonly argv: readonly string[];
  readonly stdin?: string;
  readonly request_body?: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly exit_code: number;
  readonly progress_fd?: number;
  readonly progress_out?: string;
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
const READ_VERBS = /^(orders?|items?|products?|users?|nodes?|rows?|query|(?:get|list|show|read|fetch)(?:$|[A-Z_-].*))$/;
const CLI_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--id",
  "--since",
  "--have",
  "--repair",
  "--fields",
  "--budget",
  "--after",
  "--format",
  "--if-state",
  "--op-id",
  "--until",
  "--timeout",
  "--progress-fd",
  "--port",
]);
const AXIS_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--since",
  "--have",
  "--repair",
  "--fields",
  "--budget",
  "--after",
  "--format",
  "--if-state",
  "--op-id",
  "--until",
  "--timeout",
  "--progress-fd",
]);
const AXIS_BOOL_FLAGS: ReadonlySet<string> = new Set(["--plan", "--allow-racy-cas"]);
const FORBIDDEN_SQLITE_FLAGS: readonly string[] = ["--until", "--timeout", "--progress-fd", "--op-id", "--have", "--repair"];
const FORBIDDEN_SQLITE_SYNC_KEYS: readonly string[] = ["until", "timeout", "progress_fd", "op_id", "have", "repair"];
const ALLOWED_MCP_OUTCOMES: ReadonlySet<string> = new Set(["ERROR", "CONFLICT", "GATE_TIMEOUT", "AMBIGUOUS_COMMIT"]);
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI CSI escape detection for TTY bleed audit
const ANSI_CSI_RE = /\x1b\[[0-9;]*[mKGHJ]/gu;

function flagVal(argv: readonly string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === flag) return argv[i + 1] ?? null;
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return null;
}

function cliSubcommand(argv: readonly string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a.startsWith("--")) {
      if (!a.includes("=") && CLI_VALUE_FLAGS.has(a)) i++;
      continue;
    }
    if (!a.startsWith("-")) return a;
  }
  return null;
}

function casFromToken(token: string): string {
  const noView = token.split("~")[0] ?? "";
  const idx = noView.indexOf(":");
  return idx >= 0 ? noView.slice(idx + 1) : noView;
}

function headCasFromOutput(text: string, stripAnsi = false): string {
  const clean = stripAnsi ? text.replace(ANSI_CSI_RE, "") : text;
  const trimmed = clean.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as { token?: unknown };
      return typeof obj.token === "string" ? casFromToken(obj.token) : "";
    } catch {
      /* fall through */
    }
  }
  const first = (trimmed.split("\n")[0] ?? "").trim();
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
  check(join(worldDir, "xdg-state", "shop"), 0o700, "xdg-state/shop");
  check(join(worldDir, "xdg-state", "shop", "secret.key"), 0o600, "secret.key");
  check(join(worldDir, "xdg-state", "stateful-sqlite"), 0o700, "xdg-state/stateful-sqlite");
  check(join(worldDir, "xdg-state", "stateful-sqlite", "secret.key"), 0o600, "sqlite secret.key");
  for (const dirName of ["xdg-cache", "xdg-cache-sqlite"]) {
    const cacheDir = join(worldDir, dirName);
    if (!existsSync(cacheDir)) continue;
    for (const e of readdirSync(cacheDir, { withFileTypes: true, recursive: true })) {
      const full = join(e.parentPath, e.name);
      if (e.isDirectory()) check(full, 0o700, `${dirName} dir ${e.name}`);
      else if (e.isFile() && e.name.endsWith(".bin")) check(full, 0o600, `${dirName} bin ${e.name}`);
    }
  }
}

interface McpRpcMsg {
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: { readonly name?: string; readonly arguments?: Record<string, unknown> };
  readonly result?: {
    readonly isError?: boolean;
    readonly _meta?: { readonly outcome?: unknown };
    readonly content?: readonly { readonly text?: string }[];
  };
  readonly error?: unknown;
}

function parseJsonLines(raw: string): readonly McpRpcMsg[] {
  const out: McpRpcMsg[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      out.push(JSON.parse(t) as McpRpcMsg);
    } catch {
      /* ignore non-JSON line */
    }
  }
  return out;
}

function extractHttpBody(r: TraceRecord): string | null {
  if (r.request_body !== undefined) return r.request_body;
  return (
    flagVal(r.argv, "--data") ??
    flagVal(r.argv, "-d") ??
    flagVal(r.argv, "--data-raw") ??
    flagVal(r.argv, "--data-binary") ??
    flagVal(r.argv, "--json")
  );
}

function targetsPorts(argv: readonly string[], ports: ReadonlySet<string>): boolean {
  if (ports.size === 0) return false;
  for (const a of argv) {
    if (!a.includes("://")) continue;
    try {
      if (ports.has(new URL(a).port)) return true;
    } catch {
      /* ignore malformed url */
    }
  }
  return false;
}

function canonicalDomainArgsCli(argv: readonly string[]): string {
  const parts: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] ?? "";
    const eq = a.indexOf("=");
    const key = eq >= 0 ? a.slice(0, eq) : a;
    if (AXIS_BOOL_FLAGS.has(key)) continue;
    if (AXIS_VALUE_FLAGS.has(key)) {
      if (eq < 0) i++;
      continue;
    }
    parts.push(a);
  }
  return parts.join("\0");
}

function canonicalDomainArgsMcp(toolName: string, args: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        if (k === "_sync" || k === "_meta") continue;
        out[k] = norm((v as Record<string, unknown>)[k]);
      }
      return out;
    }
    return v;
  };
  return `${toolName}:${JSON.stringify(norm(args))}`;
}

function checkZeroPolyfill(
  worldDir: string,
  traces: readonly TraceRecord[],
  sqlitePorts: ReadonlySet<string>,
  violations: AuditViolation[],
): void {
  const scanDir = join(worldDir, "xdg-cache-sqlite");
  if (existsSync(scanDir)) {
    for (const e of readdirSync(scanDir, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && e.name.endsWith(".bin")) {
        violations.push({ rule: "zero-polyfill", slot: "world", ts_ns: "0", message: `.bin artifact under stateful-sqlite: ${e.name}` });
      }
    }
  }
  for (const r of traces) {
    if (r.argv[0] === "stateful-sqlite" && r.mode === "cli") {
      if (FORBIDDEN_SQLITE_FLAGS.some((f) => r.argv.includes(f) || flagVal(r.argv, f) !== null) && r.exit_code !== 1) {
        violations.push({
          rule: "zero-polyfill",
          slot: r.slot,
          ts_ns: r.ts_ns,
          message: `stateful-sqlite accepted polyfill flag (exit=${r.exit_code})`,
        });
      }
    }
    if (r.argv[0] === "stateful-sqlite" && r.mode === "mcp-stdio" && r.stdin !== undefined) {
      const reqs = parseJsonLines(r.stdin);
      const ress = parseJsonLines(r.stdout).filter((m) => m.result !== undefined || m.error !== undefined);
      const byId = new Map(ress.filter((m) => m.id != null).map((m) => [String(m.id), m]));
      for (const req of reqs) {
        if (req.method !== "tools/call") continue;
        const sync = (req.params?.arguments?.["_sync"] as Record<string, unknown> | undefined) ?? {};
        if (!FORBIDDEN_SQLITE_SYNC_KEYS.some((k) => sync[k] !== undefined)) continue;
        const res = req.id != null ? byId.get(String(req.id)) : undefined;
        if (res !== undefined && res.error === undefined && res.result?.isError !== true) {
          violations.push({
            rule: "zero-polyfill",
            slot: r.slot,
            ts_ns: r.ts_ns,
            message: "stateful-sqlite mcp-stdio accepted forbidden _sync key",
          });
        }
      }
    }
    if (r.mode === "mcp-http" && targetsPorts(r.argv, sqlitePorts) && r.exit_code === 0) {
      const body = extractHttpBody(r);
      if (body === null) continue;
      try {
        const req = JSON.parse(body) as McpRpcMsg;
        const sync = (req.params?.arguments?.["_sync"] as Record<string, unknown> | undefined) ?? {};
        if (req.method === "tools/call" && FORBIDDEN_SQLITE_SYNC_KEYS.some((k) => sync[k] !== undefined)) {
          const resObj = parseMcpBody(r.stdout);
          if (resObj !== null && resObj.error === undefined && resObj.result?.isError !== true) {
            violations.push({
              rule: "zero-polyfill",
              slot: r.slot,
              ts_ns: r.ts_ns,
              message: "stateful-sqlite mcp-http accepted forbidden _sync key",
            });
          }
        }
      } catch {
        /* ignore invalid payload */
      }
    }
  }
}

function parseMcpBody(raw: string): McpRpcMsg | null {
  let trimmed = raw.trim();
  if (trimmed.startsWith("HTTP/")) {
    const split = trimmed.indexOf("\r\n\r\n");
    const lf = trimmed.indexOf("\n\n");
    const cut = split >= 0 ? split + 4 : lf >= 0 ? lf + 2 : -1;
    if (cut >= 0) trimmed = trimmed.slice(cut).trim();
  }
  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as McpRpcMsg;
  const dataLines = trimmed
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((l) => l.startsWith("{"));
  const last = dataLines[dataLines.length - 1];
  return last !== undefined ? (JSON.parse(last) as McpRpcMsg) : null;
}

interface ExtractedCommit {
  readonly opId: string | null;
  readonly ifState: string | null;
  readonly targetId: string | null;
  readonly argsSig: string;
  readonly postCas: string;
  readonly allowRacy: boolean;
  readonly isRead: boolean;
}

function toMcpCommit(req: McpRpcMsg, resObj: McpRpcMsg | null): ExtractedCommit | null {
  if (req.method !== "tools/call" || resObj === null || resObj.error !== undefined || resObj.result?.isError === true) return null;
  const toolName = req.params?.name ?? "";
  const args = req.params?.arguments ?? {};
  const sync = (args["_sync"] as Record<string, unknown> | undefined) ?? {};
  if (sync["plan"] === true) return null;
  const text = resObj.result?.content?.[0]?.text ?? "";
  return {
    opId: typeof sync["op_id"] === "string" ? sync["op_id"] : null,
    ifState: typeof sync["if_state"] === "string" ? sync["if_state"] : null,
    targetId: typeof args["id"] === "string" ? args["id"] : null,
    argsSig: canonicalDomainArgsMcp(toolName, args),
    postCas: headCasFromOutput(text),
    allowRacy: sync["allow_racy_cas"] === true,
    isRead: READ_VERBS.test(toolName),
  };
}

function extractMcpCommits(r: TraceRecord): readonly ExtractedCommit[] {
  if (r.mode === "mcp-http" && r.exit_code === 0) {
    const dataArg = extractHttpBody(r);
    if (dataArg === null) return [];
    try {
      const req = JSON.parse(dataArg) as McpRpcMsg;
      const commit = toMcpCommit(req, parseMcpBody(r.stdout));
      return commit !== null ? [commit] : [];
    } catch {
      return [];
    }
  }
  if (r.mode === "mcp-stdio" && r.stdin !== undefined) {
    const reqs = parseJsonLines(r.stdin);
    const ress = parseJsonLines(r.stdout).filter((m) => m.result !== undefined || m.error !== undefined);
    const byId = new Map(ress.filter((m) => m.id != null).map((m) => [String(m.id), m]));
    const commits: ExtractedCommit[] = [];
    for (const req of reqs) {
      if (req.id == null) continue;
      const commit = toMcpCommit(req, byId.get(String(req.id)) ?? null);
      if (commit !== null) commits.push(commit);
    }
    return commits;
  }
  return [];
}

function checkLinearizability(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
  const opResults = new Map<string, string>();
  const casWinners = new Map<string, string>(); // key -> first winning opId (or "__anon__")
  for (const r of traces) {
    const commits: ExtractedCommit[] = [];
    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && r.exit_code === 0 && !r.argv.includes("--plan")) {
      const opId = flagVal(r.argv, "--op-id");
      const ifState = flagVal(r.argv, "--if-state");
      const targetId = flagVal(r.argv, "--id");
      const subcmd = cliSubcommand(r.argv);
      if (opId !== null || ifState !== null) {
        commits.push({
          opId,
          ifState,
          targetId,
          argsSig: canonicalDomainArgsCli(r.argv),
          postCas: headCasFromOutput(r.stdout, r.isatty),
          allowRacy: r.argv.includes("--allow-racy-cas"),
          isRead: subcmd !== null && READ_VERBS.test(subcmd),
        });
      }
    } else {
      for (const mc of extractMcpCommits(r)) commits.push(mc);
    }
    for (const c of commits) {
      if (c.opId !== null && !c.isRead) {
        const sig = `${c.targetId ?? ""}:${c.argsSig}:${c.postCas}`;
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
      if (c.ifState !== null && c.targetId !== null && !c.allowRacy && !c.isRead) {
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

function checkWireContracts(traces: readonly TraceRecord[], violations: AuditViolation[]): void {
  for (const r of traces) {
    if (r.mode === "cli" && (r.argv[0] === "shop" || r.argv[0] === "stateful-sqlite") && !r.isatty) {
      const first = (r.stdout.trim().split("\n")[0] ?? "").trim();
      if (r.exit_code === 0 && ANSI_CSI_RE.test(r.stdout)) {
        violations.push({
          rule: "tty-ansi-bleed",
          slot: r.slot,
          ts_ns: r.ts_ns,
          message: "ANSI escape sequence emitted to non-TTY stdout",
        });
      }
      if (r.exit_code === 0 && r.argv.includes("--plan")) {
        const isJson = flagVal(r.argv, "--format") === "json";
        let badPlan = first.startsWith("@") || first.startsWith("=") || first.startsWith("?!");
        if (!badPlan && isJson) {
          try {
            const obj = JSON.parse(r.stdout) as { kind?: unknown; token?: unknown };
            if (obj.kind !== "plan" || obj.token !== null) badPlan = true;
          } catch {
            badPlan = true;
          }
        } else if (!badPlan && !first.startsWith("? plan ")) {
          badPlan = true;
        }
        if (badPlan) {
          violations.push({ rule: "plan-contract", slot: r.slot, ts_ns: r.ts_ns, message: `invalid --plan output: ${first}` });
        }
      }
      if (r.exit_code === 4 && first.startsWith("?!")) {
        violations.push({ rule: "conflict-contract", slot: r.slot, ts_ns: r.ts_ns, message: `exit 4 emitted ambiguous marker: ${first}` });
      }
      if (r.argv[0] === "shop" && r.exit_code === 5 && !first.startsWith("@") && !first.startsWith("=") && !first.startsWith("{")) {
        violations.push({
          rule: "gate-timeout-contract",
          slot: r.slot,
          ts_ns: r.ts_ns,
          message: `exit 5 missing observed frame: ${first}`,
        });
      }
      if (r.argv[0] === "shop" && r.exit_code === 6) {
        if (first.startsWith("@") || first.startsWith("=") || (flagVal(r.argv, "--op-id") !== null && !first.startsWith("?! "))) {
          violations.push({ rule: "ambiguous-contract", slot: r.slot, ts_ns: r.ts_ns, message: `invalid exit 6 stdout: ${first}` });
        }
      }
    }
    const mcpMsgs: readonly McpRpcMsg[] =
      r.mode === "mcp-http" && r.exit_code === 0
        ? (() => {
            try {
              const m = parseMcpBody(r.stdout);
              return m !== null ? [m] : [];
            } catch {
              return [];
            }
          })()
        : r.mode === "mcp-stdio"
          ? parseJsonLines(r.stdout).filter((m) => m.result !== undefined)
          : [];
    for (const msg of mcpMsgs) {
      if (msg.result?.isError !== true) continue;
      const outcome = msg.result._meta?.outcome;
      if (typeof outcome === "string" && !ALLOWED_MCP_OUTCOMES.has(outcome)) {
        violations.push({ rule: "mcp-outcome-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `invalid MCP _meta.outcome ${outcome}` });
      }
      if (outcome === "ERROR" || outcome === "AMBIGUOUS_COMMIT") {
        const first = (msg.result.content?.[0]?.text ?? "").trim().split("\n")[0]?.trim() ?? "";
        if (first.startsWith("@") || first.startsWith("=")) {
          violations.push({ rule: "mcp-outcome-lattice", slot: r.slot, ts_ns: r.ts_ns, message: `MCP ${outcome} emitted state token` });
        }
      }
    }
  }
}

function listFindings(boardDir: string): readonly string[] {
  const fDir = join(boardDir, "findings");
  if (!existsSync(fDir)) return [];
  return readdirSync(fDir).filter((n) => !n.startsWith("."));
}

function checkQaMap(
  sessionDir: string,
  preset: string,
  traces: readonly TraceRecord[],
  findings: readonly string[],
  violations: AuditViolation[],
): void {
  const mapPath = join(sessionDir, "board", "qa-map.json");
  if (!existsSync(mapPath)) return;
  const qaMap = JSON.parse(readFileSync(mapPath, "utf8")) as {
    min_e2e_ratio?: number;
    missions?: readonly { id: string; presets?: readonly string[] }[];
  };
  const minRatio = qaMap.min_e2e_ratio ?? 0.5;
  const e2eCount = traces.filter((r) => r.mode !== "sdk").length;
  const ratio = traces.length > 0 ? e2eCount / traces.length : 0;
  if (traces.length === 0 || ratio < minRatio) {
    violations.push({
      rule: "e2e-ratio",
      slot: "board",
      ts_ns: "0",
      message: `e2e ratio ${ratio.toFixed(2)} (${e2eCount}/${traces.length}) < ${minRatio}`,
    });
  }
  if (findings.length > 0) return;
  const doneDir = join(sessionDir, "board", "done");
  const done = existsSync(doneDir) ? new Set(readdirSync(doneDir)) : new Set<string>();
  for (const m of qaMap.missions ?? []) {
    if (m.presets !== undefined && !m.presets.includes(preset)) continue;
    if (!done.has(m.id)) violations.push({ rule: "qa-coverage", slot: "board", ts_ns: "0", message: `incomplete mission: ${m.id}` });
  }
}

export function runAudit(sessionDir: string): AuditResult {
  const traces = loadMergedTrace(sessionDir);
  const worldDir = join(sessionDir, "world");
  const ep = JSON.parse(readFileSync(join(worldDir, "endpoints.json"), "utf8")) as {
    world_preset?: string;
    canary_secret?: string;
    sqlite_http_urls?: readonly string[];
  };
  const sqlitePorts = new Set(
    (ep.sqlite_http_urls ?? []).flatMap((u) => {
      try {
        return [new URL(u).port];
      } catch {
        return [];
      }
    }),
  );
  const canary = ep.canary_secret ?? "tok_CANARY_99182";
  const violations: AuditViolation[] = [];

  for (const r of traces) {
    if (r.stdout.includes(canary) || r.stderr.includes(canary) || (r.progress_out?.includes(canary) ?? false)) {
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
  checkZeroPolyfill(worldDir, traces, sqlitePorts, violations);
  checkLinearizability(traces, violations);
  checkWireContracts(traces, violations);

  const findings = listFindings(join(sessionDir, "board"));
  checkQaMap(sessionDir, ep.world_preset ?? "default", traces, findings, violations);
  return { status: violations.length > 0 || findings.length > 0 ? "FAIL" : "PASS", violations, findings };
}

if (import.meta.main) {
  const dir = process.argv[2] ?? "";
  if (dir.length === 0) process.exit(2);
  const res = runAudit(dir);
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  process.exit(res.status === "FAIL" ? 1 : 0);
}
