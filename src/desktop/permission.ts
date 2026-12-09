import { apiFetch, isDesktop } from "../desktop/endpoint";

/**
 * 确认结果提交。
 * Tauri 模式直达 Rust（design §5.2）；浏览器模式回退到 Node 路由。
 */
export async function resolvePermission(
  id: string,
  decision: "allow" | "deny",
  scope: "once" | "session" | "always"
): Promise<void> {
  if (isDesktop()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("resolve_permission", { id, decision, scope });
    return;
  }

  const res = await apiFetch("/api/permissions/resolve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, decision, scope }),
  });
  if (!res.ok) throw new Error(`permission resolve ${res.status}`);
}
