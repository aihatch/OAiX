import { ChatTransportAdapter } from "@auipage/react";
import { apiFetch } from "../desktop/endpoint";
import { usePermissionStore } from "../runtime/permissions";
import { getActiveThreadId } from "../runtime/threadContext";

/**
 * 当前对话请求的取消句柄。
 * 取消时先通知后端停止图执行；若后端没有及时响应，再断开本地 SSE 兜底，
 * 保证界面和任务队列不会被一个卡住的请求永久阻塞。
 */
let activeRequestId = "";
let activeController: AbortController | null = null;
let cancelRequested = false;
let cancelFallback: number | null = null;

function clearActiveRequest() {
  activeRequestId = "";
  activeController = null;
  cancelRequested = false;
  if (cancelFallback !== null) {
    window.clearTimeout(cancelFallback);
    cancelFallback = null;
  }
}

export function cancelActiveChat(): void {
  if (!activeRequestId) return;
  const requestId = activeRequestId;
  cancelRequested = true;
  usePermissionStore.getState().clear();

  void apiFetch("/api/chat/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId }),
  }).catch(() => undefined);

  if (cancelFallback !== null) window.clearTimeout(cancelFallback);
  cancelFallback = window.setTimeout(() => {
    if (activeRequestId === requestId && cancelRequested) {
      activeController?.abort();
    }
  }, 1500);
}

function requestIdOf(): string {
  return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 对话传输适配器。
 * 读取后端 /api/chat 的 SSE 事件，逐个 yield auipage 消息片段。
 *
 * 事件协议（与 server/routes/chat.ts 对齐）：
 *   loading / thinking / text / tool-call / cancelled / done / error
 */
export default new ChatTransportAdapter({
  async *run({ messages, context }) {
    const requestId = requestIdOf();
    const controller = new AbortController();
    activeRequestId = requestId;
    activeController = controller;
    cancelRequested = false;

    try {
      const res = await apiFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages,
          context,
          threadId: getActiveThreadId(),
          requestId,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) throw new Error(`chat ${res.status}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // SSE 以空行分隔事件
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";

        for (const evt of events) {
          const line = evt
            .split("\n")
            .find((l) => l.startsWith("data:"));
          if (!line) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;

          const data = JSON.parse(payload);
          if (data.type === "permission.request") {
            usePermissionStore.getState().add(data);
            continue;
          }
          if (data.type === "permission.resolved") {
            usePermissionStore.getState().remove(data.id);
            continue;
          }
          if (data.type === "thread_title") {
            // 标题由后端在首轮对话中异步总结，无需等待 30 秒轮询即可更新侧栏。
            window.dispatchEvent(
              new CustomEvent("oaix:thread-title", {
                detail: {
                  threadId: String(data.threadId ?? ""),
                  title: String(data.title ?? ""),
                },
              })
            );
            continue;
          }
          if (data.type === "cancelled") {
            cancelRequested = true;
            usePermissionStore.getState().clear();
            // 以异常结束本次生成器，core 才会走 error 收尾：
            // 半成品留在当前界面，但不写入会话历史，队列中的下一条独立执行。
            throw new Error("用户已停止生成");
          }
          if (data.type === "done") return;
          if (data.type === "error") {
            // core 协议无独立错误片段类型，落到 text 并加警示前缀渲染
            yield { type: "text", text: `⚠ ${data.text ?? "模型返回错误"}` };
            return;
          }
          // 已经点击停止后，不再把迟到的增量写进消息
          if (cancelRequested) continue;
          yield data;
        }
      }
    } catch (err) {
      if (controller.signal.aborted || cancelRequested) {
        // 主动停止的任务不写入会话历史：当前半成品只留在界面里，
        // 队列中的下一条不会把被取消的请求当成未完成任务继续补答。
        throw new Error("用户已停止生成");
      }
      // 后端不可用：明确提示，不再冒充模型回复
      yield { type: "text", text: "⚠ 无法连接后端服务，请确认本地服务已启动后重试。" };
    } finally {
      if (activeRequestId === requestId) clearActiveRequest();
    }
  },

  // 前端工具结果回传通道（登记到后端）
  async response(_name, data) {
    await apiFetch("/api/chat/tool-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).catch(() => undefined);
  },
});
