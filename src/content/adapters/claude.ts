/**
 * Claude 适配器（claude.ai）。
 * ✅ 已实测校正（2026-10-31，Edge 保存的完整会话页，data-build-id=5a3156f9be）：
 * - 消息列表：[data-testid="transcript-list"]；消息行：[data-testid="transcript-row"]
 * - 角色：行的 data-perf-row="human"|"assistant"
 * - 稳定消息 ID：行内 [data-turn-key]（assistant 带 "-hub-reply" 后缀，剥掉即与用户同 UUID）
 * - 流式：data-perf-row-streaming / data-is-streaming
 * - 账号：[data-testid="user-menu-button"]（示例文本 "Tars·Free"，无邮箱时按名称处理）
 * 若 Claude 改版导致 misses，按 docs/adapter-guide.md 局部修复本文件。
 */
import type {
  AccountHintInput,
  AdapterContext,
  AdapterDiagnosis,
  ConversationRef,
  ParseFrame,
  PlatformAdapter,
  RawMessage,
  Role,
} from '../../core/types';
import { extractHtml, extractModelHint, extractText, findScrollable, idFromPath } from './base';
import { pick, type SelectorSpec } from './selectors';

const S = {
  messageList: {
    name: 'message-list',
    selectors: ['[data-testid="transcript-list"]'],
    required: true,
  },
  messageRow: {
    name: 'message-row',
    selectors: ['[data-testid="transcript-row"]'],
    required: true,
  },
  userContent: {
    name: 'user-content',
    selectors: ['[data-testid="user-message"]'],
  },
  assistantContent: {
    name: 'assistant-content',
    selectors: ['[data-testid="assistant-message"]'],
  },
  account: {
    name: 'account',
    selectors: ['[data-testid="user-menu-button"]'],
  },
} satisfies Record<string, SelectorSpec>;

/** 助手消息里的非正文节点（克隆后剔除） */
const ASSISTANT_NOISE = [
  '.sr-only',
  '[data-cds="TurnStatus"]',
  '[data-testid="response-status-announcer"]',
  '[data-testid="message-actions"]',
  '[data-cds="RelativeTime"]',
  // 图标字体 span：内容是 U+E000–U+F8FF 私用区字符，消毒后字体丢失会变"▤"乱码
  '[data-cds="Icon"]',
  // Artifact 预览浮层（position:fixed 的卡片，含 visualize 等占位文本）
  '.fixed',
  // 次级元信息（Artifact 使用状态芯片等 muted 文本）
  '.text-muted-as-secondary',
].join(', ');

function rowRole(row: Element): Role | null {
  const perf = row.getAttribute('data-perf-row');
  if (perf === 'human') return 'user';
  if (perf === 'assistant') return 'assistant';
  if (row.querySelector('[data-testid="user-message"]')) return 'user';
  if (row.querySelector('[data-testid="assistant-message"]')) return 'assistant';
  return null;
}

function turnKeyOf(row: Element, role: Role): string | undefined {
  const scope =
    role === 'user'
      ? row.querySelector('[data-testid="user-message"]')
      : row.querySelector('[data-testid="assistant-message"]');
  const key = scope?.getAttribute('data-turn-key') ?? scope?.closest('[data-turn-key]')?.getAttribute('data-turn-key');
  if (!key) return undefined;
  return key.replace(/-hub-reply$/, '');
}

/**
 * 引用来源胶囊（a.group/tag）：剥掉图标字体 span（data-cds="Icon" 里是
 * U+E015 这类私用区字符，消毒后字体丢失会变成"▤"乱码），
 * 保留来源名 + 链接，并打上 citation 类让归档页渲染成小胶囊。
 */
function cleanCitations(root: Element): void {
  for (const a of Array.from(root.querySelectorAll('a[class*="group/tag"]'))) {
    for (const icon of Array.from(a.querySelectorAll('[data-cds="Icon"]'))) icon.remove();
    a.setAttribute('class', 'citation');
  }
}

export const claudeAdapter: PlatformAdapter = {
  id: 'claude',
  version: '1.1.0-verified-2026-12-01',
  displayName: 'Claude',
  hosts: ['claude.ai'],

  match(url: URL): boolean {
    return url.hostname === 'claude.ai' && idFromPath(url, /^\/chat\/([0-9a-f-]{8,})/i) !== null;
  },

  getConversation(ctx: AdapterContext): ConversationRef | null {
    const id = idFromPath(ctx.url, /^\/chat\/([0-9a-f-]{8,})/i);
    return id ? { platformConversationId: id, source: 'url' } : null;
  },

  getAccountHint(ctx: AdapterContext): AccountHintInput | null {
    const misses: string[] = [];
    const el = pick(ctx.document, S.account, misses);
    const text = el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (!text) return null;
    if (text.includes('@')) return { rawId: text, label: text, source: 'email' };
    // "Tars·Free" 这类名称+套餐文本：取名称段作为标识
    const name = text.split('·')[0]?.trim() || text;
    return { rawId: `claude-user:${name}`, label: name, source: 'avatar' };
  },

  getTitle(ctx: AdapterContext): string | null {
    // 实测：<title>为 "会话名 - Claude"；侧边栏高亮项作兜底
    const t = ctx.document.querySelector('title')?.textContent?.trim();
    if (t) return t.replace(/\s*-\s*Claude\s*$/, '');
    const el = ctx.document.querySelector('[data-testid="sidebar-recents"] [aria-current], [data-testid="sidebar-recents"] a');
    return el?.textContent?.trim() || null;
  },

  getMessageRoot(ctx: AdapterContext): Element | null {
    const misses: string[] = [];
    return pick(ctx.document, S.messageList, misses);
  },

  getMessageNodes(ctx: AdapterContext): Element[] {
    const misses: string[] = [];
    const root = pick(ctx.document, S.messageList, misses);
    return root ? Array.from(root.querySelectorAll('[data-testid="transcript-row"]')) : [];
  },

  parseMessage(node: Element, ctx: AdapterContext, frame?: ParseFrame): RawMessage | null {
    const nodes = frame?.nodes ?? this.getMessageNodes(ctx);
    const index = frame?.index ?? nodes.indexOf(node);
    const role = rowRole(node);
    if (!role) return null;
    const streaming =
      node.getAttribute('data-perf-row-streaming') === 'true' ||
      node.querySelector('[data-is-streaming="true"]') !== null;
    const base = {
      role,
      domIndex: index,
      platformMessageId: turnKeyOf(node, role),
      streaming,
      model: extractModelHint(node),
    };
    if (role === 'user') {
      const content = node.querySelector('[data-testid="user-message"]');
      if (!content) return null;
      return { ...base, text: extractText(content), html: extractHtml(content) };
    }
    const content = node.querySelector('[data-testid="assistant-message"]');
    if (!content) return null;
    const clone = content.cloneNode(true) as Element;
    cleanCitations(clone);
    // 交互组件（Artifact / MCP 应用）：容器是 div[id^="mcp-app-"]——
    // 加载中里面是"正在连接到 visualize…"状态文本，加载完是跨域沙盒 iframe
    // （<hash>.claudemcpcontent.com），两种状态都读不到内容，统一换成
    // 指回会话原页的占位链接。placeholder 与 container 是同组件的兄弟节点，去重。
    const seenWidgets = new Set<string>();
    // 组件名在 container 的 iframe title 上，而 placeholder 排在前面——先按 cblk 收集
    const widgetTitle = new Map<string, string>();
    for (const box of Array.from(clone.querySelectorAll('div[id^="mcp-app-"]'))) {
      const key = box.id.match(/cblk_[A-Za-z0-9_-]+$/)?.[0] ?? box.id;
      const t = box.querySelector('iframe')?.getAttribute('title');
      if (t && !widgetTitle.has(key)) widgetTitle.set(key, t);
    }
    for (const box of Array.from(clone.querySelectorAll('div[id^="mcp-app-"]'))) {
      // 同一组件有 placeholder / container / modal 等多个兄弟节点，共享 cblk_ 后缀
      const key = box.id.match(/cblk_[A-Za-z0-9_-]+$/)?.[0] ?? box.id;
      if (seenWidgets.has(key)) {
        box.remove();
        continue;
      }
      seenWidgets.add(key);
      const name = (widgetTitle.get(key) ?? '').replace(/^visualize[：:]\s*/i, '').trim();
      const a = clone.ownerDocument.createElement('a');
      a.setAttribute('href', ctx.url.href);
      a.textContent = `[交互组件${name ? `：${name}` : ''}，在 Claude 原页面查看]`;
      box.replaceWith(a);
    }
    // 兜底：不在 mcp-app 容器里的散 iframe
    for (const f of Array.from(clone.querySelectorAll('iframe'))) {
      const a = clone.ownerDocument.createElement('a');
      a.setAttribute('href', ctx.url.href);
      const name = (f.getAttribute('title') ?? '').replace(/^visualize[：:]\s*/i, '').trim();
      a.textContent = `[交互组件${name ? `：${name}` : ''}，在 Claude 原页面查看]`;
      f.replaceWith(a);
    }
    for (const n of Array.from(clone.querySelectorAll(ASSISTANT_NOISE))) n.remove();
    return { ...base, text: extractText(clone), html: extractHtml(clone) };
  },

  isStreaming(ctx: AdapterContext): boolean {
    return (
      ctx.document.querySelector('[data-perf-row-streaming="true"], [data-is-streaming="true"]') !== null ||
      Array.from(ctx.document.querySelectorAll('button')).some((b) =>
        /停止|stop/i.test(`${b.textContent ?? ''} ${b.getAttribute('aria-label') ?? ''}`),
      )
    );
  },

  getScrollContainer(ctx: AdapterContext): HTMLElement | null {
    const root = this.getMessageRoot(ctx);
    return root ? findScrollable(root) : null;
  },

  diagnose(ctx: AdapterContext): AdapterDiagnosis {
    const misses: string[] = [];
    pick(ctx.document, S.messageList, misses);
    const nodes = this.getMessageNodes(ctx);
    const failures = nodes.filter((n, i) => this.parseMessage(n, ctx, { nodes, index: i }) === null).length;
    return {
      status: nodes.length === 0 ? 'broken' : failures > 0 ? 'degraded' : 'ok',
      messageCount: nodes.length,
      misses,
      notes: failures ? `${failures} 条解析失败` : undefined,
    };
  },
};
