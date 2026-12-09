import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { workspaceRoot } from "../../../config/paths";

/** 技能产物统一落在工作区的 outputs/，文件空间里可以直接看到并下载。 */
export const OUTPUT_DIR_NAME = "outputs";

export class SkillFileError extends Error {
  code: string;
  constructor(message: string, code = "bad_request") {
    super(message);
    this.code = code;
  }
}

function normalizeRelative(input: string): string {
  return input.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "").trim();
}

/** 词法校验：输入只能是工作区内的相对路径，或确实落在工作区里的绝对路径。 */
export function workspaceFilePath(input: string, mustExist = false): { abs: string; rel: string } {
  const root = resolve(workspaceRoot());
  const raw = String(input ?? "").trim();
  if (!raw) throw new SkillFileError("缺少文件路径");
  if (raw.includes("\0")) throw new SkillFileError("路径包含非法字符");
  // 用户从终端习惯带 `~/`：先展开为用户主目录，再按“必须位于工作区”校验。
  const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : raw;
  const normalized = normalizeRelative(expanded);
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(root, normalized);
  const rel = relative(root, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new SkillFileError("只能访问 OAiX 工作区内的文件（默认 ~/OAiX-Workspace）", "outside_workspace");
  }
  if (mustExist && !existsSync(abs)) {
    throw new SkillFileError(`文件不存在：${rel.split(sep).join("/")}`, "not_found");
  }
  return { abs, rel: rel.split(sep).join("/") };
}

export function workspaceOutputPath(input: string, fallbackName: string, ext: string): { abs: string; rel: string } {
  let rel: string;
  const requested = String(input ?? "").trim();
  if (requested) {
    rel = normalizeRelative(requested);
    if (!rel || rel.endsWith("/")) throw new SkillFileError("输出路径不合法");
    if (!extname(rel)) rel = `${rel}.${ext}`;
  } else {
    rel = `${OUTPUT_DIR_NAME}/${safeStem(fallbackName)}.${ext}`;
  }
  const abs = resolve(workspaceRoot(), rel);
  const root = resolve(workspaceRoot());
  const inside = relative(root, abs);
  if (inside.startsWith("..") || isAbsolute(inside)) {
    throw new SkillFileError("输出路径必须位于工作区内", "outside_workspace");
  }
  return { abs, rel: inside.split(sep).join("/") };
}

/** 生成带时间戳的产物名，避免覆盖用户已有文件。 */
export function stampedOutputPath(
  title: string,
  ext: string,
  requested?: string,
  prefix = "oaix"
): { abs: string; rel: string } {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .slice(0, 15);
  const name = requested || `${prefix}-${safeStem(title)}-${stamp}`;
  return workspaceOutputPath(requested || `${OUTPUT_DIR_NAME}/${name}`, `${prefix}-output`, ext);
}

export function fileStem(path: string): string {
  const name = String(path ?? "").split(/[\\/]/).pop() ?? "";
  const ext = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return safeStem(ext || name);
}

export function safeStem(value: string): string {
  const text = String(value ?? "")
    .replace(/[\\/:*?"<>|\n\r\t]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return text || "output";
}

export function displayRel(rel: string): string {
  return rel.split(sep).join("/");
}

export async function ensureParent(abs: string): Promise<void> {
  await mkdir(resolve(abs, ".."), { recursive: true });
}

export async function readWorkspaceBuffer(input: string, maxBytes = 40 * 1024 * 1024): Promise<{ abs: string; rel: string; buffer: Buffer }> {
  const target = workspaceFilePath(input, true);
  const info = await stat(target.abs);
  if (!info.isFile()) throw new SkillFileError(`${target.rel} 不是文件`);
  if (info.size > maxBytes) throw new SkillFileError(`文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB，暂不处理`, "too_large");
  return { ...target, buffer: await readFile(target.abs) };
}

export async function writeWorkspaceBuffer(
  input: string,
  fallbackName: string,
  ext: string,
  data: Buffer
): Promise<{ abs: string; rel: string; bytes: number }> {
  let target = workspaceOutputPath(input, fallbackName, ext);
  if (existsSync(target.abs) && !input) {
    target = stampedOutputPath(fallbackName, ext);
  }
  await mkdir(join(workspaceRoot(), OUTPUT_DIR_NAME), { recursive: true });
  await ensureParent(target.abs);
  await writeFile(target.abs, data);
  const bytes = (await stat(target.abs)).size;
  return { ...target, bytes };
}

export function downloadUrl(rel: string): string {
  return `/api/workspace/download?path=${encodeURIComponent(rel)}`;
}

export async function safeRealPath(abs: string): Promise<string> {
  try {
    return await realpath(abs);
  } catch {
    return abs;
  }
}

export function assertInsideRoot(abs: string): void {
  const root = resolve(workspaceRoot());
  const rel = relative(root, resolve(abs));
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new SkillFileError("路径超出工作区", "outside_workspace");
  }
}
