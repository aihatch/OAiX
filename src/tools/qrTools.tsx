import React from "react";
import QRCode from "qrcode";
import { defineTool, type ReactTool, type ToolRenderProps } from "@auipage/react";
import ResultCard from "../components/tool/ResultCard";

interface QrResult {
  ok: boolean;
  dataUrl?: string;
  text?: string;
  error?: string;
}

async function makeQr(text: string): Promise<QrResult> {
  try {
    const dataUrl = await QRCode.toDataURL(text, {
      width: 320,
      margin: 2,
      color: { dark: "#2e7d73", light: "#ffffff" },
    });
    return { ok: true, dataUrl, text };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "生成失败" };
  }
}

function QrView({ result }: ToolRenderProps) {
  const r = (result ?? {}) as QrResult;
  if (!r.ok) {
    return <ResultCard title="二维码" text={r.error || "生成失败"} copyable={false} />;
  }
  return (
    <div className="ll-tool-card">
      <div className="ll-tool-card-head">
        <span className="ll-tool-card-title">二维码</span>
        <span className="ll-tool-card-meta">{r.text}</span>
      </div>
      {r.dataUrl && <img className="ll-tool-image" src={r.dataUrl} alt="二维码" />}
      <div className="ll-tool-card-actions">
        {r.dataUrl && (
          <a className="ll-tool-card-btn" href={r.dataUrl} download="qrcode.png">
            下载二维码
          </a>
        )}
      </div>
    </div>
  );
}

export const qrTools: ReactTool[] = [
  defineTool({
    name: "make_qrcode",
    description: "把一段文本或链接生成二维码图片",
    parameters: {
      type: "object",
      properties: { text: { type: "string", description: "要生成二维码的文本或链接" } },
      required: ["text"],
    },
    execute: (args) => makeQr(String(args.text ?? "")),
    render: QrView,
  }),
];
