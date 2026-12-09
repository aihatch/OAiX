import React, { useState } from "react";

interface ResultCardProps {
  title: string;
  /** 主结果文本 */
  text: string;
  /** 附加元信息（如字数、大小） */
  meta?: string;
  /** 是否可复制 */
  copyable?: boolean;
  children?: React.ReactNode;
}

/** 通用工具结果卡片：展示结果文本，支持复制；可选附加操作区 */
export default function ResultCard({ title, text, meta, copyable = true, children }: ResultCardProps) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用则忽略 */
    }
  }

  return (
    <div className="ll-tool-card">
      <div className="ll-tool-card-head">
        <span className="ll-tool-card-title">{title}</span>
        {meta && <span className="ll-tool-card-meta">{meta}</span>}
      </div>
      <pre className="ll-tool-card-body">{text}</pre>
      {(copyable || children) && (
        <div className="ll-tool-card-actions">
          {copyable && (
            <button className="ll-tool-card-btn" onClick={copy}>
              {copied ? "已复制" : "复制"}
            </button>
          )}
          {children}
        </div>
      )}
    </div>
  );
}
