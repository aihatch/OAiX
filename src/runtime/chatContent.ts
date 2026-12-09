import { ChatContentRuntime } from "@auipage/core";
import type { ReactTool } from "@auipage/react";
import type {
  AuiStore,
  AuiStoreState,
  ChatContentPart,
  ChatMessage,
  ToolCallPart,
} from "./store";

/** core 历史片段 → React 层统一 part */
function toChatContentPart(raw: any, toolsByName: Record<string, ReactTool>): ChatContentPart {
  switch (raw.type) {
    case "text":
    case "loading":
    case "thinking":
      return { type: raw.type, text: raw.text || "" };
    case "tool-call": {
      const hasUi = raw.ui && (raw.ui.status === "success" || raw.ui.status === "error");
      const render = toolsByName[raw.name]?.render;
      if (hasUi && render) {
        return {
          type: "tool-call",
          id: raw.id ?? raw.name,
          name: raw.name,
          args: raw.args,
          phase: "executing",
          status: raw.status,
          result: raw.result,
          render,
          uiResult: raw.ui.result,
          uiStatus: raw.ui.status,
        };
      }
      return {
        type: "tool-call",
        id: raw.id ?? raw.name,
        name: raw.name,
        args: raw.args,
        phase: "result",
        status: hasUi ? raw.ui.status : raw.status,
        result: hasUi ? raw.ui.result : raw.result,
      };
    }
    default:
      return raw as ChatContentPart;
  }
}

function genMessageId() {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function pushMessagePart(
  store: AuiStore,
  role: "user" | "assistant",
  part: ChatContentPart
): string {
  let targetId = "";
  store.setState((s: AuiStoreState) => {
    const last = s.messages[s.messages.length - 1];
    if (last && last.role === role) {
      targetId = last.id;
      const msgs = s.messages.slice();
      msgs[msgs.length - 1] = { ...last, parts: [...last.parts, part] };
      return { messages: msgs };
    }
    targetId = genMessageId();
    return { messages: [...s.messages, { id: targetId, role, parts: [part] }] };
  });
  return targetId;
}

interface PartLocation {
  msgIndex: number;
  partIndex: number;
}

function locateToolCall(state: AuiStoreState, id: string): PartLocation | null {
  // 同一个 call id 可能在多轮对话中重复出现，必须更新最新一条，
  // 否则第二次调用会改写上一轮的工具卡，新卡一直停在「执行中」。
  for (let msgIndex = state.messages.length - 1; msgIndex >= 0; msgIndex--) {
    const parts = state.messages[msgIndex].parts;
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex--) {
      const p = parts[partIndex];
      if (p.type === "tool-call" && p.id === id) return { msgIndex, partIndex };
    }
  }
  return null;
}

function updateToolCallPart(store: AuiStore, loc: PartLocation, fn: (p: ToolCallPart) => void) {
  store.setState((s: AuiStoreState) => {
    const msgs = s.messages.slice();
    const target = { ...msgs[loc.msgIndex], parts: msgs[loc.msgIndex].parts.slice() };
    fn(target.parts[loc.partIndex] as ToolCallPart);
    msgs[loc.msgIndex] = target;
    return { messages: msgs };
  });
}

export function makeChatContentRuntime(store: AuiStore, tools: ReactTool[] = []) {
  const toolsByName: Record<string, ReactTool> = {};
  for (const tool of tools) toolsByName[tool.description.function.name] = tool;

  return new ChatContentRuntime({
    init(messages: any[]) {
      const mapped: ChatMessage[] = [];
      (messages || []).forEach((m, i) => {
        const parts = (m.content || [])
          .filter((c: any) => c.type !== "loading")
          .map((c: any) => toChatContentPart(c, toolsByName));
        if (parts.length) mapped.push({ id: `init-${i}`, role: m.role, parts });
      });
      store.setState({ messages: mapped });
    },

    append(role: string, content: any): any {
      const narrowedRole: "user" | "assistant" = role === "assistant" ? "assistant" : "user";

      if (content.type === "text" || content.type === "loading" || content.type === "thinking") {
        const part = toChatContentPart(content, toolsByName);
        const targetId = pushMessagePart(store, narrowedRole, part);
        return (delta: string) => {
          store.setState((s: AuiStoreState) => {
            const idx = s.messages.findIndex((m) => m.id === targetId);
            if (idx < 0) return {};
            const msgs = s.messages.slice();
            const target = { ...msgs[idx], parts: msgs[idx].parts.slice() };
            const lastPart = target.parts[target.parts.length - 1];
            (lastPart as { text: string }).text =
              ((lastPart as { text?: string }).text || "") + delta;
            msgs[idx] = target;
            return { messages: msgs };
          });
        };
      }

      if (content.type === "tool-call") {
        const initialPart: ToolCallPart = {
          type: "tool-call",
          id: content.id,
          name: content.name,
          args: content.args,
          phase: "pending",
          status: "pending",
        };
        pushMessagePart(store, narrowedRole, initialPart);

        return (data: any) => {
          const callId: string = data.id ?? content.id;
          const loc = locateToolCall(store.getState(), callId);
          if (!loc) return undefined;

          const current = store.getState().messages[loc.msgIndex].parts[loc.partIndex] as ToolCallPart;
          const terminal = data.status === "success" || data.status === "error";

          if (data.render) {
            let resolveFn!: (r: unknown) => void;
            const waiting = new Promise<unknown>((res) => (resolveFn = res));
            updateToolCallPart(store, loc, (p) => {
              p.phase = "executing";
              p.status = data.status;
              p.result = data.result;
              p.render = data.render;
              p.call = (r: unknown) => resolveFn(r);
            });
            return waiting;
          }

          if (terminal && current.phase === "executing") {
            updateToolCallPart(store, loc, (p) => {
              p.uiResult = data.result;
              p.uiStatus = data.status;
              p.call = undefined;
            });
            return undefined;
          }

          if (terminal) {
            updateToolCallPart(store, loc, (p) => {
              p.phase = "result";
              p.status = data.status;
              p.result = data.result;
            });
            return undefined;
          }
          return undefined;
        };
      }

      const part = toChatContentPart(content, toolsByName);
      pushMessagePart(store, narrowedRole, part);
      return undefined;
    },
  });
}
