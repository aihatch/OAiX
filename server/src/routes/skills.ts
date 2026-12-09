import { Hono } from "hono";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkills, setEnabled } from "../persistence/skillStore";
import { installMarketSkill, listMarketSkills } from "../skills/market";
import {
  createLocalSkill,
  findLocalSkill,
  importSkillFromFolder,
  listSkillVersions,
  removeLocalSkill,
  restoreSkillVersion,
} from "../skills/local";

/**
 * 技能管理：列表、启停、从文件夹导入、卸载本地技能。
 * 导入的文件通过浏览器/WebView 的文件夹选择器上传，不读取任意本机路径。
 */
export const skillsRoute = new Hono();

const MAX_FILES = 1000;
const MAX_BYTES = 25 * 1024 * 1024;

skillsRoute.get("/api/skills", (c) => c.json(listSkills()));

/** 官方精选技能市场目录；安装会写入本地技能目录，不执行远程代码。 */
skillsRoute.get("/api/skills/market", (c) => c.json({ skills: listMarketSkills() }));

skillsRoute.post("/api/skills/market/:id/install", (c) => {
  const id = c.req.param("id");
  try {
    const installed = installMarketSkill(id);
    return c.json(installed);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "技能安装失败" }, 400);
  }
});

/** 从结构化草稿创建/覆盖本地技能；写入 data/skills/<name>/SKILL.md */
skillsRoute.post("/api/skills/create", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const skill = createLocalSkill({
      name: String(body.name ?? ""),
      title: String(body.title ?? ""),
      description: String(body.description ?? ""),
      instructions: String(body.instructions ?? ""),
      version: String(body.version ?? "1.0"),
      overwrite: Boolean(body.overwrite),
    });
    return c.json({
      skill: listSkills().find((item) => item.name === skill.name) ?? null,
      message: `已保存技能「${skill.title}」（/${skill.name}）`,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "技能创建失败" }, 400);
  }
});

skillsRoute.get("/api/skills/:name/versions", (c) => {
  const name = c.req.param("name");
  if (!findLocalSkill(name)) return c.json({ error: "技能不存在或不是本地技能" }, 404);
  return c.json({ versions: listSkillVersions(name) });
});

skillsRoute.post("/api/skills/:name/versions/:version/restore", (c) => {
  const name = c.req.param("name");
  const version = c.req.param("version");
  try {
    const restored = restoreSkillVersion(name, version);
    return c.json({
      skill: listSkills().find((item) => item.name === restored.skill.name) ?? null,
      backup: restored.backup,
      message: `已恢复「${restored.skill.title}」到 v${restored.skill.version}`,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "版本恢复失败" }, 400);
  }
});

skillsRoute.patch("/api/skills/:name", async (c) => {
  const name = c.req.param("name");
  const body = await c.req.json().catch(() => ({}));
  const enabled = Boolean(body.enabled);
  const skill = setEnabled(name, enabled);
  if (!skill) return c.json({ ok: false, message: "技能不存在" }, { status: 404 });
  return c.json(skill);
});

function safeRelative(raw: string): string | null {
  const path = raw.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!path || path.includes("\0")) return null;
  const segments = path.split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  return segments.join("/");
}

skillsRoute.post("/api/skills/import", async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "导入内容格式不正确" }, 400);
  const files = form
    .getAll("files")
    .filter((item) => typeof item !== "string") as unknown as Array<{
    name: string;
    size: number;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }>;
  if (!files.length) return c.json({ error: "没有收到技能文件" }, 400);
  if (files.length > MAX_FILES) return c.json({ error: "技能文件夹文件过多" }, 400);

  let paths: string[] = [];
  try {
    paths = JSON.parse(String(form.get("paths") ?? "[]")) as string[];
  } catch {
    paths = [];
  }
  const rootRaw = String(form.get("root") ?? "").replace(/[\\/]+/g, "-").trim();
  const root = (rootRaw || "skill").replace(/[^A-Za-z0-9._\u4e00-\u9fff-]/g, "-").slice(0, 80);

  const temp = mkdtempSync(join(tmpdir(), "oaix-skill-import-"));
  const targetRoot = join(temp, root);
  let total = 0;
  try {
    for (const [index, file] of files.entries()) {
      let rel = safeRelative(paths[index] || file.name);
      if (!rel) throw new Error(`文件名不合法：${file.name}`);
      const parts = rel.split("/");
      if (parts[0] === root) parts.shift();
      rel = safeRelative(parts.join("/")) ?? "";
      if (!rel) throw new Error(`文件不在技能目录内：${file.name}`);
      total += file.size;
      if (total > MAX_BYTES) throw new Error("技能文件夹超过 25MB");
      const target = join(targetRoot, rel);
      mkdirSync(join(targetRoot, rel.split("/").slice(0, -1).join("/")), { recursive: true });
      writeFileSync(target, Buffer.from(await file.arrayBuffer()));
    }
    if (!existsSync(join(targetRoot, "SKILL.md"))) {
      return c.json({ error: "技能文件夹根目录缺少 SKILL.md" }, 400);
    }
    const imported = importSkillFromFolder(targetRoot);
    return c.json({
      skill: listSkills().find((item) => item.name === imported.skill.name),
      files: imported.files,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "技能导入失败" }, 400);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

skillsRoute.post("/api/skills/import-path", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { path?: string };
  const folder = String(body.path ?? "").trim();
  if (!folder) return c.json({ error: "缺少技能文件夹路径" }, 400);
  try {
    const imported = importSkillFromFolder(folder);
    return c.json({
      skill: listSkills().find((item) => item.name === imported.skill.name),
      files: imported.files,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "技能导入失败" }, 400);
  }
});

skillsRoute.delete("/api/skills/:name", (c) => {
  const name = c.req.param("name");
  if (!findLocalSkill(name)) {
    return c.json({ error: "内置技能不能卸载" }, 400);
  }
  removeLocalSkill(name);
  return c.json({ ok: true });
});
