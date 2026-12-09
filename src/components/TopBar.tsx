import React, { useEffect, useState } from "react";
import {
  DESKTOP_DEFAULTS,
  fetchDesktopSettings,
  patchDesktopSettings,
  type DesktopSettings,
  type ConfirmPolicy,
} from "../config/desktopSettings";
import { fetchRemoteConfig } from "../config/modelConfig";
import { isDesktop } from "../desktop/endpoint";
import Icon from "./icons";
import type { SettingsFocus, SettingsTab } from "../settings/SettingsPanel";

interface TopBarProps {
  title: string;
  subtitle?: string;
  onMenu?: () => void;
  onOpenSettings: (tab?: SettingsTab, focus?: SettingsFocus) => void;
  onToggleTasks?: () => void;
  taskPanelOpen?: boolean;
}

const POLICY_LABEL: Record<ConfirmPolicy, string> = {
  "allow-all": "全部允许",
  "on-demand": "按需确认",
  "always-ask": "始终提问",
};

function policyLabel(value: ConfirmPolicy | undefined): string {
  if (value === "allow-all") return POLICY_LABEL["allow-all"];
  if (value === "always-ask") return POLICY_LABEL["always-ask"];
  return POLICY_LABEL["on-demand"];
}

export default function TopBar({
  title,
  subtitle,
  onMenu,
  onOpenSettings,
  onToggleTasks,
  taskPanelOpen,
}: TopBarProps) {
  const [settings, setSettings] = useState<DesktopSettings>(DESKTOP_DEFAULTS);
  const [model, setModel] = useState("qwen3.5");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const refresh = () => {
      fetchDesktopSettings()
        .then(setSettings)
        .catch(() => undefined);
    };
    refresh();
    const refreshModel = () => {
      fetchRemoteConfig()
        .then((config) => setModel(config.model))
        .catch(() => undefined);
    };
    refreshModel();
    window.addEventListener("oaix:desktop-settings", refresh);
    window.addEventListener("oaix:model-config", refreshModel);
    return () => {
      window.removeEventListener("oaix:desktop-settings", refresh);
      window.removeEventListener("oaix:model-config", refreshModel);
    };
  }, []);

  async function setMode(mode: DesktopSettings["mode"]) {
    if (busy || settings.mode === mode) return;
    setBusy(true);
    try {
      const next = await patchDesktopSettings({ mode });
      setSettings(next);
      window.dispatchEvent(new CustomEvent("oaix:desktop-settings", { detail: next }));
    } catch (error) {
      window.dispatchEvent(
        new CustomEvent("oaix:mode-error", {
          detail: {
            message: error instanceof Error ? error.message : "切换使用方式失败",
          },
        })
      );
    } finally {
      setBusy(false);
    }
  }

  const desktop = isDesktop();

  return (
    <header className="oaix-topbar">
      <button type="button" className="oaix-icon-btn oaix-topbar-menu" onClick={onMenu} aria-label="打开侧栏">
        <Icon name="panel" size={19} />
      </button>

      <div className="oaix-topbar-title" data-tauri-drag-region>
        <h1>{title}</h1>
        {subtitle && <span>{subtitle}</span>}
      </div>

      <div className="oaix-topbar-right">
        <div className="oaix-mode-switch" role="group" aria-label="使用方式">
          <button
            type="button"
            className={settings.mode === "chat" ? "is-active" : ""}
            disabled={busy || !desktop}
            onClick={() => setMode("chat")}
          >
            对话模式
          </button>
          <button
            type="button"
            className={settings.mode === "local" ? "is-active" : ""}
            disabled={busy || !desktop}
            onClick={() => setMode("local")}
          >
            本地电脑
          </button>
        </div>

        <button
          type="button"
          className="oaix-pill model"
          onClick={() => onOpenSettings("models")}
          title="模型设置"
        >
          <Icon name="model" size={17} />
          <span>{model || "未配置模型"}</span>
          <Icon name="chevron" size={13} />
        </button>

        <button
          type="button"
          className="oaix-pill"
          onClick={() => onOpenSettings("permissions", "network")}
          title="联网权限：控制网页抓取、云端模型与 HTTP MCP"
        >
          <span className={`oaix-dot ${settings.network ? "online" : "offline"}`} />
          <span>{settings.network ? "联网已开" : "仅本机"}</span>
        </button>

        <button
          type="button"
          className="oaix-pill"
          onClick={() => onOpenSettings("permissions", "confirm-policy")}
          title="确认策略"
          aria-label={`确认策略：${policyLabel(settings.confirmPolicy)}`}
        >
          <Icon name="shield" size={16} />
          <span>{policyLabel(settings.confirmPolicy)}</span>
        </button>

        {onToggleTasks && (
          <button
            type="button"
            className={`oaix-icon-btn${taskPanelOpen ? " is-active" : ""}`}
            onClick={onToggleTasks}
            title="任务进度"
          >
            <Icon name="panel" size={19} />
          </button>
        )}

        <button
          type="button"
          className="oaix-icon-btn"
          onClick={() => onOpenSettings("general")}
          title="更多设置"
        >
          <Icon name="more" size={20} />
        </button>
      </div>
    </header>
  );
}
