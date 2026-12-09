/** 模型运行配置（与后端 ModelConfig 字段对齐） */
import { apiFetch } from "../desktop/endpoint";

export interface ModelConfig {
  baseURL: string;
  model: string;
  apiKey: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  timeoutMs: number;
  systemPrompt: string;
}

/** 默认值：本地 Ollama */
export const DEFAULT_CONFIG: ModelConfig = {
  baseURL: "http://localhost:11434/v1",
  model: "qwen3.5",
  apiKey: "",
  temperature: 0.7,
  topP: 1,
  maxTokens: 2048,
  timeoutMs: 60000,
  systemPrompt:
    "你是 LL助手，一个通用的聊天与办事助手。请简洁、准确地回答用户问题；在合适时调用可用工具完成任务，调用工具后务必基于工具结果用中文向用户复述结论。",
};

const STORAGE_KEY = "ll-assistant-model-config";

/** 从 localStorage 读取，缺失或字段不全时回退默认值 */
export function loadLocalConfig(): ModelConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<ModelConfig>;
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/** 写入 localStorage 兜底 */
export function saveLocalConfig(cfg: ModelConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* 存储不可用时忽略，仅保留内存态 */
  }
}

/** 拉取后端生效配置；失败回退本地缓存 */
export async function fetchRemoteConfig(): Promise<ModelConfig> {
  const res = await apiFetch("/api/config");
  if (!res.ok) throw new Error(`config ${res.status}`);
  const remote = (await res.json()) as Partial<ModelConfig>;
  return { ...DEFAULT_CONFIG, ...remote };
}

/** 保存配置到后端，并同步本地缓存 */
export async function persistConfig(cfg: ModelConfig): Promise<ModelConfig> {
  const res = await apiFetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });
  if (!res.ok) throw new Error(`save config ${res.status}`);
  const next = (await res.json()) as ModelConfig;
  saveLocalConfig(next);
  return next;
}

/** 恢复默认（后端 + 本地） */
export async function resetConfig(): Promise<ModelConfig> {
  const res = await apiFetch("/api/config", { method: "DELETE" });
  const next = res.ok ? ((await res.json()) as ModelConfig) : { ...DEFAULT_CONFIG };
  saveLocalConfig(next);
  return next;
}

/** 测试连接：向后端发起一次最小模型请求，返回是否成功与耗时 */
export async function testConnection(
  cfg: ModelConfig
): Promise<{ ok: boolean; message: string; durationMs?: number }> {
  const started = performance.now();
  try {
    const res = await apiFetch("/api/config/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfg),
    });
    const data = await res.json().catch(() => ({}));
    const durationMs = Math.round(performance.now() - started);
    if (!res.ok || data.ok === false) {
      return { ok: false, message: data.message || `请求失败（${res.status}）`, durationMs };
    }
    return { ok: true, message: data.message || "连接成功", durationMs };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "网络错误",
      durationMs: Math.round(performance.now() - started),
    };
  }
}

/** 表单校验：返回字段级错误信息，空对象表示通过 */
export function validateConfig(cfg: ModelConfig): Partial<Record<keyof ModelConfig, string>> {
  const errors: Partial<Record<keyof ModelConfig, string>> = {};

  if (!cfg.baseURL.trim()) {
    errors.baseURL = "请填写服务地址";
  } else if (!/^https?:\/\/.+/.test(cfg.baseURL.trim())) {
    errors.baseURL = "地址需以 http:// 或 https:// 开头";
  }

  if (!cfg.model.trim()) errors.model = "请填写模型名";

  if (!(cfg.temperature >= 0 && cfg.temperature <= 2)) {
    errors.temperature = "温度需在 0 ~ 2 之间";
  }
  if (!(cfg.topP > 0 && cfg.topP <= 1)) {
    errors.topP = "topP 需在 0 ~ 1 之间";
  }
  if (!Number.isFinite(cfg.maxTokens) || cfg.maxTokens <= 0) {
    errors.maxTokens = "最大 token 数需为正整数";
  }
  if (!Number.isFinite(cfg.timeoutMs) || cfg.timeoutMs <= 0) {
    errors.timeoutMs = "超时时间需为正数（毫秒）";
  }

  return errors;
}
