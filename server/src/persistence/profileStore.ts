import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { workspaceRoot } from "../config/paths";

export interface UserProfile {
  /** 界面显示名；没设置时回落为系统账户名 */
  name: string;
  /** 当前生效头像，可能是用户自定义，也可能是系统账户头像 */
  avatar: string;
  /** 系统账户名，只读，不作为昵称 */
  systemUsername: string;
  /** 系统账户头像（best effort，读不到为空） */
  systemAvatar: string;
  /** 当前头像是否由用户设置 */
  customAvatar: boolean;
  homeDir: string;
  workspaceRoot: string;
  updatedAt: string;
}

interface ProfileFile {
  name?: string;
  avatar?: string;
  updatedAt?: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = join(__dirname, "..", "..", "data", "profile.json");
const MAX_AVATAR_CHARS = 700_000;

function read(): ProfileFile {
  try {
    if (!existsSync(FILE)) return {};
    return JSON.parse(readFileSync(FILE, "utf-8")) as ProfileFile;
  } catch {
    return {};
  }
}

function systemUsername(): string {
  try {
    return userInfo().username || process.env.USER || process.env.USERNAME || "本机用户";
  } catch {
    return process.env.USER || process.env.USERNAME || "本机用户";
  }
}

function dataUrl(buffer: Buffer, mime: string): string {
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

function sniffImage(buffer: Buffer): string | null {
  if (buffer.length < 8) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

/**
 * macOS 账户图片保存在目录服务 JPEGPhoto 字段里，直接解码成 data URL。
 * 其它平台做轻量 best effort：Linux 常见 ~/.face，Windows 暂不猜测注册表。
 */
function loadSystemAvatar(username: string): string {
  try {
    if (process.platform === "darwin") {
      const output = execFileSync(
        "/usr/bin/dscl",
        [".", "-read", `/Users/${username}`, "JPEGPhoto"],
        { encoding: "utf8", timeout: 4000, maxBuffer: 4 * 1024 * 1024 }
      );
      const hex = output.replace(/^JPEGPhoto:\s*/m, "").replace(/\s+/g, "");
      if (hex.length > 1024 && hex.length % 2 === 0 && /^[0-9a-f]+$/i.test(hex)) {
        const buffer = Buffer.from(hex, "hex");
        if (buffer.length <= 2 * 1024 * 1024 && buffer[0] === 0xff && buffer[1] === 0xd8) {
          return dataUrl(buffer, "image/jpeg");
        }
      }
    }

    if (process.platform === "linux") {
      for (const candidate of [join(homedir(), ".face"), join(homedir(), ".face.icon")]) {
        if (!existsSync(candidate)) continue;
        const stats = statSync(candidate);
        if (!stats.isFile() || stats.size > 1024 * 1024) continue;
        const buffer = readFileSync(candidate);
        const mime = sniffImage(buffer);
        if (mime) return dataUrl(buffer, mime);
      }
    }
  } catch {
    /* 系统头像只是锦上添花，读不到就走前端首字母头像 */
  }
  return "";
}

let cachedSystemAvatar: { username: string; avatar: string } | null = null;

function getSystemAvatar(username: string): string {
  if (cachedSystemAvatar?.username === username) return cachedSystemAvatar.avatar;
  const avatar = loadSystemAvatar(username);
  cachedSystemAvatar = { username, avatar };
  return avatar;
}

function ensureWorkspace(): string {
  const root = workspaceRoot();
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    /* 目录不可建时仍然把路径交给界面，由具体操作报告错误 */
  }
  return root;
}

export function getUserProfile(): UserProfile {
  const saved = read();
  const username = systemUsername();
  const systemAvatar = getSystemAvatar(username);
  const customAvatar = typeof saved.avatar === "string" && saved.avatar.length > 0;
  const customName = typeof saved.name === "string" ? saved.name.trim() : "";

  return {
    name: customName || username,
    avatar: customAvatar ? saved.avatar! : systemAvatar,
    systemUsername: username,
    systemAvatar,
    customAvatar,
    homeDir: homedir(),
    workspaceRoot: ensureWorkspace(),
    updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : "",
  };
}

function validAvatar(value: string): boolean {
  if (value.length > MAX_AVATAR_CHARS) return false;
  if (value.startsWith("data:image/")) return true;
  return /^https:\/\/.+/i.test(value);
}

export function updateUserProfile(patch: { name?: unknown; avatar?: unknown }): UserProfile {
  const saved = read();

  if (patch.name !== undefined) {
    if (typeof patch.name !== "string") throw new Error("昵称格式不正确");
    const name = patch.name.trim();
    if (name.length > 24) throw new Error("昵称不能超过 24 个字符");
    if (name) saved.name = name;
    else delete saved.name;
  }

  if (patch.avatar !== undefined) {
    if (typeof patch.avatar !== "string") throw new Error("头像格式不正确");
    const avatar = patch.avatar.trim();
    if (!avatar) delete saved.avatar;
    else {
      if (!validAvatar(avatar)) throw new Error("头像需为本地图片或 https 地址");
      saved.avatar = avatar;
    }
  }

  saved.updatedAt = new Date().toISOString();
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(saved, null, 2), "utf-8");
  } catch {
    throw new Error("无法保存个人资料");
  }

  return getUserProfile();
}
