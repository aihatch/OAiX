import { apiFetch } from "../desktop/endpoint";

export interface PermissionAuditEntry {
  at?: string;
  layer?: string;
  id?: string;
  tool?: string;
  risk?: string;
  decision?: string;
  scope?: string;
  reason?: string;
  mode?: string;
  policy?: string;
}

export interface PermissionOverview {
  session: string[];
  always: string[];
  audit: PermissionAuditEntry[];
}

export async function fetchPermissionOverview(limit = 60): Promise<PermissionOverview> {
  const res = await apiFetch(`/api/permissions/overview?limit=${limit}`);
  if (!res.ok) throw new Error(`permission overview ${res.status}`);
  return (await res.json()) as PermissionOverview;
}

export async function revokePermission(
  scope: "session" | "always",
  key: string
): Promise<PermissionOverview> {
  const res = await apiFetch("/api/permissions/revoke", {
    method: "POST",
    body: JSON.stringify({ scope, key }),
  });
  if (!res.ok) throw new Error(`revoke permission ${res.status}`);
  return (await res.json()) as PermissionOverview;
}

export async function exportPermissionAudit(): Promise<{ path: string; count: number }> {
  const res = await apiFetch("/api/permissions/export", { method: "POST" });
  if (!res.ok) throw new Error(`export permission audit ${res.status}`);
  return (await res.json()) as { path: string; count: number };
}
