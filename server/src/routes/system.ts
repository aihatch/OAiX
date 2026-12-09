import { Hono } from "hono";
import { existsSync, readFileSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { arch, homedir, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNetworkAllowed } from "../desktop/network";

/**
 * 应用级系统能力：版本检查、更新提示、OAiX 自有缓存清理。
 * 这些接口只操作 OAiX 自己的目录，不触碰用户工作区或系统缓存。
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..", "..");
const DATA_DIR = join(__dirname, "..", "..", "data");

function readVersion(): string {
  try {
    const parsed = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as {
      version?: string;
    };
    return parsed.version || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export const CURRENT_VERSION = readVersion();
export const REPOSITORY = "aihatch/OAiX";

interface UpdateResult {
  ok: boolean;
  status: "latest" | "available" | "no-release" | "error";
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  notes?: string;
  publishedAt?: string;
  checkedAt: string;
  message: string;
  platform: "macos" | "windows" | "linux" | "unknown";
  arch: string;
  installKind: "dmg" | "exe" | "msi" | "source" | "release";
  downloadUrl?: string;
  assetName?: string;
  sourceUrl?: string;
}

let cachedUpdate: { at: number; value: UpdateResult } | null = null;
const UPDATE_CACHE_MS = 10 * 60 * 1000;

function normalizeVersion(value: string): string {
  return value.trim().replace(/^v/i, "").split("+")[0] ?? "";
}

function compareVersions(left: string, right: string): number {
  const a = normalizeVersion(left).split(".").map((part) => Number(part.replace(/[^0-9].*$/, "")) || 0);
  const b = normalizeVersion(right).split(".").map((part) => Number(part.replace(/[^0-9].*$/, "")) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

interface ReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

function platformInfo(): { platform: UpdateResult["platform"]; arch: string; label: string } {
  const current = platform();
  const currentArch = arch();
  if (current === "darwin") {
    return { platform: "macos", arch: currentArch, label: `macOS (${currentArch === "arm64" ? "Apple Silicon" : currentArch})` };
  }
  if (current === "win32") {
    return { platform: "windows", arch: currentArch, label: `Windows (${currentArch})` };
  }
  if (current === "linux") {
    return { platform: "linux", arch: currentArch, label: `Linux (${currentArch})` };
  }
  return { platform: "unknown", arch: currentArch, label: `${current} (${currentArch})` };
}

function architectureTokens(currentArch: string): string[] {
  if (currentArch === "arm64") return ["aarch64", "arm64"];
  if (currentArch === "x64") return ["x64", "x86_64", "amd64", "intel"];
  return [];
}

function scoreAsset(name: string, kind: UpdateResult["platform"], currentArch: string): number {
  const lower = name.toLowerCase();
  const tokens = architectureTokens(currentArch);
  const hasArch = tokens.some((token) => lower.includes(token));
  const hasAnyArch = ["aarch64", "arm64", "x64", "x86_64", "amd64", "intel"].some((token) =>
    lower.includes(token)
  );
  let score = 0;

  if (kind === "macos") {
    if (lower.endsWith(".dmg")) score += 100;
    else if (lower.endsWith(".app.tar.gz")) score += 70;
    else return 0;
  } else if (kind === "windows") {
    if (/setup\.exe$/i.test(lower)) score += 100;
    else if (lower.endsWith(".exe")) score += 90;
    else if (lower.endsWith(".msi")) score += 80;
    else return 0;
  } else {
    return 0;
  }

  if (hasArch) score += 50;
  else if (!hasAnyArch) score += 10;
  return score;
}

function pickReleaseAsset(
  assets: ReleaseAsset[],
  info: { platform: UpdateResult["platform"]; arch: string }
): { asset: ReleaseAsset; installKind: UpdateResult["installKind"] } | null {
  let best: { asset: ReleaseAsset; score: number } | null = null;
  for (const asset of assets) {
    const name = asset.name ?? "";
    if (!asset.browser_download_url) continue;
    const score = scoreAsset(name, info.platform, info.arch);
    if (score <= 0) continue;
    if (!best || score > best.score) best = { asset, score };
  }
  if (!best) return null;

  const name = (best.asset.name ?? "").toLowerCase();
  let installKind: UpdateResult["installKind"] = "release";
  if (info.platform === "macos") installKind = "dmg";
  if (info.platform === "windows") installKind = name.endsWith(".msi") ? "msi" : "exe";
  return { asset: best.asset, installKind };
}

function sourceArchive(tag: string): string {
  const ref = tag.trim() || "master";
  return `https://github.com/${REPOSITORY}/archive/refs/${tag.trim() ? "tags" : "heads"}/${ref}.tar.gz`;
}

async function checkLatestRelease(force = false): Promise<UpdateResult> {
  const now = Date.now();
  if (!force && cachedUpdate && now - cachedUpdate.at < UPDATE_CACHE_MS) {
    return cachedUpdate.value;
  }

  const checkedAt = new Date().toISOString();
  const info = platformInfo();
  try {
    assertNetworkAllowed(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, "检查更新");
    const res = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "OAiX-Desktop",
      },
      signal: AbortSignal.timeout(20_000),
    });

    if (res.status === 404) {
      const value: UpdateResult = {
        ok: true,
        status: "no-release",
        currentVersion: CURRENT_VERSION,
        checkedAt,
        platform: info.platform,
        arch: info.arch,
        installKind: info.platform === "linux" ? "source" : "release",
        sourceUrl: info.platform === "linux" ? sourceArchive("") : undefined,
        message: "项目尚未发布正式版本；当前使用本地构建版。",
      };
      cachedUpdate = { at: now, value };
      return value;
    }

    if (!res.ok) {
      throw new Error(`GitHub ${res.status}`);
    }

    const release = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      draft?: boolean;
      prerelease?: boolean;
      assets?: ReleaseAsset[];
    };
    const latestVersion = normalizeVersion(release.tag_name ?? "");
    const hasUpdate = Boolean(latestVersion) && compareVersions(latestVersion, CURRENT_VERSION) > 0;
    const picked = pickReleaseAsset(release.assets ?? [], info);
    const linuxSource = info.platform === "linux" ? sourceArchive(release.tag_name ?? "") : undefined;
    const downloadUrl = linuxSource ?? picked?.asset.browser_download_url ?? release.html_url;
    const installKind: UpdateResult["installKind"] = linuxSource
      ? "source"
      : picked?.installKind ?? "release";

    let actionText = "可前往发布页下载。";
    if (linuxSource) actionText = "Linux 暂不提供预编译包，请下载源码后按 README 自行构建。";
    else if (picked?.asset.name) actionText = `已匹配当前平台安装包 ${picked.asset.name}。`;
    else if (hasUpdate) actionText = "发布页尚未提供当前平台的安装包，请前往发布页查看。";

    const value: UpdateResult = {
      ok: true,
      status: hasUpdate ? "available" : "latest",
      currentVersion: CURRENT_VERSION,
      latestVersion: latestVersion || undefined,
      releaseUrl: release.html_url,
      notes: (release.body ?? "").slice(0, 4000),
      publishedAt: release.published_at,
      checkedAt,
      platform: info.platform,
      arch: info.arch,
      installKind,
      downloadUrl,
      assetName: picked?.asset.name,
      sourceUrl: linuxSource,
      message: hasUpdate
        ? `发现新版本 v${latestVersion}，${actionText}`
        : info.platform === "linux"
          ? `已是最新版本 v${CURRENT_VERSION}；Linux 使用源码构建。`
          : `已是最新版本 v${CURRENT_VERSION}。`,
    };
    cachedUpdate = { at: now, value };
    return value;
  } catch (err) {
    const value: UpdateResult = {
      ok: false,
      status: "error",
      currentVersion: CURRENT_VERSION,
      checkedAt,
      platform: info.platform,
      arch: info.arch,
      installKind: info.platform === "linux" ? "source" : "release",
      message: `无法检查更新：${err instanceof Error ? err.message : "网络请求失败"}`,
    };
    return value;
  }
}

function cacheRoots(): string[] {
  if (platform() === "darwin") {
    return [join(homedir(), "Library", "Caches", "OAiX")];
  }
  if (platform() === "win32") {
    const base = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return [join(base, "OAiX", "Cache")];
  }
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return [join(base, "oaix")];
}

function cacheTargets(): string[] {
  const roots = cacheRoots();
  return [
    ...roots.map((root) => join(root, "tmp")),
    ...roots.map((root) => join(root, "cache")),
    ...roots.map((root) => join(root, "logs")),
    join(tmpdir(), "oaix-cache"),
  ];
}

async function measure(path: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return { bytes: 0, files: 0 };
    if (info.isFile()) return { bytes: info.size, files: 1 };
    if (!info.isDirectory()) return { bytes: 0, files: 0 };
    const entries = await readdir(path);
    for (const entry of entries) {
      const child = await measure(join(path, entry));
      bytes += child.bytes;
      files += child.files;
    }
  } catch {
    /* 无法读取的目录按 0 处理 */
  }
  return { bytes, files };
}

async function cacheOverview() {
  const targets = cacheTargets();
  let bytes = 0;
  let files = 0;
  const existing: string[] = [];
  for (const target of targets) {
    if (!existsSync(target)) continue;
    const size = await measure(target);
    if (size.files === 0 && size.bytes === 0) {
      // 空目录也计入可清理目标，让用户可以移除它。
      existing.push(target);
      continue;
    }
    bytes += size.bytes;
    files += size.files;
    existing.push(target);
  }
  return { bytes, files, targets: existing };
}

export const systemRoute = new Hono();

systemRoute.get("/api/app/version", (c) =>
  c.json({
    version: CURRENT_VERSION,
    repository: REPOSITORY,
    releasesUrl: `https://github.com/${REPOSITORY}/releases`,
  })
);

systemRoute.get("/api/app/paths", (c) =>
  c.json({
    dataDir: DATA_DIR,
    files: {
      audit: join(DATA_DIR, "permission-audit.jsonl"),
      allowlist: join(DATA_DIR, "permission-allowlist.json"),
      desktop: join(DATA_DIR, "desktop-settings.json"),
      providers: join(DATA_DIR, "model-providers.json"),
    },
  })
);

systemRoute.get("/api/app/update", async (c) => {
  const force = c.req.query("force") === "1";
  return c.json(await checkLatestRelease(force));
});

systemRoute.get("/api/app/cache", async (c) => c.json(await cacheOverview()));

systemRoute.post("/api/app/cache/clear", async (c) => {
  const before = await cacheOverview();
  let removed = 0;
  const failed: string[] = [];
  for (const target of before.targets) {
    try {
      await rm(target, { recursive: true, force: true });
      removed += 1;
    } catch {
      failed.push(target);
    }
  }
  return c.json({
    ok: failed.length === 0,
    freedBytes: before.bytes,
    removed,
    failed,
  });
});
