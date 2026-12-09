import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type DesktopMode = "chat" | "local";
export type ConfirmPolicy = "allow-all" | "on-demand" | "always-ask";

export interface DesktopSettings {
  mode: DesktopMode;
  confirmPolicy: ConfirmPolicy;
  network: boolean;
  /** 自动化完成或失败时发送 macOS 系统通知。 */
  notifications: boolean;
  updatedAt: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = join(__dirname, "..", "..", "data", "desktop-settings.json");

const DEFAULTS: DesktopSettings = {
  mode: "local",
  confirmPolicy: "on-demand",
  network: true,
  notifications: true,
  updatedAt: new Date().toISOString(),
};

function read(): Partial<DesktopSettings> {
  try {
    if (!existsSync(FILE)) return {};
    return JSON.parse(readFileSync(FILE, "utf-8")) as Partial<DesktopSettings>;
  } catch {
    return {};
  }
}

let cached: DesktopSettings = { ...DEFAULTS, ...read(), updatedAt: new Date().toISOString() };

export function getDesktopSettings(): DesktopSettings {
  return { ...cached };
}

export function updateDesktopSettings(patch: Partial<DesktopSettings>): DesktopSettings {
  cached = { ...cached, ...patch, updatedAt: new Date().toISOString() };
  persist();
  return getDesktopSettings();
}

function persist(): void {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(cached, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响内存态 */
  }
}
