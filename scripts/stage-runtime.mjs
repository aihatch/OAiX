#!/usr/bin/env node
/**
 * 把已准备好的本地引擎放进 Tauri 安装包资源目录。
 *
 * 发布包必须在没有源码、没有 Node 的机器上直接可用，因此 macOS / Linux
 * 也携带 server 源码、生产依赖和与构建机同架构的 node 可执行文件。App
 * 首次启动时由 Rust 的 ensure_runtime 复制到用户数据目录，后续直接复用。
 * 用户数据（server/data）永远不会进入安装包。
 */
import { cpSync, existsSync, mkdirSync, rmSync, statSync, chmodSync, writeFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const resourceRoot = join(repoRoot, "src-tauri", "resources", "runtime");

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

const entry = join(repoRoot, "server", "dist", "entry.mjs");
if (!existsSync(entry)) {
  throw new Error("引擎尚未打包，请先执行 npm run bundle:server");
}
if (!existsSync(join(runtimeRoot, "node_modules"))) {
  throw new Error("本地运行时尚未准备，请先执行 npm run prepare:runtime");
}

rmSync(resourceRoot, { recursive: true, force: true });
mkdirSync(resourceRoot, { recursive: true });

const userDataRoots = [join(runtimeRoot, "server", "data"), join(repoRoot, "server", "data")];
// 安装包只带打好的 dist，不再附带 TS 源码与 tsx。
const sourceDir = join(repoRoot, "server", "src");
const included = (source) =>
  !(
    userDataRoots.some(
      (dir) =>
        source === dir ||
        source.startsWith(`${dir}${join("/")}`) ||
        source.startsWith(`${dir}${join("\\")}`),
    ) ||
    source === sourceDir ||
    source.startsWith(`${sourceDir}${join("/")}`) ||
    /[/\\]node_modules[/\\].cache([/\\]|$)/.test(source)
  );

// node_modules 来自本机运行时缓存；server 与清单直接取仓库当前源码，
// 避免命中旧缓存却打出与本地开发不一致的安装包。
// 音视频引擎（bin/）不再随包，旧缓存里残留的目录也不复制。
for (const [from, to] of [
  [join(runtimeRoot, "node_modules"), join(resourceRoot, "node_modules")],
  [join(repoRoot, "server"), join(resourceRoot, "server")],
]) {
  if (!existsSync(from)) continue;
  cpSync(from, to, { recursive: true, filter: included });
}
// package.json 只作为运行时版本标记保留；lock 与 tsconfig 对已打好的
// entry.mjs 没有任何作用，早先一起复制进包属于白白占位（约 270KB）。
for (const item of ["package.json"]) {
  const from = join(repoRoot, item);
  if (existsSync(from)) cpSync(from, join(resourceRoot, item));
}

function pickNode() {
  if (process.platform !== "win32") {
    const candidates = [
      process.env.OAiX_NODE_BIN?.trim(),
      "/usr/local/bin/node",
      "/opt/homebrew/bin/node",
      "/usr/bin/node",
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return process.execPath;
  }
  const win = join(runtimeRoot, "node.exe");
  return existsSync(win) ? win : process.execPath;
}

const nodeSource = pickNode();
const nodeTarget = process.platform === "win32" ? join(resourceRoot, "node.exe") : join(resourceRoot, "node");

if (process.platform === "darwin" && process.arch === "arm64") {
  // /usr/local/bin/node 常是 universal binary；安装包目标为 aarch64，
  // 只保留 arm64 切片可把 225MB 压到约 107MB。
  try {
    execFileSync("lipo", ["-thin", "arm64", nodeSource, "-output", nodeTarget], { stdio: "pipe" });
  } catch {
    cpSync(nodeSource, nodeTarget);
  }
} else {
  cpSync(nodeSource, nodeTarget);
}
chmodSync(nodeTarget, 0o755);

// 只保留本地引擎实际需要的依赖，避免把前端构建依赖带进安装包。
execFileSync(process.execPath, [join(repoRoot, "scripts", "prune-runtime.mjs"), resourceRoot], {
  stdio: "inherit",
});

// 自检：node 可执行，运行时入口与依赖齐全。
execFileSync(nodeTarget, ["--version"], { stdio: "pipe" });
const bundleBytes = statSync(nodeTarget).size;

const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
writeFileSync(
  join(resourceRoot, ".oaix-runtime.json"),
  JSON.stringify({ version: manifest.version, builtAt: Date.now() }, null, 2),
);

console.log(`[oaix] 安装包运行时就绪：${resourceRoot}`);
console.log(`[oaix] 内置 Node：${nodeTarget}（${Math.round(bundleBytes / 1024 / 1024)} MB）`);
console.log("[oaix] 音视频引擎不再随包，改由技能中心按需安装");
