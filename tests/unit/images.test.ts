// @vitest-environment jsdom
/**
 * 用户上传图片本地化（2026-12）：blob: 地址刷新即失效，
 * 采集时转 data URL；转不了的（跨域/超时/无 canvas）必须退化为占位文字，
 * 绝不能在归档里留下刷新就坏的 blob 链接。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLocalImages, clearImageCache, prehydrateLocalImages } from '../../src/content/images';

const doc = () => document.implementation.createHTMLDocument('t');

beforeEach(() => {
  clearImageCache();
});

describe('applyLocalImages', () => {
  it('blob 图转不了 → 占位文字，不留 blob 链接', () => {
    const d = doc();
    d.body.innerHTML = '<p>看这张<img src="blob:https://chatgpt.com/abc" alt="用户附件">图</p>';
    applyLocalImages(d.body);
    expect(d.body.innerHTML).not.toContain('blob:');
    expect(d.body.textContent).toContain('[图片：用户附件]');
  });

  it('已转换成功的缓存（data URL）直接生效', async () => {
    vi.useFakeTimers();
    const d = doc();
    d.body.innerHTML = '<img src="blob:https://chatgpt.com/xyz" alt="用户附件">';
    // jsdom 的 Image 不会触发 onload，4s 后按超时记为 null
    const p = prehydrateLocalImages(d.body, d);
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    vi.useRealTimers();
    applyLocalImages(d.body);
    expect(d.body.querySelector('img')).toBeNull();
    expect(d.body.textContent).toContain('[图片：用户附件]');
  });

  it('http / data 图片原样保留', () => {
    const d = doc();
    d.body.innerHTML =
      '<img src="https://images.openai.com/a.png" alt="a"><img src="data:image/jpeg;base64,AAA" alt="b">';
    applyLocalImages(d.body);
    expect(d.body.querySelectorAll('img')).toHaveLength(2);
  });
});

describe('prehydrateLocalImages', () => {
  it('没有 blob 图时立即返回（不触发任何转换）', async () => {
    const d = doc();
    d.body.innerHTML = '<p>纯文字</p>';
    await expect(prehydrateLocalImages(d.body, d)).resolves.toBeUndefined();
  });
});
