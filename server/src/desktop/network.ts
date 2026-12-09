import { getDesktopSettings } from "../persistence/desktopStore";

/**
 * 应用级联网闸门。
 *
 * 关闭“允许访问互联网”后，只允许 localhost / 127.0.0.1 / ::1 等本机地址，
 * 外部 HTTP、云端模型和 HTTP MCP 都应在这里被拒绝。stdio MCP 与 run_command
 * 属于独立进程，应用层无法强隔离，UI 需要明确这条边界。
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

export function isNetworkEnabled(): boolean {
  return getDesktopSettings().network;
}

export function isLocalAddress(raw: string): boolean {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return LOCAL_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function assertNetworkAllowed(target: string, label = "外部网络访问"): void {
  if (isNetworkEnabled()) return;
  if (isLocalAddress(target)) return;

  const shown = target.length > 120 ? `${target.slice(0, 120)}…` : target;
  throw new Error(
    `已关闭联网：${label}被阻止（${shown}）。请到 设置 → 联网 打开“允许访问互联网”，或改用本机 Ollama。`
  );
}

export function assertProviderNetwork(provider: { baseURL: string; name: string }): void {
  assertNetworkAllowed(provider.baseURL, `模型服务「${provider.name}」`);
}
