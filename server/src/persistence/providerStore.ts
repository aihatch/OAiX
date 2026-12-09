import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export type ProviderProtocol = "openai" | "anthropic";

export interface ProviderConfig {
  id: string;
  name: string;
  vendor: string;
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "..", "data");
const PROVIDERS_FILE = join(DATA_DIR, "model-providers.json");
const LEGACY_FILE = join(DATA_DIR, "model-config.json");

export const DEFAULT_SYSTEM_PROMPT =
  "你是 LL助手，一个通用的聊天与办事助手。请简洁、准确地回答用户问题；在合适时调用可用工具完成任务，调用工具后务必基于工具结果用中文向用户复述结论。";

const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: "ollama-local",
    name: "Ollama 本地",
    vendor: "ollama",
    protocol: "openai",
    baseURL: "http://localhost:11434/v1",
    model: "qwen3.5",
    apiKey: "",
    temperature: 0.7,
    topP: 1,
    maxTokens: 2048,
    timeoutMs: 60000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "minimax-m27",
    name: "MiniMax M2.7",
    vendor: "minimax",
    protocol: "openai",
    baseURL: "https://api.minimax.chat/v1",
    model: "MiniMax-M2.7",
    apiKey: "",
    temperature: 0.7,
    topP: 1,
    maxTokens: 2048,
    timeoutMs: 60000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "openai",
    name: "OpenAI",
    vendor: "openai",
    protocol: "openai",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    apiKey: "",
    temperature: 0.7,
    topP: 1,
    maxTokens: 2048,
    timeoutMs: 60000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    vendor: "anthropic",
    protocol: "anthropic",
    baseURL: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    apiKey: "",
    temperature: 0.7,
    topP: 1,
    maxTokens: 2048,
    timeoutMs: 60000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    createdAt: "",
    updatedAt: "",
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function readJson<T>(file: string): T | null {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf-8")) as T;
  } catch {
    return null;
  }
}

function normalizeProvider(raw: Partial<ProviderConfig>, fallback?: ProviderConfig): ProviderConfig {
  const now = nowIso();
  const base = fallback ?? {
    ...DEFAULT_PROVIDERS[0],
    createdAt: now,
    updatedAt: now,
  };
  const baseURL = String(raw.baseURL ?? base.baseURL).trim();
  const protocol: ProviderProtocol =
    raw.protocol === "anthropic" ||
    (raw.vendor === "anthropic" && /^https:\/\/api\.anthropic\.com\//i.test(baseURL))
      ? "anthropic"
      : "openai";
  return {
    id: String(raw.id ?? fallback?.id ?? randomUUID()),
    name: String(raw.name ?? base.name).trim() || base.name,
    vendor: String(raw.vendor ?? base.vendor),
    protocol,
    baseURL,
    model: String(raw.model ?? base.model).trim(),
    apiKey: String(raw.apiKey ?? base.apiKey ?? ""),
    temperature: Number(raw.temperature ?? base.temperature),
    topP: Number(raw.topP ?? base.topP),
    maxTokens: Number(raw.maxTokens ?? base.maxTokens),
    timeoutMs: Number(raw.timeoutMs ?? base.timeoutMs),
    systemPrompt: String(raw.systemPrompt ?? base.systemPrompt),
    createdAt: String(raw.createdAt ?? fallback?.createdAt ?? now),
    updatedAt: now,
  };
}

function seedDefaults(): ProviderRegistry {
  const now = nowIso();
  return {
    providers: DEFAULT_PROVIDERS.map((provider) => ({
      ...provider,
      createdAt: now,
      updatedAt: now,
    })),
    activeId: "ollama-local",
  };
}

function migrateLegacy(): ProviderRegistry | null {
  const legacy = readJson<Record<string, unknown>>(LEGACY_FILE);
  if (!legacy) return null;

  const seeded = seedDefaults();
  const ollama = seeded.providers[0];
  const migrated = normalizeProvider(
    {
      ...ollama,
      baseURL: String(legacy.baseURL ?? ollama.baseURL),
      model: String(legacy.model ?? ollama.model),
      apiKey: String(legacy.apiKey ?? ""),
      temperature: Number(legacy.temperature ?? ollama.temperature),
      topP: Number(legacy.topP ?? ollama.topP),
      maxTokens: Number(legacy.maxTokens ?? ollama.maxTokens),
      timeoutMs: Number(legacy.timeoutMs ?? ollama.timeoutMs),
      systemPrompt: String(legacy.systemPrompt ?? ollama.systemPrompt),
    },
    ollama
  );
  seeded.providers[0] = migrated;
  seeded.activeId = ollama.id;
  return seeded;
}

function load(): ProviderRegistry {
  const stored = readJson<ProviderRegistry>(PROVIDERS_FILE);
  if (stored && Array.isArray(stored.providers)) {
    const providers = stored.providers.map((provider) => normalizeProvider(provider));
    const activeId = providers.some((provider) => provider.id === stored.activeId)
      ? stored.activeId
      : providers[0]?.id ?? "";
    return { providers, activeId };
  }

  const registry = migrateLegacy() ?? seedDefaults();
  persist(registry);
  return registry;
}

let cached: ProviderRegistry = load();

function persist(registry: ProviderRegistry = cached): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(PROVIDERS_FILE, JSON.stringify(registry, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响内存态 */
  }
}

export function getProviderRegistry(): ProviderRegistry {
  return {
    providers: cached.providers.map((provider) => ({ ...provider })),
    activeId: cached.activeId,
  };
}

export function listProviders(): ProviderConfig[] {
  return getProviderRegistry().providers;
}

export function getProvider(id: string): ProviderConfig | null {
  return cached.providers.find((provider) => provider.id === id) ?? null;
}

export function getActiveProvider(): ProviderConfig | null {
  return getProvider(cached.activeId) ?? cached.providers[0] ?? null;
}

export function createProvider(input: Partial<ProviderConfig>): ProviderConfig {
  const provider = normalizeProvider({
    ...input,
    id: input.id && !getProvider(input.id) ? input.id : randomUUID(),
  });
  cached = {
    providers: [...cached.providers, provider],
    activeId: cached.activeId || provider.id,
  };
  persist();
  return provider;
}

export function updateProvider(id: string, patch: Partial<ProviderConfig>): ProviderConfig | null {
  const index = cached.providers.findIndex((provider) => provider.id === id);
  if (index < 0) return null;
  const next = normalizeProvider({ ...cached.providers[index], ...patch, id }, cached.providers[index]);
  cached = {
    ...cached,
    providers: cached.providers.map((provider, i) => (i === index ? next : provider)),
  };
  persist();
  return next;
}

export function deleteProvider(id: string): ProviderRegistry | null {
  const index = cached.providers.findIndex((provider) => provider.id === id);
  if (index < 0) return null;
  const providers = cached.providers.filter((provider) => provider.id !== id);
  const activeId =
    cached.activeId === id ? providers[0]?.id ?? "" : cached.activeId;
  cached = { providers, activeId };
  persist();
  return getProviderRegistry();
}

export function activateProvider(id: string): ProviderRegistry | null {
  if (!getProvider(id)) return null;
  cached = { ...cached, activeId: id };
  persist();
  return getProviderRegistry();
}

export function resetProviders(): ProviderRegistry {
  cached = seedDefaults();
  persist();
  return getProviderRegistry();
}

export function providerSignature(provider: ProviderConfig | null): string {
  if (!provider) return "none";
  return JSON.stringify([
    provider.id,
    provider.baseURL,
    provider.model,
    provider.apiKey,
    provider.temperature,
    provider.topP,
    provider.maxTokens,
    provider.timeoutMs,
    provider.systemPrompt,
  ]);
}
