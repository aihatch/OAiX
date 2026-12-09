import { Hono } from "hono";
import {
  copyFile,
  chmod,
  lstat,
  mkdir,
  readFile as readTextFile,
  readdir,
  rename,
  rm,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { displayPath, workspaceRoot } from "../config/paths";

/**
 * 文件空间：只暴露 OAiX 工作区，不接受任意绝对路径。
 * 页面浏览属于用户主动操作，读列表/预览按 R0 处理；写入只允许在工作区内创建文件夹。
 */
export const workspaceRoute = new Hono();

const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_EDIT_BYTES = 512 * 1024;
const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function safeName(input: unknown): string {
  const name = String(input ?? "").trim();
  if (!name || name === "." || name === ".." || /[\\/]/.test(name) || name.includes("\0")) {
    throw new WorkspaceError("文件名称不合法");
  }
  return name;
}

function displayRoot(root: string): string {
  return displayPath(root);
}

class WorkspaceError extends Error {
  status: 400 | 403 | 404 | 409;
  constructor(message: string, status: 400 | 403 | 404 | 409 = 400) {
    super(message);
    this.status = status;
  }
}

function fromError(c: { json: (body: unknown, status?: any) => Response }, err: unknown) {
  if (err instanceof WorkspaceError) return c.json({ error: err.message }, err.status);
  return c.json(
    { error: err instanceof Error ? err.message : "工作区操作失败" },
    500
  );
}

/** 词法层校验：把相对路径钉死在 root 内。 */
function lexicalPath(root: string, input: unknown): { abs: string; rel: string } {
  const raw = String(input ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .trim();
  if (raw.includes("\0")) throw new WorkspaceError("路径不合法");
  const abs = resolve(root, raw);
  const rel = relative(root, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new WorkspaceError("路径超出工作区", 403);
  }
  return { abs, rel: rel.split(sep).join("/") };
}

/** 符号链接层校验：realpath 之后仍必须在工作区内。 */
async function safePath(root: string, input: unknown): Promise<{ abs: string; rel: string }> {
  const lexical = lexicalPath(root, input);
  const realRoot = await realpath(root);
  let realTarget: string;
  try {
    realTarget = await realpath(lexical.abs);
  } catch {
    throw new WorkspaceError("路径不存在", 404);
  }
  if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${sep}`)) {
    throw new WorkspaceError("路径超出工作区", 403);
  }
  return { abs: realTarget, rel: lexical.rel };
}

async function ensureRoot(): Promise<string> {
  const root = workspaceRoot();
  await mkdir(root, { recursive: true });
  return root;
}

function breadcrumbsFor(rel: string): Array<{ name: string; path: string }> {
  const segments = rel ? rel.split("/").filter(Boolean) : [];
  return [
    { name: "工作区", path: "" },
    ...segments.map((segment, index) => ({
      name: segment,
      path: segments.slice(0, index + 1).join("/"),
    })),
  ];
}

type FileVersion = {
  id: string;
  path: string;
  createdAt: string;
  size: number;
};

function backupDirs(root: string) {
  const backups = join(root, ".oaix", "backups");
  return { backups, meta: join(backups, ".meta") };
}

function normalizedRelative(input: string): string {
  return input.replace(/\\/g, "/").replace(/^\/+/, "");
}

/** 覆盖前备份当前文件，并为备份写入原始路径索引。 */
async function backupWorkspaceFile(root: string, abs: string, rel: string): Promise<string> {
  const { backups, meta } = backupDirs(root);
  await mkdir(backups, { recursive: true });
  await mkdir(meta, { recursive: true });
  const name = basename(abs) || "file";
  let stamp = Date.now();
  let id = `${stamp}-${name}`;
  while (true) {
    try {
      await lstat(join(backups, id));
      stamp += 1;
      id = `${stamp}-${name}`;
    } catch {
      break;
    }
  }
  const target = join(backups, id);
  await copyFile(abs, target);
  const stats = await lstat(target);
  await writeFile(
    join(meta, `${id}.json`),
    JSON.stringify({ id, path: rel, createdAt: stamp, size: stats.size }, null, 2),
    "utf8"
  );
  return id;
}

async function listWorkspaceVersions(root: string, rel: string): Promise<FileVersion[]> {
  const { backups, meta } = backupDirs(root);
  let names: string[] = [];
  try {
    names = await readdir(meta);
  } catch {
    return [];
  }
  const versions: FileVersion[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const raw = await readTextFile(join(meta, name), "utf8");
      const record = JSON.parse(raw) as { id?: string; path?: string; createdAt?: number; size?: number };
      const id = String(record.id ?? "");
      if (basename(id) !== id || normalizedRelative(String(record.path ?? "")) !== rel) continue;
      const stats = await lstat(join(backups, id));
      if (!stats.isFile()) continue;
      versions.push({
        id,
        path: rel,
        createdAt: new Date(Number(record.createdAt) || stats.mtimeMs).toISOString(),
        size: stats.size,
      });
    } catch {
      /* 单个损坏索引不影响其它历史版本 */
    }
  }
  return versions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

workspaceRoute.get("/api/workspace", async (c) => {
  try {
    const root = await ensureRoot();
    const target = await safePath(root, c.req.query("path"));
    const dirents = await readdir(target.abs, { withFileTypes: true });
    const entries = [];

    for (const dirent of dirents) {
      if (dirent.name.startsWith(".")) continue;
      const abs = join(target.abs, dirent.name);
      try {
        const stats = await lstat(abs);
        entries.push({
          name: dirent.name,
          path: target.rel ? `${target.rel}/${dirent.name}` : dirent.name,
          type: dirent.isDirectory()
            ? "dir"
            : dirent.isSymbolicLink()
              ? "link"
              : "file",
          size: stats.size,
          modifiedAt: stats.mtime.toISOString(),
        });
      } catch {
        /* 单个文件无权限/已删除时跳过，不阻断整个目录 */
      }
    }

    entries.sort((a, b) => {
      if (a.type === "dir" && b.type !== "dir") return -1;
      if (a.type !== "dir" && b.type === "dir") return 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });

    return c.json({
      root: displayRoot(root),
      path: target.rel,
      parent: target.rel ? target.rel.split("/").slice(0, -1).join("/") : null,
      breadcrumbs: breadcrumbsFor(target.rel),
      entries,
    });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.get("/api/workspace/file", async (c) => {
  try {
    const root = await ensureRoot();
    const target = await safePath(root, c.req.query("path"));
    const stats = await lstat(target.abs);
    if (!stats.isFile()) throw new WorkspaceError("只能预览文件", 400);
    if (stats.size > MAX_PREVIEW_BYTES) {
      throw new WorkspaceError(`文件超过 ${MAX_PREVIEW_BYTES / 1024}KB，暂不预览`, 400);
    }
    const content = await readTextFile(target.abs);
    if (content.includes(0)) {
      throw new WorkspaceError("二进制文件暂不支持预览", 400);
    }
    return c.json({
      name: target.rel.split("/").pop() ?? target.rel,
      path: target.rel,
      size: stats.size,
      content: content.toString("utf8"),
    });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.put("/api/workspace/file", async (c) => {
  try {
    const root = await ensureRoot();
    const body = (await c.req.json().catch(() => ({}))) as { path?: string; content?: string };
    const target = await safePath(root, body.path);
    if (!target.rel) throw new WorkspaceError("不能覆盖工作区根目录", 400);
    const stats = await lstat(target.abs);
    if (!stats.isFile()) throw new WorkspaceError("只能编辑文件", 400);
    if (stats.size > MAX_EDIT_BYTES) {
      throw new WorkspaceError(`文件超过 ${MAX_EDIT_BYTES / 1024}KB，暂不编辑`, 400);
    }
    if (typeof body.content !== "string") throw new WorkspaceError("缺少文件内容");
    if (body.content.includes("\0")) throw new WorkspaceError("二进制文件暂不支持编辑");
    if (Buffer.byteLength(body.content, "utf8") > MAX_EDIT_BYTES) {
      throw new WorkspaceError(`文件超过 ${MAX_EDIT_BYTES / 1024}KB，暂不编辑`, 400);
    }
    const previous = await readTextFile(target.abs, "utf8");
    if (previous === body.content) {
      return c.json({ ok: true, path: target.rel, size: stats.size, backup: null });
    }
    const backup = await backupWorkspaceFile(root, target.abs, target.rel);
    await writeFile(target.abs, body.content, "utf8");
    await chmod(target.abs, stats.mode);
    const next = await lstat(target.abs);
    return c.json({ ok: true, path: target.rel, size: next.size, backup });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.get("/api/workspace/image", async (c) => {
  try {
    const root = await ensureRoot();
    const target = await safePath(root, c.req.query("path"));
    const stats = await lstat(target.abs);
    if (!stats.isFile()) throw new WorkspaceError("只能预览图片", 400);
    if (stats.size > MAX_IMAGE_BYTES) {
      throw new WorkspaceError(`图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB，暂不预览`, 400);
    }
    const ext = extname(target.abs).toLowerCase();
    const types: Record<string, string> = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".gif": "image/gif",
      ".webp": "image/webp",
      ".heic": "image/heic",
      ".bmp": "image/bmp",
    };
    const type = types[ext];
    if (!type) throw new WorkspaceError("该文件不是支持的图片格式", 400);
    const data = await readTextFile(target.abs);
    return c.body(new Uint8Array(data), 200, {
      "Content-Type": type,
      "Content-Length": String(data.length),
      "Content-Disposition": `inline; filename="${encodeURIComponent(target.rel.split("/").pop() ?? "image")}"`,
      "Cache-Control": "no-store",
    });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.get("/api/workspace/download", async (c) => {
  try {
    const root = await ensureRoot();
    const target = await safePath(root, c.req.query("path"));
    const stats = await lstat(target.abs);
    if (!stats.isFile()) throw new WorkspaceError("只能下载文件", 400);
    const name = target.rel.split("/").pop() ?? "download";
    const mime: Record<string, string> = {
      ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ".pdf": "application/pdf",
      ".mov": "video/quicktime",
      ".mp4": "video/mp4",
      ".html": "text/html; charset=utf-8",
      ".txt": "text/plain; charset=utf-8",
      ".md": "text/markdown; charset=utf-8",
      ".csv": "text/csv; charset=utf-8",
      ".json": "application/json; charset=utf-8",
    };
    const type = mime[extname(name).toLowerCase()] ?? "application/octet-stream";
    const data = await readTextFile(target.abs);
    return c.body(new Uint8Array(data), 200, {
      "Content-Type": type,
      "Content-Length": String(data.length),
      "Content-Disposition": `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.get("/api/workspace/history", async (c) => {
  try {
    const root = await ensureRoot();
    const target = await safePath(root, c.req.query("path"));
    if (!target.rel) throw new WorkspaceError("不能查询工作区根目录的历史版本", 400);
    const stats = await lstat(target.abs);
    if (!stats.isFile()) throw new WorkspaceError("只能查询文件的历史版本", 400);
    return c.json({ versions: await listWorkspaceVersions(root, target.rel) });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.post("/api/workspace/history/restore", async (c) => {
  try {
    const root = await ensureRoot();
    const body = (await c.req.json().catch(() => ({}))) as { path?: string; id?: string };
    const target = await safePath(root, body.path);
    if (!target.rel) throw new WorkspaceError("不能恢复工作区根目录", 400);
    const stats = await lstat(target.abs);
    if (!stats.isFile()) throw new WorkspaceError("只能恢复文件的历史版本", 400);

    const id = String(body.id ?? "");
    if (basename(id) !== id || !id || id.startsWith(".")) {
      throw new WorkspaceError("历史版本标识不合法");
    }
    const { backups, meta } = backupDirs(root);
    const record = JSON.parse(
      await readTextFile(join(meta, `${id}.json`), "utf8")
    ) as { path?: string };
    if (normalizedRelative(String(record.path ?? "")) !== target.rel) {
      throw new WorkspaceError("该历史版本不属于当前文件", 403);
    }
    const source = join(backups, id);
    const sourceStats = await lstat(source);
    if (!sourceStats.isFile()) throw new WorkspaceError("历史版本不存在", 404);

    const currentBackup = await backupWorkspaceFile(root, target.abs, target.rel);
    const temp = join(root, ".oaix", `.restore-${Date.now().toString(36)}`);
    await copyFile(source, temp);
    await rename(temp, target.abs);
    return c.json({ ok: true, path: target.rel, backup: currentBackup });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.post("/api/workspace/folder", async (c) => {
  try {
    const root = await ensureRoot();
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      name?: string;
    };
    const parent = lexicalPath(root, body.path);
    await safePath(root, body.path);
    const name = String(body.name ?? "").trim();
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
      throw new WorkspaceError("文件夹名称不合法");
    }
    const target = lexicalPath(root, join(parent.rel, name));
    if (!target.rel || target.rel.startsWith("..")) {
      throw new WorkspaceError("路径超出工作区", 403);
    }
    try {
      await mkdir(target.abs);
    } catch (err: any) {
      if (err?.code === "EEXIST") throw new WorkspaceError("同名文件或文件夹已存在", 409);
      throw err;
    }
    return c.json({ ok: true, path: target.rel }, 201);
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.post("/api/workspace/upload", async (c) => {
  try {
    const root = await ensureRoot();
    const form = await c.req.formData();
    const path = String(form.get("path") ?? "");
    const target = await safePath(root, path);
    if (!(await lstat(target.abs)).isDirectory()) throw new WorkspaceError("只能上传到文件夹", 400);
    const file = form.get("file");
    if (!(file instanceof File)) throw new WorkspaceError("缺少上传文件");
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new WorkspaceError(`单个文件不能超过 ${MAX_UPLOAD_BYTES / 1024 / 1024}MB`, 400);
    }
    const name = safeName(file.name);
    const dest = lexicalPath(root, join(target.rel, name));
    if (!dest.rel || dest.rel.startsWith("..")) throw new WorkspaceError("路径超出工作区", 403);
    try {
      await writeFile(dest.abs, Buffer.from(await file.arrayBuffer()), { flag: "wx" });
    } catch (err: any) {
      if (err?.code === "EEXIST") throw new WorkspaceError("同名文件已存在", 409);
      throw err;
    }
    return c.json({ ok: true, path: dest.rel }, 201);
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.patch("/api/workspace", async (c) => {
  try {
    const root = await ensureRoot();
    const body = (await c.req.json().catch(() => ({}))) as { path?: string; name?: string };
    const source = await safePath(root, body.path);
    if (!source.rel) throw new WorkspaceError("不能重命名工作区根目录", 400);
    const name = safeName(body.name);
    const dest = lexicalPath(root, join(source.rel.split("/").slice(0, -1).join("/"), name));
    if (!dest.rel || dest.rel.startsWith("..")) throw new WorkspaceError("路径超出工作区", 403);
    try {
      await lstat(dest.abs);
      throw new WorkspaceError("同名文件或文件夹已存在", 409);
    } catch (err: any) {
      if (err instanceof WorkspaceError) throw err;
      if (err?.code !== "ENOENT") throw err;
    }
    await rename(source.abs, dest.abs);
    return c.json({ ok: true, path: dest.rel });
  } catch (err) {
    return fromError(c, err);
  }
});

workspaceRoute.delete("/api/workspace", async (c) => {
  try {
    const root = await ensureRoot();
    const target = await safePath(root, c.req.query("path"));
    if (!target.rel) throw new WorkspaceError("不能删除工作区根目录", 400);
    const stats = await lstat(target.abs);
    if (stats.isSymbolicLink()) await unlink(target.abs);
    else if (stats.isDirectory()) await rm(target.abs, { recursive: true, force: false });
    else await unlink(target.abs);
    return c.json({ ok: true, path: target.rel });
  } catch (err) {
    return fromError(c, err);
  }
});
