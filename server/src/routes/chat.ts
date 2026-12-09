import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { randomUUID } from "node:crypto";
import { Command } from "@langchain/langgraph";
import { createAgentGraph } from "../agent/graph";
import { collectAgentTools } from "../agent/tools";
import { buildSystemPrompt, skillToolScope } from "../agent/prompt";
import { expandTextAttachments } from "../agent/attachments";
import { waitForGraphApproval, cancelGraphApproval } from "../agent/approvals";
import { getActiveProvider } from "../persistence/providerStore";
import { updateThread } from "../persistence/threadStore";
import { summarizeThreadTitle } from "../agent/threadTitle";
import type { ChatMessage } from "../agent/modelClient";

function hasConversationHistory(history: unknown): boolean {
  if (!Array.isArray(history)) return false;
  return history.some((group: any) => {
    const messages = Array.isArray(group) ? group : group?.messages;
    return Array.isArray(messages) && messages.length > 0;
  });
}

/**
 * 对话接口：LangGraph 负责 model → approval → tools 的循环。
 * SSE 协议保持与前端一致：
 *   loading / thinking / text / tool-call(pending|success|error)
 *   permission.request / permission.resolved / done / error
 */
export const chatRoute = new Hono();

interface ActiveChatRun {
  controller: AbortController;
  cancel: () => void;
}

/**
 * 正在进行的对话请求。前端点击“停止”时通过 /api/chat/cancel 精确终止对应请求，
 * 而不是仅靠断开 SSE；这样后端能先结束图执行，任务队列再安全启动下一条。
 */
const activeChatRuns = new Map<string, ActiveChatRun>();

chatRoute.post("/api/chat/cancel", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const requestId = String(body.requestId ?? "");
  const run = activeChatRuns.get(requestId);
  if (!run) return c.json({ cancelled: false });

  run.cancel();
  run.controller.abort();
  return c.json({ cancelled: true });
});

function partsToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part: any) => part && (part.type === "text" || part.type === "thinking"))
    .map((part: any) => part.text ?? "")
    .join("");
}

function toChatMessages(messages: any[], history: any[]): ChatMessage[] {
  const list: ChatMessage[] = [];

  for (const group of history ?? []) {
    const groupMessages: any[] = group?.messages ?? (Array.isArray(group) ? group : []);
    for (const message of groupMessages) {
      const text = partsToText(message.content);
      if (text) {
        list.push({
          role: message.role === "assistant" ? "assistant" : "user",
          content: text,
        });
      }
    }
  }

  for (const message of messages ?? []) {
    const text = partsToText(message.content);
    if (text) {
      list.push({
        role: message.role === "assistant" ? "assistant" : "user",
        content: text,
      });
    }
  }

  return list;
}

function interruptsOf(result: any): any[] {
  const raw = result?.__interrupt__;
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

chatRoute.post("/api/chat", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const messages = await expandTextAttachments(
    toChatMessages(body.messages ?? [], body.context?.history ?? [])
  );
  const provider = getActiveProvider();
  const latestUserText = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";

  if (!provider) {
    return c.json(
      { error: "还没有可用的模型服务，请先在设置 → 模型服务中添加一个" },
      400
    );
  }

  const allTools = await collectAgentTools();
  const skillScope = skillToolScope(latestUserText);
  const tools = skillScope
    ? allTools.filter((tool) => skillScope.includes(tool.name))
    : allTools;
  const graph = createAgentGraph();
  const threadId = String(body.threadId || randomUUID());
  const requestId = String(body.requestId || randomUUID());

  // 首轮会话先用本地兜底标题占位，同时让模型根据任务内容生成短摘要。
  // 云端模型可并发；本机模型通常只有一个推理槽，标题先完成再跑主对话，避免互相排队拖到超时。
  const localProvider = /^(https?:\/\/)?(localhost|127\.0\.0\.1)([:/]|$)/i.test(provider.baseURL);
  const titlePromise =
    latestUserText && !hasConversationHistory(body.context?.history)
      ? summarizeThreadTitle(provider, latestUserText)
          .then((title) => {
            if (title) updateThread(threadId, { title });
            return title;
          })
          .catch((err) => {
            console.warn("[thread-title] 生成失败：", err instanceof Error ? err.message : err);
            return "";
          })
      : null;

  return streamSSE(c, async (stream) => {
    let writeChain: Promise<void> = Promise.resolve();
    const send = (data: unknown): Promise<void> => {
      const run = () =>
        stream.writeSSE({ data: JSON.stringify(data) }).then(() => undefined);
      writeChain = writeChain.then(run, run);
      return writeChain;
    };

    await send({ type: "loading", text: "" });

    if (titlePromise) {
      if (localProvider) {
        const title = await titlePromise;
        if (title) await send({ type: "thread_title", threadId, title });
      } else {
        void titlePromise
          .then((title) => {
            if (title) return send({ type: "thread_title", threadId, title });
            return undefined;
          })
          .catch(() => undefined);
      }
    }
    const flush = async () => {
      await writeChain;
    };

    const controller = new AbortController();
    c.req.raw.signal?.addEventListener("abort", () => controller.abort());

    let pendingApprovalId = "";
    const abortListener = () => {
      if (pendingApprovalId) cancelGraphApproval(pendingApprovalId, "对话已取消");
    };
    controller.signal.addEventListener("abort", abortListener);

    activeChatRuns.set(requestId, {
      controller,
      cancel: () => {
        if (pendingApprovalId) cancelGraphApproval(pendingApprovalId, "用户停止生成");
      },
    });

    const runtime = {
      provider,
      tools,
      systemPrompt: buildSystemPrompt(provider.systemPrompt, String(latestUserText)),
      emit: send,
      signal: controller.signal,
    };
    const config = {
      configurable: { thread_id: threadId, runtime },
      recursionLimit: 30,
    };

    let cancelled = false;
    try {
      let result: any = await graph.invoke({ messages }, config);
      await flush();

      for (;;) {
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }

        const interrupts = interruptsOf(result);
        if (!interrupts.length) break;

        const interrupt = interrupts[0];
        const payload = interrupt?.value ?? interrupt;
        const permissionId = String(payload?.id ?? "");

        if (!permissionId) throw new Error("审批请求缺少 id");

        pendingApprovalId = permissionId;
        await send({
          type: "permission.request",
          id: permissionId,
          tool: payload.tool,
          risk: payload.risk,
          title: payload.title,
          detail: payload.detail,
          preview: payload.preview,
          scopes: payload.scopes,
          canUndo: payload.canUndo,
        });

        const answer = await waitForGraphApproval(permissionId);
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }
        pendingApprovalId = "";

        await send({
          type: "permission.resolved",
          id: permissionId,
          decision: answer.decision,
          scope: answer.scope,
        });

        result = await graph.invoke(new Command({ resume: answer }), config);
        await flush();
      }

      if (controller.signal.aborted) cancelled = true;
    } catch (err) {
      if (controller.signal.aborted) {
        cancelled = true;
      } else {
        const message = err instanceof Error ? err.message : "对话失败";
        console.error("[chat] error:", message);
        await send({ type: "error", text: message });
      }
    } finally {
      if (pendingApprovalId) cancelGraphApproval(pendingApprovalId, "对话已结束");
      controller.signal.removeEventListener("abort", abortListener);
      activeChatRuns.delete(requestId);

      try {
        if (cancelled) await send({ type: "cancelled" });
        await send({ type: "done" });
      } catch {
        // 客户端提前断开连接时 SSE 已关闭，不再向上抛错
      }
    }
  });
});

// 前端工具结果回传通道（后端工具结果已在流式中回传）
chatRoute.post("/api/chat/tool-result", (c) => c.json({ success: true }));
