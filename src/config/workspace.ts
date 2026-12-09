import { apiFetch } from "../desktop/endpoint";

export interface WorkspaceEntry {
  name: string;
  path: string;
  type: "dir" | "file" | "link";
  size: number;
  modifiedAt: string;
}

export interface WorkspaceListing {
  root: string;
  path: string;
  parent: string | null;
  breadcrumbs: Array<{ name: string; path: string }>;
  entries: WorkspaceEntry[];
}

export interface WorkspaceFile {
  name: string;
  path: string;
  size: number;
  content: string;
}

export interface WorkspaceFileWriteResult {
  ok: boolean;
  path: string;
  size: number;
  backup: string | null;
}

export interface WorkspaceVersion {
  id: string;
  path: string;
  createdAt: string;
  size: number;
}

async function readJson(res: Response): Promise<any> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

export async function fetchWorkspace(path = ""): Promise<WorkspaceListing> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  return readJson(await apiFetch(`/api/workspace${query}`));
}

export async function readWorkspaceFile(path: string): Promise<WorkspaceFile> {
  return readJson(
    await apiFetch(`/api/workspace/file?path=${encodeURIComponent(path)}`)
  );
}

export async function writeWorkspaceFile(
  path: string,
  content: string
): Promise<WorkspaceFileWriteResult> {
  return readJson(
    await apiFetch("/api/workspace/file", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    })
  );
}

export async function createWorkspaceFolder(
  path: string,
  name: string
): Promise<{ ok: boolean; path: string }> {
  return readJson(
    await apiFetch("/api/workspace/folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, name }),
    })
  );
}

export async function uploadWorkspaceFile(
  path: string,
  file: File
): Promise<{ ok: boolean; path: string }> {
  const form = new FormData();
  form.append("path", path);
  form.append("file", file);
  return readJson(await apiFetch("/api/workspace/upload", { method: "POST", body: form }));
}

export async function renameWorkspacePath(
  path: string,
  name: string
): Promise<{ ok: boolean; path: string }> {
  return readJson(
    await apiFetch("/api/workspace", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, name }),
    })
  );
}

export async function deleteWorkspacePath(path: string): Promise<{ ok: boolean; path: string }> {
  return readJson(
    await apiFetch(`/api/workspace?path=${encodeURIComponent(path)}`, { method: "DELETE" })
  );
}

export async function readWorkspaceImage(path: string): Promise<string> {
  const res = await apiFetch(`/api/workspace/image?path=${encodeURIComponent(path)}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `图片预览失败（${res.status}）`);
  }
  return URL.createObjectURL(await res.blob());
}

export async function downloadWorkspaceFile(path: string, name?: string): Promise<void> {
  const res = await apiFetch(
    `/api/workspace/download?path=${encodeURIComponent(path)}`
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `下载失败（${res.status}）`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const filename = name || (encoded ? decodeURIComponent(encoded) : path.split("/").pop() || "download");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function formatModifiedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export async function fetchWorkspaceHistory(path: string): Promise<WorkspaceVersion[]> {
  const data = await readJson(
    await apiFetch(`/api/workspace/history?path=${encodeURIComponent(path)}`)
  );
  return data.versions ?? [];
}

export async function restoreWorkspaceVersion(
  path: string,
  versionId: string
): Promise<{ ok: boolean; path: string }> {
  return readJson(
    await apiFetch("/api/workspace/history/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, id: versionId }),
    })
  );
}
