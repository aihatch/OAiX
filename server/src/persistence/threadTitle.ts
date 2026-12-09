const MAX_TITLE = 20;

/**
 * 从首条用户消息推导会话标题：
 * - 去掉代码围栏、Markdown 标记与多余空白；
 * - 带斜杠命令时优先保留命令后的任务描述，描述太短才回退到命令本身；
 * - 去掉“请帮我 / 麻烦你 / 我想让你”等请求前缀；
 * - 取第一个完整句子，不把整段提示词硬塞进侧栏。
 * 模型标题不可用时，这个兜底也必须尽量像任务摘要，而不是原句截断。
 */
export function deriveThreadTitle(input: string): string {
  let text = String(input ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/[*_~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const command = text.match(/^\/([a-z][a-z0-9-]{1,47})\s*(.*)$/i);
  if (command) {
    const rest = command[2].trim();
    text = rest.length >= 6 ? rest : `/${command[1]}`;
  }

  text = text
    .replace(/^(麻烦|请|劳驾)\s*(你|您)?\s*(帮我|帮忙|给我|替我)?\s*/i, "")
    .replace(/^(我|俺)\s*(想|需要|希望)\s*(你|您)?\s*(帮我|帮忙|给我|替我)?\s*/i, "")
    .replace(/^(能否|可以|能不能|可不可以)\s*(帮我|帮忙|给我|替我)?\s*/i, "")
    .replace(/[，,]\s*(谢谢|多谢)\s*$/i, "")
    .trim();

  const sentence = text.split(/[。！？!?\n]/)[0]?.trim() || text;
  const cleaned = sentence.replace(/^[，、：:；;\s]+|[，、：:；;，\s]+$/g, "");
  if (!cleaned) return "新会话";
  return cleaned.length > MAX_TITLE ? `${cleaned.slice(0, MAX_TITLE)}…` : cleaned;
}
