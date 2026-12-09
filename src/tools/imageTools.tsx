import React from "react";
import { defineTool, type ReactTool, type ToolRenderProps } from "@auipage/react";
import ResultCard from "../components/tool/ResultCard";

/** 图片压缩入参：以 dataURL 传入；quality 0~1；maxWidth 限制最大宽度 */
interface CompressArgs {
  dataUrl: string;
  quality?: number;
  maxWidth?: number;
  format?: "image/webp" | "image/jpeg" | "image/png";
}

interface CompressResult {
  ok: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  originalSize?: number;
  outputSize?: number;
  error?: string;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}

async function compressImage(args: CompressArgs): Promise<CompressResult> {
  try {
    const quality = Math.min(1, Math.max(0.1, args.quality ?? 0.8));
    const format = args.format ?? "image/webp";
    const img = await loadImage(args.dataUrl);

    let { naturalWidth: w, naturalHeight: h } = img;
    const maxWidth = args.maxWidth ?? 1280;
    if (w > maxWidth) {
      const ratio = maxWidth / w;
      w = maxWidth;
      h = Math.round(h * ratio);
    }

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 初始化失败");
    ctx.drawImage(img, 0, 0, w, h);

    const dataUrl = canvas.toDataURL(format, quality);
    const originalSize = estimateSize(args.dataUrl);
    const outputSize = estimateSize(dataUrl);

    return {
      ok: true,
      dataUrl,
      width: w,
      height: h,
      originalSize,
      outputSize,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "压缩失败" };
  }
}

function estimateSize(dataUrl: string): number {
  const base64 = dataUrl.split(",")[1] ?? "";
  return Math.round((base64.length * 3) / 4);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function CompressView({ result }: ToolRenderProps) {
  const r = (result ?? {}) as CompressResult;
  if (!r.ok) {
    return <ResultCard title="图片压缩" text={r.error || "压缩失败"} copyable={false} />;
  }
  const ratio = r.originalSize ? Math.round((r.outputSize! / r.originalSize!) * 100) : 0;
  const meta = `${r.width}×${r.height} · ${formatSize(r.outputSize!)}（原 ${formatSize(r.originalSize!)}，${ratio}%）`;

  return (
    <div className="ll-tool-card">
      <div className="ll-tool-card-head">
        <span className="ll-tool-card-title">图片压缩</span>
        <span className="ll-tool-card-meta">{meta}</span>
      </div>
      {r.dataUrl && <img className="ll-tool-image" src={r.dataUrl} alt="压缩结果" />}
      <div className="ll-tool-card-actions">
        {r.dataUrl && (
          <a className="ll-tool-card-btn" href={r.dataUrl} download="compressed.webp">
            下载图片
          </a>
        )}
      </div>
    </div>
  );
}

const compressSchema = {
  type: "object",
  properties: {
    dataUrl: { type: "string", description: "图片的 DataURL（base64）" },
    quality: { type: "number", description: "压缩质量 0.1~1，默认 0.8" },
    maxWidth: { type: "number", description: "最大宽度（px），默认 1280" },
    format: {
      type: "string",
      enum: ["image/webp", "image/jpeg", "image/png"],
      description: "输出格式，默认 WebP",
    },
  },
  required: ["dataUrl"],
};

export const imageTools: ReactTool[] = [
  defineTool({
    name: "compress_image",
    description: "在浏览器端压缩图片，可限制宽度、调整质量与输出格式",
    parameters: compressSchema,
    execute: (args) => compressImage(args as CompressArgs),
    render: CompressView,
  }),
];
