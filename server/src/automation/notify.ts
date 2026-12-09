import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getDesktopSettings } from "../persistence/desktopStore";

const execFileAsync = promisify(execFile);

function appleScriptString(value: string): string {
  return `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ")}"`;
}

/**
 * 自动化结果的系统通知。
 * 只发送任务名、状态与简短摘要，不发送完整提示词或工具输出；
 * 通知失败不抛错，避免影响已经完成的自动化记录。
 */
export async function notifyAutomationResult(
  taskName: string,
  status: "success" | "partial" | "error"
): Promise<void> {
  if (process.platform !== "darwin") return;
  if (!getDesktopSettings().notifications) return;

  const title =
    status === "error"
      ? "OAiX 自动化失败"
      : status === "partial"
        ? "OAiX 自动化部分完成"
        : "OAiX 自动化完成";
  const statusText =
    status === "error" ? "执行失败，请打开 OAiX 查看记录" : status === "partial" ? "部分完成，请打开 OAiX 查看记录" : "执行完成";
  const body = `${taskName}：${statusText}`.replace(/\s+/g, " ").trim().slice(0, 180);
  const script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`;

  try {
    await execFileAsync("osascript", ["-e", script], { timeout: 5000 });
  } catch {
    /* 系统通知权限关闭或通知中心不可用时静默降级 */
  }
}
