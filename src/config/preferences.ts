const RESTORE_KEY = "oaix.restoreLastThread";
const LAST_THREAD_KEY = "oaix.lastThreadId";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 本地存储不可用时保持当前会话，不影响运行 */
  }
}

/** 默认恢复上次会话；用户关闭后保持空态首页。 */
export function readRestoreLastThread(): boolean {
  return read(RESTORE_KEY) !== "0";
}

export function setRestoreLastThread(enabled: boolean): void {
  write(RESTORE_KEY, enabled ? "1" : "0");
}

export function readLastThreadId(): string {
  return read(LAST_THREAD_KEY) ?? "";
}

export function setLastThreadId(threadId: string): void {
  if (threadId) write(LAST_THREAD_KEY, threadId);
}

export function clearLastThreadId(): void {
  write(LAST_THREAD_KEY, null);
}
