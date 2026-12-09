#!/usr/bin/env node
/**
 * 把本地引擎准备到应用自己的数据目录。
 *
 * macOS 会把桌面、文稿等目录纳入 TCC 隐私保护：从 Finder 启动的 App
 * 直接读取项目目录时会停在系统授权上。构建阶段由终端准备好运行时，
 * App 启动时只读取 Application Support，不再触碰受保护目录。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 与桌面壳使用同一套平台数据目录，避免 Windows / Linux 仍去找 macOS 路径。 */
function appDataRoot() {
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support");
  }
  if (process.platform === "win32") {
    return process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming");
  }
  return process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share");
}

const runtimeRoot =
  process.env.OAiX_RUNTIME_ROOT?.trim() || join(appDataRoot(), "OAiX", "runtime");
const sourceModules = join(repoRoot, "node_modules");
const targetModules = join(runtimeRoot, "node_modules");
const lockFile = join(repoRoot, "package-lock.json");
const marker = join(targetModules, ".oaix-runtime");

function mtime(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function cloneModules() {
  if (existsSync(targetModules)) rmSync(targetModules, { recursive: true, force: true });
  if (process.platform === "darwin") {
    let result = spawnSync("/bin/cp", ["-c", "-R", sourceModules, targetModules], { stdio: "inherit" });
    if (result.status !== 0) {
      if (existsSync(targetModules)) rmSync(targetModules, { recursive: true, force: true });
      result = spawnSync("/bin/cp", ["-R", sourceModules, targetModules], { stdio: "inherit" });
    }
    if (result.status !== 0) throw new Error("复制 node_modules 失败");
  } else {
    cpSync(sourceModules, targetModules, { recursive: true });
  }
  writeFileSync(marker, "OAiX runtime dependencies\n", "utf-8");
}

if (!existsSync(sourceModules)) {
  throw new Error("未找到 node_modules，请先在项目根执行 npm install");
}

mkdirSync(join(runtimeRoot, "server"), { recursive: true });

if (!existsSync(targetModules) || (existsSync(lockFile) && mtime(lockFile) > mtime(marker))) {
  console.log("[oaix] 准备运行时依赖（首次约 3 秒）…");
  cloneModules();
}

const sourceCode = join(repoRoot, "server", "src");
const targetCode = join(runtimeRoot, "server", "src");
rmSync(targetCode, { recursive: true, force: true });
cpSync(sourceCode, targetCode, { recursive: true });
for (const file of ["package.json", "package-lock.json", "tsconfig.json", "tsconfig.server.json"]) {
  const from = join(repoRoot, file);
  if (existsSync(from)) cpSync(from, join(runtimeRoot, file));
}
for (const file of [".env.default"]) {
  const from = join(repoRoot, "server", file);
  if (existsSync(from)) cpSync(from, join(runtimeRoot, "server", file));
}

const sourceData = join(repoRoot, "server", "data");
const targetData = join(runtimeRoot, "server", "data");
if (!existsSync(targetData) && existsSync(sourceData)) {
  cpSync(sourceData, targetData, { recursive: true });
}

let version = "0.1.0";
try {
  version = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf-8")).version || version;
} catch {
  /* 保持默认 */
}
writeFileSync(
  join(runtimeRoot, ".oaix-runtime.json"),
  JSON.stringify({ version, preparedAt: new Date().toISOString(), source: repoRoot }, null, 2),
  "utf-8"
);
console.log(`[oaix] 运行时已准备：${runtimeRoot}`);
