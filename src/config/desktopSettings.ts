import { apiFetch } from "../desktop/endpoint";

export type DesktopMode = "chat" | "local";
export type ConfirmPolicy = "allow-all" | "on-demand" | "always-ask";

export interface DesktopSettings {
  mode: DesktopMode;
  confirmPolicy: ConfirmPolicy;
  network: boolean;
  notifications: boolean;
  updatedAt: string;
}

export const DESKTOP_DEFAULTS: DesktopSettings = {
  mode: "local",
  confirmPolicy: "on-demand",
  network: true,
  notifications: true,
  updatedAt: "",
};

export async function fetchDesktopSettings(): Promise<DesktopSettings> {
  const res = await apiFetch("/api/desktop/settings");
  if (!res.ok) throw new Error(`desktop settings ${res.status}`);
  return (await res.json()) as DesktopSettings;
}

export async function patchDesktopSettings(
  patch: Partial<Pick<DesktopSettings, "mode" | "confirmPolicy" | "network" | "notifications">>
): Promise<DesktopSettings> {
  const res = await apiFetch("/api/desktop/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`patch desktop settings ${res.status}`);
  return (await res.json()) as DesktopSettings;
}
