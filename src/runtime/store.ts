import type { ComponentType } from "react";
import { create } from "zustand";
import type { ToolRenderProps } from "@auipage/react";

/**
 * 本地单实例前端状态。
 * 对齐 @auipage/react 内部 store 形态；由本地 AuiProvider 自建唯一 aui + store，
 * 桥接层与渲染层都从这一份状态读取，避免双实例。
 */

export interface ToolCallPart {
  type: "tool-call";
  id: string;
  name: string;
  args: unknown;
  phase: "pending" | "executing" | "result";
  status: "pending" | "success" | "error";
  result?: unknown;
  render?: ComponentType<ToolRenderProps>;
  call?: (result: unknown) => void;
  uiResult?: unknown;
  uiStatus?: "success" | "error";
}

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "loading"; text: string }
  | { type: "thinking"; text: string }
  | ToolCallPart;

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  parts: ChatContentPart[];
}

export interface ThreadListItem {
  threadId: string;
  title: string;
  status: "archived" | "regular";
  updatedAt?: string;
}

export interface QueueItem {
  id: string;
  /** 实际提交给模型的完整内容（可能包含附件提示） */
  text: string;
  /** 界面里展示的简短标签 */
  label: string;
}

export interface AuiStoreState {
  messages: ChatMessage[];
  threads: ThreadListItem[];
  threadsLoaded: boolean;
  activeThreadId: string | undefined;
  isExecuting: boolean;
  /** 已请求停止，等待后端结束当前流 */
  isCancelling: boolean;
  /** 等待执行的任务队列 */
  queue: QueueItem[];
  /** 被用户中途停止的助手消息 id，用于消息状态标记 */
  stoppedMessageIds: string[];
  composerValue: string;
}

const QUEUE_STORAGE_KEY = "oaix.chat.queue.v1";
const MAX_PERSISTED_QUEUE = 30;

/** 只恢复尚未开始执行的排队任务；执行中的一条由会话历史负责 */
function loadQueuedTasks(): QueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, index) => {
        if (!item || typeof item !== "object") return null;
        const text = String((item as QueueItem).text ?? "").trim();
        if (!text) return null;
        const label = String((item as QueueItem).label ?? text).replace(/\s+/g, " ").trim();
        return {
          id: String((item as QueueItem).id ?? `restored-${index}-${Date.now()}`),
          text,
          label: label.length > 90 ? `${label.slice(0, 90)}…` : label,
        };
      })
      .filter((item): item is QueueItem => Boolean(item))
      .slice(0, MAX_PERSISTED_QUEUE);
  } catch {
    return [];
  }
}

export function createAuiStore() {
  const store = create<AuiStoreState>()(() => ({
    messages: [],
    threads: [],
    threadsLoaded: false,
    activeThreadId: undefined,
    isExecuting: false,
    isCancelling: false,
    queue: loadQueuedTasks(),
    stoppedMessageIds: [],
    composerValue: "",
  }));

  let savedQueue = JSON.stringify(store.getState().queue);
  store.subscribe((state) => {
    const next = JSON.stringify(state.queue);
    if (next === savedQueue) return;
    savedQueue = next;
    try {
      if (state.queue.length) localStorage.setItem(QUEUE_STORAGE_KEY, next);
      else localStorage.removeItem(QUEUE_STORAGE_KEY);
    } catch {
      /* 本机存储不可用时仅影响重启恢复 */
    }
  });
  return store;
}

export type AuiStore = ReturnType<typeof createAuiStore>;
