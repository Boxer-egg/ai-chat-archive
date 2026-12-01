// @vitest-environment jsdom
/**
 * 自动归档回归测试（2026-12 真机事故）：
 * 内容脚本在水合前执行时，消息容器还不存在。旧实现仍然把 observersBound
 * 置 true，之后容器出现也不会再绑定观察器 → 只剩手动"同步当前会话"。
 * 现在观察 document.body，容器出现后必须自动触发快照。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformAdapter } from '@core/types';

const hoisted = vi.hoisted(() => ({ container: { el: null as Element | null } }));

vi.mock('../../src/content/adapters/registry', () => ({
  adapterForUrl: () =>
    ({
      id: 'chatgpt',
      version: 'test',
      displayName: 'ChatGPT',
      hosts: ['chatgpt.com'],
      match: () => true,
      getConversation: () => ({ platformConversationId: 'c1', source: 'url' }),
      getAccountHint: () => null,
      getTitle: () => '测试会话',
      getMessageRoot: () => hoisted.container.el,
      getScrollContainer: () => null,
      getMessageNodes: () => {
        const root = hoisted.container.el;
        return root ? Array.from(root.querySelectorAll('.m')) : [];
      },
      parseMessage: (node: Element) => ({
        role: 'user',
        text: node.textContent ?? '',
        domIndex: 0,
      }),
      isStreaming: () => false,
      diagnose: () => ({ status: 'ok', messageCount: 0, misses: [] }),
    }) as unknown as PlatformAdapter,
}));

vi.mock('../../src/content/account', () => ({
  resolveAccount: async () => ({ key: 'default', label: '默认账号' }),
  resetAccountCache: () => {},
}));

const sendMessage = vi.fn(async () => ({
  inserted: 1,
  updated: 0,
  touched: 0,
  skipped: 0,
  messageCount: 1,
  conversationTitleChanged: false,
  orderRenumbered: false,
}));

beforeEach(() => {
  vi.resetModules();
  hoisted.container.el = null;
  sendMessage.mockClear();
  delete (window as unknown as { __AI_ARCHIVE_LOADED__?: boolean }).__AI_ARCHIVE_LOADED__;
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      id: 'test-extension-id',
      onMessage: { addListener: vi.fn() },
      sendMessage,
    },
  };
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('内容脚本自动归档', () => {
  it('水合前无消息容器，容器稍后出现时仍会自动采集', async () => {
    vi.useFakeTimers();
    await import('../../src/content/bootstrap');

    // 首屏：没有消息容器，首次采集是空快照
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    sendMessage.mockClear();

    // 模拟 React 水合完成：消息容器与消息一起插入
    const root = document.createElement('div');
    root.className = 'thread-scroll-container';
    root.innerHTML = '<div class="m">第一条消息</div>';
    hoisted.container.el = root;
    document.body.appendChild(root);

    // MutationObserver → 防抖 800ms → 发送快照
    await vi.advanceTimersByTimeAsync(1500);
    expect(sendMessage).toHaveBeenCalled();
    const payload = (sendMessage.mock.calls[0] as unknown[])[0] as {
      payload: { raws: Array<{ text: string }> };
    };
    expect(payload.payload.raws).toHaveLength(1);
    expect(payload.payload.raws[0]!.text).toBe('第一条消息');
  });

  it('扩展被重载后旧内容脚本上下文失效：停机，不再发消息也不再重试', async () => {
    vi.useFakeTimers();
    // 模拟「扩展已更新/重载」：runtime.id 变 undefined（旧脚本上下文失效）
    (globalThis as unknown as { chrome: { runtime: { id?: string } } }).chrome.runtime.id = undefined;
    await import('../../src/content/bootstrap');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
