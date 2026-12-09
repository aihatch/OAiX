import React, { useEffect, useMemo, useRef, useState } from "react";
import { tools } from "./tools";
import { RuntimeBridgeProvider, useRuntimeBridge } from "./runtime/bridge";
import Sidebar, { type AppView } from "./components/Sidebar";
import TopBar from "./components/TopBar";
import ChatView from "./components/ChatView";
import SkillCenter from "./components/SkillCenter";
import McpCenter from "./components/McpCenter";
import { FilesPage } from "./components/Pages";
import AutomationCenter from "./components/AutomationCenter";
import SettingsPanel, {
  type SettingsFocus,
  type SettingsTab,
} from "./settings/SettingsPanel";
import Icon from "./components/icons";
import {
  readLastThreadId,
  readRestoreLastThread,
  setLastThreadId,
} from "./config/preferences";

const VIEW_TITLE: Record<Exclude<AppView, "chat">, { title: string; subtitle: string }> = {
  skills: { title: "技能中心", subtitle: "让助手掌握你的工作方式" },
  mcp: { title: "MCP 服务", subtitle: "把外部工具接进工作台" },
  files: { title: "文件空间", subtitle: "授权目录内读写，覆盖前自动备份" },
  automation: { title: "自动化", subtitle: "固定流程按时间或事件运行" },
  settings: { title: "设置", subtitle: "本地优先 · 权限可控" },
};

function Shell() {
  const [view, setView] = useState<AppView>("chat");
  const [settingsTarget, setSettingsTarget] = useState<{
    tab: SettingsTab;
    focus?: SettingsFocus;
  }>({ tab: "general" });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const { aui, store } = useRuntimeBridge();

  const threads = store((state) => state.threads);
  const threadsLoaded = store((state) => state.threadsLoaded);
  const activeThreadId = store((state) => state.activeThreadId);
  const restoredRef = useRef(false);

  useEffect(() => {
    if (!threadsLoaded || restoredRef.current) return;
    restoredRef.current = true;
    if (!readRestoreLastThread() || activeThreadId) return;
    const lastThreadId = readLastThreadId();
    if (lastThreadId && threads.some((thread) => thread.threadId === lastThreadId)) {
      aui.activeThread(lastThreadId);
    }
  }, [aui, threadsLoaded, threads, activeThreadId]);

  useEffect(() => {
    if (activeThreadId) setLastThreadId(activeThreadId);
  }, [activeThreadId]);

  // 自动化会在后台创建结果会话；定时刷新列表，前台打开 OAiX 时即可看到。
  useEffect(() => {
    const refresh = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const list = await aui.adapter.ThreadList.list();
        if (!list) return;
        const items = list.map((thread) => ({
          threadId: thread.threadId,
          title: thread.title,
          status: (thread as { status?: string }).status === "archived" ? "archived" : "regular",
          updatedAt: (thread as { updatedAt?: string }).updatedAt,
        })) as typeof threads;
        store.setState({ threads: items, threadsLoaded: true });
      } catch {
        /* 本地引擎重启期间保持现有列表 */
      }
    };
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(timer);
  }, [aui, store]);

  // 首轮对话完成后模型会生成摘要标题，后端通过 SSE 推送；直接回写侧栏，
  // 不必等下一次 30 秒轮询。
  useEffect(() => {
    const onTitle = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string; title?: string }>).detail;
      const threadId = String(detail?.threadId ?? "");
      const title = String(detail?.title ?? "").trim();
      if (!threadId || !title) return;
      store.setState((state) => ({
        threads: state.threads.map((thread) =>
          thread.threadId === threadId ? { ...thread, title } : thread
        ),
      }));
    };
    window.addEventListener("oaix:thread-title", onTitle);
    return () => window.removeEventListener("oaix:thread-title", onTitle);
  }, [store]);
  const threadTitle = useMemo(() => {
    const active = threads.find((thread) => thread.threadId === activeThreadId);
    return active?.title || "新对话";
  }, [threads, activeThreadId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "n") return;
      event.preventDefault();
      aui.newThread();
      setView("chat");
      setSidebarOpen(false);
      setTasksOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [aui]);

  const heading =
    view === "chat"
      ? { title: threadTitle, subtitle: "本地 AI 工作台 · 操作可撤销" }
      : VIEW_TITLE[view];

  const onSelect = (next: AppView) => {
    if (next === "settings") setSettingsTarget({ tab: "general" });
    setView(next);
    setSidebarOpen(false);
    setTasksOpen(false);
  };

  const openSidebar = () => {
    setTasksOpen(false);
    setSidebarOpen(true);
  };

  const toggleTasks = () => {
    const next = !tasksOpen;
    setTasksOpen(next);
    if (next) setSidebarOpen(false);
  };

  const openSettings = (tab: SettingsTab = "general", focus?: SettingsFocus) => {
    setSettingsTarget({ tab, focus });
    setTasksOpen(false);
    setView("settings");
  };

  return (
    <div className={`oaix-app${view === "settings" ? " is-settings" : ""}`}>
      <div className="oaix-windowbar" data-tauri-drag-region />
      {!sidebarOpen && view !== "chat" && view !== "settings" && (
        <button
          type="button"
          className="oaix-mobile-nav"
          aria-label="打开侧栏"
          onClick={openSidebar}
        >
          <Icon name="panel" size={19} />
        </button>
      )}
      {view !== "settings" && (
        <Sidebar
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          activeView={view}
          onSelect={onSelect}
        />
      )}

      <main className="oaix-main">
        {view === "chat" && (
          <TopBar
            title={heading.title}
            subtitle={heading.subtitle}
            onMenu={openSidebar}
            onOpenSettings={openSettings}
            taskPanelOpen={tasksOpen}
            onToggleTasks={view === "chat" ? toggleTasks : undefined}
          />
        )}

        {view === "chat" && (
          <ChatView
            tasksOpen={tasksOpen}
            onCloseTasks={() => setTasksOpen(false)}
            onOpenSettings={openSettings}
          />
        )}
        {view === "skills" && (
          <SkillCenter
            onOpenChat={(text) => {
              setView("chat");
              setSidebarOpen(false);
              store.setState({ composerValue: text });
            }}
          />
        )}
        {view === "mcp" && <McpCenter />}
        {view === "files" && <FilesPage />}
        {view === "automation" && (
          <AutomationCenter
            onOpenThread={(threadId) => {
              if (!threadId) return;
              setView("chat");
              aui.activeThread(threadId);
            }}
          />
        )}
        {view === "settings" && (
          <SettingsPanel
            onBack={() => setView("chat")}
            onNavigate={(next) => setView(next)}
            initialTab={settingsTarget.tab}
            initialFocus={settingsTarget.focus}
          />
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <RuntimeBridgeProvider tools={tools}>
      <Shell />
    </RuntimeBridgeProvider>
  );
}
