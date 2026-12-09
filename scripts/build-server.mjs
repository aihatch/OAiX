#!/usr/bin/env node
/**
 * 把本地引擎打成单文件，安装包不再携带 tsx 与 TypeScript 编译器。
 *
 * 之前用 `node --import tsx src/desktop/entry.ts` 直接跑源码，等于把编译器
 * （tsx + 两份 esbuild 二进制，约 22MB）塞进每个用户的机器，启动时还要现场转译。
 * 这里用 esbuild 在构建期打好包，运行时只执行 server/dist/entry.mjs。
 *
 * 依赖策略：只有「必须按文件存在」的包留成 external，其余纯 JS 依赖一律内联。
 * 早先整棵树都 external，等于把 docx / exceljs / langgraph / zod 等三十多个包
 * 原样搬进安装包（约 90MB）；内联后运行时 node_modules 只剩原生模块与
 * pdfjs 的 wasm / cmaps 资源，安装包因此少掉约 80MB。
 */
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverRoot = join(repoRoot, "server");
const outDir = join(serverRoot, "dist");

/**
 * 只能留成外部依赖的包：
 * - better-sqlite3 是原生模块，.node 文件不能被 esbuild 内联；
 * - pdfjs-dist 运行时按路径加载 worker / wasm / cmaps，且是动态 import，
 *   内联后会丢掉这些旁路资源，只能整包保留。
 */
const EXTERNAL = ["better-sqlite3", "pdfjs-dist", "pdfjs-dist/*"];

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const result = await build({
  entryPoints: [join(serverRoot, "src", "desktop", "entry.ts")],
  outfile: join(outDir, "entry.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: EXTERNAL,
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
  metafile: true,
  // 少数依赖用 require 读自身 package.json 取版本号，内联后没有真实文件可读。
  banner: {
    js: [
      "import { createRequire as __oaixCreateRequire } from 'node:module';",
      "const require = __oaixCreateRequire(import.meta.url);",
    ].join("\n"),
  },
});

// systemSkills 通过 import.meta.url 定位旁路的 swift 脚本，打包后位于 dist/swift。
const swiftDir = join(serverRoot, "src", "agent", "tools", "swift");
if (existsSync(swiftDir)) {
  cpSync(swiftDir, join(outDir, "swift"), { recursive: true });
}

const bytes = statSync(join(outDir, "entry.mjs")).size;
const externals = Object.keys(result.metafile.inputs)
  .filter((input) => input.startsWith("external:"))
  .map((input) => input.slice("external:".length));
console.log(`[oaix] 引擎打包完成：server/dist/entry.mjs（${(bytes / 1024).toFixed(0)} KB）`);
if (externals.length) console.log(`[oaix] 外部依赖：${[...new Set(externals)].join(", ")}`);