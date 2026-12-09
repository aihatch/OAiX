import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_SKILLS } from "../skills/builtin";
import { listLocalSkills, type LocalSkillDef } from "../skills/local";

/**
 * 技能启用状态持久化。
 * 内置技能定义在 skills/builtin.ts；本地技能从 data/skills/<name>/SKILL.md 读取。
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILL_FILE = join(__dirname, "..", "..", "data", "skills.json");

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

export interface SkillView {
  name: string;
  title: string;
  description: string;
  source: string;
  enabled: boolean;
  version: string;
  removable: boolean;
}

export interface SkillDefinition {
  name: string;
  title: string;
  description: string;
  instructions: string;
  source: "builtin" | "local";
  version?: string;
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
  }));
}

function definitions(): SkillDefinition[] {
  const locals: LocalSkillDef[] = listLocalSkills();
  return [...builtinDefinitions(), ...locals.map((skill) => ({ ...skill }))];
}

function viewOf(def: SkillDefinition): SkillView {
  return {
    name: def.name,
    title: def.title || def.name,
    description: def.description,
    source: def.source,
    enabled: cache.enabled[def.name] !== false,
    version: def.version ?? "1.0",
    removable: def.source === "local",
  };
}

/** 内置技能默认启用；未在文件中登记的视为启用 */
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
  return definitions().filter((skill) => cache.enabled[skill.name] !== false);
}

function persist(): void {
  try {
    mkdirSync(dirname(SKILL_FILE), { recursive: true });
    writeFileSync(SKILL_FILE, JSON.stringify(cache, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响内存态运行 */
  }
}
