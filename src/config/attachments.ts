import { apiFetch } from "../desktop/endpoint";

/** 已上传到工作区 uploads/ 的对话附件 */
export interface AttachmentView {
  name: string;
  file: string;
  path: string;
  size: number;
  type: string;
  download: string;
}

interface AttachmentResponse {
  files?: AttachmentView[];
  error?: string;
}

/** 上传选中的本地文件；失败时返回可展示的错误 */
export async function uploadAttachments(files: File[]): Promise<AttachmentView[]> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  const res = await apiFetch("/api/attachments", { method: "POST", body: form });
  const body = (await res.json().catch(() => ({}) as AttachmentResponse)) as AttachmentResponse;
  if (!res.ok) throw new Error(body.error || `上传失败（${res.status}）`);
  return body.files ?? [];
}

/** 用于消息正文的轻量附件标记；服务端会解析标记并把真实路径与正文交给模型 */
export function attachmentPrompt(attachments: AttachmentView[]): string {
  if (!attachments.length) return "";
  return attachments.map((item) => `📎 ${item.name}`).join("\n");
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
