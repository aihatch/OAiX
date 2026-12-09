import { createLocalSkill, findLocalSkill, type LocalSkillDef } from "./local";
import { listSkills, type SkillView } from "../persistence/skillStore";

/**
 * 官方精选技能市场。
 *
 * 目录随安装包内置，用户浏览后可一键写入 data/skills/<name>/SKILL.md。
 * 市场条目只包含声明式说明，不执行远程代码；安装前会展示所需权限。
 * 后续若接入远程 Registry，只需替换本文件的目录来源，安装落盘逻辑不变。
 */

export interface MarketSkill {
  id: string;
  name: string;
  title: string;
  description: string;
  category: "office" | "system" | "media" | "dev";
  icon: "book" | "file" | "code" | "grid" | "mic" | "terminal" | "panel";
  version: string;
  author: string;
  permissions: string[];
  tags: string[];
  instructions: string;
}

export const MARKET_SKILLS: MarketSkill[] = [
  {
    id: "meeting-minutes",
    name: "meeting-minutes",
    title: "会议纪要",
    description: "把会议记录、录音转写或碎片笔记整理成结论、决议、待办与责任人。",
    category: "office",
    icon: "book",
    version: "1.2",
    author: "OAiX 官方",
    permissions: ["读取当前对话", "生成工作区文件"],
    tags: ["会议", "纪要", "待办"],
    instructions: [
      "# 会议纪要规范",
      "1. 先识别会议主题、参会角色与时间；缺失时写“未提供”，不要编造。",
      "2. 输出四段：会议结论、形成的决议、待办事项、待确认问题。",
      "3. 待办必须包含事项、责任人、截止时间；原文没有责任人或时间时明确标注“待确认”。",
      "4. 保留关键数字、日期、版本号与决策原话，不复述寒暄和重复发言。",
      "5. 用户要求生成文件时，调用 create_word 输出 DOCX；否则直接在对话里给 Markdown。",
    ].join("\n"),
  },
  {
    id: "weekly-report",
    name: "weekly-report",
    title: "周报整理",
    description: "把一周的零散进展整理成结构化周报，突出结果、风险与下周计划。",
    category: "office",
    icon: "file",
    version: "1.1",
    author: "OAiX 官方",
    permissions: ["读取当前对话", "生成工作区文件"],
    tags: ["周报", "汇报", "总结"],
    instructions: [
      "# 周报规范",
      "1. 按“本周结果 / 关键数据 / 风险与阻塞 / 下周计划”四段输出，标题保持原样。",
      "2. 结果用动词开头，写清交付物与影响；没有数据时不要虚构数字。",
      "3. 风险要写触发条件、影响范围与需要谁支持；下周计划按优先级排序。",
      "4. 默认控制在 500 字以内；用户要求详细版时再展开每项背景。",
    ].join("\n"),
  },
  {
    id: "research-brief",
    name: "research-brief",
    title: "资料调研",
    description: "围绕一个主题检索、对比并汇总来源，输出可追溯的调研简报。",
    category: "office",
    icon: "book",
    version: "1.0",
    author: "OAiX 官方",
    permissions: ["联网检索", "读取网页正文"],
    tags: ["调研", "检索", "对比"],
    instructions: [
      "# 调研简报规范",
      "1. 先明确调研问题、范围与时间窗；范围过大时先给一页结论再展开。",
      "2. 用 fetch_webpage 或搜索工具获取来源，优先官方文档、原始论文与产品文档。",
      "3. 每个关键结论后标注来源链接；区分事实、厂商说法与你的推断。",
      "4. 输出：结论先行、关键事实、方案对比表、风险与未知项、参考来源。",
      "5. 无法访问或信息不足时明确说明，不用旧记忆补造最新数据。",
    ].join("\n"),
  },
  {
    id: "code-review",
    name: "code-review",
    title: "代码审查",
    description: "按正确性、边界、安全、性能与可维护性审查改动，给出可执行的修改建议。",
    category: "dev",
    icon: "code",
    version: "1.2",
    author: "OAiX 官方",
    permissions: ["读取项目文件", "执行只读检查命令"],
    tags: ["审查", "重构", "质量"],
    instructions: [
      "# 代码审查规范",
      "1. 先读项目结构、入口与相关测试，确认改动意图；不要只凭片段下结论。",
      "2. 按严重程度排序：会导致错误的问题、边界与异常、安全风险、性能、可维护性。",
      "3. 每条问题给出文件、行号、触发条件与最小修复建议；不确定时标注“需确认”。",
      "4. 不为了风格偏好要求大改；优先指出真实缺陷与回归风险。",
      "5. 需要执行检查时用 run_command 跑测试或 lint，并引用真实输出。",
    ].join("\n"),
  },
  {
    id: "table-clean",
    name: "table-clean",
    title: "表格清洗",
    description: "识别重复、缺失、格式不一致与异常值，输出清洗规则和可复用结果。",
    category: "office",
    icon: "grid",
    version: "1.0",
    author: "OAiX 官方",
    permissions: ["读取表格", "生成清洗结果"],
    tags: ["表格", "清洗", "数据"],
    instructions: [
      "# 表格清洗规范",
      "1. 先读表头、行数与样例，确认主键、日期列、数值列和枚举列。",
      "2. 检查重复行、空值、前后空格、日期格式、单位混用与明显异常值。",
      "3. 先给清洗规则和影响行数，再执行；不要静默删除原始数据。",
      "4. 输出清洗后的表格与变更摘要；需要保留原表时另存新文件。",
      "5. 无法判断的业务口径列为待确认，不擅自填充。",
    ].join("\n"),
  },
  {
    id: "copywriting",
    name: "copywriting",
    title: "文案改写",
    description: "按平台与受众改写标题、正文和行动号召，保留事实并控制夸大表达。",
    category: "office",
    icon: "file",
    version: "1.1",
    author: "OAiX 官方",
    permissions: ["读取当前对话"],
    tags: ["文案", "标题", "社媒"],
    instructions: [
      "# 文案改写规范",
      "1. 先确认平台、受众、字数与语气；缺失时按“中性、克制、可直接发布”处理。",
      "2. 保留原文事实、数字与品牌名，不添加未提供的功效或承诺。",
      "3. 给 2–3 个标题备选，正文一段主版本加一段更短版本。",
      "4. 避免绝对化用语、标题党和空泛形容词；结尾给明确的下一步。",
    ].join("\n"),
  },
];

export function listMarketSkills(): Array<Omit<MarketSkill, "instructions">> {
  return MARKET_SKILLS.map(({ instructions: _instructions, ...item }) => item);
}

export function installMarketSkill(id: string): { skill: SkillView; message: string } {
  const item = MARKET_SKILLS.find((entry) => entry.id === id || entry.name === id);
  if (!item) throw new Error("市场中没有这个技能");
  const existing = findLocalSkill(item.name);
  const created: LocalSkillDef = createLocalSkill({
    name: item.name,
    title: item.title,
    description: item.description,
    instructions: item.instructions,
    version: item.version,
    overwrite: true,
  });
  const skill = listSkills().find((entry) => entry.name === created.name);
  if (!skill) throw new Error("技能已写入，但列表刷新失败");
  return {
    skill,
    message: existing
      ? `已更新「${item.title}」到 v${item.version}，旧版本已备份`
      : `已安装「${item.title}」（/${item.name}）`,
  };
}
