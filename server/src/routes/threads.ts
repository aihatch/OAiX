import { Hono } from "hono";
import {
  listAllThreads,
  addThread,
  updateThread,
  deleteThread,
  loadHistory,
  appendHistory,
  popHistory,
  type StoredThread,
} from "../persistence/threadStore";
import { deriveThreadTitle } from "../persistence/threadTitle";

/** 会话列表与历史消息（JSON 文件持久化；后续切换 mastra_anonymous 表） */
export const threadsRoute = new Hono();

// 会话列表：返回全部状态，前端按 regular / archived 分组展示
threadsRoute.get("/api/threads", (c) => c.json(listAllThreads()));

// 新建会话
threadsRoute.post("/api/threads", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  let title = "新会话";
  try {
    // core 传入 historyMessages = { messages: [ {role, content:[parts]} ] }，兼容扁平数组
    const arr: any[] = body.messages?.messages ?? (Array.isArray(body.messages) ? body.messages : []);
    const first = arr[0];
    const part = first?.content?.find((p: any) => p.type === "text");
    if (part?.text) title = deriveThreadTitle(String(part.text));
  } catch {
    /* 保留默认标题 */
  }
  const thread: StoredThread = {
    threadId: `t-${Date.now()}`,
    title,
    status: "regular",
    updatedAt: new Date().toISOString(),
  };
  addThread(thread);
  return c.json(thread);
});

// 会话消息：读取
threadsRoute.get("/api/threads/:id/messages", (c) => {
  const id = c.req.param("id");
  return c.json(loadHistory(id));
});

// 会话消息：撤回最后一轮（用于重新生成或编辑后重发）
threadsRoute.delete("/api/threads/:id/messages/last", (c) => {
  const id = c.req.param("id");
  return c.json({ removed: popHistory(id) });
});

// 会话消息：追加
threadsRoute.post("/api/threads/:id/messages", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  appendHistory(id, body);
  return c.json({ success: true });
});

// 归档 / 取消归档
threadsRoute.patch("/api/threads/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  updateThread(id, body);
  return c.json({ success: true });
});

// 删除
threadsRoute.delete("/api/threads/:id", (c) => {
  const id = c.req.param("id");
  deleteThread(id);
  return c.json({ success: true });
});
