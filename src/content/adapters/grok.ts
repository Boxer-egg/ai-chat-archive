/**
 * Grok 适配器（grok.com）。
 * ✅ 已实测校正（2026-10-31，保存的完整会话页）：
 * - 滚动容器/列表：[data-testid="chat-transcript-scroller"]
 * - 消息气泡：[data-testid="user-message"] / [data-testid="assistant-message"]（无消息 ID → 指纹去重）
 * - 助手噪音：.sr-only、.thinking-container（思考过程）、.not-prose（"Worked for 14s"状态条）、[class*="print:hidden"]（操作栏）
 * - 账号：保存页未渲染菜单 → 默认 default 桶
 *
 * ✅ 补测（2026-12-01，真机滚动确认）：角色名标题从 sr-only 改成**可见**
 * `<h2 data-no-copy="true">你 / Grok</h2>`，实测会被当作正文抓进归档，
 * 归档页变成「用户 / 你」+「助手 / Grok」的角色名重复。处理：
 * - `[data-no-copy="true"]` 一律剔除（平台自己标注的"复制时排除"区域）
 * - 思考状态条 `[data-testid="conversation-trace-slot"]`（"思考了 8秒"）也剔除：
 *   推理正文只在展开后（aria-expanded=true）才进 DOM，抓不到，留一行状态反而干扰阅读
 * - 用户消息的操作栏 [data-testid="user-message-actions"] 一并剔除
 * 用户/助手两条路径统一走 clone + 剔除，之前只有助手走。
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
import { extractHtml, extractModelHint, extractText, idFromPath } from './base';
import { pick, type SelectorSpec } from './selectors';

const S = {
  scroller: {
    name: 'message-list',
    selectors: ['[data-testid="chat-transcript-scroller"]'],
    required: true,
  },
  bubbles: {
    name: 'message-bubble',
    selectors: ['[data-testid="user-message"], [data-testid="assistant-message"]'],
    required: true,
  },
} satisfies Record<string, SelectorSpec>;

/** 通用噪音：角色名标题（你 / Grok）、隐藏文本、旧版思考面板、旧版状态条、操作栏 */
const NOISE =
  '[data-no-copy="true"], .sr-only, .thinking-container, .not-prose, [class*="print:hidden"], [data-testid="conversation-trace-slot"], [data-testid="user-message-actions"], [data-testid="assistant-message-actions"]';

function roleOf(el: Element): Role | null {
  const t = el.getAttribute('data-testid');
  if (t === 'user-message') return 'user';
  if (t === 'assistant-message') return 'assistant';
  return null;
}

export const grokAdapter: PlatformAdapter = {
  id: 'grok',
  version: '1.1.0-verified-2026-12-01',
  displayName: 'Grok',
  hosts: ['grok.com'],

  match(url: URL): boolean {
    return url.hostname === 'grok.com' && idFromPath(url, /^\/c\/([0-9a-f-]{8,})/i) !== null;
  },

  getConversation(ctx: AdapterContext): ConversationRef | null {
    const id = idFromPath(ctx.url, /^\/c\/([0-9a-f-]{8,})/i);
    return id ? { platformConversationId: id, source: 'url' } : null;
  },

  getAccountHint(_ctx: AdapterContext): AccountHintInput | null {
    return null; // 保存页未渲染账号菜单；登录态下的选择器待补（落 default 桶）
  },

  getTitle(ctx: AdapterContext): string | null {
    const t = ctx.document.querySelector('title')?.textContent?.trim();
    if (t) return t.replace(/\s*-\s*Grok\s*$/, '');
    return null;
  },

  getMessageRoot(ctx: AdapterContext): Element | null {
    const misses: string[] = [];
    return pick(ctx.document, S.scroller, misses);
  },

  getMessageNodes(ctx: AdapterContext): Element[] {
    const root = this.getMessageRoot(ctx);
    return root
      ? Array.from(
          root.querySelectorAll('[data-testid="user-message"], [data-testid="assistant-message"]'),
        )
      : [];
  },

  parseMessage(node: Element, ctx: AdapterContext, frame?: ParseFrame): RawMessage | null {
    const nodes = frame?.nodes ?? this.getMessageNodes(ctx);
    const index = frame?.index ?? nodes.indexOf(node);
    const role = roleOf(node);
    if (!role) return null;
    // 用户与助手都要剔除 UI 噪音：角色名标题、状态条、操作栏都不属于正文
    const clone = node.cloneNode(true) as Element;
    for (const n of Array.from(clone.querySelectorAll(NOISE))) n.remove();
    const raw: RawMessage = {
      role,
      text: extractText(clone),
      html: extractHtml(clone),
      domIndex: index,
    };
    if (role === 'assistant') {
      raw.streaming = index === nodes.length - 1 && this.isStreaming(ctx);
      raw.model = extractModelHint(node);
    }
    return raw;
  },

  isStreaming(ctx: AdapterContext): boolean {
    return Array.from(ctx.document.querySelectorAll('button')).some((b) =>
      /停止|stop/i.test(`${b.textContent ?? ''} ${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('data-testid') ?? ''}`),
    );
  },

  getScrollContainer(ctx: AdapterContext): HTMLElement | null {
    const root = this.getMessageRoot(ctx);
    return root instanceof HTMLElement ? root : null;
  },

  diagnose(ctx: AdapterContext): AdapterDiagnosis {
    const misses: string[] = [];
    pick(ctx.document, S.scroller, misses);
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
