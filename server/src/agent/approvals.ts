import type { PermissionScope } from "../desktop/permission";

export interface GraphApprovalDecision {
  decision: "allow" | "deny";
  scope: PermissionScope;
  reason?: string;
}

interface PendingApproval {
  resolve: (decision: GraphApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingApproval>();

/**
 * LangGraph interrupt 的桥：
 * - chat SSE 收到 interrupt 后登记一个 Promise；
 * - 浏览器 /api/permissions/resolve 或 Rust 网关回传后 resolve；
 * - SSE 连接保持打开，继续用 Command(resume) 恢复图。
 */
export function waitForGraphApproval(
  id: string,
  timeoutMs = 120_000
): Promise<GraphApprovalDecision> {
  const existing = pending.get(id);
  if (existing) {
    clearTimeout(existing.timer);
    existing.resolve({ decision: "deny", scope: "once", reason: "重复的审批请求" });
    pending.delete(id);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ decision: "deny", scope: "once", reason: "确认超时" });
    }, timeoutMs);
    pending.set(id, {
      timer,
      resolve: (decision) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(decision);
      },
    });
  });
}

export function resolveGraphApproval(
  id: string,
  decision: string,
  scope?: string
): boolean {
  const entry = pending.get(id);
  if (!entry) return false;
  const normalizedScope: PermissionScope =
    scope === "session" || scope === "always" ? scope : "once";
  entry.resolve({
    decision: decision === "allow" ? "allow" : "deny",
    scope: normalizedScope,
    reason: decision === "allow" ? undefined : "用户拒绝执行",
  });
  return true;
}

export function cancelGraphApproval(id: string, reason = "对话已结束"): void {
  const entry = pending.get(id);
  if (!entry) return;
  entry.resolve({ decision: "deny", scope: "once", reason });
}
