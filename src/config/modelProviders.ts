/** 模型服务实例（与后端 providerStore 对齐） */
import { apiFetch } from "../desktop/endpoint";

export type ProviderVendor =
  | "ollama"
  | "openai"
  | "anthropic"
  | "minimax"
  | "deepseek"
  | "gemini"
  | "openrouter"
  | "custom";

export type ProviderProtocol = "openai" | "anthropic";

export interface ProviderConfig {
  id: string;
  name: string;
  vendor: ProviderVendor;
  protocol: ProviderProtocol;
  baseURL: string;
  model: string;
  apiKey: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  timeoutMs: number;
  systemPrompt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderRegistry {
  providers: ProviderConfig[];
  activeId: string;
}

export interface ProviderPreset {
  vendor: ProviderVendor;
  protocol: ProviderProtocol;
  name: string;
  mono: string;
  desc: string;
  baseURL: string;
  model: string;
  keyHint: string;
  tone: "green" | "dark" | "blue" | "orange" | "teal" | "violet";
  note?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    vendor: "ollama",
    protocol: "openai",
    name: "Ollama 本地",
    mono: "O",
    desc: "本机推理，零数据外传",
    baseURL: "http://localhost:11434/v1",
    model: "qwen3.5",
    keyHint: "本地模型可留空",
    tone: "green",
  },
  {
    vendor: "openai",
    protocol: "openai",
    name: "OpenAI",
    mono: "AI",
    desc: "OpenAI 官方兼容接口",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    keyHint: "填入 OpenAI API Key",
    tone: "blue",
  },
  {
    vendor: "anthropic",
    protocol: "anthropic",
    name: "Anthropic Claude",
    mono: "A",
    desc: "Claude 原生 Messages 接口",
    baseURL: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    keyHint: "填入 Anthropic API Key",
    tone: "orange",
    note: "使用 Anthropic /v1/messages 协议；若改走 OpenAI 兼容网关，请在下方切换接口协议",
  },
  {
    vendor: "minimax",
    protocol: "openai",
    name: "MiniMax",
    mono: "M",
    desc: "国内直连，长上下文",
    baseURL: "https://api.minimax.chat/v1",
    model: "MiniMax-M2.7",
    keyHint: "填入 MiniMax API Key",
    tone: "dark",
  },
  {
    vendor: "deepseek",
    protocol: "openai",
    name: "DeepSeek",
    mono: "DS",
    desc: "DeepSeek 官方接口",
    baseURL: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    keyHint: "填入 DeepSeek API Key",
    tone: "teal",
  },
  {
    vendor: "gemini",
    protocol: "openai",
    name: "Google Gemini",
    mono: "G",
    desc: "Gemini OpenAI 兼容网关",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.0-flash",
    keyHint: "填入 Google AI Studio Key",
    tone: "violet",
  },
  {
    vendor: "openrouter",
    protocol: "openai",
    name: "OpenRouter",
    mono: "OR",
    desc: "聚合多家模型服务",
    baseURL: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4.1-mini",
    keyHint: "填入 OpenRouter API Key",
    tone: "blue",
  },
  {
    vendor: "custom",
    protocol: "openai",
    name: "自定义服务",
    mono: "+",
    desc: "任意 OpenAI 兼容端点",
    baseURL: "",
    model: "",
    keyHint: "填入服务方提供的 API Key（可留空）",
    tone: "teal",
  },
];

export const DEFAULT_SYSTEM_PROMPT =
  "你是 LL助手，一个通用的聊天与办事助手。请简洁、准确地回答用户问题；在合适时调用可用工具完成任务，调用工具后务必基于工具结果用中文向用户复述结论。";


export function presetOf(vendor: string): ProviderPreset {
  return PROVIDER_PRESETS.find((preset) => preset.vendor === vendor) ?? PROVIDER_PRESETS[0];
}

export function newProviderDraft(vendor: ProviderVendor = "openai"): Omit<ProviderConfig, "id" | "createdAt" | "updatedAt"> {
  const preset = presetOf(vendor);
  return {
    name: preset.name,
    vendor,
    protocol: preset.protocol,
    baseURL: preset.baseURL,
    model: preset.model,
    apiKey: "",
    temperature: 0.7,
    topP: 1,
    maxTokens: 2048,
    timeoutMs: 60000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
  };
}

async function readJson(res: Response): Promise<any> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

export async function fetchProviders(): Promise<ProviderRegistry> {
  return readJson(await apiFetch("/api/providers"));
}

export async function createProvider(
  provider: Omit<ProviderConfig, "id" | "createdAt" | "updatedAt">
): Promise<ProviderConfig> {
  return readJson(
    await apiFetch("/api/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(provider),
    })
  );
}

export async function updateProvider(
  id: string,
  provider: Partial<ProviderConfig>
): Promise<ProviderConfig> {
  return readJson(
    await apiFetch(`/api/providers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(provider),
    })
  );
}

export async function deleteProvider(id: string): Promise<ProviderRegistry> {
  return readJson(
    await apiFetch(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" })
  );
}

export async function activateProvider(id: string): Promise<ProviderRegistry> {
  return readJson(
    await apiFetch(`/api/providers/${encodeURIComponent(id)}/activate`, { method: "POST" })
  );
}

export async function testProvider(
  id: string
): Promise<{ ok: boolean; message: string; durationMs?: number }> {
  const started = performance.now();
  try {
    const data = await readJson(
      await apiFetch(`/api/providers/${encodeURIComponent(id)}/test`, { method: "POST" })
    );
    return {
      ok: data.ok !== false,
      message: data.message || "连接成功",
      durationMs: data.durationMs ?? Math.round(performance.now() - started),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "网络错误",
      durationMs: Math.round(performance.now() - started),
    };
  }
}

export async function testProviderDraft(
  provider: Partial<ProviderConfig>
): Promise<{ ok: boolean; message: string; durationMs?: number }> {
  const started = performance.now();
  try {
    const data = await readJson(
      await apiFetch("/api/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(provider),
      })
    );
    return {
      ok: data.ok !== false,
      message: data.message || "连接成功",
      durationMs: data.durationMs ?? Math.round(performance.now() - started),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "网络错误",
      durationMs: Math.round(performance.now() - started),
    };
  }
}

export function validateProvider(
  provider: Partial<ProviderConfig>
): Partial<Record<"name" | "baseURL" | "model" | "temperature" | "topP" | "maxTokens" | "timeoutMs", string>> {
  const errors: Partial<Record<"name" | "baseURL" | "model" | "temperature" | "topP" | "maxTokens" | "timeoutMs", string>> = {};
  if (!String(provider.name ?? "").trim()) errors.name = "请填写服务名称";
  if (!String(provider.baseURL ?? "").trim()) {
    errors.baseURL = "请填写服务地址";
  } else if (!/^https?:\/\/.+/.test(String(provider.baseURL).trim())) {
    errors.baseURL = "地址需以 http:// 或 https:// 开头";
  }
  if (!String(provider.model ?? "").trim()) errors.model = "请填写模型名";
  if (!(Number(provider.temperature) >= 0 && Number(provider.temperature) <= 2)) {
    errors.temperature = "温度需在 0 ~ 2 之间";
  }
  if (!(Number(provider.topP) > 0 && Number(provider.topP) <= 1)) {
    errors.topP = "topP 需在 0 ~ 1 之间";
  }
  if (!Number.isFinite(Number(provider.maxTokens)) || Number(provider.maxTokens) <= 0) {
    errors.maxTokens = "最大 token 数需为正整数";
  }
  if (!Number.isFinite(Number(provider.timeoutMs)) || Number(provider.timeoutMs) <= 0) {
    errors.timeoutMs = "超时时间需为正数（毫秒）";
  }
  return errors;
}
