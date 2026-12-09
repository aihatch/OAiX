import React, { useLayoutEffect, useRef, useState } from "react";
import logo from "../assets/logo.png";
import { avatarSource, useProfile } from "../config/profile";
import { useRuntimeBridge } from "../runtime/bridge";
import type { ChatContentPart, ChatMessage } from "../runtime/store";
import { usePermissionStore } from "../runtime/permissions";
import EmptyHome from "./EmptyHome";
import Icon from "./icons";
import { TextDialog } from "./Dialog";
import Composer from "./Composer";
import PermissionCard from "./PermissionCard";
import TaskPanel from "./TaskPanel";
import TextPart from "./parts/TextPart";
import ToolCallPart from "./parts/ToolCallPart";
import ThinkingBlock from "./parts/ThinkingBlock";
import LoadingDots from "./parts/LoadingDots";
import type { SettingsFocus, SettingsTab } from "../settings/SettingsPanel";

function BodyPart({ part }: { part: ChatContentPart }) {
  if (part.type === "text") return <TextPart text={part.text} />;
  if (part.type === "tool-call") return <ToolCallPart part={part} />;
  return null;
}

function filterParts(parts: ChatContentPart[], isExecuting: boolean): ChatContentPart[] {
  if (isExecuting) return parts;
  return parts.filter((part) => part.type !== "loading");
}

function AssistantMessage({
  message,
  isExecuting,
  stopped,
  canRewrite,
  rewriting,
  onRewrite,
}: {
  message: ChatMessage;
  isExecuting: boolean;
  stopped: boolean;
  canRewrite: boolean;
  rewriting: boolean;
  onRewrite: () => void;
}) {
  const parts = filterParts(message.parts, isExecuting);
  const loading = parts.filter((part) => part.type === "loading");
  const thinking = parts.filter((part) => part.type === "thinking");
  const body = parts.filter((part) => part.type !== "loading" && part.type !== "thinking");
  const showLoading = loading.length > 0 && thinking.length === 0 && body.length === 0;

  return (
    <div className="oaix-msg oaix-msg-assistant">
      <img className="oaix-avatar" src={logo} alt="OAiX" />
      <div className="oaix-msg-main">
        <div className="oaix-msg-name">
          <b>LL 助手</b>
          <span>{stopped ? "已停止" : isExecuting ? "正在思考" : "已完成"}</span>
        </div>
        {showLoading && <LoadingDots text={loading[0].type === "loading" ? loading[0].text : ""} />}
        {thinking.length > 0 && <ThinkingBlock parts={thinking} hasBody={body.length > 0} />}
        <div className="oaix-msg-body">
          {body.map((part, index) => (
            <BodyPart key={part.type === "tool-call" ? `${part.id}-${index}` : `body-${index}`} part={part} />
          ))}
        </div>
        {canRewrite && (
          <div className="oaix-msg-actions">
            <button type="button" onClick={onRewrite} disabled={rewriting}>
              <Icon name="refresh" size={13} />
              {rewriting ? "重试中…" : "重新生成"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ChatView({
  tasksOpen,
  onCloseTasks,
  onOpenSettings,
}: {
  tasksOpen: boolean;
  onCloseTasks: () => void;
  onOpenSettings: (tab?: SettingsTab, focus?: SettingsFocus) => void;
}) {
  const { store, hasMessages, isExecuting, rewriteLastTurn } = useRuntimeBridge();
  const { profile } = useProfile();
  const messages = store((s) => s.messages);
  const activeThreadId = store((s) => s.activeThreadId);
  const stoppedMessageIds = store((s) => s.stoppedMessageIds);
  const pending = usePermissionStore((s) => s.pending);
  const [editing, setEditing] = useState<{ text: string } | null>(null);
  const [rewriting, setRewriting] = useState(false);
  const [rewriteError, setRewriteError] = useState("");
  const viewportRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const conversationRef = useRef(activeThreadId);
  const lastAssistantId = [...messages]
    .reverse()
    .find((message) => message.role === "assistant")?.id;
  const lastAssistantIndex = [...messages]
    .map((message) => message.role)
    .lastIndexOf("assistant");
  const lastUserIndex = [...messages].map((message) => message.role).lastIndexOf("user");
  const lastUserText =
    lastUserIndex >= 0
      ? messages[lastUserIndex].parts
          .filter((part) => part.type === "text")
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("")
      : "";
  const lastAssistantStopped = Boolean(
    lastAssistantIndex >= 0 && stoppedMessageIds.includes(messages[lastAssistantIndex].id)
  );
  const canRewrite =
    !isExecuting &&
    !pending.length &&
    lastAssistantIndex > lastUserIndex &&
    !lastAssistantStopped;

  const rewrite = async (text?: string) => {
    setRewriteError("");
    setRewriting(true);
    try {
      await rewriteLastTurn(text);
      setEditing(null);
    } catch (err) {
      setRewriteError(err instanceof Error ? err.message : "重试失败");
    } finally {
      setRewriting(false);
    }
  };

  const lastRole = messages[messages.length - 1]?.role;

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    if (!hasMessages) {
      pinnedRef.current = true;
      element.scrollTop = 0;
      return;
    }
    if (conversationRef.current !== activeThreadId) {
      conversationRef.current = activeThreadId;
      pinnedRef.current = true;
    }
    // 用户主动上滑阅读后不再被流式输出强行拉回底部；新消息或审批卡仍应回到最新位置。
    const shouldStick = pinnedRef.current || lastRole === "user" || pending.length > 0;
    if (!shouldStick) return;
    pinnedRef.current = true;
    element.scrollTop = element.scrollHeight;
    const frame = requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, pending.length, hasMessages, activeThreadId, lastRole]);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    const inner = innerRef.current;
    if (!element || !inner) return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={`oaix-chat-body${tasksOpen ? " is-tasks-open" : ""}`}>
      <div className="oaix-chat-page">
        <div
          className="oaix-chat-scroll"
          ref={viewportRef}
          onScroll={() => {
            const element = viewportRef.current;
            if (!element) return;
            pinnedRef.current =
              hasMessages && element.scrollHeight - element.scrollTop - element.clientHeight < 48;
          }}
        >
          <div className={`oaix-chat-inner${hasMessages ? " has-messages" : ""}`} ref={innerRef}>
            {hasMessages ? (
              <>
                {messages.map((message, index) =>
                  message.role === "assistant" ? (
                    <AssistantMessage
                      key={message.id}
                      message={message}
                      isExecuting={
                        isExecuting &&
                        message.id === lastAssistantId &&
                        !stoppedMessageIds.includes(message.id)
                      }
                      stopped={stoppedMessageIds.includes(message.id)}
                      canRewrite={canRewrite && message.id === lastAssistantId}
                      rewriting={rewriting}
                      onRewrite={() => void rewrite()}
                    />
                  ) : (
                    <div className="oaix-msg oaix-msg-user" key={message.id}>
                      <div className="oaix-user-wrap">
                        <div className="oaix-user-bubble">
                          {message.parts.map((part, partIndex) =>
                            part.type === "text" ? <TextPart key={partIndex} text={part.text} /> : null
                          )}
                        </div>
                        {canRewrite && index === lastUserIndex && (
                          <button
                            type="button"
                            className="oaix-user-edit"
                            onClick={() => {
                              setRewriteError("");
                              setEditing({ text: lastUserText });
                            }}
                          >
                            <Icon name="edit" size={12} />
                            编辑并重发
                          </button>
                        )}
                      </div>
                      <img className="oaix-avatar user" src={avatarSource(profile)} alt={profile.name} />
                    </div>
                  )
                )}
                {rewriteError && <div className="oaix-settings-banner">{rewriteError}</div>}
                {pending.length > 0 && <PermissionCard />}
              </>
            ) : (
              <EmptyHome />
            )}
          </div>
        </div>
        <Composer onOpenSettings={onOpenSettings} />
      </div>
      <TextDialog
        open={Boolean(editing)}
        title="编辑并重发"
        label="会撤回当前这一轮回复，按新内容重新请求模型。"
        initialValue={editing?.text ?? ""}
        confirmLabel="保存并重发"
        busy={rewriting}
        onSubmit={(text) => void rewrite(text)}
        onCancel={() => setEditing(null)}
      />
      {tasksOpen && <TaskPanel messages={messages} pending={pending.length} onClose={onCloseTasks} />}
    </div>
  );
}
