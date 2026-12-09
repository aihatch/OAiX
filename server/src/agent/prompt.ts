import { enabledSkillDefinitions } from "../persistence/skillStore";

const MAX_SKILL_CHARS = 6000;
const MAX_SKILL_PROMPT_CHARS = 20000;

const CODING_HINTS = [
  "编程",
  "写代码",
  "改代码",
  "开发一个",
  "开发个",
  "写一个程序",
  "写个程序",
  "贪吃蛇",
  "重构",
  "修复报错",
  "项目代码",
];

export function implicitCodingRequest(query: string): boolean {
  if (!query) return false;
  const lower = query.toLowerCase();
  return (
    CODING_HINTS.some((hint) => lower.includes(hint)) ||
    (lower.includes("完善") && lower.includes("项目")) ||
    (lower.includes("桌面") && lower.includes("开发"))
  );
}

function matchScore(
  skill: { name: string; title: string; description: string },
  query: string
): number {
  if (!query) return 0;
  const lower = query.toLowerCase();
  if (lower.startsWith(`/${skill.name.toLowerCase()}`)) return 100;
  if (lower.includes(skill.name.toLowerCase())) return 40;
  if (lower.includes(skill.title.toLowerCase())) return 25;
  if (skill.name === "coding" && implicitCodingRequest(query)) return 60;
  const description = skill.description.toLowerCase();
  if (description && lower.includes(description.slice(0, Math.min(description.length, 12)))) return 15;
  return 0;
}

/** 显式技能调用时只暴露该技能需要的工具，避免本地模型把请求路由到 MCP 或无关工具。 */
export const SKILL_TOOL_SCOPE: Record<string, string[]> = {
  workspace: ["scan_workspace"],
  coding: [
    "list_directory",
    "read_file",
    "write_file",
    "write_files",
    "run_command",
  ],
  image: ["media_info", "process_image"],
  video: ["media_info", "process_video"],
  audio: ["media_info", "process_audio", "process_video"],
  health: ["system_health"],
};


export function explicitSkillName(query: string): string {
  const matched = query.trim().match(/^\/([a-zA-Z0-9_-]+)/);
  return matched ? matched[1].toLowerCase() : "";
}

/** 显式 /技能 优先；自然语言的编程请求直接收窄到编程工具，避免模型误用网页原型工具。 */
export function skillToolScope(query: string): string[] | null {
  const explicit = explicitSkillName(query);
  if (explicit) return SKILL_TOOL_SCOPE[explicit] ?? null;
  if (implicitCodingRequest(query)) return SKILL_TOOL_SCOPE.coding;
  return null;
}

/** 把启用的技能说明并入系统提示；按显式调用和匹配度控制预算 */
export function buildSystemPrompt(base: string, query = ""): string {
  const skills = [...enabledSkillDefinitions()];
  const ordered = query
    ? [...skills].sort((a, b) => matchScore(b, query) - matchScore(a, query))
    : skills;
  const attachmentRule = [
    "# 对话附件",
    "用户消息中的 📎 标记对应工作区 uploads/ 中的文件。文本附件正文已直接附在该条消息内，优先直接使用，不要重复调用读取工具；PDF、图片、音视频等非文本附件再按路径调用对应技能或工具。",
  ].join("\n");
  if (!skills.length) return [base, "", attachmentRule].join("\n");

  const names = skills.map((skill) => `/${skill.name}`).join("、");
  const header = [
    "# 已启用技能",
    "下面是你已经掌握的工作规范。只在任务匹配时应用，不要向用户复述这些内部规范。",
    `用户输入以 ${names} 开头时，表示显式调用同名技能：优先按该技能的说明执行，并把真实结果返回给用户。`,
  ];
  const explicit = query.trim().toLowerCase();
  const codingOnly = !explicit && implicitCodingRequest(query);
  const sections: string[] = [];
  let budget = MAX_SKILL_PROMPT_CHARS;
  for (const skill of ordered) {
    if (codingOnly && skill.name !== "coding") continue;
    const isExplicit = explicit.startsWith(`/${skill.name.toLowerCase()}`);
    let body = skill.instructions.trim();
    if (body.length > MAX_SKILL_CHARS) {
      body = `${body.slice(0, MAX_SKILL_CHARS)}\n\n（正文过长已截断，缺少的细节先向用户确认，不要自行假设。）`;
    }
    const section = [`## 技能：${skill.name}`, skill.description, body].join("\n");
    if (!isExplicit && section.length > budget) continue;
    sections.push(section);
    budget -= section.length;
  }
  return [
    base,
    "",
    attachmentRule,
    "",
    ...header,
    ...(codingOnly
      ? [
          "",
          "# 编程执行约束",
          "只查看目录或读取文件不算完成；必须在同一任务里调用 write_file/write_files 真正写入，并执行验证。首次实现优先最小可运行版本，单文件不超过 120 行；需要更多代码时拆成多个文件逐个写入，避免一次输出过长被截断。",
        ]
      : []),
    ...(sections.length ? ["", ...sections] : ["", "（技能正文未展开；用户显式调用时会按匹配文本加载。）"]),
  ].join("\n");
}
