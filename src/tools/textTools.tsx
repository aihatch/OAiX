import React from "react";
import { defineTool, type ReactTool, type ToolRenderProps } from "@auipage/react";
import ResultCard from "../components/tool/ResultCard";

/** 字数统计结果 */
interface CountResult {
  chars: number;
  charsNoSpace: number;
  words: number;
  lines: number;
}

function countText(text: string): CountResult {
  return {
    chars: text.length,
    charsNoSpace: text.replace(/\s/g, "").length,
    words: (text.match(/[\u4e00-\u9fa5]|[a-zA-Z0-9]+/g) ?? []).length,
    lines: text ? text.split(/\r\n|\r|\n/).length : 0,
  };
}

function CountView({ result }: ToolRenderProps) {
  const r = (result ?? {}) as CountResult;
  const meta = `共 ${r.chars} 字符`;
  const body = [
    `字符数：${r.chars}`,
    `不含空白：${r.charsNoSpace}`,
    `词/词组：${r.words}`,
    `行数：${r.lines}`,
  ].join("\n");
  return <ResultCard title="字数统计" text={body} meta={meta} copyable={false} />;
}

function formatJson(text: string): { ok: boolean; output: string; error?: string } {
  try {
    const parsed = JSON.parse(text);
    return { ok: true, output: JSON.stringify(parsed, null, 2) };
  } catch (e) {
    return { ok: false, output: "", error: e instanceof Error ? e.message : "解析失败" };
  }
}

function JsonView({ result, status }: ToolRenderProps) {
  const r = (result ?? {}) as { ok: boolean; output: string; error?: string };
  if (!r.ok || status === "error") {
    return <ResultCard title="JSON 格式化" text={r.error || "JSON 无效"} copyable={false} />;
  }
  return <ResultCard title="JSON 格式化" text={r.output} />;
}

function b64Encode(text: string): string {
  return btoa(unescape(encodeURIComponent(text)));
}

function b64Decode(text: string): string {
  return decodeURIComponent(escape(atob(text.trim())));
}

function B64View({ result }: ToolRenderProps) {
  const r = (result ?? {}) as { ok: boolean; output: string; error?: string };
  if (!r.ok) return <ResultCard title="Base64 解码" text={r.error || "解码失败"} copyable={false} />;
  return <ResultCard title="Base64 结果" text={r.output} />;
}

function urlEncode(text: string): string {
  return encodeURIComponent(text);
}

function urlDecode(text: string): string {
  return decodeURIComponent(text.trim());
}

function UrlView({ result }: ToolRenderProps) {
  const r = (result ?? {}) as { ok: boolean; output: string; error?: string };
  if (!r.ok) return <ResultCard title="URL 解码" text={r.error || "解码失败"} copyable={false} />;
  return <ResultCard title="URL 结果" text={r.output} />;
}

const textSchema = {
  type: "object",
  properties: { text: { type: "string", description: "待处理的文本" } },
  required: ["text"],
};

export const textTools: ReactTool[] = [
  defineTool({
    name: "count_text",
    description: "统计文本的字符数、不含空白字符数、词/词组数与行数",
    parameters: textSchema,
    execute: (args) => countText(String(args.text ?? "")),
    render: CountView,
  }),
  defineTool({
    name: "format_json",
    description: "校验并格式化一段 JSON 文本，输出缩进后的结构",
    parameters: textSchema,
    execute: (args) => formatJson(String(args.text ?? "")),
    render: JsonView,
  }),
  defineTool({
    name: "base64_encode",
    description: "把文本编码为 Base64",
    parameters: textSchema,
    execute: (args) => ({ ok: true, output: b64Encode(String(args.text ?? "")) }),
    render: B64View,
  }),
  defineTool({
    name: "base64_decode",
    description: "把 Base64 文本解码为原始字符串",
    parameters: textSchema,
    execute: (args) => {
      try {
        return { ok: true, output: b64Decode(String(args.text ?? "")) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "解码失败" };
      }
    },
    render: B64View,
  }),
  defineTool({
    name: "url_encode",
    description: "对文本做 URL 编码（encodeURIComponent）",
    parameters: textSchema,
    execute: (args) => ({ ok: true, output: urlEncode(String(args.text ?? "")) }),
    render: UrlView,
  }),
  defineTool({
    name: "url_decode",
    description: "对 URL 编码文本解码（decodeURIComponent）",
    parameters: textSchema,
    execute: (args) => {
      try {
        return { ok: true, output: urlDecode(String(args.text ?? "")) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "解码失败" };
      }
    },
    render: UrlView,
  }),
];
