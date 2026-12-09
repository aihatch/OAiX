import { existsSync } from "node:fs";
import { extname, resolve } from "node:path";
import { stampedOutputPath } from "./workspaceFiles";

export function withExtension(requested: string, ext: string): string {
  if (!requested) return requested;
  const current = extname(requested);
  return current ? requested.slice(0, -current.length) + ext : `${requested}${ext}`;
}

export function assertNotSameSource(sourceAbs: string, targetAbs: string): void {
  if (resolve(sourceAbs) === resolve(targetAbs)) {
    throw Object.assign(new Error("输出路径不能与源文件相同，请换一个文件名"), { code: "same_file" });
  }
}

export function assertWritableTarget(targetAbs: string): void {
  if (existsSync(targetAbs)) {
    throw Object.assign(new Error("目标文件已存在，请换一个文件名，避免覆盖原有文件"), { code: "exists" });
  }
}

export function uniqueMediaOutput(
  title: string,
  ext: string,
  requested: string | undefined,
  prefix: string
) {
  if (requested) {
    return stampedOutputPath(title, ext.replace(/^\./, ""), requested, prefix);
  }
  for (let index = 0; index < 50; index += 1) {
    const candidate = stampedOutputPath(
      index === 0 ? title : `${title}-${index + 1}`,
      ext.replace(/^\./, ""),
      undefined,
      prefix
    );
    if (!existsSync(candidate.abs)) return candidate;
  }
  throw Object.assign(new Error("同一时间内生成的文件过多，请稍后重试或指定输出文件名"), { code: "output_conflict" });
}
