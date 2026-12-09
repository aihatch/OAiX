import { completeChatText } from "./modelClient";
import type { ProviderConfig } from "../persistence/providerStore";

const MAX_GENERATED_TITLE = 18;

/**
 * 清理模型返回的标题：只保留第一行，去掉“标题：”、引号、Markdown 与句末标点，
 * 避免模型偶尔附加解释或把整句原样返回时污染侧栏。
 */
export function sanitizeGeneratedTitle(value: string): string {
  let title = String(value ?? "")
    .split(/\r?\n/)[0]
    .replace(/```[^`]*```/g, "")
    .replace(/[*_`~#>]/g, "")
    .replace(/^(会话标题|标题|title)\s*[:：]\s*/i, "")
    .replace(/^[“”"'‘’「」『』]+|[“”"'‘’「」『』]+$/g, "")
    .replace(/^[，、：:；;\s]+|[。！？!?，、：:；;\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // 模型有时会返回“用户希望……”这类说明，而不是标题；去掉常见转述前缀。
  title = title.replace(/^(用户|用户希望|这个任务|该任务)\s*(想要|希望|要求|是)?\s*[:：]?\s*/i, "");
  title = title.replace(/^(请|麻烦|帮我|帮忙)\s*/, "");
  if (title.length > MAX_GENERATED_TITLE) {
    title = `${title.slice(0, MAX_GENERATED_TITLE).replace(/[，、：:；;、\s]+$/g, "")}…`;
  }
  return title.length >= 2 ? title : "";
}

/**
 * 根据用户任务生成短标题。
 * 只使用任务文本作为输入，在对话开始阶段并发生成，避免阻塞首轮回复；
 * 标题生成失败时由调用方保留本地兜底标题。
 */
export async function summarizeThreadTitle(
  provider: ProviderConfig,
  userText: string,
  assistantText = ""
): Promise<string> {
  const task = String(userText ?? "").trim().slice(0, 1600);
  if (!task) return "";

  const context = assistantText.trim().slice(0, 900);
  const raw = await completeChatText(
    provider,
    [
      {
        role: "system",
        content:
          "你是会话标题助手。请根据用户的任务和首轮回复，提炼任务目标或主题，生成一个 4–14 个汉字的短标题。标题要概括任务，不要照抄用户原句，不要包含“请、帮我、麻烦、我想”等口语，不要出现斜杠命令、引号、标点、序号或解释。只输出标题本身。",
      },
      {
        role: "user",
        content: `用户任务：${task}${context ? `\n\n助手首轮回复：${context}` : ""}`,
      },
    ],
    { maxTokens: 80, temperature: 0.2, timeoutMs: 20000, disableReasoning: true }
  );

  return sanitizeGeneratedTitle(raw);
}
