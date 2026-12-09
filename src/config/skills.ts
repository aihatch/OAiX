import { apiFetch } from "../desktop/endpoint";

export interface SkillDependency {
  id: "ffmpeg";
  title: string;
  satisfied: boolean;
  detail: string;
  downloadBytes: number;
  installBytes: number;
}

/** 技能视图（与后端 /api/skills 返回对齐） */
export interface SkillView {
  name: string;
  title: string;
  description: string;
  source: string;
  enabled: boolean;
  version: string;
  removable: boolean;
  defaultEnabled: boolean;
  dependencies: SkillDependency[];
}

export type MarketCategory = "office" | "system" | "media" | "dev";

export interface MarketSkillView {
  id: string;
  name: string;
  title: string;
  description: string;
  category: MarketCategory;
  icon: "book" | "file" | "code" | "grid" | "mic" | "terminal" | "panel";
  version: string;
  author: string;
  permissions: string[];
  tags: string[];
}

/** 拉取官方精选技能市场目录 */
export async function fetchMarketSkills(): Promise<MarketSkillView[]> {
  const res = await apiFetch("/api/skills/market");
  const body = (await res.json().catch(() => ({}))) as { skills?: MarketSkillView[]; error?: string };
  if (!res.ok) throw new Error(body.error || "读取技能市场失败");
  return body.skills ?? [];
}

/** 安装或更新一个市场技能；返回写入后的技能视图 */
export async function installMarketSkill(id: string): Promise<{ skill: SkillView; message: string }> {
  const res = await apiFetch(`/api/skills/market/${encodeURIComponent(id)}/install`, { method: "POST" });
  const body = (await res.json().catch(() => ({}))) as {
    skill?: SkillView;
    message?: string;
    error?: string;
  };
  if (!res.ok || !body.skill) throw new Error(body.error || "技能安装失败");
  return { skill: body.skill, message: body.message || "技能已安装" };
}

/** 拉取技能列表 */
export async function fetchSkills(): Promise<SkillView[]> {
  const res = await apiFetch("/api/skills");
  if (!res.ok) throw new Error(`skills ${res.status}`);
  return (await res.json()) as SkillView[];
}

/** 切换技能启用状态，返回更新后的技能 */
export async function toggleSkill(name: string, enabled: boolean): Promise<SkillView> {
  const res = await apiFetch(`/api/skills/${encodeURIComponent(name)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) throw new Error(`toggle skill ${res.status}`);
  return (await res.json()) as SkillView;
}

/** 从本地文件夹导入技能：文件先上传到本地引擎，再写入 data/skills */
export async function importSkillFolder(files: File[]): Promise<{ skill: SkillView; files: number }> {
  if (!files.length) throw new Error("没有选择技能文件");
  const form = new FormData();
  const paths = files.map(
    (file) => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
  );
  const root = paths[0]?.includes("/") ? paths[0].split("/")[0] : "skill";
  files.forEach((file, index) => form.append("files", file, paths[index]));
  form.append("paths", JSON.stringify(paths));
  form.append("root", root);
  const res = await apiFetch("/api/skills/import", { method: "POST", body: form });
  const body = (await res.json().catch(() => ({}))) as {
    skill?: SkillView;
    files?: number;
    error?: string;
  };
  if (!res.ok || !body.skill) throw new Error(body.error || "技能导入失败");
  return { skill: body.skill, files: body.files ?? files.length };
}

/** 桌面端用原生文件夹选择器直接导入：路径指向含 SKILL.md 的文件夹 */
export async function importSkillPath(path: string): Promise<{ skill: SkillView; files: number }> {
  const res = await apiFetch("/api/skills/import-path", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    skill?: SkillView;
    files?: number;
    error?: string;
  };
  if (!res.ok || !body.skill) throw new Error(body.error || "技能导入失败");
  return { skill: body.skill, files: body.files ?? 1 };
}

/** 卸载本地导入的技能 */
export async function removeSkill(name: string): Promise<void> {
  const res = await apiFetch(`/api/skills/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || "卸载失败");
  }
}

export interface SkillDraftInput {
  name: string;
  title: string;
  description: string;
  instructions: string;
  version?: string;
  overwrite?: boolean;
}

/** 从自然语言草稿创建/覆盖本地技能 */
export async function createSkill(input: SkillDraftInput): Promise<{ skill: SkillView; message: string }> {
  const res = await apiFetch("/api/skills/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as {
    skill?: SkillView;
    message?: string;
    error?: string;
  };
  if (!res.ok || !body.skill) throw new Error(body.error || "技能创建失败");
  return { skill: body.skill, message: body.message || "技能已保存" };
}

export interface SkillVersion {
  id: string;
  version: string;
  title: string;
  createdAt: string;
}

/** 本地技能覆盖保存后产生的历史版本 */
export async function fetchSkillVersions(name: string): Promise<SkillVersion[]> {
  const res = await apiFetch(`/api/skills/${encodeURIComponent(name)}/versions`);
  const body = (await res.json().catch(() => ({}))) as { versions?: SkillVersion[]; error?: string };
  if (!res.ok) throw new Error(body.error || "读取历史版本失败");
  return body.versions ?? [];
}

/** 恢复某个历史版本；当前版本会再备份一份 */
export async function restoreSkillVersion(
  name: string,
  versionId: string
): Promise<{ skill: SkillView; message: string }> {
  const res = await apiFetch(
    `/api/skills/${encodeURIComponent(name)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: "POST" }
  );
  const body = (await res.json().catch(() => ({}))) as {
    skill?: SkillView;
    message?: string;
    error?: string;
  };
  if (!res.ok || !body.skill) throw new Error(body.error || "恢复历史版本失败");
  return { skill: body.skill, message: body.message || "已恢复历史版本" };
}

export interface MediaEngineStatus {
  platform: string;
  installed: boolean;
  source: "env" | "app" | "system" | "missing";
  version?: string;
  versionLabel?: string;
  paths?: { ffmpeg: string; ffprobe: string };
  installable: boolean;
  pack?: { version: string; downloadBytes: number; installBytes: number };
  job: {
    state: "idle" | "downloading" | "extracting" | "done" | "error";
    percent: number;
    receivedBytes: number;
    totalBytes: number;
    message: string;
    error?: string;
  };
}

/** 音视频引擎（ffmpeg）状态：技能中心用它决定要不要提示安装 */
export async function fetchMediaEngine(): Promise<MediaEngineStatus> {
  const res = await apiFetch("/api/tools/media");
  const body = (await res.json().catch(() => ({}))) as MediaEngineStatus & { error?: string };
  if (!res.ok) throw new Error(body.error || "读取音视频引擎状态失败");
  return body;
}

/** 开始在后台下载安装音视频引擎；进度用 fetchMediaEngine 轮询 */
export async function installMediaEngine(): Promise<{ started: boolean; message: string }> {
  const res = await apiFetch("/api/tools/media/install", { method: "POST" });
  const body = (await res.json().catch(() => ({}))) as { started?: boolean; message?: string; error?: string };
  if (!res.ok && !body.message) throw new Error(body.error || "启动安装失败");
  return { started: Boolean(body.started), message: body.message || "" };
}
