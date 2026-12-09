import { readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { workspaceRoot } from "../config/paths";
import type { ChatMessage } from "./modelClient";

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".json", ".jsonl", ".csv", ".tsv", ".log",
  ".yml", ".yaml", ".toml", ".ini", ".xml", ".html", ".htm", ".css",
  ".js", ".jsx", ".ts", ".tsx", ".py", ".go", ".rs", ".java", ".kt",
  ".sh", ".sql", ".env",
]);

const MAX_FILE_CHARS = 12_000;
const MAX_TOTAL_CHARS = 30_000;

interface FoundAttachment {
  name: string;
  rel?: string;
}

function isTextAttachment(name: string): boolean {
  return TEXT_EXTENSIONS.has(extname(name).toLowerCase());
}

function parseAttachmentNames(text: string): FoundAttachment[] {
  const found: FoundAttachment[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(/^📎 (.+)$/gm)) {
    const name = match[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    found.push({ name });
  }

  // 兼容旧消息：早先的正文直接附带工作区路径。
  for (const match of text.matchAll(/^- (.+?)：[^\n（]*（工作区 ([^）\n]+)）/gm)) {
    const name = match[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    found.push({ name, rel: match[2].trim() });
  }

  return found;
}

/** 上传文件名会追加随机后缀，因此按“原文件名 + 后缀”匹配，再取最新的一份。 */
async function resolveUploadedFile(name: string): Promise<string | undefined> {
  const uploads = join(resolve(workspaceRoot()), "uploads");
  let entries: string[];
  try {
    entries = await readdir(uploads);
  } catch {
    return undefined;
  }

  const safeName = basename(name);
  const ext = extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length);
  const candidates = entries.filter((file) => {
    const lower = file.toLowerCase();
    const fileExt = extname(file).toLowerCase();
    if (fileExt !== ext.toLowerCase()) return false;
    return lower === safeName.toLowerCase() || lower.startsWith(`${stem.toLowerCase()}-`);
  });

  let newest: { file: string; time: number } | undefined;
  for (const file of candidates) {
    try {
      const info = await stat(join(uploads, file));
      if (!newest || info.mtimeMs > newest.time) newest = { file, time: info.mtimeMs };
    } catch {
      // 忽略在解析过程中被删除的文件
    }
  }
  return newest ? `uploads/${newest.file}` : undefined;
}

/** 把附件正文与真实工作区路径并入最后一条用户消息，模型无需额外调用工具即可读取。 */
export async function expandTextAttachments(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const lastUser = [...messages].reverse().find((message) => message.role === "user");
  if (!lastUser || typeof lastUser.content !== "string") return messages;

  const attachments = parseAttachmentNames(lastUser.content);
  if (!attachments.length) return messages;

  const root = resolve(workspaceRoot());
  const resolvedLines: string[] = [];
  const blocks: string[] = [];
  let total = 0;

  for (const item of attachments) {
    const rel = item.rel ?? await resolveUploadedFile(item.name);
    if (!rel) {
      resolvedLines.push(`- ${item.name}：未在工作区 uploads/ 找到对应文件`);
      continue;
    }

    const absolute = resolve(root, rel);
    if (absolute !== root && !absolute.startsWith(root + sep)) continue;
    resolvedLines.push(`- ${item.name}：${absolute}`);

    if (!isTextAttachment(item.name) || total >= MAX_TOTAL_CHARS) continue;
    try {
      const info = await stat(absolute);
      if (!info.isFile() || info.size > 2 * 1024 * 1024) continue;
      let content = await readFile(absolute, "utf8");
      if (content.length > MAX_FILE_CHARS) content = `${content.slice(0, MAX_FILE_CHARS)}\n…（内容已截断）`;
      if (total + content.length > MAX_TOTAL_CHARS) {
        content = content.slice(0, Math.max(0, MAX_TOTAL_CHARS - total));
      }
      if (!content.trim()) continue;
      total += content.length;
      blocks.push(`【附件内容：${item.name}】\n${content}\n【附件内容结束】`);
    } catch {
      // 非文本或读取失败时保留路径说明，交给对应文件工具处理。
    }
  }

  const suffix = [
    resolvedLines.length ? ["附件（已保存到工作区，可用文件工具读取）：", ...resolvedLines].join("\n") : "",
    ...blocks,
  ].filter(Boolean).join("\n\n");

  if (!suffix) return messages;
  return messages.map((message) =>
    message === lastUser
      ? { ...message, content: `${lastUser.content}\n\n${suffix}` }
      : message
  );
}
