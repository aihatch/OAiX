import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir, platform, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { displayPath } from "../../config/paths";
import type { AgentTool } from "./types";
import { resolveMediaBin } from "./shared/mediaBin";
import {
  downloadUrl,
  ensureParent,
  fileStem,
  stampedOutputPath,
  workspaceFilePath,
  workspaceOutputPath,
} from "./shared/workspaceFiles";

const runFile = promisify(execFile);

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function bytesLabel(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/* ----------------------------- 录屏 ----------------------------- */

async function recordScreen(input: Record<string, unknown>) {
  if (platform() !== "darwin") {
    return { error: "当前版本仅支持 macOS 屏幕录制；Windows 录屏将在后续接入", code: "unsupported" };
  }
  const seconds = Math.max(2, Math.min(60, Math.round(Number(input.durationSec ?? 10) || 10)));
  const withAudio = input.audio !== false;
  const display = Math.max(1, Math.min(9, Math.round(Number(input.display ?? 1) || 1)));
  const target = stampedOutputPath("屏幕录制", "mov", text(input.output) || undefined, "oaix-record");
  await mkdir(dirname(target.abs), { recursive: true });

  const args = ["-x", "-v", `-V${seconds}`, `-D${display}`, ...(withAudio ? ["-g"] : []), target.abs];
  try {
    await runFile("/usr/sbin/screencapture", args, { timeout: (seconds + 12) * 1000, maxBuffer: 1024 * 1024 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      error: `录屏失败：${message}`,
      code: "record_failed",
      hint: "请在系统设置 → 隐私与安全性 → 屏幕录制 / 麦克风中允许 OAiX，然后重试。",
    };
  }
  const info = await stat(target.abs);
  return {
    ok: true,
    skill: "record",
    file: target.rel,
    path: displayPath(target.abs),
    download: downloadUrl(target.rel),
    bytes: info.size,
    durationSec: seconds,
    audio: withAudio,
    message: `已录制 ${seconds} 秒屏幕${withAudio ? "与麦克风" : ""}，视频保存在工作区 outputs/。`,
  };
}

/* --------------------------- 录音转写 --------------------------- */

async function prepareSpeechHelper(): Promise<string> {
  if (platform() !== "darwin") throw new Error("语音转写目前仅支持 macOS");
  const source = join(dirname(fileURLToPath(import.meta.url)), "swift", "transcribe.swift");
  if (!existsSync(source)) throw new Error("语音转写源码缺失，请重新构建 OAiX");
  const cacheRoot = join(homedir(), "Library", "Caches", "OAiX", "speech");
  const appPath = join(cacheRoot, "OAiX 语音转写.app");
  const binary = join(appPath, "Contents", "MacOS", "oaix-transcribe");
  let needsBuild = !existsSync(binary);
  if (!needsBuild) {
    const [sourceInfo, binaryInfo] = await Promise.all([stat(source), stat(binary)]);
    needsBuild = sourceInfo.mtimeMs > binaryInfo.mtimeMs;
  }
  if (!needsBuild) return appPath;

  await mkdir(join(appPath, "Contents", "MacOS"), { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>oaix-transcribe</string>
  <key>CFBundleIdentifier</key><string>io.github.zxl20070701.oaix.transcribe</string>
  <key>CFBundleName</key><string>OAiX 语音转写</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>OAiX 将你主动录制的音视频转写为字幕和逐字稿。</string>
  <key>NSMicrophoneUsageDescription</key><string>OAiX 录制讲解声音。</string>
</dict></plist>`;
  await writeFile(join(appPath, "Contents", "Info.plist"), plist, "utf8");
  await runFile("swiftc", ["-O", source, "-o", binary], { timeout: 90_000, maxBuffer: 2 * 1024 * 1024 });
  await runFile("codesign", ["-f", "-s", "-", appPath], { timeout: 20_000 }).catch(() => undefined);
  return appPath;
}

/**
 * 将本地音频文件转成文字，供输入框短录音使用。
 * 只走 macOS Speech.framework，并要求 on-device；不把音频上传到云端。
 */
export async function transcribeAudioToText(sourceAbs: string, locale = "zh-CN"): Promise<string> {
  if (platform() !== "darwin") throw new Error("本地语音转写目前仅支持 macOS");
  if (!existsSync(sourceAbs)) throw new Error("录音文件不存在");
  const cacheRoot = join(homedir(), "Library", "Caches", "OAiX", "speech");
  const tmp = join(cacheRoot, "dictation");
  await mkdir(tmp, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const wav = join(tmp, `${stamp}.wav`);
  const srt = join(tmp, `${stamp}.srt`);
  const txt = join(tmp, `${stamp}.txt`);
  const err = join(tmp, `${stamp}.error.txt`);
  const ffmpeg = resolveMediaBin().ffmpeg;
  let media = sourceAbs;
  if (existsSync(ffmpeg)) {
    try {
      await runFile(ffmpeg, ["-y", "-i", sourceAbs, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", wav], {
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      media = wav;
    } catch {
      media = sourceAbs;
    }
  }

  try {
    const appPath = await prepareSpeechHelper();
    await runFile("/usr/bin/open", [
      "-n",
      "-W",
      appPath,
      "--args",
      media,
      locale,
      srt,
      txt,
      err,
    ], { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
    const errorText = existsSync(err) ? readFileSync(err, "utf8").trim() : "";
    if (errorText) throw new Error(`本地语音转写失败：${errorText}`);
    if (!existsSync(txt)) throw new Error("没有拿到转写结果");
    return (await readFile(txt, "utf8")).trim();
  } finally {
    await Promise.all([wav, srt, txt, err].map((file) => unlink(file).catch(() => undefined)));
  }
}

async function transcribeRecording(input: Record<string, unknown>) {
  if (platform() !== "darwin") return { error: "语音转写目前仅支持 macOS", code: "unsupported" };
  const inputPath = text(input.path);
  if (!inputPath) return { error: "缺少音视频路径", code: "bad_request" };
  const source = workspaceFilePath(inputPath, true);
  const cacheRoot = join(homedir(), "Library", "Caches", "OAiX", "speech");
  const tmp = join(cacheRoot, "tmp");
  await mkdir(tmp, { recursive: true });
  const wav = join(tmp, `${Date.now()}-${fileStem(source.rel)}.wav`);
  const ffmpeg = resolveMediaBin().ffmpeg;
  let media = source.abs;
  if (existsSync(ffmpeg)) {
    try {
      await runFile(ffmpeg, ["-y", "-i", source.abs, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", wav], {
        timeout: 300_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      media = wav;
    } catch {
      media = source.abs;
    }
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const base = `${fileStem(source.rel)}-字幕-${stamp}`;
  const srtTarget = workspaceOutputPath(`outputs/${base}.srt`, "字幕", "srt");
  const txtTarget = workspaceOutputPath(`outputs/${base}.txt`, "逐字稿", "txt");
  const errTarget = join(tmp, `${stamp}-error.txt`);
  await mkdir(dirname(srtTarget.abs), { recursive: true });

  let appPath: string;
  try {
    appPath = await prepareSpeechHelper();
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "语音转写组件编译失败",
      code: "speech_build_failed",
      hint: "需要本机安装 Xcode Command Line Tools（xcode-select --install）后重试。",
    };
  }

  try {
    await runFile("/usr/bin/open", [
      "-n",
      "-W",
      appPath,
      "--args",
      media,
      text(input.locale, "zh-CN"),
      srtTarget.abs,
      txtTarget.abs,
      errTarget,
    ], { timeout: 240_000, maxBuffer: 2 * 1024 * 1024 });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "语音转写超时", code: "speech_timeout" };
  }

  const errorText = existsSync(errTarget) ? readFileSync(errTarget, "utf8").trim() : "";
  if (errorText) {
    return {
      error: `语音转写失败：${errorText}`,
      code: "speech_failed",
      hint: "请确认系统设置 → Siri 与听写 已开启；首次使用还需允许“OAiX 语音转写”访问语音识别。",
    };
  }
  if (!existsSync(txtTarget.abs)) {
    return {
      error: "没有拿到转写结果",
      code: "speech_empty",
      hint: "请确认系统设置 → Siri 与听写 已开启，或换一段有人声的录音。",
    };
  }
  const transcript = await readFile(txtTarget.abs, "utf8");
  const srt = existsSync(srtTarget.abs) ? await readFile(srtTarget.abs, "utf8") : "";
  const srtInfo = existsSync(srtTarget.abs) ? await stat(srtTarget.abs) : null;
  return {
    ok: true,
    skill: "record",
    action: "transcribe",
    source: source.rel,
    text: transcript.slice(0, 5000),
    characters: transcript.length,
    srt: {
      file: srtTarget.rel,
      path: displayPath(srtTarget.abs),
      download: downloadUrl(srtTarget.rel),
      bytes: srtInfo?.size ?? 0,
      preview: srt.slice(0, 1200),
    },
    transcript: {
      file: txtTarget.rel,
      path: displayPath(txtTarget.abs),
      download: downloadUrl(txtTarget.rel),
    },
    message: `已转写 ${transcript.length} 字符，并生成字幕与逐字稿。`,
  };
}

/* --------------------------- 磁盘垃圾扫描 --------------------------- */

const MAC_JUNK_ROOTS = [
  { path: join(homedir(), "Library", "Caches"), label: "用户缓存", kind: "cache" },
  { path: join(homedir(), "Library", "Logs"), label: "用户日志", kind: "log" },
  { path: join(homedir(), "Library", "Developer", "Xcode", "DerivedData"), label: "Xcode 派生数据", kind: "cache" },
  { path: join(homedir(), "Library", "Developer", "CoreSimulator", "Caches"), label: "模拟器缓存", kind: "cache" },
  { path: join(homedir(), ".cache"), label: "开发工具缓存", kind: "cache" },
  { path: join(tmpdir()), label: "临时目录", kind: "temp" },
];

function junkRoots(): Array<{ path: string; label: string; kind: string }> {
  if (platform() === "darwin") return MAC_JUNK_ROOTS.filter((root) => existsSync(root.path));
  if (platform() === "win32") {
    return [
      { path: join(process.env.LOCALAPPDATA ?? homedir(), "Temp"), label: "用户临时文件", kind: "temp" },
      { path: join(process.env.LOCALAPPDATA ?? homedir(), "Microsoft", "Windows", "Explorer"), label: "资源管理器缓存", kind: "cache" },
    ].filter((root) => existsSync(root.path));
  }
  return [
    { path: join(homedir(), ".cache"), label: "用户缓存", kind: "cache" },
    { path: join(tmpdir()), label: "临时目录", kind: "temp" },
  ].filter((root) => existsSync(root.path));
}

async function dirSize(path: string): Promise<number> {
  try {
    const { stdout } = await runFile("du", ["-sk", path], { timeout: 12_000 });
    const kb = Number(stdout.trim().split(/\s+/)[0]);
    return Number.isFinite(kb) ? kb * 1024 : 0;
  } catch {
    return 0;
  }
}

async function scanJunk() {
  const roots = junkRoots();
  const total = { bytes: 0, items: 0 };
  const items: Array<{
    path: string;
    label: string;
    kind: string;
    bytes: number;
    children: Array<{ name: string; bytes: number; path: string }>;
  }> = [];

  for (const root of roots) {
    const rootBytes = await dirSize(root.path);
    if (rootBytes <= 0) continue;
    total.bytes += rootBytes;
    let children: Array<{ name: string; bytes: number; path: string }> = [];
    try {
      const entries = await readdir(root.path, { withFileTypes: true });
      const candidates = entries
        .filter((entry) => !entry.name.startsWith("."))
        .slice(0, 12)
        .map((entry) => join(root.path, entry.name));
      const sized = await Promise.all(
        candidates.map(async (path) => ({
          name: path.split(sep).pop() ?? path,
          bytes: await dirSize(path),
          path,
        }))
      );
      children = sized.filter((item) => item.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, 6);
    } catch {
      children = [];
    }
    items.push({
      path: root.path,
      label: root.label,
      kind: root.kind,
      bytes: rootBytes,
      children,
    });
  }

  items.sort((a, b) => b.bytes - a.bytes);
  return {
    ok: true,
    skill: "clean",
    action: "scan",
    platform: platform(),
    totalBytes: total.bytes,
    totalLabel: bytesLabel(total.bytes),
    items,
    message: `已扫描 ${items.length} 个缓存/临时目录，可清理约 ${bytesLabel(total.bytes)}。确认后再移入废纸篓。`,
  };
}

function isInside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function cleanJunk(input: Record<string, unknown>) {
  const requested = Array.isArray(input.paths) ? input.paths.map((item) => text(item)).filter(Boolean) : [];
  if (!requested.length) return { error: "请先提供要清理的缓存目录（通常来自 scan_junk 的结果）", code: "bad_request" };
  if (platform() !== "darwin") {
    return { error: "当前版本的安全清理仅支持 macOS；Windows 将使用回收站接口接入", code: "unsupported" };
  }
  const roots = junkRoots().map((root) => resolve(root.path));
  const trashDir = join(homedir(), ".Trash", `OAiX Cleanup ${new Date().toISOString().replace(/[:.]/g, "-")}`);
  await mkdir(trashDir, { recursive: true });
  const moved: Array<{ from: string; to: string; bytes: number }> = [];
  const rejected: string[] = [];

  for (const raw of requested) {
    const path = resolve(raw);
    try {
      const real = await realpath(path);
      if (!roots.some((root) => isInside(real, root))) {
        rejected.push(`${raw}：不在可清理缓存目录内`);
        continue;
      }
      if (roots.some((root) => real === root)) {
        rejected.push(`${raw}：不能直接清理整个缓存根目录`);
        continue;
      }
      const info = await stat(real);
      if (!info.isDirectory() && !info.isFile()) {
        rejected.push(`${raw}：不是普通文件或目录`);
        continue;
      }
      const destination = join(trashDir, `${String(moved.length + 1).padStart(2, "0")}-${path.split(sep).pop() ?? "item"}`);
      await rename(real, destination);
      moved.push({ from: real, to: destination, bytes: info.isDirectory() ? (await dirSize(destination)) : info.size });
    } catch (err) {
      rejected.push(`${raw}：${err instanceof Error ? err.message : "移动失败"}`);
    }
  }

  return {
    ok: moved.length > 0,
    skill: "clean",
    action: "clean",
    moved,
    rejected,
    trash: displayPath(trashDir),
    message: moved.length
      ? `已将 ${moved.length} 项移到废纸篓，可从废纸篓恢复。`
      : "没有项目被移动；请检查路径是否来自扫描结果。",
  };
}

/* ---------------------------- 开机启动项 ---------------------------- */

interface StartupItem {
  name: string;
  label: string;
  path: string;
  scope: "user" | "system";
  canDisable: boolean;
}

function startupDirs(): Array<{ dir: string; scope: "user" | "system" }> {
  if (platform() !== "darwin") return [];
  return [
    { dir: join(homedir(), "Library", "LaunchAgents"), scope: "user" },
    { dir: "/Library/LaunchAgents", scope: "system" },
    { dir: "/Library/LaunchDaemons", scope: "system" },
  ];
}

async function readLabel(plist: string): Promise<string> {
  try {
    const { stdout } = await runFile("/usr/libexec/PlistBuddy", ["-c", "Print :Label", plist], { timeout: 3000 });
    return stdout.trim();
  } catch {
    try {
      const content = readFileSync(plist, "utf8");
      return /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(content)?.[1] ?? "";
    } catch {
      return "";
    }
  }
}

async function listStartupItems() {
  if (platform() !== "darwin") {
    return { error: "当前版本仅支持 macOS 启动项管理", code: "unsupported" };
  }
  const items: StartupItem[] = [];
  for (const { dir, scope } of startupDirs()) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".plist")) continue;
        const path = join(dir, entry.name);
        items.push({
          name: entry.name,
          label: (await readLabel(path)) || entry.name.replace(/\.plist$/, ""),
          path,
          scope,
          canDisable: scope === "user",
        });
      }
    } catch {
      /* 目录不存在或无权限：跳过 */
    }
  }
  return { ok: true, skill: "startup", action: "list", items, message: `共找到 ${items.length} 个启动项；用户级项目可关闭。` };
}

async function manageStartup(input: Record<string, unknown>) {
  if (platform() !== "darwin") return { error: "当前版本仅支持 macOS 启动项管理", code: "unsupported" };
  const action = text(input.action, "list");
  if (action === "list") return listStartupItems();
  const path = text(input.path);
  const name = text(input.name);
  if (!path && !name) return { error: "需要 path 或 name", code: "bad_request" };
  const backupDir = join(homedir(), "Library", "Application Support", "OAiX", "startup-backup");
  await mkdir(backupDir, { recursive: true });
  const uid = process.getuid?.() ?? 501;

  if (action === "enable") {
    if (!path || !existsSync(path)) return { error: "enable 需要传入 disable 返回的 backup 路径", code: "bad_request" };
    const realBackup = await realpath(path).catch(() => "");
    if (!realBackup || !isInside(realBackup, backupDir)) {
      return { error: "backup 必须位于 OAiX 启动项备份目录", code: "bad_request" };
    }
    const original = path.split(sep).pop() ?? "";
    const originalName = original.replace(/^\d+-/, "");
    if (!originalName.endsWith(".plist")) return { error: "backup 文件名不合法", code: "bad_request" };
    const target = join(homedir(), "Library", "LaunchAgents", originalName);
    await ensureParent(target);
    if (existsSync(target)) return { error: "目标启动项已存在，未覆盖", code: "exists" };
    await rename(realBackup, target).catch((err) => {
      throw new Error(`恢复启动项失败：${err instanceof Error ? err.message : "无法移动文件"}`);
    });
    await runFile("launchctl", ["bootstrap", `gui/${uid}`, target], { timeout: 5000 }).catch(() => undefined);
    return { ok: true, skill: "startup", action, item: { name: originalName }, path: target, message: "已恢复启动项。" };
  }

  const item = (await listStartupItems()).items?.find(
    (candidate) => candidate.path === path || candidate.name === name || candidate.label === name
  );
  if (!item) return { error: "没有找到这个启动项", code: "not_found" };
  if (!item.canDisable) {
    return {
      error: "系统级启动项需要管理员权限，当前版本不直接修改；可在系统设置的登录项中关闭。",
      code: "admin_required",
      item,
    };
  }

  try {
    if (action === "disable") {
      try {
        await runFile("launchctl", ["bootout", `gui/${uid}`, item.path], { timeout: 5000 });
      } catch {
        /* 未加载时 bootout 会报错，继续移动文件 */
      }
      const destination = join(backupDir, `${Date.now()}-${item.name}`);
      await rename(item.path, destination);
      return { ok: true, skill: "startup", action, item, backup: destination, message: "已关闭启动项，可随时恢复。" };
    }
    return { error: `不支持的启动项操作：${action}`, code: "bad_request" };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "启动项操作失败", code: "startup_failed" };
  }
}

/* -------------------------------- tools -------------------------------- */

export const systemSkillTools: AgentTool[] = [
  {
    name: "record_screen",
    description:
      "录制 macOS 屏幕与麦克风，输出 .mov 到工作区。用户说 /record、录屏、录制操作演示时使用。录制前会弹权限确认；需要在系统设置中允许屏幕录制和麦克风。",
    risk: "R2",
    permissionTool: "screen.record",
    permissionTitle: "录制屏幕",
    permissionDetail: (input) => `录屏 ${Number(input.durationSec ?? 10)} 秒${input.audio !== false ? "，包含麦克风" : ""}`,
    parameters: {
      type: "object",
      properties: {
        durationSec: { type: "number", description: "录制秒数，2-60，默认 10" },
        audio: { type: "boolean", description: "是否录制麦克风，默认 true" },
        display: { type: "number", description: "显示器编号，默认 1" },
        output: { type: "string", description: "可选输出相对路径" },
      },
      required: [],
    },
    run: async (input) => recordScreen(input),
  },
  {
    name: "transcribe_recording",
    description:
      "把工作区里的录音或录屏转成 SRT 字幕与 txt 逐字稿（macOS 系统语音识别）。用户说 /record 后要字幕、逐字稿、录音转文字时使用。首次会请求语音识别权限，并要求系统已开启 Siri 与听写。",
    risk: "R2",
    permissionTool: "speech.transcribe",
    permissionTitle: "转写录音",
    permissionDetail: (input) => `转写：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区内的 .mov/.m4a/.wav/.mp3 等音视频路径" },
        locale: { type: "string", description: "识别语言，默认 zh-CN" },
      },
      required: ["path"],
    },
    run: async (input) => transcribeRecording(input),
  },
  {
    name: "scan_junk",
    description:
      "扫描本机缓存、日志与临时目录，返回可清理项与占用大小；只读，不会删除。用户说 /clean、清理电脑垃圾、释放空间时使用。",
    risk: "R0",
    permissionTool: "fs.list",
    permissionTitle: "扫描缓存与临时文件",
    permissionDetail: () => "扫描用户缓存、日志、Xcode 派生数据与临时目录",
    parameters: { type: "object", properties: {} },
    run: async () => scanJunk(),
  },
  {
    name: "clean_junk",
    description:
      "把扫描结果中的缓存目录移入 macOS 废纸篓，可从废纸篓恢复。只接受 scan_junk 返回的路径，且拒绝整个缓存根目录。用户确认清理后调用。",
    risk: "R2",
    permissionTool: "junk.clean",
    permissionTitle: "清理缓存与临时文件",
    permissionDetail: (input) =>
      `移入废纸篓：${Array.isArray(input.paths) ? input.paths.join("、") : String(input.paths ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, description: "来自 scan_junk items[].children[].path 的绝对路径" },
      },
      required: ["paths"],
    },
    run: async (input) => cleanJunk(input),
  },
  {
    name: "startup_items",
    description:
      "列出 macOS 用户级与系统级开机启动项（LaunchAgents/LaunchDaemons），标出是否可关闭。用户说 /startup、开机自启、启动项时使用。",
    risk: "R0",
    permissionTool: "startup.list",
    permissionTitle: "查看开机启动项",
    permissionDetail: () => "读取 LaunchAgents 与 LaunchDaemons 清单，不修改任何项",
    parameters: { type: "object", properties: {} },
    run: async () => listStartupItems(),
  },
  {
    name: "manage_startup",
    description:
      "关闭或恢复 macOS 用户级启动项：disable 会把 plist 移到 OAiX 备份目录并 bootout，enable 需要 disable 返回的 backup 路径。系统级项目只展示，不直接修改。",
    risk: "R3",
    permissionTool: "startup.manage",
    permissionTitle: "修改开机启动项",
    permissionDetail: (input) => `${String(input.action ?? "disable")} 启动项：${String(input.name ?? input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "disable", "enable"] },
        name: { type: "string", description: "启动项文件名或 Label" },
        path: { type: "string", description: "启动项 plist 路径；enable 时传 disable 返回的 backup 路径" },
      },
      required: ["action"],
    },
    run: async (input) => manageStartup(input),
  },
];
