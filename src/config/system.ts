export interface AutostartStatus {
  supported: boolean;
  enabled: boolean;
  path?: string;
  message: string;
}

const UNSUPPORTED: AutostartStatus = {
  supported: false,
  enabled: false,
  message: "开机自启动需要在 OAiX 桌面端设置",
};

function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const api = await import("@tauri-apps/api/core");
  return api.invoke<T>(command, args);
}

export async function fetchAutostartStatus(): Promise<AutostartStatus> {
  if (!isDesktop()) return UNSUPPORTED;
  return invoke<AutostartStatus>("autostart_status");
}

export async function updateAutostart(enabled: boolean): Promise<AutostartStatus> {
  if (!isDesktop()) throw new Error(UNSUPPORTED.message);
  return invoke<AutostartStatus>("set_autostart", { enabled });
}

export async function openExternal(url: string): Promise<void> {
  if (!isDesktop()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external", { url });
}
