import React, { useState } from "react";
import type { ChatContentPart } from "../../runtime/store";
import MarkdownText from "./MarkdownText";

interface ThinkingBlockProps {
  parts: ChatContentPart[];
  /** 是否已出现正文（第三阶段）；出现后思考过程默认折叠 */
  hasBody: boolean;
}

/** 折叠箭头：展开时朝下，收起时朝右 */
function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`ll-thinking-chevron${open ? " is-open" : ""}`}
    >
      <polyline points="9 6 15 12 9 18" />
    </svg>
  );
}

/**
 * 第二阶段：思考过程。
 * - 正文尚未出现时自动展开，实时流式展示推理；
 * - 正文一开始出现就默认折叠成一行「思考过程」，用户可点击展开/收起。
 */
export default function ThinkingBlock({ parts, hasBody }: ThinkingBlockProps) {
  const text = parts
    .map((p) => (p.type === "thinking" ? p.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();

  const [manual, setManual] = useState<boolean | null>(null);
  const autoOpen = !hasBody;
  const open = manual ?? autoOpen;

  if (!text) return null;

  return (
    <div className={`ll-thinking${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="ll-thinking-head"
        onClick={() => setManual(!open)}
        aria-expanded={open}
      >
        <ChevronIcon open={open} />
        <span className="ll-thinking-label">思考过程</span>
        <span className="ll-thinking-hint">{open ? "收起" : "展开"}</span>
      </button>
      {open && (
        <div className="ll-thinking-body">
          <MarkdownText text={text} />
        </div>
      )}
    </div>
  );
}
