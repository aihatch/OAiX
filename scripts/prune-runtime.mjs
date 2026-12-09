#!/usr/bin/env node
/**
 * 裁剪安装包里的 Node 运行时依赖。
 *
 * 根 package.json 同时包含前端与本地引擎依赖，直接复制 node_modules 会把
 * React、CodeMirror、Vite 等只在前端构建阶段使用的包也带进 DMG。这里从
 * server/runtime-dependencies.json 的直接依赖出发，按实际安装布局解析
 * dependencies / peerDependencies，只保留本地引擎启动与技能执行所需的包。
 */
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRoot = process.argv[2] ? resolve(process.argv[2]) : join(repoRoot, "src-tauri", "resources", "runtime");
const modulesRoot = join(runtimeRoot, "node_modules");

if (!existsSync(modulesRoot)) {
  throw new Error(`未找到运行时 node_modules：${modulesRoot}`);
}

const direct = JSON.parse(readFileSync(join(repoRoot, "server", "runtime-dependencies.json"), "utf8")).direct;
if (!Array.isArray(direct) || direct.length === 0) throw new Error("server/runtime-dependencies.json 缺少 direct 列表");

function packageDir(name, fromDir) {
  let current = fromDir;
  while (true) {
    const candidate = join(current, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (current === repoRoot || current === runtimeRoot || current === modulesRoot) break;
    const marker = `${sep}node_modules${sep}`;
    const index = current.lastIndexOf(marker);
    if (index >= 0) {
      current = current.slice(0, index);
      continue;
    }
    if (current.endsWith(`${sep}node_modules`)) {
      current = dirname(current);
      continue;
    }
    break;
  }
  return null;
}

/**
 * 运行时不需要的传递依赖：better-sqlite3 的 prebuild-install 只在 npm install
 * 阶段下载预编译二进制，装完之后运行时不会再碰它，连带一个 tar-fs 依赖树。
 */
const SKIP_DEPENDENCIES = {
  "better-sqlite3": new Set(["prebuild-install"]),
};

const keep = new Set();
const missing = [];
function visit(name, fromDir, parentName) {
  if (parentName && SKIP_DEPENDENCIES[parentName]?.has(name)) return;
  const dir = packageDir(name, fromDir);
  if (!dir) {
    missing.push(name);
    return;
  }
  if (keep.has(dir)) return;
  keep.add(dir);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  for (const field of ["dependencies", "peerDependencies"]) {
    for (const dep of Object.keys(manifest[field] || {})) {
      if (field === "peerDependencies" && manifest.peerDependenciesMeta?.[dep]?.optional) continue;
      visit(dep, dir, manifest.name);
    }
  }
  // optionalDependencies 仅保留当前平台实际安装的包；例如 pdfjs 的
  // @napi-rs/canvas 只在页面栅格化时使用，文本抽取不依赖它。
  for (const dep of Object.keys(manifest.optionalDependencies || {})) {
    const optionalDir = packageDir(dep, dir);
    if (optionalDir && dep === "@napi-rs/canvas") continue;
    if (optionalDir) visit(dep, dir);
  }
}

for (const name of direct) visit(name, runtimeRoot);
if (missing.length) throw new Error(`运行时直接依赖未安装：${missing.join(", ")}`);

function sizeKiB(path) {
  return Number(execFileSync("du", ["-sk", path], { encoding: "utf8" }).trim().split(/\s+/)[0]);
}

const before = sizeKiB(modulesRoot);
let removedBytes = 0;
let removedCount = 0;

function pruneScope(scopeDir) {
  for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = join(scopeDir, entry.name);
    if (keep.has(full)) continue;
    removedBytes += sizeKiB(full) * 1024;
    rmSync(full, { recursive: true, force: true });
    removedCount += 1;
  }
}

for (const entry of readdirSync(modulesRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === ".bin") continue;
  const full = join(modulesRoot, entry.name);
  if (entry.name.startsWith("@")) {
    pruneScope(full);
    if (readdirSync(full).length === 0) rmSync(full, { recursive: true, force: true });
    continue;
  }
  if (keep.has(full)) continue;
  removedBytes += sizeKiB(full) * 1024;
  rmSync(full, { recursive: true, force: true });
  removedCount += 1;
}

// 保留的包里也可能带 source map、类型声明、测试与示例；它们不参与运行。
const DROP_DIRS = new Set([
  "test",
  "tests",
  "__tests__",
  "example",
  "examples",
  "docs",
  "doc",
  "coverage",
  ".github",
  ".vscode",
]);
const DROP_SUFFIX = [".map", ".d.ts", ".d.cts", ".d.mts", ".md", ".markdown", ".flow", ".tsbuildinfo", ".ts"];
// 声明文件与许可证/说明文件同名时保留，便于合规核对。
const KEEP_FILE = /^(licen[sc]e|notice|copying|authors)/i;

/**
 * 个别包提供了多套构建产物，安装包只需要运行时真正会走的那一套。
 * 规则按包名写死，便于随依赖升级逐条核对。
 */
const PACKAGE_DROP = {
  // 只用 legacy/build/pdf.mjs 与 cmaps / standard_fonts / wasm
  "pdfjs-dist": ["build", "web", "types"],
  // 运行时只要 build/Release/better_sqlite3.node；deps 里是 SQLite 合并源码
  // （sqlite3.c 约 10MB），src 与 build 下的中间产物都只在编译阶段有用。
  "better-sqlite3": [
    "deps",
    "src",
    "binding.gyp",
    "build/Makefile",
    "build/config.gypi",
    "build/better_sqlite3.target.mk",
    "build/deps",
    "build/Release/obj",
    "build/Release/obj.target",
    "build/Release/.deps",
  ],
  // main 指向 cjs/index.js
  "pdf-lib": ["es", "ts3.4", "src", "yarn.lock"],
  // @langchain/core 只引 js-tiktoken/lite（走 dist/chunk-*.js），编码表在运行时按需下载
  "js-tiktoken": ["dist/ranks", "dist/index.js", "dist/index.cjs"],
  // exports 里 ESM/CJS 都有，浏览器用的 umd 变体不会被加载（iife 由通用规则移除）
  docx: ["dist/index.umd.cjs"],
};

function dropPath(full) {
  if (!existsSync(full)) return;
  try {
    removedBytes += sizeKiB(full) * 1024;
    rmSync(full, { recursive: true, force: true });
    removedCount += 1;
  } catch {
    /* 已经在别处删掉 */
  }
}

function trimPackage(root) {
  /** depth 从包根算起：只在包根那一层判断「测试/示例/文档」目录，
   *  避免误删 lib/doc/workbook.js 这类真正的运行时代码。 */
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth === 0 && DROP_DIRS.has(entry.name)) {
          dropPath(full);
          continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (KEEP_FILE.test(entry.name)) continue;
      if (DROP_SUFFIX.some((suffix) => entry.name.endsWith(suffix))) dropPath(full);
    }
  };
  walk(root, 0);
}

// 按包裁剪多余构建变体。整体 iife 产物（<script> 用法）统一移除。
function dropIifeBundles(dir, depth = 0) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth < 4) dropIifeBundles(full, depth + 1);
      continue;
    }
    if (entry.name.endsWith(".iife.js") || entry.name.endsWith(".iife.cjs")) dropPath(full);
  }
}

function eachPackage(callback) {
  for (const entry of readdirSync(modulesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === ".bin") continue;
    if (entry.name.startsWith("@")) {
      for (const scoped of readdirSync(join(modulesRoot, entry.name), { withFileTypes: true })) {
        if (scoped.isDirectory()) callback(entry.name, join(modulesRoot, entry.name, scoped.name));
      }
      continue;
    }
    callback(entry.name, join(modulesRoot, entry.name));
  }
}

eachPackage((name, packageRoot) => {
  trimPackage(packageRoot);
  dropIifeBundles(packageRoot);
  for (const relative of PACKAGE_DROP[name] ?? []) dropPath(join(packageRoot, relative));
});

const after = sizeKiB(modulesRoot);
console.log(`[oaix] 运行时依赖裁剪：${Math.round(before / 1024)} MB → ${Math.round(after / 1024)} MB`);
console.log(`[oaix] 保留 ${keep.size} 个包，移除 ${removedCount} 项（约 ${Math.round(removedBytes / 1024 / 1024)} MB）`);
