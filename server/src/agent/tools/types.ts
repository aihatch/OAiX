import type { Risk } from "../../desktop/permission";
import type { AgentToolSpec } from "../modelClient";

export interface ToolRunContext {
  emit?: (event: unknown) => Promise<void>;
}

export interface AgentTool extends AgentToolSpec {
  risk: Risk;
  /** app：只写 OAiX 自己的数据，不对应本机文件/命令；对话模式下仍允许审批 */
  scope?: "app";
  /** 权限引擎使用的工具标识；默认与 name 一致 */
  permissionTool?: string;
  permissionTitle?: string;
  permissionDetail?: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, context: ToolRunContext) => Promise<unknown>;
}
