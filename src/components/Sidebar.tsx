import React, { useState } from "react";
import logo from "../assets/logo.png";
import { useProfile, avatarSource } from "../config/profile";
import { useRuntimeBridge } from "../runtime/bridge";
import Icon from "./icons";
import { ConfirmDialog } from "./Dialog";

export type AppView = "chat" | "skills" | "mcp" | "files" | "automation" | "settings";

interface SidebarProps {
  open?: boolean;
  onClose?: () => void;
  activeView: AppView;
  onSelect: (view: AppView) => void;
}

const NAV: Array<{ view: AppView; label: string; icon: React.ComponentProps<typeof Icon>["name"] }> = [
  { view: "skills", label: "技能中心", icon: "skills" },
  { view: "mcp", label: "MCP 服务", icon: "mcp" },
  { view: "files", label: "文件空间", icon: "folder" },
  { view: "automation", label: "自动化", icon: "automation" },
];

type ThreadGroup = "今天" | "昨天" | "更早";

function threadGroup(thread: { updatedAt?: string }): ThreadGroup {
  if (!thread.updatedAt) return "更早";
  const date = new Date(thread.updatedAt);
  if (Number.isNaN(date.getTime())) return "更早";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const value = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (value >= startOfToday) return "今天";
  if (value >= startOfToday - 24 * 60 * 60 * 1000) return "昨天";
  return "更早";
}

function timeLabel(thread: { updatedAt?: string }): string {
  if (!thread.updatedAt) return "";
  const date = new Date(thread.updatedAt);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
    }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

export default function Sidebar({ open, onClose, activeView, onSelect }: SidebarProps) {
  const { aui, store } = useRuntimeBridge();
  const { profile } = useProfile();
  const threads = store((s) => s.threads);
  const activeThreadId = store((s) => s.activeThreadId);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<(typeof threads)[number] | null>(null);

  const keyword = query.trim().toLowerCase();
  const matches = (thread: (typeof threads)[number]) =>
    !keyword ||
    (thread.title || "新会话").toLowerCase().includes(keyword) ||
    thread.threadId.toLowerCase().includes(keyword);
  const regular = threads.filter((t) => t.status !== "archived" && matches(t));
  const archived = threads.filter((t) => t.status === "archived" && matches(t));
  const groups: Array<{ label: ThreadGroup; items: typeof regular }> = [];
  for (const label of ["今天", "昨天", "更早"] as const) {
    const items = regular.filter((thread) => threadGroup(thread) === label);
    if (items.length) groups.push({ label, items });
  }

  const pick = (threadId: string) => {
    aui.activeThread(threadId);
    setMenuId(null);
    onSelect("chat");
    onClose?.();
  };

  const toggleArchive = (threadId: string, isArchived: boolean) => {
    if (isArchived) aui.unarchiveThread(threadId);
    else aui.archiveThread(threadId);
    setMenuId(null);
  };

  const copyId = async (threadId: string) => {
    try {
      await navigator.clipboard.writeText(threadId);
    } catch {
      /* 剪贴板不可用时静默忽略 */
    }
    setMenuId(null);
  };

  const confirmRemove = () => {
    if (!pendingDelete) return;
    aui.deleteThread(pendingDelete.threadId);
    setPendingDelete(null);
    setMenuId(null);
  };

  const renderItem = (thread: (typeof threads)[number]) => {
    const isArchived = thread.status === "archived";
    const active = thread.threadId === activeThreadId && activeView === "chat";
    const menuOpen = menuId === thread.threadId;
    return (
      <div
        key={thread.threadId}
        className={`oaix-thread${active ? " is-active" : ""}${isArchived ? " is-archived" : ""}`}
      >
        <button type="button" className="oaix-thread-main" onClick={() => pick(thread.threadId)}>
          <Icon name="file" size={18} />
          <span className="oaix-thread-title">{thread.title || "新会话"}</span>
          {timeLabel(thread) && <span className="oaix-thread-time">{timeLabel(thread)}</span>}
        </button>
        <div className="oaix-thread-ops">
          <button
            type="button"
            className="oaix-icon-btn tiny"
            title={isArchived ? "恢复" : "归档"}
            onClick={() => toggleArchive(thread.threadId, isArchived)}
          >
            <Icon name={isArchived ? "refresh" : "download"} size={15} />
          </button>
          <button
            type="button"
            className="oaix-icon-btn tiny"
            title="更多"
            onClick={() => setMenuId(menuOpen ? null : thread.threadId)}
          >
            <Icon name="more" size={16} />
          </button>
        </div>
        {menuOpen && (
          <div className="oaix-thread-menu" onClick={(event) => event.stopPropagation()}>
            <button type="button" onClick={() => toggleArchive(thread.threadId, isArchived)}>
              <Icon name={isArchived ? "refresh" : "download"} size={16} />
              {isArchived ? "恢复会话" : "归档会话"}
            </button>
            <button type="button" onClick={() => copyId(thread.threadId)}>
              <Icon name="file" size={16} />
              复制对话 ID
            </button>
            <div className="oaix-menu-line" />
            <button
              type="button"
              className="danger"
              onClick={() => {
                setPendingDelete(thread);
                setMenuId(null);
              }}
            >
              <Icon name="trash" size={16} />
              删除
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {open && <div className="oaix-sidebar-backdrop" onClick={onClose} />}
      {menuId && <div className="oaix-menu-overlay" onClick={() => setMenuId(null)} />}
      <aside className={`oaix-sidebar${open ? " is-open" : ""}`}>
        <div className="oaix-window-drag" data-tauri-drag-region />

        <div className="oaix-brand">
          <img src={logo} alt="OAiX" />
          <span>OAiX</span>
        </div>

        <button
          type="button"
          className="oaix-new-chat"
          onClick={() => {
            aui.newThread();
            onSelect("chat");
            onClose?.();
          }}
        >
          <Icon name="plus" size={18} />
          新对话
        </button>

        <nav className="oaix-nav">
          {NAV.map((item) => (
            <button
              key={item.view}
              type="button"
              className={`oaix-nav-item${activeView === item.view ? " is-active" : ""}`}
              onClick={() => {
                onSelect(item.view);
                onClose?.();
              }}
            >
              <Icon name={item.icon} size={20} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="oaix-side-sep" />

        <div className="oaix-side-search">
          <Icon name="search" size={15} />
          <input
            value={query}
            placeholder="搜索对话"
            aria-label="搜索对话"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
          />
          {query && (
            <button type="button" aria-label="清空搜索" onClick={() => setQuery("")}>
              <Icon name="close" size={13} />
            </button>
          )}
        </div>

        {groups.length > 0 && (
          <div className="oaix-thread-groups">
            {groups.map((group) => (
              <React.Fragment key={group.label}>
                <div className="oaix-side-label">{group.label}</div>
                <div className="oaix-threads">{group.items.map(renderItem)}</div>
              </React.Fragment>
            ))}
          </div>
        )}

        {archived.length > 0 && (
          <>
            <div className="oaix-side-label">已归档</div>
            <div className="oaix-threads">{archived.map(renderItem)}</div>
          </>
        )}

        {threads.length === 0 && (
          <div className="oaix-side-empty">
            <Icon name="chat" size={18} />
            <span>开始一段新对话</span>
          </div>
        )}
        {threads.length > 0 && regular.length === 0 && archived.length === 0 && (
          <div className="oaix-side-empty">
            <Icon name="search" size={18} />
            <span>没有匹配的对话</span>
          </div>
        )}

        <div className="oaix-side-spacer" />

        <button
          type="button"
          className={`oaix-user${activeView === "settings" ? " is-active" : ""}`}
          onClick={() => onSelect("settings")}
          title="打开设置"
          aria-label="打开设置"
        >
          <img src={avatarSource(profile)} alt={profile.name} />
          <div>
            <b>{profile.name}</b>
            <span>{profile.customAvatar ? "自定义头像" : "本地账户"}</span>
          </div>
          <span className="oaix-user-gear" aria-hidden="true">
            <Icon name="settings" size={18} />
          </span>
        </button>
      </aside>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除会话"
        message={
          pendingDelete
            ? `确定删除「${pendingDelete.title || "新会话"}」？聊天记录会从本机移除，此操作不可撤销。`
            : undefined
        }
        confirmLabel="删除"
        danger
        onConfirm={confirmRemove}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
}
