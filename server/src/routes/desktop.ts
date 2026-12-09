import { Hono } from "hono";
import {
  getDesktopSettings,
  updateDesktopSettings,
  type ConfirmPolicy,
  type DesktopMode,
} from "../persistence/desktopStore";
import {
  exportPermissionAudit,
  readPermissionOverview,
  resolvePendingPermission,
  revokePermission,
} from "../desktop/permission";
import { resolveGraphApproval } from "../agent/approvals";

const MODES: DesktopMode[] = ["chat", "local"];
const POLICIES: ConfirmPolicy[] = ["allow-all", "on-demand", "always-ask"];

/** 桌面执行设置：使用方式 / 确认策略 / 联网开关 */
export const desktopRoute = new Hono();

desktopRoute.get("/api/desktop/settings", (c) => c.json(getDesktopSettings()));

desktopRoute.patch("/api/desktop/settings", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  if (body.mode !== undefined) {
    if (!MODES.includes(body.mode as DesktopMode)) {
      return c.json({ error: "invalid mode" }, 400);
    }
    patch.mode = body.mode;
  }
  if (body.confirmPolicy !== undefined) {
    if (!POLICIES.includes(body.confirmPolicy as ConfirmPolicy)) {
      return c.json({ error: "invalid confirmPolicy" }, 400);
    }
    patch.confirmPolicy = body.confirmPolicy;
  }
  if (body.network !== undefined) {
    if (typeof body.network !== "boolean") {
      return c.json({ error: "invalid network" }, 400);
    }
    patch.network = body.network;
  }
  if (body.notifications !== undefined) {
    if (typeof body.notifications !== "boolean") {
      return c.json({ error: "invalid notifications" }, 400);
    }
    patch.notifications = body.notifications;
  }

  return c.json(updateDesktopSettings(patch));
});

/** 权限中心：会话/持久授权与最近审计 */
desktopRoute.get("/api/permissions/overview", (c) => {
  const limit = Number(c.req.query("limit") ?? 60);
  return c.json(readPermissionOverview(Number.isFinite(limit) ? limit : 60));
});

desktopRoute.post("/api/permissions/revoke", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const scope = body.scope === "session" || body.scope === "always" ? body.scope : null;
  const key = typeof body.key === "string" ? body.key : "";
  if (!scope || !key) return c.json({ error: "missing scope or key" }, 400);
  if (!revokePermission(scope, key)) return c.json({ error: "permission not found" }, 404);
  return c.json({ ok: true, ...readPermissionOverview(60) });
});

desktopRoute.post("/api/permissions/export", (c) => {
  try {
    return c.json({ ok: true, ...exportPermissionAudit() });
  } catch {
    return c.json({ error: "export failed" }, 500);
  }
});

/** 浏览器模式的确认回退通道；Tauri 模式由 Rust resolve_permission 直接裁决 */
desktopRoute.post("/api/permissions/resolve", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id : "";
  const decision = body.decision === "allow" ? "allow" : "deny";
  const scope = typeof body.scope === "string" ? body.scope : "once";

  if (!id) return c.json({ error: "missing id" }, 400);

  const resolved =
    resolveGraphApproval(id, decision, scope) ||
    resolvePendingPermission(id, decision, scope);
  if (!resolved) return c.json({ error: "permission not found" }, 404);
  return c.json({ ok: true, id, decision, scope });
});
