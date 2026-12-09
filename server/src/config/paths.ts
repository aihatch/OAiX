import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * server 目录（`server/`）。
 *
 * 源码运行时模块位于 `server/src/**`，安装包里则由 esbuild 打成 `server/dist/entry.mjs`，
 * 两者相对层级不同，所以不能靠数 `../..` 定位。这里按两种产物形态的特征向上查找，
 * 再退回到桌面壳启动时设置的 `OAiX_SERVER_ROOT`（等于进程工作目录）。
 */
const SERVER_MARKERS = ["src/app.ts", "dist/entry.mjs"];

let cachedServerRoot: string | null = null;

function looksLikeServerRoot(dir: string): boolean {
  return SERVER_MARKERS.some((marker) => existsSync(join(dir, marker)));
}

export function serverRoot(): string {
  if (cachedServerRoot) return cachedServerRoot;
  const configured = process.env.OAiX_SERVER_ROOT?.trim();
  if (configured) {
    cachedServerRoot = resolve(configured);
    return cachedServerRoot;
  }
  let current = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    if (looksLikeServerRoot(current)) {
      cachedServerRoot = current;
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  cachedServerRoot = looksLikeServerRoot(process.cwd()) ? process.cwd() : resolve(current);
  return cachedServerRoot;
}

/** 引擎的可写数据目录（会话、设置、技能、sqlite），始终是 `server/data`。 */
export function dataDir(): string {
  return join(serverRoot(), "data");
}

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
