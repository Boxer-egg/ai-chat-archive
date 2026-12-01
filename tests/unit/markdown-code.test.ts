// @vitest-environment jsdom
/**
 * Markdown 代码块转换：ChatGPT 新 UI 用裸 <code>（无 <pre>）承载多行代码，
 * 必须输出围栏代码块，否则 ASCII 图会变成含换行的内联代码，渲染错乱。
 */
import { describe, expect, it } from 'vitest';
import { conversationToMarkdown } from '@core/export/markdown';
import type { Conversation, Message } from '@core/types';

const conv: Conversation = {
  id: 'c',
  platform: 'chatgpt',
  accountKey: 'a',
  accountLabel: '账***',
  platformConversationId: 'p1',
  title: '代码块测试',
  url: 'https://chatgpt.com/c/p1',
  createdAt: 1,
  updatedAt: 1,
  lastSyncedAt: 1,
  messageCount: 1,
  adapterVersion: 't',
  source: 'url',
  urlHistory: [],
};

function mdOf(contentHtml: string): string {
  const msg: Message = {
    id: 'c#m1',
    conversationId: 'c',
    msgKey: 'f:x#0',
    role: 'assistant',
    contentText: '',
    contentHtml,
    order: 1024,
    fingerprint: 'x',
    contentHash: 'x',
    status: 'complete',
    savedAt: 1,
    updatedAt: 1,
    adapterVersion: 't',
  };
  return conversationToMarkdown(conv, [msg]);
}

describe('Markdown 代码块转换', () => {
  it('裸 <code> 含换行 → 围栏代码块（ASCII 图不被压成内联代码）', () => {
    const md = mdOf('<p>结构：</p><code>  ┌────┐\n  │框 │\n  └────┘</code>');
    expect(md).toContain('```\n  ┌────┐\n  │框 │\n  └────┘\n```');
  });

  it('裸 <code> 单行 → 内联代码', () => {
    const md = mdOf('<p>运行 <code>npm test</code> 即可</p>');
    expect(md).toContain('`npm test`');
    expect(md).not.toContain('```');
  });

  it('<pre><code> 仍按原逻辑输出围栏代码块（语言标记保留）', () => {
    const md = mdOf('<pre><code class="language-ts">const a = 1;\nconst b = 2;</code></pre>');
    expect(md).toContain('```ts\nconst a = 1;\nconst b = 2;\n```');
  });
});
