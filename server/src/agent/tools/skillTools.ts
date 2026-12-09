import type { AgentTool } from "./types";
import { createLocalSkill } from "../../skills/local";

/** 模型偶尔会把字段写成 commandName/content 等同义词，这里统一收敛到 SkillDraftInput。 */
function pick(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function skillArgs(args: Record<string, unknown>) {
  const name = pick(args, "name", "commandName", "command", "skillName");
  const title = pick(args, "title", "displayName", "skillTitle") || name;
  const description = pick(args, "description", "desc", "summary", "purpose");
  const instructions = pick(args, "instructions", "content", "body", "markdown", "skillContent");
  return { name, title, description, instructions };
}

/**
 * 技能创建工具。
 * 只写 OAiX 自己的 data/skills，不触碰用户本机文件；scope=app 让对话模式下也能进入审批。
 */
export const skillTools: AgentTool[] = [
  {
    name: "oaix_save_skill",
    description:
      "把用户确认过的重复任务固化为 OAiX 技能。只能在用户明确同意保存后调用；写入 data/skills/<name>/SKILL.md，不执行技能内脚本。",
    risk: "R2",
    scope: "app",
    permissionTitle: "保存技能到本机技能库",
    permissionDetail: (args) => {
      const draft = skillArgs(args);
      return `技能：${draft.title || draft.name}（/${draft.name}）\n${draft.description}\n\n保存后可在技能中心启用，并在输入框用 /${draft.name} 调用。`;
    },
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "技能命令名：小写字母开头，可含数字和短横线，3–48 位，例如 weekly-report。不能与内置技能重名。",
        },
        title: { type: "string", description: "技能展示标题，简短中文，例如 周报整理" },
        description: { type: "string", description: "一句话说明什么时候使用该技能，会显示在技能中心" },
        instructions: {
          type: "string",
          description: "技能正文（Markdown）。写清楚触发场景、输入、步骤、可用工具、产物、边界与示例；不要写要自动执行的脚本。",
        },
        version: { type: "string", description: "版本号，默认 1.0" },
        overwrite: { type: "boolean", description: "同名技能已存在时是否覆盖；默认 false" },
      },
      required: ["name", "title", "description", "instructions"],
    },
    run: async (args) => {
      const draft = skillArgs(args);
      const skill = createLocalSkill({
        name: draft.name,
        title: draft.title || draft.name,
        description: draft.description,
        instructions: draft.instructions,
        version: pick(args, "version") || "1.0",
        overwrite: args.overwrite === true || String(args.overwrite ?? "").toLowerCase() === "true",
      });
      return {
        ok: true,
        skill: {
          name: skill.name,
          title: skill.title,
          description: skill.description,
          version: skill.version,
        },
        message: `已保存技能「${skill.title}」（/${skill.name}）。到技能中心刷新后即可启用；之后输入 /${skill.name} 或直接描述任务即可调用。`,
      };
    },
  },
];
