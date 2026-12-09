import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

/**
 * 本机路径约定集中在这里，避免任何用户目录被写死。
 * OAiX_WORKSPACE 可覆盖默认工作区，便于测试或把工作区放到外置磁盘。
 */
export function workspaceRoot(): string {
  const configured = process.env.OAiX_WORKSPACE?.trim();
  if (!configured) return join(homedir(), "OAiX-Workspace");
  if (configured === "~") return homedir();
  if (configured.startsWith("~/") || configured.startsWith(`~${sep}`)) {
    return join(homedir(), configured.slice(2));
  }
  return resolve(configured);
}

/** 界面展示用：home 下的路径缩成 ~/... */
export function displayPath(root: string): string {
  const home = homedir();
  if (root === home) return "~";
  if (root.startsWith(`${home}${sep}`)) {
    const rel = root
      .slice(home.length)
      .replace(/^[\\/]+/, "")
      .split(/[\\/]+/)
      .join("/");
    return rel ? `~/${rel}` : "~";
  }
  return root;
}
