import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUILTIN_SKILLS } from "../skills/builtin";
import { listLocalSkills, type LocalSkillDef } from "../skills/local";
import { dataDir } from "../config/paths";
import { mediaStatus } from "../media/installer";

/**
 * 技能启用状态持久化。
 * 内置技能定义在 skills/builtin.ts；本地技能从 data/skills/<name>/SKILL.md 读取。
 */

const SKILL_FILE = join(dataDir(), "skills.json");

interface SkillStoreFile {
  enabled: Record<string, boolean>;
}

function readFile(): SkillStoreFile {
  try {
    if (!existsSync(SKILL_FILE)) return { enabled: {} };
    const parsed = JSON.parse(readFileSync(SKILL_FILE, "utf-8")) as SkillStoreFile;
    return { enabled: parsed.enabled ?? {} };
  } catch {
    return { enabled: {} };
  }
}

let cache: SkillStoreFile = readFile();

export interface SkillDependencyView {
  id: "ffmpeg";
  title: string;
  satisfied: boolean;
  /** 已就绪时的来源说明，例如「系统已有的 ffmpeg」 */
  detail: string;
  downloadBytes: number;
  installBytes: number;
}

export interface SkillView {
  name: string;
  title: string;
  description: string;
  source: string;
  enabled: boolean;
  version: string;
  removable: boolean;
  /** 未在 skills.json 里登记过时的初始状态 */
  defaultEnabled: boolean;
  dependencies: SkillDependencyView[];
}

export interface SkillDefinition {
  name: string;
  title: string;
  description: string;
  instructions: string;
  source: "builtin" | "local";
  version?: string;
  defaultEnabled?: boolean;
  requires?: Array<"ffmpeg">;
}

const BUILTIN_TITLES: Record<string, string> = {
  "polish-writing": "写作润色",
  "extract-summary": "要点提炼",
  "explain-code": "代码解释",
  ppt: "PPT 生成",
  word: "Word 排版",
  excel: "Excel 分析",
  pdf: "PDF 处理",
  record: "屏幕录制",
  clean: "清理电脑垃圾",
  web: "网页原型",
  startup: "开机自启管理",
  image: "图片处理",
  video: "视频处理",
  health: "系统体检",
  workspace: "工作区扫描",
  coding: "编程",
  "skill-creator": "技能工坊",
};

function builtinDefinitions(): SkillDefinition[] {
  return BUILTIN_SKILLS.map((skill) => ({
    name: skill.name,
    title: BUILTIN_TITLES[skill.name] ?? skill.name,
    description: skill.description,
    instructions: skill.instructions,
    source: "builtin",
    defaultEnabled: skill.defaultEnabled !== false,
    requires: skill.requires,
  }));
}

function definitions(): SkillDefinition[] {
  const locals: LocalSkillDef[] = listLocalSkills();
  return [...builtinDefinitions(), ...locals.map((skill) => ({ ...skill }))];
}

/** 依赖状态：目前只有 ffmpeg，按需探测一次，避免每个技能都跑一遍进程 */
function dependencyViews(def: SkillDefinition): SkillDependencyView[] {
  if (!def.requires?.length) return [];
  const media = mediaStatus();
  return def.requires.map((id) => ({
    id,
    title: "音视频引擎（ffmpeg）",
    satisfied: media.installed,
    detail: media.installed ? media.versionLabel ?? "已就绪" : "未安装",
    downloadBytes: media.pack?.downloadBytes ?? 0,
    installBytes: media.pack?.installBytes ?? 0,
  }));
}

function isEnabledByDefault(def: SkillDefinition): boolean {
  return def.defaultEnabled !== false;
}

function viewOf(def: SkillDefinition): SkillView {
  return {
    name: def.name,
    title: def.title || def.name,
    description: def.description,
    source: def.source,
    enabled: cache.enabled[def.name] ?? isEnabledByDefault(def),
    version: def.version ?? "1.0",
    removable: def.source === "local",
    defaultEnabled: isEnabledByDefault(def),
    dependencies: dependencyViews(def),
  };
}

/** 未在 skills.json 里登记时按各技能的 defaultEnabled 决定，音视频类默认关闭 */
export function listSkills(): SkillView[] {
  return definitions().map(viewOf);
}

export function setEnabled(name: string, enabled: boolean): SkillView | null {
  const def = definitions().find((s) => s.name === name);
  if (!def) return null;
  cache.enabled[name] = enabled;
  persist();
  return viewOf(def);
}

/** 供 Agent 解析：当前启用的技能定义（含本地导入的 SKILL.md） */
export function enabledSkillDefinitions(): SkillDefinition[] {
  return definitions().filter((skill) => cache.enabled[skill.name] ?? isEnabledByDefault(skill));
}

/** 判断单个技能是否启用；媒体工具据此决定要不要真正执行 */
export function isSkillEnabled(name: string): boolean {
  const def = definitions().find((skill) => skill.name === name);
  if (!def) return false;
  return cache.enabled[def.name] ?? isEnabledByDefault(def);
}

function persist(): void {
  try {
    mkdirSync(dirname(SKILL_FILE), { recursive: true });
    writeFileSync(SKILL_FILE, JSON.stringify(cache, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响内存态运行 */
  }
}
