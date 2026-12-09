import { ThreadListAdapter } from "@auipage/react";
import type { Thread } from "@auipage/core";
import { apiFetch } from "../desktop/endpoint";

/** 内存兜底表（后端不可用时使用） */
const threads: Thread[] = [];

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
 * 会话列表适配器。优先后端 /api/threads，失败回退内存。
 */
export default new ThreadListAdapter({
  async list() {
    const remote = await request<Thread[]>("/api/threads");
    if (remote) return remote;
    return threads.filter((t) => t.status !== "archived");
  },

  async new(messages) {
    const remote = await request<Thread>("/api/threads", {
      method: "POST",
      body: JSON.stringify({ messages }),
    });
    if (remote) return remote;

    const title = extractTitle(messages) || "新会话";
    const thread: Thread = {
      threadId: `t-${Date.now()}`,
      title,
      status: "regular",
    };
    threads.unshift(thread);
    return thread;
  },

  async archive(threadId) {
    await request(`/api/threads/${threadId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "archived" }),
    });
    const t = threads.find((x) => x.threadId === threadId);
    if (t) t.status = "archived";
  },

  async unarchive(threadId) {
    await request(`/api/threads/${threadId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "regular" }),
    });
    const t = threads.find((x) => x.threadId === threadId);
    if (t) t.status = "regular";
  },

  async delete(threadId) {
    await request(`/api/threads/${threadId}`, { method: "DELETE" });
    const idx = threads.findIndex((x) => x.threadId === threadId);
    if (idx >= 0) threads.splice(idx, 1);
  },
});

function extractTitle(messages: any): string {
  try {
    // core 传入分组对象 { messages: [ {role, content:[parts]} ] }，兼容扁平数组
    const arr: any[] = messages?.messages ?? (Array.isArray(messages) ? messages : []);
    const first = arr[0];
    const part = first?.content?.find((c: any) => c.type === "text");
    return part?.text ?? "";
  } catch {
    return "";
  }
}
