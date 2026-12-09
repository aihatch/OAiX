import { useRef } from "react";

/**
 * 输入法合成结束到物理回车之间，WebView 往往已经把 isComposing 清掉了，
 * 这里用一个很短的宽限期兜底，避免「上屏」被当成「发送」。
 */
const COMPOSITION_GRACE_MS = 150;

type KeyLike = {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
};

function isComposingByEvent(event: KeyLike): boolean {
  const native = event.nativeEvent ?? event;
  return Boolean(native?.isComposing) || native?.keyCode === 229;
}

/**
 * 中文/日文等输入法下的回车防护。
 * macOS WKWebView（Tauri 内置页面）与部分浏览器在合成确认的那一下不会给 isComposing，
 * 只判断 event.nativeEvent.isComposing 会把「选词上屏」误判成「提交」。
 *
 * 用法：把 compositionHandlers 挂到输入框上，提交前用 isImeKey(event) 判断。
 */
export function useImeGuard() {
  const composing = useRef(false);
  const endedAt = useRef(0);

  const compositionHandlers = {
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      endedAt.current = typeof performance === "undefined" ? Date.now() : performance.now();
    },
  };

  const isImeKey = (event: KeyLike): boolean => {
    if (composing.current) return true;
    if (isComposingByEvent(event)) return true;
    const now = typeof performance === "undefined" ? Date.now() : performance.now();
    return endedAt.current > 0 && now - endedAt.current < COMPOSITION_GRACE_MS;
  };

  return { compositionHandlers, isImeKey };
}

/** 给 window 级键盘监听用：只依据事件本身判断，拿不到组件内的合成状态。 */
export function isImeNativeEvent(event: KeyLike): boolean {
  return isComposingByEvent(event);
}