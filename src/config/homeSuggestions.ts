import type { IconName } from "../components/icons";

export interface HomeSuggestion {
  id: string;
  title: string;
  desc: string;
  icon: IconName;
  prompt: string;
}

export const SUGGESTION_ICONS: IconName[] = [
  "spark",
  "presentation",
  "pdf",
  "trash",
  "record",
  "code",
  "power",
  "search",
  "folder",
  "book",
  "terminal",
  "image",
  "grid",
  "chat",
  "monitor",
  "model",
  "skills",
  "mcp",
  "automation",
  "file",
];

const ICON_SET = new Set<string>(SUGGESTION_ICONS);

export const DEFAULT_HOME_SUGGESTIONS: HomeSuggestion[] = [
  {
    id: "default-ppt",
    title: "做一份季度汇报 PPT",
    desc: "从数据到成稿",
    icon: "presentation",
    prompt: "帮我做一份季度汇报 PPT：先给我大纲和 8 页结构，再逐页生成可编辑内容。",
  },
  {
    id: "default-pdf",
    title: "读懂这份 PDF 报告",
    desc: "提取正文与要点",
    icon: "pdf",
    prompt: "帮我读懂一份 PDF 报告：先提炼 5 个核心结论，再列出关键表格和风险点。",
  },
  {
    id: "default-clean",
    title: "清理电脑垃圾",
    desc: "安全扫描预览",
    icon: "trash",
    prompt:
      "先按当前操作系统扫描本机缓存、日志和临时文件，列出可清理项与预计释放空间，不要直接删除，等我确认。",
  },
  {
    id: "default-record",
    title: "录制屏幕并转成文字",
    desc: "录屏并可继续转写",
    icon: "record",
    prompt: "帮我录制屏幕并生成逐字稿与要点摘要。",
  },
  {
    id: "default-web",
    title: "把需求写成网页",
    desc: "生成可运行原型",
    icon: "code",
    prompt: "把下面这段需求写成一个可运行的网页原型，并说明页面结构。",
  },
  {
    id: "default-startup",
    title: "检查开机自启动项",
    desc: "管理登录启动项",
    icon: "power",
    prompt: "检查当前电脑的开机自启动项，列出可疑项和建议保留项。",
  },
];

const STORAGE_KEY = "oaix.home.suggestions.v1";

export const MAX_HOME_SUGGESTIONS = 9;

function cleanText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function normalize(item: unknown, index: number): HomeSuggestion | null {
  if (!item || typeof item !== "object") return null;
  const raw = item as Partial<HomeSuggestion>;
  const title = cleanText(raw.title, 40);
  const prompt = String(raw.prompt ?? "").trim().slice(0, 1000);
  if (!title || !prompt) return null;
  const icon = ICON_SET.has(String(raw.icon)) ? (raw.icon as IconName) : "spark";
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : `saved-${index}-${Date.now()}`,
    title,
    desc: cleanText(raw.desc, 40),
    icon,
    prompt,
  };
}

/** 读取本机自定义快捷任务；数据损坏时回退默认，不影响首页可用 */
export function loadHomeSuggestions(): HomeSuggestion[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_HOME_SUGGESTIONS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_HOME_SUGGESTIONS;
    const items = parsed
      .map((item, index) => normalize(item, index))
      .filter((item): item is HomeSuggestion => Boolean(item))
      .slice(0, MAX_HOME_SUGGESTIONS);
    return items.length ? items : DEFAULT_HOME_SUGGESTIONS;
  } catch {
    return DEFAULT_HOME_SUGGESTIONS;
  }
}

export function saveHomeSuggestions(items: HomeSuggestion[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* 本机存储不可用时保留当前会话内编辑结果 */
  }
}

export function resetHomeSuggestions(): HomeSuggestion[] {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
  return DEFAULT_HOME_SUGGESTIONS.map((item) => ({ ...item }));
}

export function newSuggestionId(): string {
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}
