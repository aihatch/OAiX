/** 当前会话 id 的跨模块只读入口：传输层把它作为 LangGraph thread_id 发给后端。 */
let activeThreadId: string | undefined;

export function setActiveThreadId(threadId: string | undefined): void {
  activeThreadId = threadId;
}

export function getActiveThreadId(): string | undefined {
  return activeThreadId;
}
