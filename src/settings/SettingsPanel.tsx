import { useEffect, useRef, useState } from "react";
import logo from "../assets/logo.png";
import ModelServices from "./ModelServices";
import { setThemeMode, useTheme, type ThemeMode } from "../config/theme";
import ProfileSettings from "./ProfileSettings";
import {
  DESKTOP_DEFAULTS,
  fetchDesktopSettings,
  patchDesktopSettings,
  type ConfirmPolicy,
  type DesktopSettings,
} from "../config/desktopSettings";
import {
  readRestoreLastThread,
  setRestoreLastThread,
} from "../config/preferences";
import {
  fetchAutostartStatus,
  openExternal,
  updateAutostart,
  type AutostartStatus,
} from "../config/system";
import {
  clearAppCache,
  fetchAppPaths,
  fetchAppVersion,
  fetchCacheInfo,
  fetchUpdateInfo,
  formatBytes,
  type AppPaths,
  type CacheInfo,
  type UpdateInfo,
} from "../config/maintenance";
import Icon, { type IconName } from "../components/icons";
import {
  exportPermissionAudit,
  fetchPermissionOverview,
  revokePermission,
  type PermissionOverview,
} from "../config/permissionCenter";

export type SettingsTab = "general" | "models" | "permissions" | "storage" | "shortcuts" | "about";
export type SettingsFocus = "mode" | "confirm-policy" | "network";

const TABS: Array<{ id: SettingsTab; label: string; icon: IconName }> = [
  { id: "general", label: "通用", icon: "home" },
  { id: "models", label: "模型服务", icon: "model" },
  { id: "permissions", label: "执行与权限", icon: "shield" },
  { id: "storage", label: "存储与隐私", icon: "lock" },
  { id: "shortcuts", label: "快捷键", icon: "terminal" },
  { id: "about", label: "关于", icon: "info" },
];

const POLICY_META: Array<{ value: ConfirmPolicy; title: string; desc: string }> = [
  { value: "allow-all", title: "全部允许", desc: "R0–R3 自动执行，R4 永远拒绝" },
  { value: "on-demand", title: "按需确认", desc: "安全操作自动，敏感操作逐次确认" },
  { value: "always-ask", title: "始终提问", desc: "每个动作执行前都询问" },
];

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; icon: IconName }> = [
  { value: "light", label: "亮色", icon: "sun" },
  { value: "dark", label: "暗色", icon: "moon" },
  { value: "system", label: "跟随系统", icon: "monitor" },
];

function updateDownloadLabel(info: UpdateInfo): string {
  if (info.installKind === "source") return "下载源码";
  if (info.installKind === "exe" || info.installKind === "msi") return "下载 Windows 安装包";
  if (info.installKind === "dmg") return "下载 macOS 安装包";
  return "查看发布页";
}

const RAIL: Array<{ id: "chat" | "skills" | "mcp" | "files" | "automation"; label: string; icon: IconName }> = [
  { id: "chat", label: "对话", icon: "chat" },
  { id: "skills", label: "技能中心", icon: "skills" },
  { id: "mcp", label: "MCP 服务", icon: "mcp" },
  { id: "files", label: "文件空间", icon: "folder" },
  { id: "automation", label: "自动化", icon: "automation" },
];

export default function SettingsPanel({
  onBack,
  onNavigate,
  initialTab = "general",
  initialFocus,
}: {
  onBack?: () => void;
  onNavigate?: (view: "chat" | "skills" | "mcp" | "files" | "automation") => void;
  initialTab?: SettingsTab;
  initialFocus?: SettingsFocus;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [focusRequest, setFocusRequest] = useState<SettingsFocus | undefined>(initialFocus);
  const theme = useTheme();
  const [desktop, setDesktop] = useState<DesktopSettings>(DESKTOP_DEFAULTS);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [permissions, setPermissions] = useState<PermissionOverview | null>(null);
  const [permBusy, setPermBusy] = useState(false);
  const [permError, setPermError] = useState("");
  const [exportNotice, setExportNotice] = useState("");
  const [restoreLast, setRestoreLast] = useState(readRestoreLastThread);
  const [autostart, setAutostart] = useState<AutostartStatus>({
    supported: false,
    enabled: false,
    message: "正在读取系统启动项…",
  });
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartError, setAutostartError] = useState("");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [cacheInfo, setCacheInfo] = useState<CacheInfo | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheNotice, setCacheNotice] = useState("");
  const [appPaths, setAppPaths] = useState<AppPaths | null>(null);
  const [appVersion, setAppVersion] = useState("");
  const settingsMainRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchDesktopSettings()
      .then(setDesktop)
      .catch(() => undefined);
    fetchAppVersion()
      .then((info) => setAppVersion(info.version))
      .catch(() => undefined);
    fetchAutostartStatus()
      .then(setAutostart)
      .catch(() => {
        setAutostart({
          supported: false,
          enabled: false,
          message: "读取开机自启动状态失败",
        });
      });
  }, []);

  useEffect(() => {
    setTab(initialTab);
    setFocusRequest(initialFocus);
  }, [initialTab, initialFocus]);

  useEffect(() => {
    if (tab !== "permissions" || !focusRequest) return;
    const root = settingsMainRef.current;
    const target = root?.querySelector<HTMLElement>(
      `[data-settings-section="${focusRequest}"]`
    );
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      target.scrollIntoView({ block: "start", behavior: "smooth" });
      setFocusRequest(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, focusRequest]);

  useEffect(() => {
    if (tab !== "storage" || cacheInfo) return;
    fetchCacheInfo()
      .then(setCacheInfo)
      .catch(() => undefined);
  }, [tab, cacheInfo]);

  useEffect(() => {
    if (tab !== "storage" || appPaths) return;
    fetchAppPaths()
      .then(setAppPaths)
      .catch(() => undefined);
  }, [tab, appPaths]);

  async function updateDesktop(
    patch: Partial<Pick<DesktopSettings, "mode" | "confirmPolicy" | "network" | "notifications">>
  ) {
    const previous = desktop;
    setDesktop((prev) => ({ ...prev, ...patch }));
    setDesktopBusy(true);
    try {
      const next = await patchDesktopSettings(patch);
      setDesktop(next);
      window.dispatchEvent(new CustomEvent("oaix:desktop-settings", { detail: next }));
    } catch {
      setDesktop(previous);
    } finally {
      setDesktopBusy(false);
    }
  }

  async function loadPermissions() {
    setPermBusy(true);
    setPermError("");
    try {
      setPermissions(await fetchPermissionOverview(80));
    } catch {
      setPermError("无法读取权限日志，请确认本地引擎已启动");
    } finally {
      setPermBusy(false);
    }
  }

  async function handleRevoke(scope: "session" | "always", key: string) {
    setPermBusy(true);
    setPermError("");
    try {
      setPermissions(await revokePermission(scope, key));
    } catch {
      setPermError("撤销失败，请稍后重试");
    } finally {
      setPermBusy(false);
    }
  }

  async function handleExportAudit() {
    setPermBusy(true);
    setPermError("");
    setExportNotice("");
    try {
      const result = await exportPermissionAudit();
      setExportNotice(`已导出 ${result.count} 条记录到 ${result.path}`);
    } catch {
      setPermError("导出失败，请稍后重试");
    } finally {
      setPermBusy(false);
    }
  }

  async function handleAutostart(next: boolean) {
    setAutostartBusy(true);
    setAutostartError("");
    try {
      setAutostart(await updateAutostart(next));
    } catch (err) {
      setAutostartError(err instanceof Error ? err.message : "设置开机自启动失败");
    } finally {
      setAutostartBusy(false);
    }
  }

  async function handleCheckUpdate() {
    setUpdateBusy(true);
    setUpdateError("");
    try {
      setUpdateInfo(await fetchUpdateInfo(true));
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : "检查更新失败");
    } finally {
      setUpdateBusy(false);
    }
  }

  async function handleClearCache() {
    setCacheBusy(true);
    setCacheNotice("");
    try {
      const result = await clearAppCache();
      setCacheInfo(await fetchCacheInfo());
      setCacheNotice(
        result.ok
          ? `已清理 ${formatBytes(result.freedBytes)}，移除 ${result.removed} 个缓存目录。`
          : `已清理 ${formatBytes(result.freedBytes)}，${result.failed.length} 个目录未能删除。`
      );
    } catch (err) {
      setCacheNotice(err instanceof Error ? err.message : "清理缓存失败");
    } finally {
      setCacheBusy(false);
    }
  }

  return (
    <div className="oaix-settings-page">
      <aside className="oaix-settings-rail">
        <div className="oaix-window-drag" data-tauri-drag-region />
        <button type="button" className="oaix-settings-brand" onClick={onBack}>
          <img src={logo} alt="OAiX" />
          <span>OAiX</span>
        </button>
        <nav className="oaix-rail-tabs">
          {RAIL.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => (item.id === "chat" ? onBack?.() : onNavigate?.(item.id))}
            >
              <Icon name={item.icon} size={19} />
              {item.label}
            </button>
          ))}
          <button type="button" className="is-active">
            <Icon name="settings" size={19} />
            设置
          </button>
        </nav>
        <div className="oaix-rail-foot">
          <span className="oaix-rail-dot" />
          本地优先
        </div>
      </aside>

      <div className="oaix-settings-nav">
        <div className="oaix-window-drag" data-tauri-drag-region />
        <div className="oaix-settings-nav-title">设置</div>
        <div className="oaix-settings-tabs">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tab === item.id ? "is-active" : ""}
              onClick={() => {
                settingsMainRef.current?.scrollTo({ top: 0 });
                setFocusRequest(undefined);
                setTab(item.id);
              }}
            >
              <Icon name={item.icon} size={19} />
              {item.label}
            </button>
          ))}
        </div>
        <div className="oaix-settings-nav-foot">
          <Icon name="shield" size={17} />
          所有设置只保存在本机
        </div>
      </div>

      <div className="oaix-settings-content">
      <div className="oaix-settings-main" ref={settingsMainRef}>
        <div className="oaix-settings-header">
          <div>
            <h1>设置</h1>
            <p>配置模型、权限与网络，打造专属的 AI 工作空间</p>
          </div>
          <span className="oaix-settings-deco">本地优先 · 数据不出本机</span>
        </div>


        {tab === "general" && (
          <>
            <ProfileSettings />

            <section className="oaix-settings-card">
              <h2>界面与语言</h2>
              <div className="oaix-settings-row oaix-theme-row">
                <div>
                  <b>外观主题</b>
                  <span>
                    {theme.mode === "system"
                      ? `跟随系统 · 当前${theme.resolved === "dark" ? "深色" : "浅色"}`
                      : theme.mode === "dark"
                        ? "始终使用深色外观"
                        : "始终使用浅色外观"}
                  </span>
                </div>
                <div className="oaix-theme-options" role="group" aria-label="外观主题">
                  {THEME_OPTIONS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={theme.mode === item.value ? "is-active" : ""}
                      aria-pressed={theme.mode === item.value}
                      onClick={() => setThemeMode(item.value)}
                    >
                      <Icon name={item.icon} size={15} />
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="oaix-settings-row">
                <div>
                  <b>界面语言</b>
                  <span>当前仅提供简体中文</span>
                </div>
                <span className="oaix-settings-value">简体中文</span>
              </div>
              <div className="oaix-settings-row">
                <div>
                  <b>启动时恢复上次会话</b>
                  <span>
                    {restoreLast
                      ? "打开应用时回到最近一次对话；关闭后停留在空态首页"
                      : "启动时停留在空态首页"}
                  </span>
                </div>
                <Toggle
                  checked={restoreLast}
                  onChange={() => {
                    const next = !restoreLast;
                    setRestoreLast(next);
                    setRestoreLastThread(next);
                  }}
                />
              </div>
              <div className="oaix-settings-row">
                <div>
                  <b>开机自启动</b>
                  <span>{autostart.message || "登录系统后自动打开 OAiX"}</span>
                  {autostartError && (
                    <span className="oaix-settings-inline-error">{autostartError}</span>
                  )}
                </div>
                <Toggle
                  checked={autostart.enabled}
                  disabled={!autostart.supported || autostartBusy}
                  onChange={() => void handleAutostart(!autostart.enabled)}
                />
              </div>
            </section>

            <section className="oaix-settings-card">
              <h2>数据与更新</h2>
              <div className="oaix-settings-row">
                <div>
                  <b>应用版本</b>
                  <span>桌面端 {appVersion || "读取中…"} · Tauri 2</span>
                  {updateInfo && (
                    <span className={updateInfo.status === "available" ? "oaix-settings-inline-note" : undefined}>
                      {updateInfo.message}
                    </span>
                  )}
                  {updateError && <span className="oaix-settings-inline-error">{updateError}</span>}
                </div>
                <div className="oaix-update-actions">
                  {updateInfo?.status === "available" && (updateInfo.downloadUrl || updateInfo.releaseUrl) && (
                    <button
                      type="button"
                      className="oaix-settings-btn"
                      onClick={() => void openExternal(updateInfo.downloadUrl || updateInfo.releaseUrl || "")}
                    >
                      {updateDownloadLabel(updateInfo)}
                    </button>
                  )}
                  {updateInfo?.status === "available" &&
                    updateInfo.releaseUrl &&
                    updateInfo.downloadUrl &&
                    updateInfo.downloadUrl !== updateInfo.releaseUrl && (
                      <button
                        type="button"
                        className="oaix-settings-btn"
                        onClick={() => void openExternal(updateInfo.releaseUrl ?? "")}
                      >
                        发布页
                      </button>
                    )}
                  <button
                    type="button"
                    className="oaix-settings-btn"
                    disabled={updateBusy}
                    onClick={() => void handleCheckUpdate()}
                  >
                    {updateBusy ? "检查中…" : "检查更新"}
                  </button>
                </div>
              </div>
            </section>
          </>
        )}

        {tab === "models" && <ModelServices />}

        {tab === "permissions" && (
          <>
            <section className="oaix-settings-card" data-settings-section="mode">
              <h2>使用方式</h2>
              <p>选择助手在当前设备上的能力边界。</p>
              <div className="oaix-mode-grid">
                <button
                  type="button"
                  className={`oaix-mode-card${desktop.mode === "chat" ? " is-active" : ""}`}
                  onClick={() => updateDesktop({ mode: "chat" })}
                  disabled={desktopBusy}
                >
                  <Icon name="chat" size={24} />
                  <b>对话模式</b>
                  <span>只对话，不读写文件，不执行系统命令</span>
                </button>
                <button
                  type="button"
                  className={`oaix-mode-card${desktop.mode === "local" ? " is-active" : ""}`}
                  onClick={() => updateDesktop({ mode: "local" })}
                  disabled={desktopBusy}
                >
                  <Icon name="terminal" size={24} />
                  <b>本地电脑</b>
                  <span>允许在授权范围内读写文件与执行操作</span>
                </button>
              </div>
            </section>

            <section className="oaix-settings-card" data-settings-section="confirm-policy">
              <h2>确认策略</h2>
              <p>R4 红线动作在任何策略下都会被拒绝。</p>
              <div className="oaix-policy-grid">
                {POLICY_META.map((policy) => (
                  <button
                    key={policy.value}
                    type="button"
                    className={`oaix-policy-card${desktop.confirmPolicy === policy.value ? " is-active" : ""}`}
                    onClick={() => updateDesktop({ confirmPolicy: policy.value })}
                    disabled={desktopBusy}
                  >
                    <span className="oaix-policy-radio" />
                    <b>{policy.title}</b>
                    <span>{policy.desc}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="oaix-settings-card" data-settings-section="network">
              <div className="oaix-settings-row">
                <div>
                  <b>允许访问互联网</b>
                  <span>关闭后仅允许 localhost：阻断网页抓取、云端模型与 HTTP MCP，本机 Ollama 仍可用</span>
                </div>
                <Toggle
                  checked={desktop.network}
                  disabled={desktopBusy}
                  onChange={() => updateDesktop({ network: !desktop.network })}
                />
              </div>
              <div className="oaix-settings-row">
                <div>
                  <b>自动化系统通知</b>
                  <span>后台任务成功、部分完成或失败时，通过系统通知中心提醒；不会发送任务正文</span>
                </div>
                <Toggle
                  checked={desktop.notifications}
                  disabled={desktopBusy}
                  onChange={() => updateDesktop({ notifications: !desktop.notifications })}
                />
              </div>
              <div className="oaix-settings-row">
                <div>
                  <b>权限审计日志</b>
                  <span>记录每次确认、拒绝与工具调用</span>
                </div>
                <button
                  type="button"
                  className="oaix-settings-btn"
                  onClick={() => {
                    const next = !auditOpen;
                    setAuditOpen(next);
                    if (next) void loadPermissions();
                  }}
                >
                  {auditOpen ? "收起日志" : "查看日志"}
                </button>
              </div>
            </section>

            {auditOpen && (
              <section className="oaix-settings-card oaix-permission-center">
                <div className="oaix-settings-card-head">
                  <div>
                    <h2>权限中心</h2>
                    <p>撤销会话或持久授权；审计记录只写入本机。</p>
                  </div>
                  <button
                    type="button"
                    className="oaix-settings-btn"
                    onClick={() => void handleExportAudit()}
                    disabled={permBusy}
                  >
                    导出审计
                  </button>
                </div>

                {permError && <div className="oaix-permission-error">{permError}</div>}
                {exportNotice && <div className="oaix-permission-notice">{exportNotice}</div>}

                <div className="oaix-permission-grants">
                  <div className="oaix-permission-group">
                    <b>本次运行允许</b>
                    {permissions?.session.length ? (
                      permissions.session.map((key) => (
                        <span className="oaix-permission-chip" key={`session-${key}`}>
                          {key}
                          <button
                            type="button"
                            onClick={() => void handleRevoke("session", key)}
                            disabled={permBusy}
                            aria-label={`撤销 ${key}`}
                          >
                            ×
                          </button>
                        </span>
                      ))
                    ) : (
                      <span className="oaix-permission-empty">暂无运行授权</span>
                    )}
                  </div>
                  <div className="oaix-permission-group">
                    <b>持久允许</b>
                    {permissions?.always.length ? (
                      permissions.always.map((key) => (
                        <span className="oaix-permission-chip" key={`always-${key}`}>
                          {key}
                          <button
                            type="button"
                            onClick={() => void handleRevoke("always", key)}
                            disabled={permBusy}
                            aria-label={`撤销 ${key}`}
                          >
                            ×
                          </button>
                        </span>
                      ))
                    ) : (
                      <span className="oaix-permission-empty">暂无持久授权</span>
                    )}
                  </div>
                </div>

                <div className="oaix-permission-log">
                  {permBusy && !permissions ? (
                    <div className="oaix-permission-empty">读取中…</div>
                  ) : permissions?.audit.length ? (
                    permissions.audit.slice(0, 12).map((entry, index) => (
                      <div className="oaix-permission-row" key={`${entry.id ?? "audit"}-${index}`}>
                        <span className="oaix-permission-time">
                          {(entry.at ?? "").replace("T", " ").slice(5, 19)}
                        </span>
                        <span className="oaix-permission-tool">{entry.tool ?? "未知工具"}</span>
                        <span className={`oaix-permission-risk risk-${(entry.risk ?? "R0").toLowerCase()}`}>
                          {entry.risk ?? "R0"}
                        </span>
                        <span className={entry.decision === "allow" ? "is-allow" : "is-deny"}>
                          {entry.decision === "allow" ? "允许" : "拒绝"}
                        </span>
                        <span className="oaix-permission-scope">{entry.scope ?? "once"}</span>
                        <span className="oaix-permission-reason">{entry.reason ?? "—"}</span>
                      </div>
                    ))
                  ) : (
                    <div className="oaix-permission-empty">暂无审计记录</div>
                  )}
                </div>
              </section>
            )}
          </>
        )}

        {tab === "storage" && (
          <>
            <section className="oaix-settings-card">
              <h2>本地数据</h2>
              <p>会话、审计与配置均保存在本机，不上传云端。</p>
              <div className="oaix-path-list">
                <div className="oaix-path-base">
                  <b>数据目录</b>
                  <code title={appPaths?.dataDir}>{appPaths?.dataDir ?? "读取中…"}</code>
                </div>
                <div><b>权限审计</b><code title={appPaths?.files.audit}>permission-audit.jsonl</code></div>
                <div><b>持久允许</b><code title={appPaths?.files.allowlist}>permission-allowlist.json</code></div>
                <div><b>桌面设置</b><code title={appPaths?.files.desktop}>desktop-settings.json</code></div>
                <div><b>模型配置</b><code title={appPaths?.files.providers}>model-providers.json</code></div>
              </div>
            </section>
            <section className="oaix-settings-card">
              <div className="oaix-settings-row">
                <div>
                  <b>清理缓存与临时文件</b>
                  <span>
                    只清理 OAiX 自己的临时目录
                    {cacheInfo
                      ? ` · 当前占用 ${formatBytes(cacheInfo.bytes)}（${cacheInfo.files} 个文件）`
                      : ""}
                  </span>
                  {cacheNotice && <span className="oaix-settings-inline-note">{cacheNotice}</span>}
                </div>
                <button
                  type="button"
                  className="oaix-settings-btn"
                  disabled={cacheBusy}
                  onClick={() => void handleClearCache()}
                >
                  {cacheBusy ? "清理中…" : "清理"}
                </button>
              </div>
            </section>
          </>
        )}

        {tab === "shortcuts" && (
          <section className="oaix-settings-card">
            <h2>键盘快捷键</h2>
            <div className="oaix-shortcut-list">
              {[
                ["发送消息", "Enter"],
                ["换行", "Shift + Enter"],
                ["打开技能面板", "输入 /"],
                ["关闭浮层", "Esc"],
                ["新建对话", "⌘ / Ctrl + N"],
              ].map(([name, keys]) => (
                <div className="oaix-settings-row" key={name}>
                  <b>{name}</b>
                  <kbd>{keys}</kbd>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === "about" && (
          <section className="oaix-settings-card oaix-about">
            <h2>OAiX · 本地 AI 工作台</h2>
            <p>把对话、技能与本地执行能力放在同一个桌面工作台里。</p>
            <div className="oaix-about-meta">
              <span>版本 {appVersion || "读取中…"}</span>
              <span>Tauri 2.12</span>
              <span>Node sidecar</span>
              <span>macOS / Windows</span>
              <span>Linux 源码构建</span>
            </div>
            <p className="oaix-about-foot">模型可替换 · 能力可授权 · 操作可撤销</p>
          </section>
        )}
      </div>

        <div className="oaix-settings-footer">
          <div className="oaix-settings-footer-claims">
            <span><i />AI 能力</span>
            <span><i />权限可控</span>
            <span><i />联网可审计</span>
          </div>
          <span className="oaix-settings-footer-brand">OAiX 开放 · 安全 · 高效</span>
        </div>
      </div>
    </div>
  );
}

function Toggle({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className="oaix-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} />
      <span style={{ background: checked ? "var(--oaix-teal)" : "#dfe7e4" }}>
        <i
          className="oaix-switch-dot"
          style={{ transform: checked ? "translateX(17px)" : "none" }}
        />
      </span>
    </label>
  );
}
