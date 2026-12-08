import React from "react";

/** 应用外壳：后续按设计稿拆成侧栏 + 对话区 + 设置页。 */
export default function App() {
  return (
    <div className="oaix-app">
      <div className="oaix-windowbar" data-tauri-drag-region />
      <main className="oaix-main">
        <div className="oaix-empty">
          <h1>OAiX</h1>
          <p>可对话、可操作本机的桌面 AI 工作台</p>
        </div>
      </main>
    </div>
  );
}
