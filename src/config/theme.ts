import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "oaix.theme";
const listeners = new Set<() => void>();

function isMode(value: string | null): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

function readStoredMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isMode(stored)) return stored;
  } catch {
    /* localStorage 不可用时跟随系统 */
  }
  return "system";
}

function systemTheme(): ResolvedTheme {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

let mode: ThemeMode = readStoredMode();
let resolved: ResolvedTheme = mode === "system" ? systemTheme() : mode;
let snapshot = { mode, resolved };
let media: MediaQueryList | null = null;

function update(modePatch: ThemeMode) {
  mode = modePatch;
  resolved = mode === "system" ? systemTheme() : mode;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeMode = mode;
  root.style.colorScheme = resolved;
  syncNativeTheme(mode, resolved);
  snapshot = { mode, resolved };
  listeners.forEach((listener) => listener());
}

function syncNativeTheme(modePatch: ThemeMode, resolvedTheme: ResolvedTheme) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  import("@tauri-apps/api/window")
    .then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      await Promise.allSettled([
        win.setTheme(modePatch === "system" ? null : resolvedTheme),
        win.setBackgroundColor(resolvedTheme === "dark" ? "#0a100f" : "#f6f9f8"),
      ]);
    })
    .catch(() => {
      /* 浏览器预览或旧版窗口不支持原生主题 */
    });
}

export function initTheme() {
  try {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themeMode = mode;
    document.documentElement.style.colorScheme = resolved;
    syncNativeTheme(mode, resolved);
  } catch {
    /* 非浏览器环境 */
  }
  if (!media && typeof window !== "undefined" && window.matchMedia) {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", () => {
      if (mode === "system") update("system");
    });
  }
}

export function setThemeMode(next: ThemeMode) {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* 存储失败也立即生效 */
  }
  update(next);
}

export function getThemeSnapshot() {
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function getSnapshot() {
  return snapshot;
}
