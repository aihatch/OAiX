import React from "react";

/**
 * 第一阶段：加载/思考中动画。
 * 仅在尚未产出思考内容与正文时展示；思考内容一开始流出即被移除。
 */
export default function LoadingDots({ text }: { text?: string }) {
  return (
    <div className="ll-loading" role="status" aria-live="polite">
      <span className="ll-loading-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="ll-loading-label">{text || ""}</span>
    </div>
  );
}
