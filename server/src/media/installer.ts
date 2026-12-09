/**
 * 音视频引擎（ffmpeg/ffprobe）的按需安装。
 *
 * 安装包不再内置这两个二进制：技能中心启用「视频处理 / 音频处理 / 录音转写」
 * 时先探测，本机已有就直接复用，没有才提示用户下载官方预编译包到用户数据
 * 目录（data/tools/media/<platform>-<arch>/）。
 *
 * 只做三件事：查状态、后台下载校验解压、给媒体工具返回可执行路径。
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { chmod, copyFile, readdir, stat } from "node:fs/promises";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dataDir } from "../config/paths";

const execFileAsync = promisify(execFile);

export interface PackArchive {
  url: string;
  sha256: string;
  format: "zip" | "tar.xz";
  binaries: string[];
}

export interface PackDef {
  version: string;
  /** 官方预编译包的体积（字节），用于安装前的空间提示 */
  downloadBytes: number;
  /** 解压落地后占用（字节），用于安装前的空间提示 */
  installBytes: number;
  archives: PackArchive[];
}

/** 与 fetch-media 时期一致的官方来源，只是改成运行时下载。 */
export const MEDIA_PACKS: Record<string, PackDef> = {
  "darwin-arm64": {
    version: "8.1",
    downloadBytes: 104_000_000,
    installBytes: 104_000_000,
    archives: [
      {
        format: "zip",
        url: "https://github.com/revaultapp/revault/releases/download/ffmpeg-arm64-mac-v8.1/ffmpeg81arm.zip",
        sha256: "ebb82529562b71170807bbc6b0e7eb4f0b13af8cbb0e085bb9e8f6fe709598ad",
        binaries: ["ffmpeg"],
      },
      {
        format: "zip",
        url: "https://github.com/revaultapp/revault/releases/download/ffmpeg-arm64-mac-v8.1/ffprobe81arm.zip",
        sha256: "a6640a77d38a6f0527c5b597e599cb36a3427a6931444ed80bc62542421950a1",
        binaries: ["ffprobe"],
      },
    ],
  },
  "win32-x64": {
    version: "9.1",
    downloadBytes: 180_000_000,
    installBytes: 320_000_000,
    archives: [
      {
        format: "zip",
        url: "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip",
        sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
        binaries: ["ffmpeg.exe", "ffprobe.exe"],
      },
    ],
  },
  "linux-x64": {
    version: "7.0.2",
    downloadBytes: 40_000_000,
    installBytes: 160_000_000,
    archives: [
      {
        format: "tar.xz",
        url: "https://johnvansickle.com/ffmpeg/releases/ffmpeg-7.0.2-amd64-static.tar.xz",
        sha256: "abda8d77ce8309141f83ab8edf0596834087c52467f6badf376a6a2a4c87cf67",
        binaries: ["ffmpeg", "ffprobe"],
      },
    ],
  },
  "linux-arm64": {
    version: "7.0.2",
    downloadBytes: 40_000_000,
    installBytes: 160_000_000,
    archives: [
      {
        format: "tar.xz",
        url: "https://johnvansickle.com/ffmpeg/releases/ffmpeg-7.0.2-arm64-static.tar.xz",
        sha256: "f4149bb2b0784e30e99bdda85471c9b5930d3402014e934a5098b41d0f7201b1",
        binaries: ["ffmpeg", "ffprobe"],
      },
    ],
  },
};

export function platformKey(): string {
  return `${process.platform}-${process.arch}`;
}

function exe(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}

/** 应用内部安装目录：data/tools/media/<platform>-<arch> */
export function installDir(): string {
  return join(dataDir(), "tools", "media", platformKey());
}

function installedBinary(name: string): string | null {
  const file = join(installDir(), exe(name));
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

export type MediaSource = "env" | "app" | "system" | "missing";

export interface MediaStatus {
  platform: string;
  installed: boolean;
  source: MediaSource;
  version?: string;
  /** 本机是否已有可用的 ffmpeg（系统自带或应用内安装） */
  versionLabel?: string;
  paths?: { ffmpeg: string; ffprobe: string };
  pack?: {
    version: string;
    downloadBytes: number;
    installBytes: number;
  };
  /** 当前平台的安装包是否可用（未收录的平台只能手动安装） */
  installable: boolean;
  job: InstallJobView;
}

export interface InstallJobView {
  state: "idle" | "downloading" | "extracting" | "done" | "error";
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  message: string;
  error?: string;
}

let job: InstallJobView = {
  state: "idle",
  percent: 0,
  receivedBytes: 0,
  totalBytes: 0,
  message: "",
};

function systemBinaryCandidates(name: string): string[] {
  const binary = exe(name);
  if (process.platform === "win32") {
    return [
      `C:\\Program Files\\ffmpeg\\bin\\${binary}`,
      `C:\\Program Files (x86)\\ffmpeg\\bin\\${binary}`,
      `C:\\ffmpeg\\bin\\${binary}`,
    ];
  }
  if (process.platform === "darwin") {
    return ["/opt/homebrew/bin/" + binary, "/usr/local/bin/" + binary, "/usr/bin/" + binary];
  }
  return ["/usr/bin/" + binary, "/usr/local/bin/" + binary, "/snap/bin/" + binary];
}

function firstFile(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function readInstalledManifest(): { version?: string } {
  try {
    const file = join(installDir(), "manifest.json");
    if (!existsSync(file)) return {};
    return JSON.parse(readFileSync(file, "utf-8")) as { version?: string };
  } catch {
    return {};
  }
}

/** 只读探测：给技能列表、安装提示和媒体工具共用 */
export function mediaStatus(): MediaStatus {
  const pack = MEDIA_PACKS[platformKey()];

  const envFfmpeg = process.env.FFMPEG_BIN?.trim();
  const envFfprobe = process.env.FFPROBE_BIN?.trim();
  if (envFfmpeg && envFfprobe && existsSync(envFfmpeg) && existsSync(envFfprobe)) {
    return base({ source: "env", paths: { ffmpeg: envFfmpeg, ffprobe: envFfprobe } });
  }

  const appFfmpeg = installedBinary("ffmpeg");
  const appFfprobe = installedBinary("ffprobe");
  if (appFfmpeg && appFfprobe) {
    return base({
      source: "app",
      version: readInstalledManifest().version,
      paths: { ffmpeg: appFfmpeg, ffprobe: appFfprobe },
    });
  }

  // 调试/排障用：系统里的 ffmpeg 不兼容时可忽略它，强制走应用内安装。
  const ignoreSystem = process.env.OAiX_MEDIA_IGNORE_SYSTEM === "1";
  const sysFfmpeg = ignoreSystem ? null : firstFile(systemBinaryCandidates("ffmpeg"));
  const sysFfprobe = ignoreSystem ? null : firstFile(systemBinaryCandidates("ffprobe"));
  if (sysFfmpeg && sysFfprobe) {
    return base({ source: "system", paths: { ffmpeg: sysFfmpeg, ffprobe: sysFfprobe } });
  }

  return base({ source: "missing" });

  function base(partial: Partial<MediaStatus> & { source: MediaSource }): MediaStatus {
    return {
      platform: platformKey(),
      installed: partial.source !== "missing",
      source: partial.source,
      versionLabel: sourceLabel(partial.source),
      paths: partial.paths,
      version: partial.version,
      installable: Boolean(pack),
      pack: pack
        ? {
            version: pack.version,
            downloadBytes: pack.downloadBytes,
            installBytes: pack.installBytes,
          }
        : undefined,
      job,
    };
  }
}

function sourceLabel(source: MediaSource): string {
  switch (source) {
    case "env":
      return "环境变量指定";
    case "app":
      return "已在本机安装";
    case "system":
      return "使用系统已有的 ffmpeg";
    default:
      return "未安装";
  }
}

export function mediaToolHint(): { error: string; code: string; hint: string } {
  const status = mediaStatus();
  if (status.installed) {
    return {
      error: "音视频引擎不可用",
      code: "media_engine_broken",
      hint: "引擎路径存在但无法执行，建议在技能中心重新安装音视频引擎。",
    };
  }
  return {
    error: "还没有安装音视频引擎（ffmpeg）",
    code: "media_engine_missing",
    hint:
      `音视频处理需要 ffmpeg。请在「技能中心 → 音视频引擎」点安装，` +
      `下载约 ${Math.round((status.pack?.downloadBytes ?? 0) / 1024 / 1024)} MB、` +
      `占用约 ${Math.round((status.pack?.installBytes ?? 0) / 1024 / 1024)} MB。` +
      `不同意安装时不执行任何处理，也不要让用户自己执行命令。`,
  };
}

function setJob(patch: Partial<InstallJobView>): void {
  job = { ...job, ...patch };
}

async function downloadTo(url: string, target: string, sha256: string, totalHint: number, offsetBase: number, offsetTotal: number): Promise<void> {
  const hash = createHash("sha256");
  let received = 0;
  let redirects = 0;

  await new Promise<void>((resolve, reject) => {
    const open = (current: string) => {
      // 内网镜像可能是 http，按协议选模块；两者都是流式，行为一致。
      const request = (current.startsWith("http://") ? httpGet : httpsGet)(current, { headers: { "User-Agent": "OAiX/1.0", Accept: "*/*" } }, (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          if (++redirects > 6) {
            reject(new Error("下载地址重定向次数过多"));
            return;
          }
          open(new URL(response.headers.location, current).toString());
          return;
        }
        if (status !== 200) {
          response.resume();
          reject(new Error(`下载失败：HTTP ${status}`));
          return;
        }
        const total = Number(response.headers["content-length"] ?? 0) || totalHint;
        const file = createWriteStream(target);
        response.on("data", (chunk: Buffer) => {
          received += chunk.length;
          hash.update(chunk);
          const percent = offsetTotal
            ? Math.min(99, Math.round(((offsetBase + received) / offsetTotal) * 100))
            : 0;
          setJob({
            state: "downloading",
            percent,
            receivedBytes: offsetBase + received,
            totalBytes: offsetTotal || total,
            message: "正在下载音视频引擎…",
          });
        });
        response.pipe(file);
        file.on("finish", () => file.close(() => resolve()));
        file.on("error", reject);
      });
      request.on("error", reject);
      request.setTimeout(60_000, () => {
        request.destroy(new Error("下载超时"));
      });
    };
    open(url);
  });

  const actual = hash.digest("hex");
  if (actual !== sha256) {
    throw new Error("安装包校验失败，可能下载中断，请重试");
  }
}

const BINARY_NAME = /^(ffmpeg|ffprobe)(\.exe)?$/i;

async function findBinaries(root: string, wanted: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const queue = [root];
  while (queue.length) {
    const dir = queue.shift()!;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(abs);
      } else if (BINARY_NAME.test(entry.name)) {
        const key = entry.name.replace(/\.exe$/i, "").toLowerCase();
        if (wanted.includes(key) && !found.has(key)) found.set(key, abs);
      }
    }
  }
  return found;
}

async function extract(archive: string, format: "zip" | "tar.xz", target: string): Promise<void> {
  mkdirSync(target, { recursive: true });
  if (format === "tar.xz") {
    await execFileAsync("tar", ["-xJf", archive, "-C", target], { timeout: 300_000 });
    return;
  }
  if (process.platform === "win32") {
    // Windows 10/11 自带的 bsdtar 可以解 zip，避免依赖 PowerShell。
    await execFileAsync("tar", ["-xf", archive, "-C", target], { timeout: 300_000 });
    return;
  }
  await execFileAsync("unzip", ["-q", "-o", archive, "-d", target], { timeout: 300_000 });
}

export function installJobView(): InstallJobView {
  return job;
}

export function isInstalling(): boolean {
  return job.state === "downloading" || job.state === "extracting";
}

/** 把落到临时目录（或用户指定目录）的二进制复制进安装目录；源文件一律保留。 */
async function placeBinary(source: string, name: string): Promise<void> {
  const target = join(installDir(), exe(name));
  await copyFile(source, target);
  await chmod(target, 0o755).catch(() => undefined);
}

/** 内网/离线场景：OAiX_MEDIA_PACK_DIR 指向已放好 ffmpeg 与 ffprobe 的目录，直接复制。 */
async function installFromLocalDir(dir: string): Promise<void> {
  const binaries = await findBinaries(dir, ["ffmpeg", "ffprobe"]);
  if (binaries.size < 2) throw new Error(`本地引擎目录里缺少 ffmpeg/ffprobe：${dir}`);
  mkdirSync(installDir(), { recursive: true });
  for (const [name, source] of binaries) {
    await placeBinary(source, name);
  }
  writeFileSync(
    join(installDir(), "manifest.json"),
    JSON.stringify(
      { version: "local", source: dir, installedAt: new Date().toISOString(), platform: platformKey() },
      null,
      2
    ),
    "utf-8"
  );
}

/** 后台安装：接口立即返回，前端轮询 /api/tools/media 看进度。 */
export function startInstall(): { started: boolean; message: string } {
  const key = platformKey();
  const pack = MEDIA_PACKS[key];
  if (!pack) {
    return { started: false, message: `当前平台 ${key} 还没有自动安装源，请手动安装 ffmpeg 后重试` };
  }
  if (isInstalling()) return { started: false, message: "正在安装，请稍候" };
  if (mediaStatus().installed) return { started: false, message: "本机已有可用的 ffmpeg，无需安装" };

  const localDir = process.env.OAiX_MEDIA_PACK_DIR?.trim();
  const total = pack.downloadBytes;
  setJob({ state: "downloading", percent: 0, receivedBytes: 0, totalBytes: total, message: "准备下载…", error: undefined });

  if (localDir) {
    setJob({ state: "extracting", percent: 50, message: "正在从本地目录安装…" });
    void installFromLocalDir(localDir)
      .then(() => {
        setJob({ state: "done", percent: 100, message: "音视频引擎已就绪" });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : "安装失败";
        setJob({ state: "error", message, error: message });
      });
    return { started: true, message: "正在从本地目录安装音视频引擎" };
  }


  void (async () => {
    const work = join(dataDir(), "tools", ".download");
    let receivedBase = 0;
    try {
      rmSync(work, { recursive: true, force: true });
      mkdirSync(work, { recursive: true });

      for (const [index, archive] of pack.archives.entries()) {
        const file = join(work, `pack-${index}.${archive.format === "zip" ? "zip" : "tar.xz"}`);
        await downloadTo(
          archive.url,
          file,
          archive.sha256,
          Math.round(pack.downloadBytes / pack.archives.length),
          receivedBase,
          total
        );
        receivedBase += statSync(file).size;

        setJob({ state: "extracting", message: "正在解压…", percent: Math.min(99, job.percent) });
        const unpack = join(work, `unpack-${index}`);
        await extract(file, archive.format, unpack);
        const wanted = archive.binaries.map((name) => name.replace(/\.exe$/i, "").toLowerCase());
        const binaries = await findBinaries(unpack, wanted);
        if (!binaries.size) throw new Error("安装包里没有找到 ffmpeg/ffprobe");

        mkdirSync(installDir(), { recursive: true });
        for (const [name, source] of binaries) {
          await placeBinary(source, name);
        }
        rmSync(unpack, { recursive: true, force: true });
        rmSync(file, { force: true });
      }

      const ffmpeg = join(installDir(), exe("ffmpeg"));
      const ffprobe = join(installDir(), exe("ffprobe"));
      if (!existsSync(ffmpeg) || !existsSync(ffprobe)) throw new Error("安装结果不完整，缺少 ffmpeg 或 ffprobe");

      await execFileAsync(ffmpeg, ["-hide_banner", "-version"], { timeout: 20_000 });
      await execFileAsync(ffprobe, ["-hide_banner", "-version"], { timeout: 20_000 });

      writeFileSync(
        join(installDir(), "manifest.json"),
        JSON.stringify(
          {
            version: pack.version,
            source: pack.archives.map((archive) => archive.url),
            installedAt: new Date().toISOString(),
            platform: key,
          },
          null,
          2
        ),
        "utf-8"
      );

      const bytes = ["ffmpeg", "ffprobe"]
        .map((name) => {
          try {
            return statSync(join(installDir(), exe(name))).size;
          } catch {
            return 0;
          }
        })
        .reduce((sum, size) => sum + size, 0);

      rmSync(work, { recursive: true, force: true });
      setJob({
        state: "done",
        percent: 100,
        receivedBytes: total,
        totalBytes: total,
        message: `音视频引擎已就绪（${Math.round(bytes / 1024 / 1024)} MB）`,
      });
    } catch (err) {
      rmSync(work, { recursive: true, force: true });
      const message = err instanceof Error ? err.message : "安装失败";
      setJob({ state: "error", message, error: message });
    }
  })();

  return { started: true, message: "开始下载音视频引擎" };
}

/** 供媒体工具直接取可执行路径；不做安装动作。 */
export function resolveInstalledBinary(name: "ffmpeg" | "ffprobe"): string | null {
  return installedBinary(name);
}

export async function probeBinaryVersion(file: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(file, ["-hide_banner", "-version"], { timeout: 15_000 });
    const match = /version\s+(\S+)/i.exec(stdout);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}