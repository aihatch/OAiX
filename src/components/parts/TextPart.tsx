import React from "react";
import MarkdownText from "./MarkdownText";

/** 文本片段渲染：助手正文走轻量 Markdown */
export default function TextPart({ text }: { text: string }) {
  return (
    <span className="ll-text-part">
      <MarkdownText text={text} />
    </span>
  );
}
