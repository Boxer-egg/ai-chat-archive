// @vitest-environment jsdom
/**
 * body 级 MutationObserver 的过滤逻辑：只认消息容器内部的变更，
 * 避免侧边栏动画/输入框打字触发无意义的采集。
 */
import { describe, expect, it } from 'vitest';
import { mutationsTouchRoot } from '../../src/content/observer';

const rec = (target: Node) => ({ target }) as unknown as MutationRecord;

describe('mutationsTouchRoot', () => {
  it('容器内部（含嵌套）的变更命中', () => {
    const root = document.createElement('div');
    const child = document.createElement('p');
    const leaf = document.createElement('span');
    child.appendChild(leaf);
    root.appendChild(child);

    expect(mutationsTouchRoot(root, [rec(root)])).toBe(true);
    expect(mutationsTouchRoot(root, [rec(child)])).toBe(true);
    expect(mutationsTouchRoot(root, [rec(leaf)])).toBe(true);
  });

  it('容器外的变更不命中', () => {
    const root = document.createElement('div');
    const aside = document.createElement('div');
    expect(mutationsTouchRoot(root, [rec(aside)])).toBe(false);
    expect(mutationsTouchRoot(root, [rec(document.body)])).toBe(false);
  });
});
