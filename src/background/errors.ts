/**
 * 错误翻译（技术方案 §11.2）：把底层异常转成用户可读、可行动的提示。
 * 原则：不吞错、不暴露堆栈给 UI，原始错误仍落 chrome.storage.local 供排障。
 */

/** 配额不足（IndexedDB / 存储写入被浏览器拒绝） */
export function isQuotaError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'QuotaExceededError') ||
    (err instanceof Error && /quota/i.test(err.message))
  );
}

/** UI 展示用的一句话提示（含补救路径） */
export function friendlyError(err: unknown): string {
  if (isQuotaError(err)) {
    return '本地存储空间不足：请在归档页导出备份后删除部分会话，或清理浏览器站点数据';
  }
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
