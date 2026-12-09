import { resolvePendingPermission } from "./permission";
import { resolveGraphApproval } from "../agent/approvals";

/**
 * Node ↔ Rust 回环 WebSocket 客户端。
 * - 启动时由 entry.ts 连接 Rust 网关并发送 hello
 * - capability.invoke 等请求按 id 等待 capability.result
 * - permission.resolved 直接交给权限引擎
 */
type Listener = (data: any) => void;

interface PendingCall {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class GatewayClient {
  private ws: any = null;
  private ready = false;
  private retry = 0;
  private listeners = new Set<Listener>();
  private pending = new Map<string, PendingCall>();

  get connected(): boolean {
    return this.ready;
  }

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connect(url: string, token: string): void {
    if (!url) return;
    const WS = (globalThis as any).WebSocket as
      | (new (url: string) => any)
      | undefined;
    if (!WS) {
      console.warn("[oaix-agent] 当前 Node 缺少 WebSocket，跳过网关连接");
      return;
    }

    const open = () => {
      const ws = new WS(url);
      this.ws = ws;

      ws.addEventListener("open", () => {
        this.retry = 0;
        ws.send(JSON.stringify({ type: "hello", token, pid: process.pid }));
      });

      ws.addEventListener("message", (event: any) => {
        let data: any;
        try {
          data = JSON.parse(String(event.data));
        } catch {
          return;
        }

        if (data.type === "hello.ok") {
          this.ready = true;
          console.log("[oaix-agent] gateway ready");
          return;
        }

        if (data.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
          return;
        }

        if (data.type === "permission.resolved") {
          resolveGraphApproval(data.id, data.decision, data.scope) ||
            resolvePendingPermission(data.id, data.decision, data.scope);
        }

        if (data.type === "capability.result" && data.id) {
          const call = this.pending.get(data.id);
          if (call) {
            this.pending.delete(data.id);
            clearTimeout(call.timer);
            if (data.ok) call.resolve(data.result);
            else call.reject(new Error(data.error || "本机能力执行失败"));
          }
        }

        for (const listener of this.listeners) listener(data);
      });

      ws.addEventListener("close", () => {
        this.ready = false;
        this.ws = null;
        for (const call of this.pending.values()) {
          clearTimeout(call.timer);
          call.reject(new Error("本机能力通道已断开"));
        }
        this.pending.clear();
        if (this.retry < 5) {
          this.retry += 1;
          setTimeout(open, 1000 * this.retry);
        }
      });

      ws.addEventListener("error", () => {
        /* close 事件里统一重连 */
      });
    };

    open();
  }

  send(data: unknown): boolean {
    if (!this.ws || !this.ready) return false;
    try {
      this.ws.send(JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  }

  request(payload: Record<string, unknown>, timeoutMs = 120_000): Promise<any> {
    if (!this.ready) return Promise.reject(new Error("本机能力通道未连接"));

    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("本机能力执行超时"));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      if (!this.send({ ...payload, id })) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error("本机能力通道不可用"));
      }
    });
  }
}

export const gateway = new GatewayClient();
