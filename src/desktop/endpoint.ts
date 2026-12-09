/**
 * 桌面端点解析。
 * - 浏览器模式：返回相对路径，走 Vite 代理或同源服务；
 * - Tauri 模式：调用 Rust 的 agent_endpoint，拿到 Node sidecar 的
 *   127.0.0.1 随机端口与一次性 token，后续所有请求带上该 token。
 */
export interface AgentEndpoint {
  baseUrl: string;
  token: string;
}

const BROWSER_ENDPOINT: AgentEndpoint = { baseUrl: "", token: "" };

let cached: AgentEndpoint | null = null;
let resolving: Promise<AgentEndpoint> | null = null;

export type EngineState = "ready" | "connecting" | "failed";
let engineState: EngineState = typeof window !== "undefined" && isDesktopSync() ? "connecting" : "ready";
const engineListeners = new Set<(state: EngineState) => void>();

function isDesktopSync(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
}

export function getEngineState(): EngineState {
  return engineState;
}

export function subscribeEngineState(listener: (state: EngineState) => void): () => void {
  engineListeners.add(listener);
  return () => engineListeners.delete(listener);
}

function setEngineState(next: EngineState): void {
  if (engineState === next) return;
  engineState = next;
  for (const listener of engineListeners) listener(next);
}


export function isDesktop(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollEndpoint(): Promise<AgentEndpoint> {
  setEngineState("connecting");
  const { invoke } = await import("@tauri-apps/api/core");
  const deadline = Date.now() + 20000;

  while (Date.now() < deadline) {
    try {
      const ep = await invoke<AgentEndpoint | null>("agent_endpoint");
      if (ep && ep.baseUrl) {
        cached = ep;
        setEngineState("ready");
        return ep;
      }
    } catch {
      /* Rust 侧尚未注册状态时继续重试 */
    }
    await sleep(300);
  }
  setEngineState("failed");
  throw new Error("本地引擎未就绪，请稍后重试");
}

export async function getAgentEndpoint(): Promise<AgentEndpoint> {
  if (!isDesktop()) {
    setEngineState("ready");
    return BROWSER_ENDPOINT;
  }
  if (cached) {
    setEngineState("ready");
    return cached;
  }
  if (!resolving) {
    resolving = pollEndpoint().catch((err) => {
      resolving = null;
      setEngineState("failed");
      throw err;
    });
  }
  return resolving;
}

/** 统一请求入口：补 baseUrl、token 与 JSON 头 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let ep: AgentEndpoint;
  try {
    ep = await getAgentEndpoint();
  } catch (err) {
    setEngineState("failed");
    throw err;
  }
  const headers = new Headers(init.headers);
  if (ep.token) headers.set("x-oaix-token", ep.token);
  const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isForm && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  try {
    const response = await fetch(`${ep.baseUrl}${path}`, { ...init, headers });
    setEngineState("ready");
    return response;
  } catch (err) {
    // 用户主动停止生成导致的 abort 不代表本地引擎不可用
    const aborted =
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError");
    if (!aborted) setEngineState("failed");
    throw err;
  }
}

/** 取消缓存（用于引擎重启后的重连） */
export function resetAgentEndpoint(): void {
  cached = null;
  resolving = null;
  setEngineState("connecting");
}

/** 主动探活：失败时把状态切到未就绪 */
export async function probeEngine(): Promise<boolean> {
  try {
    await getAgentEndpoint();
    return true;
  } catch {
    return false;
  }
}
