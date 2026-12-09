import { desktopTools } from "./desktopTools";
import { collectMcpTools } from "./mcpTools";
import { healthTools } from "./healthTools";
import { mediaTools } from "./mediaTools";
import { nodeTools } from "./nodeTools";
import { officeTools } from "./officeTools";
import { systemSkillTools } from "./systemSkills";
import { skillTools } from "./skillTools";
import type { AgentTool } from "./types";

export type { AgentTool } from "./types";

/** 汇总 Node 工具、桌面能力、技能工具与启用中的 MCP 工具 */
export async function collectAgentTools(): Promise<AgentTool[]> {
  const mcpTools = await collectMcpTools();
  return [
    // 桌面本机工具放最前：本地小模型上下文有限，工作区扫描/读取必须最先可见。
    ...desktopTools,
    ...nodeTools,
    ...officeTools,
    ...mediaTools,
    ...systemSkillTools,
    ...healthTools,
    ...skillTools,
    ...mcpTools,
  ];
}

export function findTool(tools: AgentTool[], name: string): AgentTool | undefined {
  return tools.find((tool) => tool.name === name);
}

/**
 * 本地模型在同时看到大量 MCP 工具时，偶尔会把本地工具也拼成
 * `mcp__<server>__<tool>`。精确名称不存在时，按最后一段回退到唯一同名
 * 的非 MCP 本地工具，避免把可执行能力误判为“工具不存在”。
 */
export function resolveToolName(tools: AgentTool[], name: string): string {
  if (findTool(tools, name)) return name;
  if (!name.includes("__")) return name;
  const suffix = name.split("__").pop() ?? "";
  if (!suffix) return name;
  const matches = tools.filter(
    (tool) => tool.name === suffix && !tool.name.startsWith("mcp__")
  );
  return matches.length === 1 ? suffix : name;
}
