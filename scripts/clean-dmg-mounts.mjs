#!/usr/bin/env node
// 清理 Tauri DMG 打包失败后残留的读写镜像，避免下一次打包因多个挂载卷冲突而失败。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") process.exit(0);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const macosDir = join(root, "src-tauri", "target", "release", "bundle", "macos");
const rwPrefix = join(macosDir, "rw.");

let info = "";
try {
  info = execFileSync("hdiutil", ["info"], { encoding: "utf8" });
} catch {
  process.exit(0);
}

let detached = 0;
for (const block of info.split("================================================")) {
  const image = block.match(/image-path\s*:\s*(.+)/)?.[1]?.trim();
  const disk = block.match(/^\/dev\/disk\d+/m)?.[0];
  if (!image || !disk || !resolve(image).startsWith(rwPrefix)) continue;
  try {
    execFileSync("hdiutil", ["detach", "-force", disk], { stdio: "ignore" });
    console.log(`[oaix] 已卸载残留镜像 ${disk} ${image}`);
    detached += 1;
  } catch (error) {
    console.warn(`[oaix] 无法卸载 ${disk}：${error.message}`);
  }
}

if (existsSync(macosDir)) {
  for (const name of readdirSync(macosDir)) {
    if (name.startsWith("rw.") && name.endsWith(".dmg")) {
      rmSync(join(macosDir, name), { force: true });
      console.log(`[oaix] 已删除残留镜像文件 ${name}`);
    }
  }
}

if (!detached) console.log("[oaix] 没有残留的 DMG 镜像");
