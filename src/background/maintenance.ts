/**
 * 每日维护（技术方案 §5.3）：统计存储用量、检查配额。
 * 只读统计，**不自动删除任何数据**——保留策略为永久，清理由用户主动发起。
 */

export interface StorageStats {
  usage: number;
  quota: number;
  at: number;
}

/** 用量达到配额的 90% 视为紧张（弹窗/归档页可据此提示导出备份） */
export function isStorageTight(stats: Pick<StorageStats, 'usage' | 'quota'>): boolean {
  return stats.quota > 0 && stats.usage / stats.quota >= 0.9;
}

/** 跑一次维护：估算用量并落 storage（SW 休眠后由 alarms 唤醒执行） */
export async function runMaintenance(): Promise<StorageStats | null> {
  try {
    const est = await navigator.storage.estimate();
    const stats: StorageStats = { usage: est.usage ?? 0, quota: est.quota ?? 0, at: Date.now() };
    await chrome.storage.local.set({ storageStats: stats, lastMaintenanceAt: stats.at });
    return stats;
  } catch {
    return null; // estimate 不可用时静默跳过，不影响主流程
  }
}
