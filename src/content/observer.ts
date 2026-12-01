/** 防抖 / 节流工具 */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  const wrapped = (...args: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  wrapped.flush = (...args: A) => {
    clearTimeout(t);
    fn(...args);
  };
  return wrapped;
}

/**
 * 一批 DOM 变更里是否有发生在消息容器内的。
 * body 级观察器会收到整页抖动（侧边栏动画、输入框打字），
 * 只有消息容器内部的变更才值得触发采集。
 */
export function mutationsTouchRoot(root: Element, records: MutationRecord[]): boolean {
  return records.some((r) => root.contains(r.target));
}
