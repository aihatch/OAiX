import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_SKILLS } from "./builtin";

/**
 * 本地技能目录：用户从文件夹导入的 SKILL.md。
 * 目录结构：data/skills/<command>/SKILL.md + 该技能附带的脚本/素材。
 * 后端只读取技能说明并并入系统提示；不自动执行技能目录里的脚本。
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
export const LOCAL_SKILLS_DIR = join(__dirname, "..", "..", "data", "skills");

export interface LocalSkillDef {
  name: string;
  title: string;
  description: string;
  instructions: string;
  source: "local";
  version: string;
  dir: string;
}

interface SkillMeta {
  name: string;
  title: string;
  description: string;
  version: string;
}

const IGNORED_DIRS = new Set([".git", ".svn", "node_modules", "dist", "build", "__pycache__"]);
const MAX_SKILL_BYTES = 25 * 1024 * 1024;
const MAX_SKILL_FILES = 1000;
const MAX_INSTRUCTIONS = 200_000;

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSkill(text: string, fallbackName: string): { meta: SkillMeta; body: string } {
  const meta: SkillMeta = {
    name: fallbackName,
    title: fallbackName,
    description: "",
    version: "1.0",
  };
  let body = text;
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (match) {
    body = text.slice(match[0].length);
    for (const line of match[1].split(/\r?\n/)) {
      const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (!pair) continue;
      const key = pair[1].toLowerCase();
      const value = stripQuotes(pair[2]);
      if (key === "name") meta.name = value;
      else if (key === "title") meta.title = value;
      else if (key === "description") meta.description = value;
      else if (key === "version") meta.version = value;
    }
  }
  if (!meta.description) {
    const first = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith("#"));
    meta.description = (first ?? "").replace(/^[-*]\s*/, "").slice(0, 240);
  }
  if (!meta.title) meta.title = meta.name;
  return { meta, body: body.trim() };
}

function commandFrom(raw: string, fallback: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return normalized || fallback;
}

function readSkillDir(dir: string): LocalSkillDef | null {
  const file = join(dir, "SKILL.md");
  if (!existsSync(file)) return null;
  try {
    const text = readFileSync(file, "utf-8");
    if (text.length > MAX_INSTRUCTIONS) return null;
    const folder = basename(dir);
    const { meta, body } = parseSkill(text, folder);
    const command = commandFrom(meta.name, commandFrom(folder, "local-skill"));
    return {
      name: command,
      title: meta.title || command,
      description: meta.description || "本地导入技能",
      instructions: body || meta.description,
      source: "local",
      version: meta.version || "1.0",
      dir,
    };
  } catch {
    return null;
  }
}

export function listLocalSkills(): LocalSkillDef[] {
  if (!existsSync(LOCAL_SKILLS_DIR)) return [];
  const entries = readdirSync(LOCAL_SKILLS_DIR, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => readSkillDir(join(LOCAL_SKILLS_DIR, entry.name)))
    .filter((skill): skill is LocalSkillDef => Boolean(skill));
}

export function findLocalSkill(name: string): LocalSkillDef | null {
  return listLocalSkills().find((skill) => skill.name === name) ?? null;
}

function filesInFolder(source: string): Array<{ abs: string; rel: string; bytes: number }> {
  const files: Array<{ abs: string; rel: string; bytes: number }> = [];
  let total = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) throw new Error("技能文件夹层级过深");
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(abs, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const info = statSync(abs);
      total += info.size;
      if (total > MAX_SKILL_BYTES) throw new Error("技能文件夹超过 25MB");
      files.push({ abs, rel: relative(source, abs).split(sep).join("/"), bytes: info.size });
      if (files.length > MAX_SKILL_FILES) throw new Error("技能文件夹文件过多");
    }
  };
  walk(source, 0);
  return files;
}

/** 从本地文件夹导入；只复制常规文件，跳过符号链接和依赖目录 */
export function importSkillFromFolder(sourcePath: string): { skill: LocalSkillDef; files: number } {
  const source = resolve(sourcePath.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error("请选择一个存在的技能文件夹");
  }
  const skillFile = join(source, "SKILL.md");
  if (!existsSync(skillFile) || !statSync(skillFile).isFile()) {
    throw new Error("该文件夹缺少 SKILL.md");
  }
  const files = filesInFolder(source);
  mkdirSync(LOCAL_SKILLS_DIR, { recursive: true });
  const temp = join(LOCAL_SKILLS_DIR, `.import-${Date.now().toString(36)}`);
  try {
    for (const item of files) {
      const target = join(temp, item.rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(item.abs));
    }
    const imported = readSkillDir(temp);
    if (!imported) throw new Error("SKILL.md 无法解析");
    const command = imported.name;
    if (BUILTIN_SKILLS.some((item) => item.name === command)) {
      throw new Error(`「${command}」与内置技能同名，请修改 SKILL.md 的 name`);
    }
    const target = join(LOCAL_SKILLS_DIR, command);
    if (existsSync(target)) throw new Error(`已存在同名技能「${command}」`);
    renameSync(temp, target);
    return { skill: { ...imported, name: command, dir: target }, files: files.length };
  } finally {
    if (existsSync(temp)) rmSync(temp, { recursive: true, force: true });
  }
}


export interface CreateSkillInput {
  name: string;
  title?: string;
  description?: string;
  instructions: string;
  version?: string;
  overwrite?: boolean;
}

function yamlValue(value: string): string {
  return JSON.stringify(value.replace(/\r\n/g, "\n"));
}

/** 把自然语言生成的技能草稿原子写入 data/skills/<name>/SKILL.md。 */
export function createLocalSkill(input: CreateSkillInput): LocalSkillDef {
  const name = String(input.name ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{2,47}$/.test(name)) {
    throw new Error("技能命令名只能用小写字母、数字和短横线，长度 3–48，且必须以字母开头");
  }
  if (BUILTIN_SKILLS.some((item) => item.name === name)) {
    throw new Error(`「${name}」与内置技能同名，请换一个名字`);
  }

  const instructions = String(input.instructions ?? "").trim();
  if (!instructions) throw new Error("技能正文不能为空");
  if (instructions.length > MAX_INSTRUCTIONS) throw new Error("技能正文过长");

  const title = String(input.title ?? "").trim().slice(0, 80);
  const description = String(input.description ?? "").trim().slice(0, 300);
  if (!title) throw new Error("技能标题不能为空");
  if (!description) throw new Error("技能说明不能为空");

  const target = join(LOCAL_SKILLS_DIR, name);
  if (existsSync(target) && !input.overwrite) {
    throw new Error(`已存在同名技能「${name}」；如需更新，请使用覆盖保存`);
  }

  mkdirSync(LOCAL_SKILLS_DIR, { recursive: true });
  const temp = join(LOCAL_SKILLS_DIR, `.create-${Date.now().toString(36)}`);
  let backup: string | null = null;

  const content = [
    "---",
    `name: ${yamlValue(name)}`,
    `title: ${yamlValue(title)}`,
    `description: ${yamlValue(description)}`,
    `version: ${yamlValue(String(input.version ?? "1.0"))}`,
    "---",
    "",
    instructions,
    "",
  ].join("\n");

  try {
    mkdirSync(temp, { recursive: true });
    writeFileSync(join(temp, "SKILL.md"), content, "utf-8");

    if (existsSync(target)) {
      const versions = join(LOCAL_SKILLS_DIR, ".versions");
      mkdirSync(versions, { recursive: true });
      backup = join(versions, `${name}-${Date.now()}`);
      renameSync(target, backup);
    }

    renameSync(temp, target);
    const created = readSkillDir(target);
    if (!created) throw new Error("技能写入后无法解析");
    return created;
  } catch (err) {
    if (existsSync(temp)) rmSync(temp, { recursive: true, force: true });
    if (backup && existsSync(backup) && !existsSync(target)) {
      try {
        renameSync(backup, target);
      } catch {
        /* 恢复失败时保留 .versions 备份，交给用户手动处理 */
      }
    }
    throw err;
  }
}

export interface SkillVersion {
  id: string;
  version: string;
  title: string;
  createdAt: string;
}

function versionsRoot(): string {
  return join(LOCAL_SKILLS_DIR, ".versions");
}

function versionStamp(id: string, name: string): number | null {
  if (basename(id) !== id || !id.startsWith(`${name}-`)) return null;
  const stamp = id.slice(name.length + 1);
  if (!/^\d{10,15}$/.test(stamp)) return null;
  const value = Number(stamp);
  return Number.isFinite(value) ? value : null;
}

/** 列出覆盖保存时自动备份的历史版本。 */
export function listSkillVersions(name: string): SkillVersion[] {
  const root = versionsRoot();
  if (!existsSync(root)) return [];
  const versions: SkillVersion[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const stamp = versionStamp(entry.name, name);
    if (stamp === null) continue;
    const backup = readSkillDir(join(root, entry.name));
    if (!backup) continue;
    versions.push({
      id: entry.name,
      version: backup.version,
      title: backup.title,
      createdAt: new Date(stamp).toISOString(),
    });
  }
  return versions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

function nextVersionPath(name: string): string {
  const root = versionsRoot();
  mkdirSync(root, { recursive: true });
  let stamp = Date.now();
  let target = join(root, `${name}-${stamp}`);
  while (existsSync(target)) {
    stamp += 1;
    target = join(root, `${name}-${stamp}`);
  }
  return target;
}

/** 恢复历史版本；恢复前会把当前版本再备份一份，可继续回退。 */
export function restoreSkillVersion(name: string, id: string): { skill: LocalSkillDef; backup: string } {
  const current = findLocalSkill(name);
  if (!current) throw new Error("技能不存在或已被卸载");
  const stamp = versionStamp(id, name);
  if (stamp === null) throw new Error("历史版本标识不合法");
  const source = join(versionsRoot(), id);
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error("历史版本不存在");
  }

  const temp = join(LOCAL_SKILLS_DIR, `.restore-${Date.now().toString(36)}`);
  const currentBackup = nextVersionPath(name);
  try {
    cpSync(source, temp, { recursive: true });
    const preview = readSkillDir(temp);
    if (!preview) throw new Error("历史版本内容无法解析");
    renameSync(current.dir, currentBackup);
    renameSync(temp, current.dir);
    const restored = readSkillDir(current.dir);
    if (!restored) throw new Error("恢复后技能无法解析");
    return { skill: restored, backup: currentBackup };
  } catch (err) {
    if (existsSync(temp)) rmSync(temp, { recursive: true, force: true });
    if (!existsSync(current.dir) && existsSync(currentBackup)) {
      try {
        renameSync(currentBackup, current.dir);
      } catch {
        /* 保留备份，交给用户手动处理 */
      }
    }
    throw err;
  }
}

export function removeLocalSkill(name: string): boolean {
  const skill = findLocalSkill(name);
  if (!skill) return false;
  rmSync(skill.dir, { recursive: true, force: true });
  return true;
}
