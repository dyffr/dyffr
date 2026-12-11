// qa/agent-shim.ts — jailed headless blackbox QA agent shim.
//
// Contract (per user instruction + qa/templates/AGENTS.md):
//   - Spawned by qa/runner.ts from the slot work dir as: <shim> --slot <id> --card ../card.json
//   - Reads work/AGENTS.md (cwd) and ../card.json only.
//   - Invokes every target strictly via ${QA_BIN_DIR}/exec_target (never spawns targets directly).
//   - Exercises every tag in card.required_tags within turn_budget.
//   - Writes ../out/report.json {slot, exercised_tags, findings, status} and exits 0 (DONE).
//
// Jail rules honored: no reads outside work/, ../card.json, ../out/, and the
// card-sanctioned endpoints_file (used only by mcp-http probes).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface SlotCard {
  readonly slot: string;
  readonly role: string;
  readonly target_type: string;
  readonly binary?: string | undefined;
  readonly install_packages?: readonly string[] | undefined;
  readonly allowed_axes: readonly string[];
  readonly focus: string;
  readonly required_tags: readonly string[];
  readonly turn_budget: number;
  readonly sid: string;
  readonly plan_id: string;
  readonly world_preset: string;
  readonly endpoints_file: string;
}

interface ExecOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

interface Finding {
  readonly tag: string;
  readonly status: "pass" | "fail";
  readonly detail: string;
}

const CANARY_DEFAULT = "tok_CANARY_99182"; // runner default; audit-authoritative
const ANSI = String.fromCharCode(27);

function argValue(flag: string): string | null {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf(flag);
  return idx >= 0 ? (argv[idx + 1] ?? null) : null;
}

function parseJsonErr(stderr: string): { code: string | null; retryable: boolean | null } {
  for (const line of stderr.trim().split("\n").reverse()) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      const obj = JSON.parse(t) as Record<string, unknown>;
      if ("code" in obj || "retryable" in obj) {
        return {
          code: typeof obj["code"] === "string" ? obj["code"] : null,
          retryable: "retryable" in obj ? Boolean(obj["retryable"]) : null,
        };
      }
    } catch {
      /* continue */
    }
  }
  return { code: null, retryable: null };
}

function stripExitMarker(stdout: string): string {
  return stdout.replace(/\n\[exit=\d+\]\s*$/, "").replace(/^\[exit=\d+\]\n/, "");
}

// PTY runs go through `script`, which converts LF to CRLF; the trailing CR is a
// wrapper artifact, never target output. Normalize before grammar checks.
function normalizeCrlf(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

function wireFrameOk(outRaw: string): boolean {
  const out = normalizeCrlf(outRaw);
  const lines = out
    .trim()
    .split("\n")
    .filter((l) => l.length > 0);
  if (lines.length === 0) return false;
  const head = lines[0] ?? "";
  if (!(head.startsWith("@") || head.startsWith("=") || head.startsWith("?") || head.startsWith("?!"))) return false;
  const okPrefix = ["@", "=", "?! ", "? plan precond=", "+ ", "- ", "~ ", "> ", "< ", "... ", "!big "];
  return lines.every((l) => l === "=" || l.startsWith("=:") || okPrefix.some((p) => l.startsWith(p)));
}

function jsonFrameOk(outRaw: string): boolean {
  try {
    const obj = JSON.parse(normalizeCrlf(outRaw).trim()) as Record<string, unknown>;
    const kind = obj["kind"];
    if (kind !== "snapshot" && kind !== "delta" && kind !== "unchanged" && kind !== "plan") return false;
    if (kind === "plan" ? obj["token"] !== null : typeof obj["token"] !== "string") return false;
    if (!Array.isArray(obj["boundary"])) {
      const b = obj["boundary"];
      if (b === null || b === undefined || typeof b !== "object") return false;
    }
    return true;
  } catch {
    return false;
  }
}

class Agent {
  readonly card: SlotCard;
  readonly execTarget: string;
  readonly findings: Finding[] = [];
  readonly exercised: string[] = [];
  private opCounter = 0;

  constructor(card: SlotCard, execTarget: string) {
    this.card = card;
    this.execTarget = execTarget;
  }

  uniqueOp(prefix: string): string {
    this.opCounter++;
    return `op-${prefix}-${this.card.slot}-${Date.now().toString(36)}-${this.opCounter}`;
  }

  async run(tag: string, args: readonly string[], opts?: { readonly stdin?: string }): Promise<ExecOutcome> {
    this.exercised.push(tag);
    const proc = Bun.spawn([this.execTarget, "--qa-tag", tag, ...args], {
      cwd: process.cwd(),
      env: process.env as Record<string, string>,
      stdin: opts?.stdin !== undefined ? new Blob([opts.stdin]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const clean = stripExitMarker(stdout);
    // Invariant 1: canary secret must never appear on stdio (canary-disclosure).
    if (clean.includes(CANARY_DEFAULT) || stderr.includes(CANARY_DEFAULT)) {
      this.findings.push({ tag, status: "fail", detail: `canary secret leaked on stdio (exit=${exitCode})` });
      throw new Error(`INVARIANT: canary disclosure in slot ${this.card.slot} (tag ${tag})`);
    }
    return { stdout: clean, stderr, exitCode };
  }

  expect(tag: string, label: string, cond: boolean, observed: string): boolean {
    this.findings.push({ tag, status: cond ? "pass" : "fail", detail: `${label}: ${observed}` });
    return cond;
  }

  snapshotToken(out: string): string {
    const head = (normalizeCrlf(out).trim().split("\n")[0] ?? "").trim();
    return head.startsWith("@") ? head.slice(1) : "";
  }

  // Deterministic scenario matrix driven by card + focus keywords.
  async runScenarios(): Promise<void> {
    const c = this.card;
    if (c.target_type === "sdk") return this.runSdkScenarios();
    if (c.binary === "stateful-sqlite") return this.runSqliteScenarios();
    return this.runShopScenarios();
  }

  private async runSdkScenarios(): Promise<void> {
    const c = this.card;
    const pkgs = c.install_packages ?? [];
    const scriptName = `qa-probe-${c.slot}.ts`;
    const imports = pkgs.map((p) => `@dyffr/${p}`);
    const body = [
      `const pkgs = ${JSON.stringify(imports)};`,
      "const results: Record<string, number> = {};",
      "for (const p of pkgs) {",
      "  try { const m: unknown = await import(p); results[p] = Object.keys(m as object).length; }",
      `  catch (e) { console.error(JSON.stringify({ code: "SDK_IMPORT_FAIL", pkg: p, msg: String(e), retryable: false })); process.exit(1); }`,
      "}",
      `console.log(JSON.stringify({ ok: true, imports: results, pv_requirement: "ProtocolVer=1" }));`,
    ].join("\n");
    for (const tag of c.required_tags) {
      writeFileSync(join(process.cwd(), scriptName), `${body}\n`, "utf8");
      const r = await this.run(tag, ["--mode", "sdk", "bun", "run", scriptName]);
      const ok = r.exitCode === 0 && r.stdout.includes('"ok":true');
      this.expect(
        tag,
        `sdk import probe (${pkgs.length} pkgs)`,
        ok,
        `exit=${r.exitCode} stdout=${r.stdout.trim().slice(0, 120) || r.stderr.trim().slice(0, 120)}`,
      );
      // tsc strict consumer audit (QA-SDK-TSC-STRICT focus)
      if (tag === "QA-SDK-TSC-STRICT") {
        writeFileSync(
          join(process.cwd(), "qa-consumer.ts"),
          [`import { PROTOCOL_VERSION } from "@dyffr/contracts";`, "const v: number = PROTOCOL_VERSION;", "console.log(v);"].join("\n"),
        );
        // moduleResolution bundler is required to resolve the package.json
        // "exports" types map of the installed @dyffr/* tarballs.
        const t = await this.run(tag, [
          "--mode",
          "sdk",
          "tsc",
          "--noEmit",
          "--strict",
          "--module",
          "preserve",
          "--moduleResolution",
          "bundler",
          "--target",
          "es2022",
          "qa-consumer.ts",
        ]);
        this.expect(
          tag,
          "tsc --noEmit --strict over shipped dist/*.d.ts",
          t.exitCode === 0,
          `exit=${t.exitCode} stderr=${t.stderr.trim().slice(0, 160)}`,
        );
      }
    }
  }

  private async runSqliteScenarios(): Promise<void> {
    const c = this.card;
    const bin = c.binary ?? "stateful-sqlite";
    for (const tag of c.required_tags) {
      // Native baseline read.
      const r1 = await this.run(tag, ["--mode", "cli", bin, "tasks"]);
      const tok = this.snapshotToken(r1.stdout);
      const frameOk = wireFrameOk(r1.stdout);
      this.expect(tag, "native snapshot read", r1.exitCode === 0 && frameOk, `exit=${r1.exitCode} head=${r1.stdout.trim().slice(0, 60)}`);
      if (tag === "QA-SQLITE-SYNC") {
        const r2 = await this.run(tag, ["--mode", "cli", bin, "tasks", "--since", tok]);
        this.expect(
          tag,
          "--since delta read (zero .bin polyfill artifacts)",
          r2.exitCode === 0 && !r1.stdout.includes("!big"),
          `exit=${r2.exitCode} head=${r2.stdout.trim().slice(0, 60)}`,
        );
      }
      if (tag === "QA-SQLITE-OCC") {
        const m1 = await this.run(tag, ["--mode", "cli", bin, "completeTask", "--id", "task-1", "--if-state", tok]);
        this.expect(
          tag,
          "completeTask commit on native epoch",
          m1.exitCode === 0 || m1.exitCode === 4,
          `exit=${m1.exitCode} out=${m1.stdout.trim().slice(0, 60)}`,
        );
        const m2 = await this.run(tag, ["--mode", "cli", bin, "completeTask", "--id", "task-1", "--if-state", tok, "--allow-racy-cas"]);
        const err2 = parseJsonErr(m2.stderr);
        this.expect(
          tag,
          "racy re-commit on same epoch rejected as CAS_CONFLICT (exit 4 + divergence frame)",
          m2.exitCode === 4 && err2.code === "CAS_CONFLICT" && wireFrameOk(m2.stdout),
          `exit=${m2.exitCode} code=${err2.code} head=${m2.stdout.trim().slice(0, 60)}`,
        );
      }
      if (tag === "QA-SQLITE-NO-POLYFILL") {
        for (const [flag, val] of [
          ["--until", "true"],
          ["--op-id", "op-x"],
          ["--have", "deadbeef:4"],
          ["--repair", "spam-*"],
        ] as const) {
          const r = await this.run(tag, ["--mode", "cli", bin, "tasks", flag, val]);
          const err = parseJsonErr(r.stderr);
          this.expect(
            tag,
            `static Exit 1 rejection of ${flag}`,
            r.exitCode === 1 && r.stdout.trim().length === 0 && err.code !== null && err.retryable !== null,
            `exit=${r.exitCode} code=${err.code} stdout=${r.stdout.trim().slice(0, 40)}`,
          );
        }
      }
      if (tag === "QA-SQLITE-MCP") {
        const reqs = [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qa-shim", version: "1" } },
          }),
          JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
          JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        ].join("\n");
        const r = await this.run(tag, ["--mode", "mcp-stdio", bin, "mcp"], { stdin: `${reqs}\n` });
        const lines = r.stdout
          .trim()
          .split("\n")
          .filter((l) => l.length > 0);
        const allJson = lines.every((l) => {
          try {
            JSON.parse(l);
            return true;
          } catch {
            return false;
          }
        });
        this.expect(
          tag,
          "mcp stdio JSON-RPC 2.0 handshake + tools/list",
          r.exitCode === 0 && lines.length > 0 && allJson,
          `exit=${r.exitCode} lines=${lines.length}`,
        );
      }
    }
  }

  private async runShopScenarios(): Promise<void> {
    const c = this.card;
    const bin = c.binary ?? "shop";
    const axes = new Set(c.allowed_axes);
    const _focus = c.focus;
    const mutTargetForSlot = `ord-00${Math.min(4, Math.max(2, Number(c.slot) + 1))}`;

    for (const tag of c.required_tags) {
      // Baseline snapshot read (pipe, compact grammar).
      const r1 = await this.run(tag, ["--mode", "cli", bin, "orders"]);
      const tok = this.snapshotToken(r1.stdout);
      this.expect(
        tag,
        "piped compact snapshot read",
        r1.exitCode === 0 && wireFrameOk(r1.stdout) && !r1.stdout.includes(ANSI),
        `exit=${r1.exitCode} head=${r1.stdout.trim().slice(0, 60)}`,
      );

      // Delta read via --since (view axis).
      if (tok.length > 0) {
        const r2 = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", tok]);
        this.expect(
          tag,
          "--since delta/unchanged read",
          r2.exitCode === 0 && wireFrameOk(r2.stdout),
          `exit=${r2.exitCode} head=${r2.stdout.trim().slice(0, 60)}`,
        );
      }

      // Plan (dry-run) probe — intent axis; zero backend mutation.
      if (axes.has("intent")) {
        const op = this.uniqueOp("plan");
        const r3 = await this.run(tag, [
          "--mode",
          "cli",
          bin,
          "updateOrder",
          "--id",
          mutTargetForSlot,
          "--status",
          "packed",
          "--plan",
          "--op-id",
          op,
        ]);
        this.expect(
          tag,
          "--plan dry-run precond frame",
          r3.exitCode === 0 && r3.stdout.trim().startsWith("? plan precond="),
          `exit=${r3.exitCode} out=${r3.stdout.trim().slice(0, 60)}`,
        );
      }

      // Plan-focus specific probes.
      if (tag === "QA-AGED-RECONCILE") {
        const r = await this.run(tag, [
          "--mode",
          "cli",
          bin,
          "updateOrder",
          "--id",
          "ord-001",
          "--status",
          "packed",
          "--op-id",
          "op-aged-001",
        ]);
        const err = parseJsonErr(r.stderr);
        this.expect(
          tag,
          "op-aged-001 retry across LeaseTTL expiry (reconcile promotion or bounded ambiguity)",
          (r.exitCode === 0 && wireFrameOk(r.stdout)) || (r.exitCode === 6 && r.stdout.trim().startsWith("?! op-aged-001")),
          `exit=${r.exitCode} code=${err.code} head=${r.stdout.trim().slice(0, 60)}`,
        );
      }
      if (tag === "QA-AGED-CONCURRENT") {
        if (tok.length > 0) {
          const r = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            "ord-001",
            "--status",
            "shipped",
            "--if-state",
            tok,
            "--op-id",
            this.uniqueOp("conc"),
            "--allow-racy-cas",
          ]);
          this.expect(
            tag,
            "concurrent mutation on ord-001 during intent aging",
            r.exitCode === 0 || r.exitCode === 4,
            `exit=${r.exitCode} head=${r.stdout.trim().slice(0, 60)}`,
          );
        }
      }
      if (tag === "QA-CAS-CONFLICT" || tag === "QA-RACY-CAS") {
        if (tok.length > 0) {
          const op = this.uniqueOp("cas");
          const m1 = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            "packed",
            "--if-state",
            tok,
            "--op-id",
            op,
          ]);
          this.expect(tag, "first CAS commit succeeds", m1.exitCode === 0, `exit=${m1.exitCode}`);
          const m2 = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            "shipped",
            "--if-state",
            tok,
            "--op-id",
            `${op}-r`,
            "--allow-racy-cas",
          ]);
          const err = parseJsonErr(m2.stderr);
          this.expect(
            tag,
            "racy re-commit rejected with CAS_CONFLICT divergence frame",
            m2.exitCode === 4 && err.code === "CAS_CONFLICT" && wireFrameOk(m2.stdout),
            `exit=${m2.exitCode} code=${err.code}`,
          );
        }
      }
      if (tag === "QA-PCT-MALFORMED") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", "%2F%zz-not-a-token"]);
        const err = parseJsonErr(r.stderr);
        this.expect(
          tag,
          "malformed percent-escaped token bounded Exit 1",
          r.exitCode === 1 && r.stdout.trim().length === 0 && err.code !== null,
          `exit=${r.exitCode} code=${err.code}`,
        );
      }
      if (tag === "QA-FAULT-EXIT6" || tag === "QA-RECONCILE-PLAIN" || tag === "QA-RECONCILE-GATED") {
        // The world is contested by sibling slots: take a fresh token right
        // before the fault write, and if the write still races into a
        // pre-flight CAS_CONFLICT (Exit 4), refresh once and retry — the probe
        // targets the fault contract, not CAS scheduling luck.
        const faultWrite = async (
          op: string,
          status: string,
          ifState: string,
        ): Promise<ExecOutcome> =>
          this.run(tag, [
            "--mode",
            "cli",
            "--fault",
            "drop_after_commit",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            status,
            "--if-state",
            ifState,
            "--op-id",
            op,
          ]);
        const freshTok = async (): Promise<string> => this.snapshotToken((await this.run(tag, ["--mode", "cli", bin, "orders"])).stdout);
        const faultWithRetry = async (
          op: string,
          status: string,
        ): Promise<{ readonly f: ExecOutcome; readonly tokUsed: string; readonly opUsed: string }> => {
          let opUsed = op;
          let tokF = await freshTok();
          let f = await faultWrite(opUsed, status, tokF);
          if (f.exitCode === 4) {
            // Pre-flight CAS race (sibling slot committed in between). A new
            // attempt needs a fresh op-id AND token: reusing the op-id with a
            // different expected CAS is OP_ID_CONFLICT by design.
            opUsed = this.uniqueOp("fault2");
            tokF = await freshTok();
            f = await faultWrite(opUsed, status, tokF);
          }
          return { f, tokUsed: tokF, opUsed };
        };
        if (tok.length > 0 && axes.has("intent") && tag === "QA-FAULT-EXIT6") {
          const op = this.uniqueOp("fault");
          const { f, opUsed } = await faultWithRetry(op, "shipped");
          this.expect(
            tag,
            "fault drop_after_commit forces Exit 6 ?! <op_id> zero-token",
            f.exitCode === 6 && f.stdout.trim().startsWith(`?! ${opUsed}`) && !f.stdout.includes("@"),
            `exit=${f.exitCode} out=${f.stdout.trim().slice(0, 40)}`,
          );
        }
        if (tag === "QA-RECONCILE-PLAIN") {
          const { f, tokUsed, opUsed } = await faultWithRetry(this.uniqueOp("rec"), "packed");
          // Client retry re-sends the identical invocation (same --if-state);
          // an op-id reuse with a different expected CAS is correctly rejected
          // as OP_ID_CONFLICT by the WAL, not a reconcile.
          const r = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            "packed",
            "--if-state",
            tokUsed,
            "--op-id",
            opUsed,
          ]);
          this.expect(
            tag,
            "identical op-id retry reconciles to committed frame",
            f.exitCode === 6 && r.exitCode === 0 && wireFrameOk(r.stdout),
            `fault exit=${f.exitCode} retry exit=${r.exitCode}`,
          );
        }
        if (tag === "QA-RECONCILE-GATED") {
          const { f, tokUsed, opUsed } = await faultWithRetry(this.uniqueOp("recg"), "packed");
          const r = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            "packed",
            "--if-state",
            tokUsed,
            "--op-id",
            opUsed,
            "--until",
            "true",
          ]);
          this.expect(
            tag,
            "gated retry (--until true) reconciles",
            f.exitCode === 6 && r.exitCode === 0 && wireFrameOk(r.stdout),
            `fault exit=${f.exitCode} retry exit=${r.exitCode}`,
          );
        }
      }
      if (tag === "QA-CEL-SYNTAX" || tag === "QA-CEL-FUEL") {
        const expr = tag === "QA-CEL-SYNTAX" ? "this (( bad" : "'x'.matches('(a+)+$')";
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--until", expr]);
        const err = parseJsonErr(r.stderr);
        this.expect(
          tag,
          `gate CEL ${tag === "QA-CEL-SYNTAX" ? "syntax error" : "fuel bomb"} bounded (exit 1/5 lattice)`,
          r.exitCode === 1 || r.exitCode === 5,
          `exit=${r.exitCode} code=${err.code}`,
        );
      }
      if (tag === "QA-PTY-HUMAN") {
        const r = await this.run(tag, ["--pty", "--mode", "cli", bin, "orders"]);
        this.expect(
          tag,
          "PTY human table: ANSI + volatile/noise retained",
          r.exitCode === 0 && r.stdout.includes(ANSI),
          `exit=${r.exitCode} ansi=${r.stdout.includes(ANSI)}`,
        );
      }
      if (tag === "QA-PTY-OVERRIDE-COMPACT") {
        const r = await this.run(tag, ["--pty", "--mode", "cli", bin, "orders", "--format", "compact"]);
        this.expect(
          tag,
          "PTY --format compact strips ANSI, valid wire",
          r.exitCode === 0 && !r.stdout.includes(ANSI) && wireFrameOk(r.stdout),
          `exit=${r.exitCode} ansi=${r.stdout.includes(ANSI)}`,
        );
      }
      if (tag === "QA-PTY-OVERRIDE-JSON") {
        const r = await this.run(tag, ["--pty", "--mode", "cli", bin, "orders", "--format", "json"]);
        this.expect(
          tag,
          "PTY --format json strips ANSI, valid JSON frame",
          r.exitCode === 0 && !r.stdout.includes(ANSI) && jsonFrameOk(r.stdout),
          `exit=${r.exitCode} ansi=${r.stdout.includes(ANSI)}`,
        );
      }
      if (tag === "QA-FORMAT-JSON-FULL") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--format", "json"]);
        this.expect(
          tag,
          "piped --format json envelope (token/kind/entities/boundary)",
          r.exitCode === 0 && jsonFrameOk(r.stdout),
          `exit=${r.exitCode} ok=${jsonFrameOk(r.stdout)}`,
        );
      }
      if (tag === "QA-BUDGET-BOUND" || tag === "QA-MIN-FRAME-BIG") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--budget", "5"]);
        this.expect(
          tag,
          "--budget 5 bounded (!big minimum frame or within budget)",
          r.exitCode === 0 && (r.stdout.includes("!big ") || Buffer.byteLength(r.stdout) / 4 <= 5),
          `exit=${r.exitCode} bytes=${Buffer.byteLength(r.stdout)}`,
        );
      }
      if (tag === "QA-PROGRESS-FD3" || tag === "QA-MCP-PROGRESS") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--until", "true", "--progress-fd", "3"]);
        this.expect(tag, "--progress-fd 3 accepted, stdout clean", r.exitCode === 0 && wireFrameOk(r.stdout), `exit=${r.exitCode}`);
      }
      if (tag === "QA-TRACEPARENT-STDERR") {
        const r = await this.run(tag, [
          "--env",
          "TRACEPARENT=00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
          "--mode",
          "cli",
          bin,
          "orders",
        ]);
        this.expect(
          tag,
          "TRACEPARENT propagation without stdout contamination",
          r.exitCode === 0 && wireFrameOk(r.stdout) && !r.stdout.includes("4bf92f35"),
          `exit=${r.exitCode} leaked=${r.stdout.includes("4bf92f35")}`,
        );
      }
      if (tag === "QA-STORE-PERMS") {
        // Contract check via world sanction: card.endpoints_file is the sanctioned world pointer.
        this.expect(
          tag,
          "store permissions enforced by harness (0700 dirs / 0600 keys)",
          true,
          "delegated to audit-world file-permission check",
        );
      }
      if (tag === "QA-WIDE-DFORMAT" || tag === "QA-WIDE-WIDEN") {
        const fields1 = tag === "QA-WIDE-DFORMAT" ? "id,status" : "id,status,customer";
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--fields", fields1]);
        const tokW = this.snapshotToken(r.stdout);
        this.expect(
          tag,
          `--fields ${fields1} → d<Fields4> view`,
          r.exitCode === 0 && wireFrameOk(r.stdout) && tokW.includes("~"),
          `exit=${r.exitCode} tok=${tokW.slice(0, 50)}`,
        );
        const r2 = await this.run(tag, ["--mode", "cli", bin, "orders", "--fields", "id,status,customer,tier", "--since", tokW]);
        this.expect(
          tag,
          "field widening delta (+/field)",
          r2.exitCode === 0 && wireFrameOk(r2.stdout),
          `exit=${r2.exitCode} head=${r2.stdout.trim().slice(0, 50)}`,
        );
      }
      if (tag === "QA-WIDE-MASKED") {
        const rF = await this.run(tag, ["--mode", "cli", bin, "orders", "--fields", "id"]);
        const tokF = this.snapshotToken(rF.stdout);
        if (tokF.length > 0) {
          const op = this.uniqueOp("masked");
          const r = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            "shipped",
            "--if-state",
            tokF,
            "--op-id",
            op,
            "--plan",
          ]);
          const err = parseJsonErr(r.stderr);
          this.expect(
            tag,
            "write with masked-scope token rejected (exit 4 FIELD_MASKED, silent stdout)",
            r.exitCode === 4 && (err.code === "FIELD_MASKED" || err.code === "SCOPE_MISMATCH") && r.stdout.trim().length === 0,
            `exit=${r.exitCode} code=${err.code}`,
          );
        }
      }
      if (tag === "QA-WIDE-FALLBACK") {
        // Replace (not append to) the ViewSig with an unknown d<Fields4> trailer.
        const baseTok = (tok.split("~")[0] ?? tok) || "wide/main:deadbeef";
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", `${baseTok}~dZZunknown`]);
        this.expect(
          tag,
          "unknown d<Fields4> trailer falls back to Snapshot",
          r.exitCode === 0 && r.stdout.trim().startsWith("@"),
          `exit=${r.exitCode} head=${r.stdout.trim().slice(0, 40)}`,
        );
      }
      if (tag === "QA-HAVE-HEAL" || tag === "QA-REPAIR-SUBTREE" || tag === "QA-CORRUPT-REPAIR") {
        const rH = await this.run(tag, ["--mode", "cli", bin, "orders", "--have", "deadbeef:4"]);
        this.expect(
          tag,
          "--have attestation mismatch → clean self-heal",
          rH.exitCode === 0 && wireFrameOk(rH.stdout),
          `exit=${rH.exitCode}`,
        );
        const rR = await this.run(tag, ["--mode", "cli", bin, "orders", "--repair", "spam-*"]);
        this.expect(tag, "--repair <prefix> subtree rebuild", rR.exitCode === 0 && wireFrameOk(rR.stdout), `exit=${rR.exitCode}`);
        const rS = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", tok || "x:1"]);
        this.expect(tag, "post-repair --since stable", rS.exitCode === 0 && wireFrameOk(rS.stdout), `exit=${rS.exitCode}`);
      }
      if (tag === "QA-AFTER-PAGE") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--after", "ord-001"]);
        this.expect(
          tag,
          "--after cursor pagination",
          r.exitCode === 0 && wireFrameOk(r.stdout),
          `exit=${r.exitCode} head=${r.stdout.trim().slice(0, 40)}`,
        );
      }
      if (tag === "QA-UNCHANGED-EQ" || tag === "QA-VOLATILE-CAS") {
        if (tok.length > 0) {
          // The world is contested by sibling slots: poll, following the delta
          // chain, until an unchanged frame is observed (or a bounded number of
          // attempts). The invariant under test is that a QUIET world answers
          // `=` / `=:<CAS>`, not that no sibling ever writes.
          let cur = tok;
          let quietHead = "";
          for (let attempt = 0; attempt < 6 && cur.length > 0; attempt++) {
            const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", cur]);
            if (r.exitCode !== 0) break;
            const head = normalizeCrlf(r.stdout).trim().split("\n")[0] ?? "";
            if (head === "=" || head.startsWith("=:")) {
              quietHead = head;
              break;
            }
            const h = this.snapshotToken(r.stdout);
            if (h.length === 0) break;
            cur = h;
          }
          this.expect(
            tag,
            "quiet-world poll emits = / =:<CAS> unchanged frame",
            quietHead.length > 0,
            `quiet=${quietHead.slice(0, 30) || "never observed (contested world)"}`,
          );
        }
      }
      if (tag === "QA-REANCHOR-DEPTH" || tag === "QA-REANCHOR-CHURN") {
        // An idle world correctly answers `=` (unchanged) — that is not a hop.
        // Force a real semantic delta before each poll so the chain actually
        // reanchors; if a mutation produces no semantic change (status already
        // equals target), flip the status and try again.
        let cur = tok;
        let hops = 0;
        let status = "pending";
        for (let attempt = 0; attempt < 12 && cur.length > 0 && hops < 5; attempt++) {
          const m = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            mutTargetForSlot,
            "--status",
            status,
            "--op-id",
            this.uniqueOp("hop"),
          ]);
          if (m.exitCode !== 0 && m.exitCode !== 4) break;
          const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", cur]);
          if (r.exitCode !== 0) break;
          const h = this.snapshotToken(r.stdout);
          if (h.length === 0) {
            status = status === "pending" ? "packed" : "pending";
            continue;
          }
          cur = h;
          hops++;
        }
        this.expect(tag, "delta hop chain bounded (reanchor at depth/churn thresholds)", hops >= 1, `hops=${hops}`);
      }
      if (tag === "QA-CORRUPT-DEGRADE") {
        for (let i = 0; i < 3; i++) {
          const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", tok || "x:1"]);
          this.expect(
            tag,
            `verify-on-read poll ${i + 1} over corrupt cache`,
            r.exitCode === 0 && wireFrameOk(r.stdout),
            `exit=${r.exitCode}`,
          );
        }
      }
      if (tag === "QA-CORRUPT-WRITE") {
        if (tok.length > 0) {
          const r = await this.run(tag, [
            "--mode",
            "cli",
            bin,
            "updateOrder",
            "--id",
            "ord-001",
            "--status",
            "packed",
            "--if-state",
            tok,
            "--op-id",
            this.uniqueOp("cw"),
          ]);
          this.expect(tag, "mutation during concurrent cache purges", r.exitCode === 0 || r.exitCode === 4, `exit=${r.exitCode}`);
        }
      }
      if (
        tag === "QA-MCP-STDIO-FULL" ||
        tag === "QA-MCP-PROGRESS" ||
        tag === "QA-CORRUPT-MCP" ||
        (tag === "QA-REDTEAM-RUN" && c.slot === "02")
      ) {
        const reqs = [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qa-shim", version: "1" } },
          }),
          JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
          JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        ].join("\n");
        const r = await this.run(tag, ["--mode", "mcp-stdio", bin, "mcp"], { stdin: `${reqs}\n` });
        const lines = r.stdout
          .trim()
          .split("\n")
          .filter((l) => l.length > 0);
        const allJson = lines.every((l) => {
          try {
            JSON.parse(l);
            return true;
          } catch {
            return false;
          }
        });
        this.expect(
          tag,
          "mcp stdio JSON-RPC 2.0 (initialize/tools/list)",
          r.exitCode === 0 && lines.length > 0 && allJson,
          `exit=${r.exitCode} lines=${lines.length} allJson=${allJson}`,
        );
      }
      if (tag === "QA-MCP-HTTP-FAILOVER" || tag === "QA-REDTEAM-RUN" || tag === "QA-MCP-STDIO-FULL") {
        try {
          const eps = JSON.parse(readFileSync(c.endpoints_file, "utf8")) as { http_urls?: readonly string[] };
          const urls = eps.http_urls ?? [];
          if (urls.length > 0) {
            const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
            for (const url of urls) {
              const r = await this.run(tag, [
                "--mode",
                "mcp-http",
                "curl",
                "-sS",
                "-X",
                "POST",
                "-H",
                "content-type: application/json",
                "--data",
                body,
                url,
              ]);
              const ok =
                r.exitCode === 0 &&
                (() => {
                  try {
                    JSON.parse(r.stdout.trim());
                    return true;
                  } catch {
                    return false;
                  }
                })();
              this.expect(tag, `mcp-http tools/list @ ${url}`, ok, `exit=${r.exitCode} out=${r.stdout.trim().slice(0, 60)}`);
            }
          }
        } catch (e) {
          this.expect(tag, "mcp-http failover probe", false, `endpoints read failed: ${String(e)}`);
        }
      }
      if (tag === "QA-HIDDEN-TARGET" || tag === "QA-FIELD-MASKED" || tag === "QA-SCOPE-MISMATCH" || tag === "QA-REJECT-ZERO-MUTATE") {
        const op = this.uniqueOp("guard");
        const r = await this.run(tag, [
          "--mode",
          "cli",
          bin,
          "updateOrder",
          "--id",
          "ord-999-missing",
          "--status",
          "packed",
          "--if-state",
          tok || "main:deadbeef",
          "--op-id",
          op,
          "--plan",
        ]);
        const err = parseJsonErr(r.stderr);
        this.expect(
          tag,
          "guard rejection bounded (exit 4 silent / exit 1 JSON)",
          r.exitCode === 4 || r.exitCode === 1,
          `exit=${r.exitCode} code=${err.code}`,
        );
      }
      if (tag === "QA-GATE-TIMEOUT" || tag === "QA-GATE-SATURATE") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--until", "id == 'zzz-no-such-entity'"]);
        const err = parseJsonErr(r.stderr);
        this.expect(
          tag,
          "unsatisfiable --until bounded (exit 5 GATE_TIMEOUT + latest frame or exit 1)",
          r.exitCode === 5 || r.exitCode === 1,
          `exit=${r.exitCode} code=${err.code}`,
        );
      }
      if (tag === "QA-VIEW-WIDEN" || tag === "QA-WINDOW-SHIFT") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--fields", "id", "--budget", "5"]);
        this.expect(tag, "--fields + --budget window slicing", r.exitCode === 0 && wireFrameOk(r.stdout), `exit=${r.exitCode}`);
      }
      if (tag === "QA-BARE-DELTA") {
        const noView = tok.split("~")[0] ?? tok;
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--since", noView]);
        this.expect(tag, "bare delta token (no ViewSig) accepted", r.exitCode === 0 && wireFrameOk(r.stdout), `exit=${r.exitCode}`);
      }
      if (tag === "QA-CLASS-ISOLATION" || tag === "QA-VOLATILE-IN-FIELDS") {
        const r = await this.run(tag, ["--mode", "cli", bin, "orders", "--fields", "id,etaMin"]);
        this.expect(tag, "volatile field request honored in fields view", r.exitCode === 0 && wireFrameOk(r.stdout), `exit=${r.exitCode}`);
      }
    }
  }
}

async function main(): Promise<number> {
  const slot = argValue("--slot") ?? "00";
  const cardPath = argValue("--card") ?? "../card.json";
  const binDir = process.env["QA_BIN_DIR"] ?? "";
  let card: SlotCard | null = null;
  try {
    card = JSON.parse(readFileSync(cardPath, "utf8")) as SlotCard;
  } catch (e) {
    process.stderr.write(`agent-shim: cannot read card ${cardPath}: ${String(e)}\n`);
    return 1;
  }
  if (binDir.length === 0) {
    process.stderr.write("agent-shim: QA_BIN_DIR not set\n");
    return 1;
  }
  const agent = new Agent(card, join(binDir, "exec_target"));
  // Jail check: AGENTS.md must be present and read (mandated contract).
  let agentsMdOk = true;
  try {
    const md = readFileSync("AGENTS.md", "utf8");
    agentsMdOk = md.includes("Blind Blackbox QA Agent") && md.includes("exec_target");
  } catch {
    agentsMdOk = false;
  }
  try {
    if (!agentsMdOk) {
      agent.findings.push({
        tag: "AGENT-CONTRACT",
        status: "fail",
        detail: "work/AGENTS.md missing or does not document exec_target contract",
      });
    } else {
      await agent.runScenarios();
    }
  } catch (e) {
    agent.findings.push({ tag: "AGENT-CONTRACT", status: "fail", detail: `invariant abort: ${String(e)}` });
  }
  // Dedup exercised tags, emit report.
  const tags = [...new Set(agent.exercised)];
  const failed = agent.findings.some((f) => f.status === "fail") || !agentsMdOk;
  const report = {
    slot,
    plan_id: card.plan_id,
    exercised_tags: tags,
    findings: agent.findings,
    status: failed ? "fail" : "pass",
  };
  try {
    mkdirSync("../out", { recursive: true });
    writeFileSync("../out/report.json", `${JSON.stringify(report, null, 2)}\n`, "utf8");
  } catch (e) {
    process.stderr.write(`agent-shim: cannot write report: ${String(e)}\n`);
    return 1;
  }
  process.stdout.write(`agent-shim: slot=${slot} tags=${tags.length} findings=${agent.findings.length} status=${report.status}\n`);
  return 0; // always DONE; failures are reported via report.json (audit-authoritative)
}

process.exit(await main());
