import { Hono } from "hono";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { displayPath, workspaceRoot } from "../config/paths";

/**
 * 对话附件：WebView 读取用户通过系统文件选择器选中的文件，
 * 以 multipart 上传到工作区 uploads/，后续由 Agent 的文件工具读取。
 */
export const attachmentsRoute = new Hono();

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_FILES = 6;

function safeName(raw: string): string {
  const base = basename(raw || "附件").replace(/[/\\:*?"<>|\u0000-\u001f]/g, "_");
  return base.trim().slice(0, 120) || "附件";
}

attachmentsRoute.post("/api/attachments", async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "附件格式不正确" }, 400);
  const files = form
    .getAll("files")
    .filter((entry) => typeof entry !== "string") as unknown as Array<{
    name: string;
    size: number;
    type: string;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }>;
  if (!files.length) return c.json({ error: "没有收到文件" }, 400);
  if (files.length > MAX_FILES) {
    return c.json({ error: `一次最多添加 ${MAX_FILES} 个附件` }, 400);
  }

  const root = workspaceRoot();
  const uploadDir = join(root, "uploads");
  await mkdir(uploadDir, { recursive: true });
  const stamp = Date.now().toString(36);
  const saved: Array<{
    name: string;
    file: string;
    path: string;
    size: number;
    type: string;
    download: string;
  }> = [];

  for (const [index, file] of files.entries()) {
    if (file.size > MAX_BYTES) {
      return c.json({ error: `附件「${file.name}」超过 30MB` }, 413);
    }
    const name = safeName(file.name);
    const extIndex = name.lastIndexOf(".");
    const stem = extIndex > 0 ? name.slice(0, extIndex) : name;
    const ext = extIndex > 0 ? name.slice(extIndex) : "";
    const stored = `${stem}-${stamp}-${index}${ext}`;
    const abs = join(uploadDir, stored);
    const buffer = Buffer.from(await file.arrayBuffer());
    await writeFile(abs, buffer);
    const rel = `uploads/${stored}`;
    saved.push({
      name,
      file: rel,
      path: displayPath(abs),
      size: buffer.byteLength,
      type: file.type || "application/octet-stream",
      download: `/api/workspace/download?path=${encodeURIComponent(rel)}`,
    });
  }

  return c.json({ files: saved, root: displayPath(root) });
});
