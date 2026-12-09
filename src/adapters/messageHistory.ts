import { MessageHistoryAdapter } from "@auipage/react";
import { apiFetch } from "../desktop/endpoint";

/** 内存兜底表 */
const history = new Map<string, any[]>();

async function request<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await apiFetch(url, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/**
 * 历史消息适配器。优先后端，失败回退内存。
 */
export default new MessageHistoryAdapter({
  async load(threadId) {
    const remote = await request<any[]>(`/api/threads/${threadId}/messages`);
    if (remote) return remote;
    return history.get(threadId) ?? [];
  },

  async append(threadId, messages) {
    await request(`/api/threads/${threadId}/messages`, {
      method: "POST",
      body: JSON.stringify(messages),
    });
    const list = history.get(threadId) ?? [];
    list.push(messages);
    history.set(threadId, list);
  },
});
