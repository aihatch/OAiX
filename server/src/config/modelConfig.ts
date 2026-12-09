import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getActiveProvider,
  getProviderRegistry,
  resetProviders,
  updateProvider,
  type ProviderConfig,
} from "../persistence/providerStore";

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
loadEnv({ path: resolve(serverRoot, ".env"), quiet: true });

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

export type { ProviderConfig };

/** 当前生效配置（读取自持久化服务实例；兼容旧 /api/config 调用方） */
export function getModelConfig(): ModelConfig | null {
  const provider = getActiveProvider();
  if (!provider) return null;
  return {
    baseURL: provider.baseURL,
    model: provider.model,
    apiKey: provider.apiKey,
    temperature: provider.temperature,
    topP: provider.topP,
    maxTokens: provider.maxTokens,
    timeoutMs: provider.timeoutMs,
    systemPrompt: provider.systemPrompt,
  };
}

/** 更新当前生效实例；无实例时返回 null */
export function updateModelConfig(patch: Partial<ModelConfig>): ModelConfig | null {
  const active = getActiveProvider();
  if (!active) return null;
  const updated = updateProvider(active.id, patch as Partial<ProviderConfig>);
  if (!updated) return null;
  return getModelConfig();
}

/** 恢复成内置四张卡，Ollama 为当前使用 */
export function resetModelConfig(): ModelConfig | null {
  resetProviders();
  return getModelConfig();
}

export { getProviderRegistry, getActiveProvider };
