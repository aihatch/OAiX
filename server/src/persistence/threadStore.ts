import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 会话与历史消息持久化（阶段 4：JSON 文件先行）。
 * 后续接入数据库时表名约定为 `mastra_anonymous`（用户偏好），本模块作为存储适配层，
 * 接口保持不变即可平滑替换为 DB 实现。
 */

export interface StoredThread {
  threadId: string;
  title: string;
  status: "regular" | "archived";
  updatedAt: string;
}

/** 历史分组：与 core MessageHistory 约定一致，{ messages: [{ role, content: parts[] }] } */
export interface HistoryGroup {
  messages: Array<{ role: string; content: unknown[] }>;
}

interface ThreadStoreFile {
  threads: StoredThread[];
  history: Record<string, HistoryGroup[]>;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const STORE_FILE = join(__dirname, "..", "..", "data", "threads.json");

function fallbackUpdatedAt(threadId: string): string {
  const match = /^t-(\d{10,})$/.exec(threadId);
  return match ? new Date(Number(match[1])).toISOString() : new Date(0).toISOString();
}

function readFile(): ThreadStoreFile {
  try {
    if (!existsSync(STORE_FILE)) return { threads: [], history: {} };
    const parsed = JSON.parse(readFileSync(STORE_FILE, "utf-8")) as ThreadStoreFile;
    const threads = (parsed.threads ?? []).map((thread) => ({
      ...thread,
      updatedAt: thread.updatedAt ?? fallbackUpdatedAt(thread.threadId),
    }));
    return { threads, history: parsed.history ?? {} };
  } catch {
    return { threads: [], history: {} };
  }
}

let cache: ThreadStoreFile = readFile();

function persist(): void {
  try {
    mkdirSync(dirname(STORE_FILE), { recursive: true });
    writeFileSync(STORE_FILE, JSON.stringify(cache, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响内存态运行 */
  }
}

export function listAllThreads(): StoredThread[] {
  return cache.threads;
}

export function addThread(thread: StoredThread): void {
  cache.threads.unshift({ ...thread, updatedAt: thread.updatedAt || new Date().toISOString() });
  cache.history[thread.threadId] = [];
  persist();
}

export function updateThread(threadId: string, patch: Partial<StoredThread>): void {
  const t = cache.threads.find((x) => x.threadId === threadId);
  if (t) Object.assign(t, patch, { updatedAt: patch.updatedAt ?? new Date().toISOString() });
  persist();
}

export function deleteThread(threadId: string): void {
  cache.threads = cache.threads.filter((x) => x.threadId !== threadId);
  delete cache.history[threadId];
  persist();
}

export function loadHistory(threadId: string): HistoryGroup[] {
  return cache.history[threadId] ?? [];
}

export function popHistory(threadId: string): boolean {
  const list = cache.history[threadId];
  if (!list || list.length === 0) return false;
  list.pop();
  const thread = cache.threads.find((item) => item.threadId === threadId);
  if (thread) thread.updatedAt = new Date().toISOString();
  persist();
  return true;
}

export function appendHistory(threadId: string, group: HistoryGroup): void {
  if (!cache.history[threadId]) cache.history[threadId] = [];
  cache.history[threadId].push(group);
  const thread = cache.threads.find((item) => item.threadId === threadId);
  if (thread) thread.updatedAt = new Date().toISOString();
  persist();
}
