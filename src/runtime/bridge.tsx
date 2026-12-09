import React, {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  useEffect,
} from "react";
import { AuiPage } from "@auipage/core";
import type { AuiPageOptions } from "@auipage/core";
import type { ReactTool } from "@auipage/react";
import adapter from "../adapters";
import { cancelActiveChat } from "../adapters/transport";
import { apiFetch } from "../desktop/endpoint";
import { createAuiStore, type AuiStore, type QueueItem } from "./store";
import { makeChatContentRuntime } from "./chatContent";
import { makeThreadListRuntime } from "./threadList";

/**
 * 本地单实例运行时 Provider。
 *
 * 说明：npm 包 @auipage/react 的 Provider 自建 aui + store 但其 context 未导出，
 * 外部无法取得句柄；为让主页建议、快捷指令、会话列表都能命令式读写同一份状态，
 * 这里在本地复刻骨架的 store/runtime，编排器仍走 @auipage/core（npm 安装），
 * 只存在这一套 aui + store，渲染层与桥接层共用。
 */
export interface BridgeValue {
  /** 底层编排器句柄 */
  aui: AuiPage;
  /** 前端状态 store */
  store: AuiStore;
  /** 当前是否已有消息（空态判断） */
  hasMessages: boolean;
  /** 是否正在执行 */
  isExecuting: boolean;
  /** 直接发送一条文本消息；执行中则自动排队 */
  sendText: (text: string, label?: string) => void;
  /** 立刻停止当前生成；队列中的下一条会自动接手 */
  cancelGeneration: () => void;
  /** 移除某条排队任务 */
  removeQueued: (id: string) => void;
  /** 清空排队任务 */
  clearQueue: () => void;
  /** 继续执行恢复或暂停的排队任务 */
  resumeQueue: () => void;
  /** 把文本填入输入框（不发送） */
  fillInput: (text: string) => void;
  /** 撤回最后一轮并重新生成；传入 text 时表示编辑最后一轮用户消息后重发 */
  rewriteLastTurn: (text?: string) => Promise<void>;
}

const BridgeContext = createContext<BridgeValue | null>(null);

interface ProviderProps {
  tools?: ReactTool[];
  children: React.ReactNode;
}

export const RuntimeBridgeProvider: React.FC<ProviderProps> = ({ tools = [], children }) => {
  const ref = useRef<{ aui: AuiPage; store: AuiStore } | null>(null);
  if (!ref.current) {
    const store = createAuiStore();
    const runtime = {
      ChatContent: makeChatContentRuntime(store, tools),
      ThreadList: makeThreadListRuntime(store),
    };
    const aui = new AuiPage({
      adapter,
      runtime,
      tools: tools as unknown as AuiPageOptions["tools"],
    });
    ref.current = { aui, store };
  }

  const { aui, store } = ref.current;

  const [hasMessages, setHasMessages] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const queueRunning = useRef(false);
  const baselineAssistantId = useRef<string | undefined>(undefined);

  useEffect(() => {
    const sync = () => {
      const s = store.getState();
      setHasMessages(s.messages.length > 0);
      setIsExecuting(s.isExecuting);
    };
    sync();
    return store.subscribe(sync);
  }, [store]);

  const value = useMemo<BridgeValue>(() => {
    const pump = async () => {
      if (queueRunning.current) return;
      const pending = store.getState().queue[0];
      if (!pending) return;

      queueRunning.current = true;
      const previousAssistant = [...store.getState().messages]
        .reverse()
        .find((message) => message.role === "assistant")?.id;
      baselineAssistantId.current = previousAssistant;

      store.setState((state) => ({
        queue: state.queue.filter((item) => item.id !== pending.id),
        isExecuting: true,
        isCancelling: false,
      }));

      const message = {
        role: "user" as const,
        content: [{ type: "text" as const, text: pending.text }],
      };

      let createdThreadId = "";
      try {
        // 首轮先落会话，让前端会话 id 与 LangGraph thread_id 从一开始就一致。
        if (!aui.currentThreadId) {
          const thread = await aui.adapter.ThreadList.new({ messages: [message] });
          if (thread) {
            createdThreadId = thread.threadId;
            aui.runtime.ThreadList.append(thread);
            aui.activeThread(thread.threadId, true);
          }
        }
        await aui.sendMessage(message);
      } catch {
        // 适配器已把可展示的错误写入消息；这里只负责继续队列
      } finally {
        if (createdThreadId && aui.currentThreadId === createdThreadId && aui.currentMessages.length === 0) {
          aui.deleteThread(createdThreadId);
        }
        queueRunning.current = false;
        store.setState({ isExecuting: false, isCancelling: false });
        if (store.getState().queue.length > 0) {
          window.setTimeout(() => void pump(), 0);
        }
      }
    };

    const enqueue = (task: QueueItem) => {
      store.setState((state) => ({
        queue: [...state.queue, task],
        composerValue: "",
      }));
      if (!queueRunning.current) void pump();
    };

    const rewriteLastTurn = async (replacement?: string) => {
      const state = store.getState();
      if (state.isExecuting || queueRunning.current || state.queue.length > 0) {
        throw new Error("请等待当前回复结束并清空队列后再重试");
      }
      if (!aui.currentThreadId) throw new Error("当前还没有可重试的会话");
      if (aui.currentMessages.length === 0) throw new Error("当前会话没有可撤回的一轮对话");

      let lastUserIndex = -1;
      for (let index = state.messages.length - 1; index >= 0; index--) {
        if (state.messages[index].role === "user") {
          lastUserIndex = index;
          break;
        }
      }
      if (lastUserIndex < 0) throw new Error("当前会话没有可重试的用户消息");

      const after = state.messages.slice(lastUserIndex);
      if (after.some((message) => state.stoppedMessageIds.includes(message.id))) {
        throw new Error("已停止的回复不支持重新生成，请重新发送");
      }

      const original = after
        .find((message) => message.role === "user")
        ?.parts.filter((part) => part.type === "text")
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("") ?? "";
      const text = (replacement ?? original).trim();
      if (!text) throw new Error("消息内容不能为空");

      const res = await apiFetch(`/api/threads/${aui.currentThreadId}/messages/last`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`撤回上一轮失败（${res.status}）`);
      const data = (await res.json().catch(() => ({}))) as { removed?: boolean };
      if (!data.removed) throw new Error("会话历史里没有可撤回的上一轮");

      aui.currentMessages.pop();
      store.setState((current) => ({
        messages: current.messages.slice(0, lastUserIndex),
        stoppedMessageIds: current.stoppedMessageIds.filter((id) =>
          current.messages.slice(0, lastUserIndex).every((message) => message.id !== id)
        ),
      }));
      enqueue({
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        label: text.length > 90 ? `${text.slice(0, 90)}…` : text,
      });
    };

    return {
      aui,
      store,
      hasMessages,
      isExecuting,
      sendText: (text, label) => {
        const trimmed = text.trim();
        if (!trimmed) return;
        const short = (label ?? trimmed).replace(/\s+/g, " ").trim();
        enqueue({
          id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: trimmed,
          label: short.length > 90 ? `${short.slice(0, 90)}…` : short,
        });
      },
      cancelGeneration: () => {
        if (!queueRunning.current) return;
        const state = store.getState();
        const lastAssistant = [...state.messages]
          .reverse()
          .find((message) => message.role === "assistant");
        if (lastAssistant && lastAssistant.id !== baselineAssistantId.current) {
          store.setState((state) => ({
            stoppedMessageIds: state.stoppedMessageIds.includes(lastAssistant.id)
              ? state.stoppedMessageIds
              : [...state.stoppedMessageIds, lastAssistant.id],
          }));
        }
        store.setState({ isCancelling: true });
        cancelActiveChat();
      },
      removeQueued: (id) => {
        store.setState((state) => ({
          queue: state.queue.filter((item) => item.id !== id),
        }));
      },
      clearQueue: () => store.setState({ queue: [] }),
      resumeQueue: () => {
        if (!queueRunning.current) void pump();
      },
      fillInput: (text) => store.setState({ composerValue: text }),
      rewriteLastTurn,
    };
  }, [aui, store, hasMessages, isExecuting]);

  return <BridgeContext.Provider value={value}>{children}</BridgeContext.Provider>;
};

export function useRuntimeBridge(): BridgeValue {
  const ctx = useContext(BridgeContext);
  if (!ctx) throw new Error("RuntimeBridge not found");
  return ctx;
}
