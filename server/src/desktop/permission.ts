import { createHash, createHmac, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getDesktopSettings, type ConfirmPolicy, type DesktopMode } from "../persistence/desktopStore";
import { workspaceRoot } from "../config/paths";

export type Risk = "R0" | "R1" | "R2" | "R3" | "R4";
export type PermissionVerdict = "auto" | "ask" | "deny";
export type PermissionScope = "once" | "session" | "always";

export interface PermissionInput {
  tool: string;
  /** app：只写 OAiX 自己的数据，对话模式下仍可进入审批 */
  scope?: "app";
  risk: Risk;
  title: string;
  detail: string;
  preview?: unknown;
  params?: Record<string, unknown>;
}

export interface PermissionDecision {
  allow: boolean;
  id: string;
  scope: PermissionScope;
  risk: Risk;
  reason?: string;
}

interface PendingPermission {
  finish: (allow: boolean, scope: PermissionScope, reason?: string) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface DesktopGrant {
  id: string;
  tool: string;
  risk: Risk;
  paramsHash: string;
  paramsJson: string;
  expiresAt: number;
  hmac: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "..", "data");
const ALLOW_FILE = join(DATA_DIR, "permission-allowlist.json");
const AUDIT_FILE = join(DATA_DIR, "permission-audit.jsonl");

const sessionAllow = new Set<string>();
const pendingPermissions = new Map<string, PendingPermission>();

function loadAlwaysAllow(): Set<string> {
  try {
    if (!existsSync(ALLOW_FILE)) return new Set();
    const list = JSON.parse(readFileSync(ALLOW_FILE, "utf-8"));
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
}

const alwaysAllow = loadAlwaysAllow();

function allowKey(tool: string, risk: Risk): string {
  return `${tool}:${risk}`;
}

function persistAlwaysAllow(): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(ALLOW_FILE, JSON.stringify([...alwaysAllow], null, 2), "utf-8");
  } catch {
    /* 不影响本次决策 */
  }
}

function audit(entry: Record<string, unknown>): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(AUDIT_FILE, `${JSON.stringify(entry)}\n`, "utf-8");
  } catch {
    /* 审计写入失败不阻断执行 */
  }
}

export interface PermissionOverview {
  session: string[];
  always: string[];
  audit: Array<Record<string, unknown>>;
}

/** 读取当前会话授权、持久允许与最近审计，供权限中心展示。 */
export function readPermissionOverview(limit = 60): PermissionOverview {
  let auditEntries: Array<Record<string, unknown>> = [];
  try {
    if (existsSync(AUDIT_FILE)) {
      const lines = readFileSync(AUDIT_FILE, "utf-8").split("\n").filter(Boolean);
      auditEntries = lines
        .slice(-Math.max(1, Math.min(limit, 200)))
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((entry): entry is Record<string, unknown> => Boolean(entry))
        .reverse();
    }
  } catch {
    auditEntries = [];
  }
  return {
    session: [...sessionAllow].sort(),
    always: [...alwaysAllow].sort(),
    audit: auditEntries,
  };
}

/** 撤销一条会话级或持久级授权；key 形如 `shell.exec:R3`。 */
export function revokePermission(scope: "session" | "always", key: string): boolean {
  if (!key) return false;
  if (scope === "session") return sessionAllow.delete(key);
  if (!alwaysAllow.delete(key)) return false;
  persistAlwaysAllow();
  return true;
}

/** 导出审计与授权清单到 ~/Downloads，返回可读路径。 */
export function exportPermissionAudit(): { path: string; count: number } {
  // 导出走全量读取：readPermissionOverview 面向界面，最多返回 200 条。
  let auditEntries: Array<Record<string, unknown>> = [];
  try {
    if (existsSync(AUDIT_FILE)) {
      auditEntries = readFileSync(AUDIT_FILE, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((entry): entry is Record<string, unknown> => Boolean(entry))
        .reverse();
    }
  } catch {
    auditEntries = [];
  }
  const overview = {
    session: [...sessionAllow].sort(),
    always: [...alwaysAllow].sort(),
    audit: auditEntries,
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(homedir(), "Downloads");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `oaix-permission-audit-${stamp}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        allowlist: { session: overview.session, always: overview.always },
        audit: overview.audit,
      },
      null,
      2
    ),
    "utf-8"
  );
  return { path: file, count: overview.audit.length };
}

/** 稳定 JSON：对象键排序，保证 Node/Rust 对同一份参数算出同一个哈希 */
export function canonicalJson(value: unknown): string {
  const walk = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        out[key] = walk((input as Record<string, unknown>)[key]);
      }
      return out;
    }
    return input;
  };
  return JSON.stringify(walk(value) ?? {});
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function secret(): string {
  return process.env.OAiX_HMAC_SECRET ?? "";
}

export function signGrant(tool: string, params: unknown, risk: Risk): DesktopGrant {
  const key = secret();
  if (!key) throw new Error("缺少本机会话密钥，无法签发执行凭证");

  const id = randomUUID();
  const paramsJson = canonicalJson(params);
  const paramsHash = sha256Hex(paramsJson);
  const expiresAt = Date.now() + 30_000;
  const message = `${id}|${tool}|${paramsHash}|${risk}|${expiresAt}`;
  const hmac = createHmac("sha256", key).update(message, "utf8").digest("hex");

  return { id, tool, risk, paramsHash, paramsJson, expiresAt, hmac };
}

const UNIX_REDLINES = [
  "/etc",
  "/system",
  "/usr",
  "/bin",
  "/sbin",
  "/dev",
  "/private/etc",
  "/private/var/db",
  "/var/db",
  "/library/keychains",
];

const WINDOWS_REDLINES = ["c:/windows", "c:/program files/oaix-protected"];

const SENSITIVE_SUFFIXES = [
  "/.ssh",
  "/.gnupg",
  "/library/keychains",
  "/library/safari",
  "/appdata/roaming/mozilla",
  "/appdata/local/google/chrome",
  "/appdata/local/microsoft/credentials",
];

function insidePath(root: string, target: string): boolean {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const value = target.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return value === base || value.startsWith(`${base}/`);
}

/** 写入路径：允许工作区或用户主目录内的项目，拒绝系统、敏感目录与备份目录。 */
function writePathReason(raw: string): string | null {
  const text = raw.trim();
  if (!text) return "缺少文件路径";
  if (text.includes("\0")) return "路径包含非法字符";
  if (text.split(/[\\/]+/).includes("..")) return "写入路径不能包含 ..";

  const expanded =
    text === "~"
      ? homedir()
      : text.startsWith("~/") || text.startsWith("~\\")
        ? resolve(homedir(), text.slice(2))
        : text.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(text)
          ? resolve(text)
          : resolve(workspaceRoot(), text);
  const normalized = expanded.replace(/\\/g, "/").toLowerCase();
  const home = resolve(homedir()).replace(/\\/g, "/").toLowerCase();
  const workspace = resolve(workspaceRoot()).replace(/\\/g, "/").toLowerCase();

  if (!insidePath(home, normalized) && !insidePath(workspace, normalized)) {
    return "只允许写入用户主目录内的项目目录";
  }
  if (normalized.split("/").includes(".oaix")) return "工作区备份目录不可写入";

  const forbidden = ["/library", "/.ssh", "/.gnupg", "/.aws", "/.kube", "/.config", "/.docker"];
  for (const suffix of forbidden) {
    const target = `${home}${suffix}`;
    if (insidePath(target, normalized)) return `敏感目录禁止写入：${suffix}`;
  }
  return null;
}

/** R4 红线预判：Node 先拦一层，Rust 会再拦一层 */
export function redlineReason(tool: string, params: Record<string, unknown> = {}): string | null {
  if (tool === "shell.exec") {
    const command = String(params.command ?? "").toLowerCase();
    const patterns = [
      "rm -rf /",
      "rm -rf ~",
      "rm -rf $home",
      "sudo",
      "mkfs",
      "diskutil erase",
      "format c:",
      "del /f /s /q c:",
      "bcdedit",
      "cipher /w",
      "dd if=",
      "shutdown",
      "reboot",
      "reg delete hklm",
      ":(){ :|:& };:",
    ];
    const pathPatterns = [
      "/etc",
      "/usr",
      "/system",
      "/bin",
      "/sbin",
      "/dev",
      "/private/etc",
      "/var/db",
      "/library/keychains",
      "/.ssh",
      "/.gnupg",
      "c:\\windows",
    ];
    for (const pattern of patterns) {
      if (command.includes(pattern)) return `命令命中红线：${pattern}`;
    }
    for (const pattern of pathPatterns) {
      if (command.includes(pattern)) return `命令访问了红线路径：${pattern}`;
    }
  }

  if (tool === "fs.write") {
    const files = Array.isArray(params.files) ? params.files : [];
    const paths = files.length
      ? files.map((item) => String((item as { path?: unknown })?.path ?? ""))
      : [typeof params.path === "string" ? params.path : ""];
    for (const path of paths) {
      const reason = writePathReason(path);
      if (reason) return reason;
    }
    return null;
  }

  const raw = typeof params.path === "string" ? params.path : "";
  if (!raw) return null;
  if (raw.includes("\0")) return "路径包含非法字符";

  const expanded =
    raw === "~"
      ? homedir()
      : raw.startsWith("~/") || raw.startsWith("~\\")
        ? join(homedir(), raw.slice(2))
        : raw;
  const normalized = expanded.replace(/\\/g, "/").toLowerCase();
  for (const prefix of UNIX_REDLINES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return `系统目录禁止访问：${prefix}`;
    }
  }
  for (const prefix of WINDOWS_REDLINES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return `系统目录禁止访问：${prefix}`;
    }
  }

  const home = homedir().replace(/\\/g, "/").toLowerCase();
  for (const suffix of SENSITIVE_SUFFIXES) {
    const target = `${home}${suffix}`;
    if (normalized === target || normalized.startsWith(`${target}/`)) {
      return `敏感目录禁止访问：${suffix}`;
    }
  }

  return null;
}

/** 工具声明的基础风险 + 参数命中红线时提升为 R4 */
export function effectiveRisk(tool: string, baseRisk: Risk, params: Record<string, unknown>): Risk {
  return redlineReason(tool, params) ? "R4" : baseRisk;
}

export function decide(
  risk: Risk,
  policy: ConfirmPolicy,
  mode: DesktopMode,
  scope?: "app"
): PermissionVerdict {
  if (risk === "R4") return "deny";
  if (mode === "chat" && scope !== "app") return "deny";
  if (policy === "allow-all") return "auto";
  if (policy === "always-ask") return "ask";
  return risk === "R0" || risk === "R1" ? "auto" : "ask";
}

export interface PermissionEvaluation {
  risk: Risk;
  verdict: PermissionVerdict;
  key: string;
  redline: string | null;
  mode: DesktopMode;
  policy: ConfirmPolicy;
  /** 非空表示无需弹窗，可直接按该范围放行 */
  autoScope: PermissionScope | null;
  /** 非空表示直接拒绝 */
  denyReason: string | null;
  /** 需要用户确认 */
  needsAsk: boolean;
}

/** LangGraph approval 节点使用：先判定风险、红线、当前策略与既有授权 */
export function evaluatePermission(input: PermissionInput): PermissionEvaluation {
  const settings = getDesktopSettings();
  const risk = effectiveRisk(input.tool, input.risk, input.params ?? {});
  const redline = redlineReason(input.tool, input.params ?? {});
  const verdict = decide(risk, settings.confirmPolicy, settings.mode, input.scope);
  const key = allowKey(input.tool, risk);

  if (redline) {
    return {
      risk,
      verdict,
      key,
      redline,
      mode: settings.mode,
      policy: settings.confirmPolicy,
      autoScope: null,
      denyReason: redline,
      needsAsk: false,
    };
  }

  if (verdict === "deny") {
    return {
      risk,
      verdict,
      key,
      redline: null,
      mode: settings.mode,
      policy: settings.confirmPolicy,
      autoScope: null,
      denyReason:
        settings.mode === "chat" && input.scope !== "app"
          ? "对话模式不执行本机操作"
          : "当前策略拒绝该操作",
      needsAsk: false,
    };
  }

  if (sessionAllow.has(key)) {
    return {
      risk,
      verdict,
      key,
      redline: null,
      mode: settings.mode,
      policy: settings.confirmPolicy,
      autoScope: "session",
      denyReason: null,
      needsAsk: false,
    };
  }

  if (alwaysAllow.has(key)) {
    return {
      risk,
      verdict,
      key,
      redline: null,
      mode: settings.mode,
      policy: settings.confirmPolicy,
      autoScope: "always",
      denyReason: null,
      needsAsk: false,
    };
  }

  if (verdict === "auto") {
    return {
      risk,
      verdict,
      key,
      redline: null,
      mode: settings.mode,
      policy: settings.confirmPolicy,
      autoScope: "once",
      denyReason: null,
      needsAsk: false,
    };
  }

  return {
    risk,
    verdict,
    key,
    redline: null,
    mode: settings.mode,
    policy: settings.confirmPolicy,
    autoScope: null,
    denyReason: null,
    needsAsk: true,
  };
}

/** 写入审计记录（自动放行、用户确认、拒绝共用） */
export function recordPermissionDecision(options: {
  id: string;
  input: PermissionInput;
  evaluation: PermissionEvaluation;
  allow: boolean;
  scope: PermissionScope;
  reason: string;
}): void {
  audit({
    at: new Date().toISOString(),
    layer: "node",
    id: options.id,
    tool: options.input.tool,
    risk: options.evaluation.risk,
    decision: options.allow ? "allow" : "deny",
    scope: options.scope,
    reason: options.reason,
    mode: options.evaluation.mode,
    policy: options.evaluation.policy,
  });
}

/** 记录会话级/持久级授权 */
export function applyPermissionGrant(tool: string, risk: Risk, scope: PermissionScope): void {
  if (scope !== "session" && scope !== "always") return;
  const key = allowKey(tool, risk);
  if (scope === "session") sessionAllow.add(key);
  if (scope === "always") {
    alwaysAllow.add(key);
    persistAlwaysAllow();
  }
}


export function resolvePendingPermission(
  id: string,
  decision: string,
  scope?: string
): boolean {
  const entry = pendingPermissions.get(id);
  if (!entry) return false;
  const allow = decision === "allow";
  const normalizedScope: PermissionScope =
    scope === "session" || scope === "always" ? scope : "once";
  entry.finish(allow, normalizedScope, allow ? undefined : "用户拒绝执行");
  return true;
}

/**
 * 单次对话的权限仲裁器。
 * 自动放行或等待 UI 确认后返回；真正执行由 Rust capability 负责。
 */
export class PermissionBroker {
  constructor(
    private readonly emit: (event: unknown) => Promise<void>,
    private readonly mode: DesktopMode,
    private readonly policy: ConfirmPolicy
  ) {}

  static fromSettings(emit: (event: unknown) => Promise<void>): PermissionBroker {
    const settings = getDesktopSettings();
    return new PermissionBroker(emit, settings.mode, settings.confirmPolicy);
  }

  async authorize(input: PermissionInput & { params: Record<string, unknown> }): Promise<PermissionDecision> {
    const risk = effectiveRisk(input.tool, input.risk, input.params);
    const redline = redlineReason(input.tool, input.params);
    const verdict = decide(risk, this.policy, this.mode);
    const key = allowKey(input.tool, risk);

    const reject = (reason: string, id = randomUUID()): PermissionDecision => {
      audit({
        at: new Date().toISOString(),
        layer: "node",
        id,
        tool: input.tool,
        risk,
        decision: "deny",
        scope: "once",
        reason,
        mode: this.mode,
        policy: this.policy,
      });
      return { allow: false, id, scope: "once", risk, reason };
    };

    if (redline) return reject(redline);
    if (verdict === "deny") {
      return reject(this.mode === "chat" ? "对话模式不执行本机操作" : "当前策略拒绝该操作");
    }

    if (!input.tool?.trim()) return reject("缺少工具标识");

    if (verdict === "auto" || sessionAllow.has(key) || alwaysAllow.has(key)) {
      const id = randomUUID();
      audit({
        at: new Date().toISOString(),
        layer: "node",
        id,
        tool: input.tool,
        risk,
        decision: "allow",
        scope: sessionAllow.has(key) ? "session" : alwaysAllow.has(key) ? "always" : "once",
        reason: "策略自动放行",
        mode: this.mode,
        policy: this.policy,
      });
      return { allow: true, id, scope: "once", risk };
    }

    const id = randomUUID();
    const answerPromise = new Promise<{ allow: boolean; scope: PermissionScope; reason?: string }>((resolve) => {
      const timer = setTimeout(() => {
        pendingPermissions.delete(id);
        resolve({ allow: false, scope: "once", reason: "确认超时" });
      }, 120_000);

      pendingPermissions.set(id, {
        timer,
        finish: (allow, scope, reason) => {
          clearTimeout(timer);
          pendingPermissions.delete(id);
          resolve({ allow, scope, reason });
        },
      });
    });

    try {
      console.log(`[permission] ask ${input.tool} ${risk} ${id}`);
      await this.emit({
        type: "permission.request",
        id,
        tool: input.tool,
        risk,
        title: input.title,
        detail: input.detail,
        preview: input.preview ?? input.params,
        scopes: risk === "R3" ? ["once", "session"] : ["once", "session", "always"],
        canUndo: risk === "R0" || risk === "R1",
      });
    } catch {
      pendingPermissions.delete(id);
      return reject("无法把确认请求送达界面", id);
    }

    const answer = await answerPromise;
    console.log(`[permission] ${answer.allow ? "allow" : "deny"} ${id} ${answer.scope ?? "once"}`);
    if (!answer.allow) return reject(answer.reason ?? "用户拒绝执行", id);

    if (answer.scope === "session") sessionAllow.add(key);
    if (answer.scope === "always") {
      alwaysAllow.add(key);
      persistAlwaysAllow();
    }

    audit({
      at: new Date().toISOString(),
      layer: "node",
      id,
      tool: input.tool,
      risk,
      decision: "allow",
      scope: answer.scope,
      reason: "用户确认",
      mode: this.mode,
      policy: this.policy,
    });

    return { allow: true, id, scope: answer.scope, risk };
  }
}
