import { randomUUID } from "node:crypto";
import { createAgentGraph } from "../agent/graph";
import { buildSystemPrompt, explicitSkillName, SKILL_TOOL_SCOPE } from "../agent/prompt";
import { collectAgentTools } from "../agent/tools";
import { getActiveProvider } from "../persistence/providerStore";
import {
  appendHistory,
  addThread,
  type HistoryGroup,
} from "../persistence/threadStore";
import { deriveThreadTitle } from "../persistence/threadTitle";
import type { AutomationTask, AutomationRunStatus, AutomationSkippedStep } from "../persistence/automationStore";
import { recordAutomationRun } from "../persistence/automationStore";
import { notifyAutomationResult } from "./notify";

export interface AutomationRunResult {
  ok: boolean;
  status: AutomationRunStatus;
  threadId?: string;
  summary: string;
  error?: string;
}

function interruptsOf(result: unknown): unknown[] {
  const raw = (result as { __interrupt__?: unknown } | null)?.__interrupt__;
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function compactResult(value: unknown): unknown {
  try {
    const text = JSON.stringify(value);
    if (text.length <= 12_000) return value;
    return { truncated: true, preview: text.slice(0, 12_000) };
  } catch {
    return String(value).slice(0, 12_000);
  }
}

/**
 * 无人值守执行一次自动化：
 * - 结果写入普通会话历史，用户可以在侧栏打开查看；
 * - 需要人工确认的工具直接跳过，避免后台任务无限等待；
 * - 只有低风险且命中自动放行策略的工具会真正执行。
 */
export async function runAutomationTask(
  task: AutomationTask,
  attempt = 0
): Promise<AutomationRunResult> {
  const startedAt = new Date().toISOString();
  const provider = getActiveProvider();
  if (!provider) {
    const message = "还没有可用的模型服务，请先在设置 → 模型服务中配置";
    recordAutomationRun(task.id, { status: "error", summary: message, startedAt, attempt });
    void notifyAutomationResult(task.name, "error");
    return { ok: false, status: "error", summary: message, error: message };
  }

  const threadId = `auto-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const threadTitle = deriveThreadTitle(`自动 · ${task.name}`);
  addThread({ threadId, title: threadTitle, status: "regular", updatedAt: new Date().toISOString() });

  const userContent = [
    task.prompt,
    "",
    "【后台执行约束】",
    "现在没有用户在线，不能提问，也不能等待用户补充或确认。",
    "直接执行任务并输出最终结果。",
    "如果上面的任务文本用“##”或“###”给出了标题或分段，必须按原顺序、原样保留这些标题逐段填写；不要替换成文件清单、类型统计、清理建议或其他结构。",
    "不要以“请告诉我”“请指定”“你可以”“需要我”等征求下一步的话结尾。",
  ].join("\n");

  const userGroup: HistoryGroup = {
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: task.prompt }],
      },
    ],
  };
  appendHistory(threadId, userGroup);

  const parts: any[] = [];
  let assistantText = "";
  const skippedSteps: AutomationSkippedStep[] = [];
  let failedTools = 0;
  let eventChain: Promise<void> = Promise.resolve();

  const pushText = (delta: string) => {
    if (!delta) return;
    assistantText += delta;
    const last = parts[parts.length - 1];
    if (last?.type === "text") last.text = `${last.text}${delta}`;
    else parts.push({ type: "text", text: delta });
  };

  const emit = (event: unknown): Promise<void> => {
    const run = async () => {
      if (!event || typeof event !== "object") return;
      const value = event as Record<string, any>;
      if (value.type === "text") {
        pushText(String(value.text ?? ""));
        return;
      }
      if (value.type === "thinking") return;
      if (value.type !== "tool-call") return;

      const id = String(value.id ?? value.name ?? "tool");
      if (value.status === "pending") {
        parts.push({
          type: "tool-call",
          id,
          name: value.name,
          args: value.args,
          status: "pending",
        });
        return;
      }

      let target: any = null;
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        const part = parts[index];
        if (part.type === "tool-call" && part.id === id) {
          target = part;
          break;
        }
      }
      if (!target) {
        target = { type: "tool-call", id, name: value.name, args: value.args, status: "pending" };
        parts.push(target);
      }
      target.status = value.status;
      target.result = compactResult(value.result);
      const result = value.result as { code?: string; error?: string } | null;
      const code = result?.code;
      if (code === "permission_denied") {
        const name = String(value.name ?? "工具步骤");
        if (!skippedSteps.some((item) => item.name === name && item.reason === (result?.error ?? ""))) {
          skippedSteps.push({
            name,
            reason: String(result?.error || "自动化无人值守：需要人工确认的操作已跳过"),
          });
        }
      } else if (value.status === "error") failedTools += 1;
    };
    eventChain = eventChain.then(run, run);
    return eventChain;
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  timeout.unref();

  try {
    const allTools = await collectAgentTools();
    const scope = SKILL_TOOL_SCOPE[explicitSkillName(userContent)];
    const tools = scope ? allTools.filter((tool) => scope.includes(tool.name)) : allTools;
    const graph = createAgentGraph();
    const runtime = {
      provider,
      tools,
      systemPrompt: [
        buildSystemPrompt(provider.systemPrompt, task.prompt),
        "",
        "# 后台无人值守任务",
        "这是定时或事件触发的后台任务，没有用户在线。必须基于工具真实返回的结果直接给出最终结论；禁止提问、禁止要求用户补充、禁止以“请告诉我”“请指定”之类的话结尾。信息不足时说明缺少什么，并给出可直接执行的建议。任务要求分段输出时，严格按要求的标题逐段输出。",
      ].join("\n"),
      emit,
      signal: controller.signal,
      unattended: true,
    };
    const config = {
      configurable: { thread_id: threadId, runtime },
      recursionLimit: 30,
    };

    const result = await graph.invoke(
      {
        messages: [{ role: "user", content: userContent }],
      },
      config
    );
    await eventChain;

    if (interruptsOf(result).length) {
      throw new Error("自动化仍在等待人工确认，已终止本次执行");
    }

    const summary = (assistantText || "任务已执行完成。").trim().slice(0, 5000);
    const finalStatus: AutomationRunStatus =
      skippedSteps.length > 0 || failedTools > 0 ? "partial" : "success";
    const assistantGroup: HistoryGroup = {
      messages: [
        {
          role: "assistant",
          content: parts.length ? parts : [{ type: "text", text: summary }],
        },
      ],
    };
    appendHistory(threadId, assistantGroup);
    recordAutomationRun(task.id, {
      status: finalStatus,
      summary: summary || "任务已执行完成。",
      threadId,
      startedAt,
      attempt,
      skipped: skippedSteps,
    });
    void notifyAutomationResult(task.name, finalStatus);

    return {
      ok: true,
      status: finalStatus,
      threadId,
      summary:
        skippedSteps.length > 0
          ? `已执行，${skippedSteps.length} 个需要人工确认的步骤被跳过：${skippedSteps.map((item) => item.name).join("、")}。`
          : failedTools > 0
            ? `已执行，${failedTools} 个工具步骤返回错误。`
            : "执行完成。",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "自动化执行失败";
    appendHistory(threadId, {
      messages: [{ role: "assistant", content: [{ type: "text", text: `执行失败：${message}` }] }],
    });
    recordAutomationRun(task.id, {
      status: "error",
      summary: message,
      threadId,
      startedAt,
      attempt,
    });
    void notifyAutomationResult(task.name, "error");
    return { ok: false, status: "error", threadId, summary: message, error: message };
  } finally {
    clearTimeout(timeout);
  }
}
