import { Annotation, END, START, StateGraph, interrupt } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProviderConfig } from "../persistence/providerStore";
import {
  applyPermissionGrant,
  evaluatePermission,
  recordPermissionDecision,
  type PermissionEvaluation,
  type PermissionScope,
} from "../desktop/permission";
import { streamChat, type ChatMessage, type ChatToolCall } from "./modelClient";
import { findTool, resolveToolName, type AgentTool } from "./tools";
import type { GraphApprovalDecision } from "./approvals";

interface ApprovalResult {
  allow: boolean;
  scope: PermissionScope;
  reason: string;
  evaluation: PermissionEvaluation;
  permissionId: string;
}

const AgentState = Annotation.Root({
  messages: Annotation<ChatMessage[]>({
    reducer: (left, right) => left.concat(right),
    default: () => [],
  }),
  pendingToolCalls: Annotation<ChatToolCall[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  approvals: Annotation<Record<string, ApprovalResult>>({
    reducer: (_left, right) => right,
    default: () => ({}),
  }),
});

export interface AgentRuntime {
  provider: ProviderConfig;
  tools: AgentTool[];
  systemPrompt: string;
  emit: (event: unknown) => Promise<void>;
  signal?: AbortSignal;
  /** 自动化无人值守：需要人工确认的操作直接拒绝，避免挂起等待。 */
  unattended?: boolean;
}

function getRuntime(config: any): AgentRuntime {
  const runtime = config?.configurable?.runtime as AgentRuntime | undefined;
  if (!runtime) throw new Error("Agent runtime 未注入");
  return runtime;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toolResultText(result: unknown): string {
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function toolResultFallback(content: string, toolName = ""): string {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (toolName === "scan_workspace" || parsed.root === "~/OAiX-Workspace") {
      const groups = parsed.groups as Record<string, Array<Record<string, unknown>>> | undefined;
      if (groups && typeof groups === "object") {
        const total = Number(parsed.totalMatched ?? 0);
        const sinceHours = Number(parsed.sinceHours ?? 24);
        const lines: string[] = [];
        let shown = 0;
        for (const [group, files] of Object.entries(groups)) {
          if (!Array.isArray(files) || !files.length) continue;
          lines.push(`**${group}/**`);
          for (const file of files) {
            if (shown >= 30) break;
            const path = String(file.path ?? "");
            const time = String(file.modifiedAt ?? "");
            if (path) {
              lines.push(`- ${path}${time ? `（${time}）` : ""}`);
              shown += 1;
            }
          }
          if (shown >= 30) break;
        }
        if (!lines.length) {
          return `最近 ${sinceHours} 小时没有在 ~/OAiX-Workspace 发现新增或修改的文件。`;
        }
        lines.push(
          "",
          `共 ${total} 个文件${total > shown ? `，这里显示最近 ${shown} 个` : ""}。`
        );
        return lines.join("\n");
      }
    }
    if (typeof parsed.error === "string" && parsed.error) return `执行未完成：${parsed.error}`;
    if (typeof parsed.message === "string" && parsed.message) return parsed.message;
  } catch {
    // 工具结果不是 JSON 时使用通用收尾，仍然保证用户能看到文字反馈。
  }
  return "已完成，结果见上方工具卡片。";
}

function createCheckpointer() {
  const override = process.env.OAiX_CHECKPOINT_DB?.trim();
  const dbPath = override
    ? resolve(override)
    : fileURLToPath(new URL("../../data/agent-checkpoints.sqlite", import.meta.url));
  mkdirSync(dirname(dbPath), { recursive: true });
  return SqliteSaver.fromConnString(dbPath);
}

const checkpointer = createCheckpointer();

/**
 * OAiX 的主 Agent 图：
 *   model → approval（interrupt 等待用户）→ tools → model …
 * 文本增量由 model 节点直接写入 SSE，图只负责状态、审批与工具编排。
 * 检查点默认落在 server/data/agent-checkpoints.sqlite，可用 OAiX_CHECKPOINT_DB 覆盖。
 */
export function createAgentGraph() {
  const builder = new StateGraph(AgentState)
    .addNode("model", async (state, config) => {
      const runtime = getRuntime(config);
      const assistant = await streamChat(
        runtime.provider,
        [
          { role: "system", content: runtime.systemPrompt },
          ...state.messages,
        ],
        runtime.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })),
        {
          onText: (delta) => {
            void runtime.emit({ type: "text", text: delta });
          },
          onThinking: (delta) => {
            void runtime.emit({ type: "thinking", text: delta });
          },
        },
        runtime.signal
      );

      const lastMessage = state.messages[state.messages.length - 1];
      let visibleContent = assistant.content;
      if (!visibleContent && !assistant.toolCalls.length && lastMessage?.role === "tool") {
        visibleContent = toolResultFallback(
          lastMessage.content ?? "",
          String((lastMessage as { name?: string }).name ?? "")
        );
        await runtime.emit({ type: "text", text: visibleContent });
      }
      const resolvedToolCalls = assistant.toolCalls.map((call) => ({
        ...call,
        function: {
          ...call.function,
          name: resolveToolName(runtime.tools, call.function.name),
        },
      }));
      const assistantMessage: ChatMessage = {
        role: "assistant",
        content: visibleContent || null,
      };
      if (resolvedToolCalls.length) assistantMessage.tool_calls = resolvedToolCalls;

      return {
        messages: [assistantMessage],
        pendingToolCalls: resolvedToolCalls,
        approvals: {},
      };
    })
    .addNode("approval", async (state, config) => {
      const runtime = getRuntime(config);
      const approvals: Record<string, ApprovalResult> = {};
      const threadId = String(config?.configurable?.thread_id ?? "thread");

      for (const call of state.pendingToolCalls) {
        const permissionId = `${threadId}:${call.id}`;
        const tool = findTool(runtime.tools, call.function.name);
        if (!tool) {
          approvals[call.id] = {
            allow: false,
            scope: "once",
            reason: `工具不存在：${call.function.name}`,
            permissionId,
            evaluation: {
              risk: "R0",
              verdict: "deny",
              key: call.function.name,
              redline: null,
              mode: "local",
              policy: "on-demand",
              autoScope: null,
              denyReason: `工具不存在：${call.function.name}`,
              needsAsk: false,
            },
          };
          continue;
        }

        const args = parseArgs(call.function.arguments);
        const permissionTool = tool.permissionTool ?? tool.name;
        const evaluation = evaluatePermission({
          tool: permissionTool,
          risk: tool.risk,
          scope: tool.scope,
          title: tool.permissionTitle ?? tool.description,
          detail: tool.permissionDetail?.(args) ?? tool.description,
          preview: args,
          params: args,
        });

        if (evaluation.needsAsk) {
          const title = tool.permissionTitle ?? tool.description;
          const detail = tool.permissionDetail?.(args) ?? tool.description;
          if (runtime.unattended) {
            approvals[call.id] = {
              allow: false,
              scope: "once",
              reason: "自动化无人值守：需要人工确认的操作已跳过",
              evaluation,
              permissionId,
            };
            continue;
          }
          const answer = interrupt<
            {
              id: string;
              tool: string;
              risk: string;
              title: string;
              detail: string;
              preview: unknown;
              scopes: string[];
              canUndo: boolean;
            },
            GraphApprovalDecision
          >({
            id: permissionId,
            tool: permissionTool,
            risk: evaluation.risk,
            title,
            detail,
            preview: args,
            scopes:
              evaluation.risk === "R3"
                ? ["once", "session"]
                : ["once", "session", "always"],
            canUndo: evaluation.risk === "R0" || evaluation.risk === "R1",
          });

          const allow = answer?.decision === "allow";
          approvals[call.id] = {
            allow,
            scope: answer?.scope ?? "once",
            reason: allow ? "用户确认" : answer?.reason ?? "用户拒绝执行",
            evaluation,
            permissionId,
          };
          continue;
        }

        approvals[call.id] = {
          allow: Boolean(evaluation.autoScope),
          scope: evaluation.autoScope ?? "once",
          reason:
            evaluation.denyReason ??
            (evaluation.autoScope === "session" || evaluation.autoScope === "always"
              ? "已有授权"
              : "策略自动放行"),
          evaluation,
          permissionId,
        };
      }

      return { approvals };
    })
    .addNode("tools", async (state, config) => {
      const runtime = getRuntime(config);
      const toolMessages: ChatMessage[] = [];

      for (const call of state.pendingToolCalls) {
        const tool = findTool(runtime.tools, call.function.name);
        const approval = state.approvals[call.id];
        const args = parseArgs(call.function.arguments);

        if (!tool || !approval) {
          const error = tool ? "审批结果缺失" : `工具不存在：${call.function.name}`;
          await runtime.emit({
            type: "tool-call",
            id: call.id,
            name: call.function.name,
            args,
            status: "pending",
          });
          await runtime.emit({
            type: "tool-call",
            id: call.id,
            name: call.function.name,
            args,
            result: { error },
            status: "error",
          });
          toolMessages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: toolResultText({ error }),
          });
          continue;
        }

        recordPermissionDecision({
          id: approval.permissionId,
          input: {
            tool: tool.permissionTool ?? tool.name,
            risk: tool.risk,
            title: tool.permissionTitle ?? tool.description,
            detail: tool.permissionDetail?.(args) ?? tool.description,
            preview: args,
            params: args,
          },
          evaluation: approval.evaluation,
          allow: approval.allow,
          scope: approval.scope,
          reason: approval.reason,
        });

        if (approval.allow) {
          applyPermissionGrant(
            tool.permissionTool ?? tool.name,
            approval.evaluation.risk,
            approval.scope
          );
        }

        await runtime.emit({
          type: "tool-call",
          id: call.id,
          name: call.function.name,
          args,
          status: "pending",
        });

        if (!approval.allow) {
          await runtime.emit({
            type: "tool-call",
            id: call.id,
            name: call.function.name,
            args,
            result: { error: approval.reason, code: "permission_denied" },
            status: "error",
          });
          toolMessages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: toolResultText({ error: approval.reason, code: "permission_denied" }),
          });
          continue;
        }

        try {
          const result = await tool.run(args, { emit: runtime.emit });
          const isError = Boolean(
            result &&
              typeof result === "object" &&
              ("error" in result || (result as { isError?: boolean }).isError)
          );
          await runtime.emit({
            type: "tool-call",
            id: call.id,
            name: call.function.name,
            args,
            result,
            status: isError ? "error" : "success",
          });
          toolMessages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: toolResultText(result),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "工具执行失败";
          await runtime.emit({
            type: "tool-call",
            id: call.id,
            name: call.function.name,
            args,
            result: { error: message },
            status: "error",
          });
          toolMessages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: toolResultText({ error: message }),
          });
        }
      }

      return { messages: toolMessages, pendingToolCalls: [] };
    })
    .addEdge(START, "model")
    .addConditionalEdges("model", (state) =>
      state.pendingToolCalls.length ? "approval" : END
    )
    .addEdge("approval", "tools")
    .addEdge("tools", "model");

  return builder.compile({ checkpointer });
}
