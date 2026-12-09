import { ThreadListRuntime } from "@auipage/core";
import type { AuiStore, AuiStoreState, ThreadListItem } from "./store";
import { setActiveThreadId } from "./threadContext";

export function makeThreadListRuntime(store: AuiStore) {
  return new ThreadListRuntime({
    init(threads: any[]) {
      const mapped: ThreadListItem[] = (threads || []).map((t) => ({
        threadId: t.threadId,
        title: t.title,
        status: t.status,
        updatedAt: t.updatedAt,
      }));
      store.setState({ threads: mapped, threadsLoaded: true });
    },
    active(threadId: string | undefined) {
      setActiveThreadId(threadId);
      store.setState({ activeThreadId: threadId });
    },
    append(thread: any) {
      const item: ThreadListItem = {
        threadId: thread.threadId,
        title: thread.title,
        status: thread.status,
        updatedAt: thread.updatedAt,
      };
      store.setState((s: AuiStoreState) => ({ threads: [item, ...s.threads] }));
    },
    delete(threadId: string) {
      store.setState((s: AuiStoreState) => ({
        threads: s.threads.filter((t) => t.threadId !== threadId),
      }));
    },
    archive(threadId: string) {
      store.setState((s: AuiStoreState) => ({
        threads: s.threads.map((t) =>
          t.threadId === threadId ? { ...t, status: "archived" as const } : t
        ),
      }));
    },
    unarchive(threadId: string) {
      store.setState((s: AuiStoreState) => ({
        threads: s.threads.map((t) =>
          t.threadId === threadId ? { ...t, status: "regular" as const } : t
        ),
      }));
    },
  });
}
