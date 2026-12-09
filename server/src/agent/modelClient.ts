import type { ProviderConfig } from "../persistence/providerStore";
import { assertProviderNetwork } from "../desktop/network";

export interface ChatToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface AgentToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface StreamHandlers {
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

export interface StreamResult {
  content: string;
  reasoning: string;
  toolCalls: ChatToolCall[];
}

function trimBase(baseURL: string): string {
  return baseURL.trim().replace(/\/+$/, "");
}

/**
 * 流式超时按“空闲”计算。本机模型在长推理时可能几十秒没有增量，
 * 因此本机地址至少给 180 秒；云端模型仍按用户配置。
 */
function streamIdleTimeout(provider: ProviderConfig): number {
  const configured = provider.timeoutMs || 60000;
  const local = /^(https?:\/\/)?(localhost|127\.0\.0\.1)([:/]|$)/i.test(provider.baseURL);
  return local ? Math.max(configured, 180000) : configured;
}

export function chatCompletionsUrl(baseURL: string): string {
  const base = trimBase(baseURL);
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

function headersFor(provider: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (provider.apiKey.trim()) headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  return headers;
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function messageFromResponse(data: any): ChatMessage | null {
  const message = data?.choices?.[0]?.message;
  if (!message) return null;
  return {
    role: "assistant",
    content: typeof message.content === "string" ? message.content : null,
    tool_calls: Array.isArray(message.tool_calls)
      ? message.tool_calls.map((call: any, index: number) => ({
          id: String(call.id ?? `call_${Date.now()}_${index}`),
          type: "function" as const,
          function: {
            name: String(call.function?.name ?? ""),
            arguments:
              typeof call.function?.arguments === "string"
                ? call.function.arguments
                : JSON.stringify(call.function?.arguments ?? {}),
          },
        }))
      : undefined,
  };
}

/**
 * OpenAI 兼容流式对话。返回完整 assistant 消息与工具调用。
 * 文本/思考增量通过 handler 直接输出，便于上层复用现有 SSE 协议。
 */
export async function streamOpenAIChat(
  provider: ProviderConfig,
  messages: ChatMessage[],
  tools: AgentToolSpec[],
  handlers: StreamHandlers,
  signal?: AbortSignal
): Promise<StreamResult> {
  assertProviderNetwork(provider);
  const body: Record<string, unknown> = {
    model: provider.model,
    messages,
    temperature: provider.temperature,
    top_p: provider.topP,
    max_tokens: provider.maxTokens,
    stream: true,
  };
  if (tools.length) {
    body.tools = tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    body.tool_choice = "auto";
  }

  const controller = new AbortController();
  // 超时按“空闲”计算，而不是整轮总时长：本地模型长篇回答可能远超 60 秒，
  // 只要仍在持续吐字就不应被截断；只有连续无响应超过 timeoutMs 才中止。
  let timer: ReturnType<typeof setTimeout> | null = null;
  const armTimeout = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), streamIdleTimeout(provider));
  };
  armTimeout();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);

  try {
    const res = await fetch(chatCompletionsUrl(provider.baseURL), {
      method: "POST",
      headers: headersFor(provider),
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`模型返回 ${res.status}：${text.slice(0, 300)}`);
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const data = await res.json();
      const assistant = messageFromResponse(data);
      if (!assistant) throw new Error("模型没有返回 assistant 消息");
      if (assistant.content) handlers.onText?.(assistant.content);
      return {
        content: assistant.content ?? "",
        reasoning: "",
        toolCalls: assistant.tool_calls ?? [],
      };
    }

    if (!res.body) throw new Error("模型没有返回可读取的流");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoning = "";
    const toolCalls = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();

    const consumeEvent = (block: string) => {
      for (const line of block.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        const data = parseJson(payload);
        if (!data) continue;

        const delta = data.choices?.[0]?.delta;
        if (!delta) continue;

        const textDelta =
          typeof delta.content === "string"
            ? delta.content
            : Array.isArray(delta.content)
              ? delta.content.map((part: any) => part?.text ?? "").join("")
              : "";
        if (textDelta) {
          content += textDelta;
          handlers.onText?.(textDelta);
        }

        const thinkDelta =
          typeof delta.reasoning_content === "string"
            ? delta.reasoning_content
            : typeof delta.reasoning === "string"
              ? delta.reasoning
              : "";
        if (thinkDelta) {
          reasoning += thinkDelta;
          handlers.onThinking?.(thinkDelta);
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const item of delta.tool_calls) {
            const index = Number(item.index ?? 0);
            const current = toolCalls.get(index) ?? {
              id: String(item.id ?? `call_${Date.now()}_${index}`),
              name: "",
              arguments: "",
            };
            if (item.id) current.id = String(item.id);
            if (item.function?.name) current.name += String(item.function.name);
            if (typeof item.function?.arguments === "string") {
              current.arguments += item.function.arguments;
            }
            toolCalls.set(index, current);
          }
        }
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armTimeout();
      buffer += decoder.decode(value, { stream: true }).replace(/\r/g, "");
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) consumeEvent(block);
    }
    if (buffer.trim()) consumeEvent(buffer);

    return {
      content,
      reasoning,
      toolCalls: [...toolCalls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, call]) => ({
          id: call.id || `call_${Date.now()}_${index}`,
          type: "function" as const,
          function: {
            name: call.name,
            arguments: call.arguments || "{}",
          },
        }))
        .filter((call) => Boolean(call.function.name)),
    };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** 连接测试：最小非流式请求，不消耗工具调用能力 */
export async function testOpenAIConnection(
  provider: ProviderConfig
): Promise<{ ok: boolean; message: string; durationMs: number }> {
  assertProviderNetwork(provider);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), provider.timeoutMs || 60000);
  const started = Date.now();

  try {
    const res = await fetch(chatCompletionsUrl(provider.baseURL), {
      method: "POST",
      headers: headersFor(provider),
      body: JSON.stringify({
        model: provider.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: controller.signal,
    });
    const durationMs = Date.now() - started;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        message: `模型返回 ${res.status}：${text.slice(0, 200)}`,
        durationMs,
      };
    }
    return { ok: true, message: "连接成功", durationMs };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error && err.name === "AbortError"
          ? `请求超时（${provider.timeoutMs}ms）`
          : err instanceof Error
            ? err.message
            : "连接失败",
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Anthropic Messages 协议                                             */
/* ------------------------------------------------------------------ */

type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

interface AnthropicStreamBlock {
  type: string;
  id: string;
  name: string;
  initialInput: unknown;
  text: string;
  thinking: string;
  partialJson: string;
}

export function anthropicMessagesUrl(baseURL: string): string {
  const base = trimBase(baseURL);
  return base.endsWith("/messages") ? base : `${base}/messages`;
}

function anthropicHeaders(provider: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": "2023-06-01",
  };
  if (provider.apiKey.trim()) headers["x-api-key"] = provider.apiKey.trim();
  return headers;
}

function textBlocks(content: string | null): AnthropicContentBlock[] {
  return content ? [{ type: "text", text: content }] : [];
}

function pushAnthropicMessage(
  out: AnthropicMessage[],
  role: "user" | "assistant",
  blocks: AnthropicContentBlock[]
): void {
  if (!blocks.length) return;
  const last = out[out.length - 1];
  if (last?.role === role) {
    const previous = Array.isArray(last.content)
      ? last.content
      : [{ type: "text" as const, text: last.content }];
    last.content = [...previous, ...blocks];
    return;
  }
  out.push({ role, content: blocks });
}

/**
 * OpenAI 兼容的聊天历史转成 Anthropic Messages。
 * system 抽到顶层的 system 字段；tool 消息转成 user 侧的 tool_result。
 */
export function toAnthropicMessages(messages: ChatMessage[]): {
  system: string;
  messages: AnthropicMessage[];
} {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];

  for (const message of messages) {
    const text = typeof message.content === "string" ? message.content : "";

    if (message.role === "system") {
      if (text.trim()) systemParts.push(text);
      continue;
    }

    if (message.role === "user") {
      pushAnthropicMessage(out, "user", textBlocks(text));
      continue;
    }

    if (message.role === "assistant") {
      const blocks: AnthropicContentBlock[] = textBlocks(text);
      for (const call of message.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = JSON.parse(call.function.arguments || "{}");
        } catch {
          input = {};
        }
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.function.name,
          input,
        });
      }
      pushAnthropicMessage(out, "assistant", blocks);
      continue;
    }

    if (message.role === "tool") {
      pushAnthropicMessage(out, "user", [
        {
          type: "tool_result",
          tool_use_id: String(message.tool_call_id ?? ""),
          content: text,
        },
      ]);
    }
  }

  return { system: systemParts.join("\n\n"), messages: out };
}

function anthropicBody(
  provider: ProviderConfig,
  messages: ChatMessage[],
  tools: AgentToolSpec[]
): Record<string, unknown> {
  const converted = toAnthropicMessages(messages);
  const body: Record<string, unknown> = {
    model: provider.model,
    max_tokens: provider.maxTokens,
    messages: converted.messages,
    // Anthropic 建议 temperature / top_p 二选一：topP 非 1 时优先 top_p。
    ...(provider.topP > 0 && provider.topP < 1
      ? { top_p: provider.topP }
      : { temperature: provider.temperature }),
  };
  if (converted.system) body.system = converted.system;
  if (tools.length) {
    body.tools = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }
  return body;
}

function anthropicMessageFromResponse(data: any, handlers?: StreamHandlers): StreamResult {
  let content = "";
  let reasoning = "";
  const toolCalls: ChatToolCall[] = [];

  for (const block of Array.isArray(data?.content) ? data.content : []) {
    if (block?.type === "text" && typeof block.text === "string") {
      content += block.text;
    } else if (block?.type === "thinking" && typeof block.thinking === "string") {
      reasoning += block.thinking;
    } else if (block?.type === "tool_use" && block.name) {
      toolCalls.push({
        id: String(block.id ?? `call_${toolCalls.length}`),
        type: "function",
        function: {
          name: String(block.name),
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }

  if (content) handlers?.onText?.(content);
  if (reasoning) handlers?.onThinking?.(reasoning);
  return { content, reasoning, toolCalls };
}

/**
 * Anthropic 原生 /v1/messages 流式对话。
 * 解析 text / thinking / tool_use 三类 content block。
 */
export async function streamAnthropicChat(
  provider: ProviderConfig,
  messages: ChatMessage[],
  tools: AgentToolSpec[],
  handlers: StreamHandlers,
  signal?: AbortSignal
): Promise<StreamResult> {
  assertProviderNetwork(provider);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const armTimeout = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), streamIdleTimeout(provider));
  };
  armTimeout();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);

  try {
    const res = await fetch(anthropicMessagesUrl(provider.baseURL), {
      method: "POST",
      headers: anthropicHeaders(provider),
      body: JSON.stringify({ ...anthropicBody(provider, messages, tools), stream: true }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`模型返回 ${res.status}：${text.slice(0, 300)}`);
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      return anthropicMessageFromResponse(await res.json(), handlers);
    }

    if (!res.body) throw new Error("模型没有返回可读取的流");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoning = "";
    const blocks = new Map<number, AnthropicStreamBlock>();

    const consumeEvent = (block: string) => {
      for (const line of block.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        const data = parseJson(payload);
        if (!data) continue;

        if (data.type === "error") {
          throw new Error(data.error?.message ?? "Anthropic 流式返回错误");
        }

        if (data.type === "content_block_start") {
          const index = Number(data.index ?? 0);
          const raw = data.content_block ?? {};
          const current: AnthropicStreamBlock = {
            type: String(raw.type ?? ""),
            id: String(raw.id ?? ""),
            name: String(raw.name ?? ""),
            initialInput: raw.input,
            text: "",
            thinking: "",
            partialJson: "",
          };
          blocks.set(index, current);

          if (current.type === "text" && typeof raw.text === "string" && raw.text) {
            current.text += raw.text;
            content += raw.text;
            handlers.onText?.(raw.text);
          }
          if (
            current.type === "thinking" &&
            typeof raw.thinking === "string" &&
            raw.thinking
          ) {
            current.thinking += raw.thinking;
            reasoning += raw.thinking;
            handlers.onThinking?.(raw.thinking);
          }
          continue;
        }

        if (data.type === "content_block_delta") {
          const current = blocks.get(Number(data.index ?? 0));
          if (!current) continue;
          const delta = data.delta ?? {};

          if (delta.type === "text_delta" && typeof delta.text === "string") {
            current.text += delta.text;
            content += delta.text;
            handlers.onText?.(delta.text);
          } else if (
            delta.type === "thinking_delta" &&
            typeof delta.thinking === "string"
          ) {
            current.thinking += delta.thinking;
            reasoning += delta.thinking;
            handlers.onThinking?.(delta.thinking);
          } else if (
            delta.type === "input_json_delta" &&
            typeof delta.partial_json === "string"
          ) {
            current.partialJson += delta.partial_json;
          }
        }
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armTimeout();
      buffer += decoder.decode(value, { stream: true }).replace(/\r/g, "");
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const block of chunks) consumeEvent(block);
    }
    if (buffer.trim()) consumeEvent(buffer);

    const toolCalls = [...blocks.entries()]
      .filter(([, block]) => block.type === "tool_use" && Boolean(block.name))
      .sort(([a], [b]) => a - b)
      .map(([index, block]) => ({
        id: block.id || `call_${index}`,
        type: "function" as const,
        function: {
          name: block.name,
          arguments:
            block.partialJson ||
            (block.initialInput !== undefined ? JSON.stringify(block.initialInput) : "{}"),
        },
      }));

    return { content, reasoning, toolCalls };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function testAnthropicConnection(
  provider: ProviderConfig
): Promise<{ ok: boolean; message: string; durationMs: number }> {
  assertProviderNetwork(provider);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), provider.timeoutMs || 60000);
  const started = Date.now();

  try {
    const res = await fetch(anthropicMessagesUrl(provider.baseURL), {
      method: "POST",
      headers: anthropicHeaders(provider),
      body: JSON.stringify({
        model: provider.model,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
      signal: controller.signal,
    });
    const durationMs = Date.now() - started;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        message: `模型返回 ${res.status}：${text.slice(0, 200)}`,
        durationMs,
      };
    }
    return { ok: true, message: "连接成功", durationMs };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error && err.name === "AbortError"
          ? `请求超时（${provider.timeoutMs}ms）`
          : err instanceof Error
            ? err.message
            : "连接失败",
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function streamChat(
  provider: ProviderConfig,
  messages: ChatMessage[],
  tools: AgentToolSpec[],
  handlers: StreamHandlers,
  signal?: AbortSignal
): Promise<StreamResult> {
  return provider.protocol === "anthropic"
    ? streamAnthropicChat(provider, messages, tools, handlers, signal)
    : streamOpenAIChat(provider, messages, tools, handlers, signal);
}

export interface CompleteTextOptions {
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** 关闭思考链，避免短输出被推理 token 占满。 */
  disableReasoning?: boolean;
}

/**
 * 一次性非流式文本补全。
 * 用于会话标题总结等短输出场景，不注册工具，也不复用对话的超大 maxTokens。
 */
export async function completeChatText(
  provider: ProviderConfig,
  messages: ChatMessage[],
  options: CompleteTextOptions = {}
): Promise<string> {
  assertProviderNetwork(provider);
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? Math.min(provider.timeoutMs || 60_000, 12_000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (provider.protocol === "anthropic") {
      const converted = toAnthropicMessages(messages);
      const body: Record<string, unknown> = {
        model: provider.model,
        max_tokens: options.maxTokens ?? 64,
        temperature: options.temperature ?? 0.2,
        messages: converted.messages,
      };
      if (converted.system) body.system = converted.system;
      const res = await fetch(anthropicMessagesUrl(provider.baseURL), {
        method: "POST",
        headers: anthropicHeaders(provider),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`模型返回 ${res.status}：${text.slice(0, 300)}`);
      }
      const data: any = await res.json();
      return (Array.isArray(data?.content) ? data.content : [])
        .filter((block: any) => block?.type === "text" && typeof block.text === "string")
        .map((block: any) => block.text)
        .join("")
        .trim();
    }

    const body: Record<string, unknown> = {
      model: provider.model,
      messages,
      max_tokens: options.maxTokens ?? 64,
      temperature: options.temperature ?? 0.2,
      stream: false,
    };
    if (options.disableReasoning) body.reasoning_effort = "none";
    const res = await fetch(chatCompletionsUrl(provider.baseURL), {
      method: "POST",
      headers: headersFor(provider),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`模型返回 ${res.status}：${text.slice(0, 300)}`);
    }
    const data: any = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
      return content
        .filter((part: any) => part?.type === "text" && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("")
        .trim();
    }
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export function testProviderConnection(
  provider: ProviderConfig
): Promise<{ ok: boolean; message: string; durationMs: number }> {
  return provider.protocol === "anthropic"
    ? testAnthropicConnection(provider)
    : testOpenAIConnection(provider);
}
