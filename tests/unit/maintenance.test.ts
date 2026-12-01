/**
 * 每日维护与错误翻译（技术方案 §5.3 / §11.2）。
 */
import { describe, expect, it } from 'vitest';
import { isStorageTight } from '../../src/background/maintenance';
import { friendlyError, isQuotaError } from '../../src/background/errors';

describe('isStorageTight', () => {
  it('用量 ≥ 90% 配额为紧张', () => {
    expect(isStorageTight({ usage: 89, quota: 100 })).toBe(false);
    expect(isStorageTight({ usage: 90, quota: 100 })).toBe(true);
    expect(isStorageTight({ usage: 95, quota: 100 })).toBe(true);
  });

  it('配额未知（0）时不误报', () => {
    expect(isStorageTight({ usage: 10 * 1024 ** 3, quota: 0 })).toBe(false);
  });
});

describe('错误翻译', () => {
  it('QuotaExceededError → 可行动的存储提示', () => {
    const err = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    expect(isQuotaError(err)).toBe(true);
    expect(friendlyError(err)).toContain('本地存储空间不足');
    expect(friendlyError(err)).toContain('导出备份');
  });

  it('消息里含 quota 的普通 Error 也识别为配额问题', () => {
    expect(isQuotaError(new Error('IndexedDB quota exceeded'))).toBe(true);
  });

  it('普通错误保留 名称: 消息，不吞错', () => {
    const err = new TypeError('db is locked');
    expect(isQuotaError(err)).toBe(false);
    expect(friendlyError(err)).toBe('TypeError: db is locked');
  });

  it('非 Error 值转字符串', () => {
    expect(friendlyError('boom')).toBe('boom');
  });
});
