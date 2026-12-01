/**
 * ChatGPT 适配器（chatgpt.com / chat.openai.com）。
 * ✅ 已实测校正（2026-11-02，DevTools 导出的水合后 <main> DOM，2025 新版 app-shell UI）：
 * - 滚动容器：[class*="thread-scroll-container"]（overflow-y-auto）
 * - 用户消息：.text-size-chat.whitespace-pre-wrap（每条一个，气泡 bg-user-message 内）
 * - 助手消息：优先 [data-markdown-text-style="assistant-message"]（2026-12 实测：
 *   原 .MarkdownRoot 类名被换成哈希名 rZKhxa00，只剩这个 data 属性稳定），
 *   [class*=MarkdownRoot] 保留为旧版本兜底
 * - 注意：新版 UI 没有 article / data-message-author-role / data-message-id
 *   （旧版选择器保留为候选兜底）；无消息 ID → 指纹去重
 * - 虚拟化：存在 data-virtualized-turn-content 机制，长对话只渲染可见窗口
 * - 账号：html[data-theme-user-id]（实测，最稳定）
 */
import type {
  AccountHintInput,
  AdapterContext,
  AdapterDiagnosis,
  ConversationRef,
  ParseFrame,
  PlatformAdapter,
  RawMessage,
} from '../../core/types';
import { extractHtml, extractModelHint, extractText, idFromPath, isHidden } from './base';
import { applyLocalImages } from '../images';
import { pick, type SelectorSpec } from './selectors';

/** 会话路径：/c/<id>，或 GPTs 对话 /g/<slug>/c/<id>（消息 DOM 与普通对话同源） */
const CONV_PATH = /^\/(?:g\/[a-z0-9-]+\/)?c\/([0-9a-f-]{8,})/i;

const S = {
  scroller: {
    name: 'message-list',
    selectors: ['[class*="thread-scroll-container"]', '[class*="react-scroll-to-bottom"]', 'main'],
    required: true,
  },
  userText: {
    name: 'user-message',
    selectors: ['.text-size-chat.whitespace-pre-wrap'],
    required: true,
  },
  assistantMd: {
    name: 'assistant-message',
    selectors: ['[data-markdown-text-style="assistant-message"]', '[class*=MarkdownRoot]'],
    required: true,
  },
  account: {
    name: 'account',
    selectors: ['button[data-testid="accounts-profile-button"]', '[aria-label*="profile" i] button'],
  },
} satisfies Record<string, SelectorSpec>;

/** 旧版 UI 候选（若回滚或部分页面仍是旧版，优先尝试） */
const LEGACY_ROW = 'article[data-testid^="conversation-turn"]';

/**
 * 用户消息的最外层容器（附件与文字气泡都在这里面）。
 * 2026-12 实测：class 含 group/user-message 的元素会**嵌套出现两层**——
 * 外层（flex flex-col items-end gap-2）装附件按钮 + 文字气泡，
 * 内层（flex w-full flex-col gap-1）只包文字气泡。
 * closest() 取到的是内层，导致附件图整条丢失（用户反馈"上传的图没存"）。
 */
function userTurnRoot(node: Element): Element | null {
  let wrap = node.closest('[class*="group/user-message"]');
  for (let p = wrap?.parentElement; p; p = p.parentElement) {
    if (p.matches('[class*="group/user-message"]')) wrap = p;
  }
  return wrap;
}

export const chatgptAdapter: PlatformAdapter = {
  id: 'chatgpt',
  version: '1.2.0-verified-2026-12-01',
  displayName: 'ChatGPT',
  hosts: ['chatgpt.com', 'chat.openai.com'],

  match(url: URL): boolean {
    return (
      (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com') &&
      idFromPath(url, CONV_PATH) !== null
    );
  },

  getConversation(ctx: AdapterContext): ConversationRef | null {
    const id = idFromPath(ctx.url, CONV_PATH);
    return id ? { platformConversationId: id, source: 'url' } : null;
  },

  getAccountHint(ctx: AdapterContext): AccountHintInput | null {
    // 实测：html 标签带 data-theme-user-id（最稳定）；昵称在侧边栏按钮里作展示名
    const userId = ctx.document.documentElement?.getAttribute?.('data-theme-user-id');
    const misses: string[] = [];
    const el = pick(ctx.document, S.account, misses);
    const name = el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (userId) return { rawId: userId, label: name || userId, source: 'dom-id' };
    if (!name) return null;
    if (name.includes('@')) return { rawId: name, label: name, source: 'email' };
    return { rawId: `chatgpt-user:${name}`, label: name, source: 'avatar' };
  },

  getTitle(ctx: AdapterContext): string | null {
    // <main> 导出没有 <title>；真实页面 title 为 "会话名 - ChatGPT"
    const t = ctx.document.querySelector('title')?.textContent?.trim();
    if (t) return t.replace(/\s*[-–]\s*ChatGPT\s*$/, '');
    return null;
  },

  getMessageRoot(ctx: AdapterContext): Element | null {
    // SPA 切换会话时旧线程常以 display:none 留在 DOM 里（还排在前面）：
    // pick() 取第一个会让自动归档绑到已被隐藏的死节点，同时新会话的变更也触发不了采集。
    // 所以优先取"可见的"滚动容器。
    const visible = Array.from(
      ctx.document.querySelectorAll('[class*="thread-scroll-container"], [class*="react-scroll-to-bottom"]'),
    ).filter((el) => !isHidden(el));
    if (visible.length > 0) return visible[visible.length - 1] ?? null;
    const misses: string[] = [];
    const fallback = pick(ctx.document, S.scroller, misses);
    return fallback && !isHidden(fallback) ? fallback : null;
  },

  getMessageNodes(ctx: AdapterContext): Element[] {
    // 新版 UI 没有逐条 ID，只能靠指纹去重；**必须限定在当前活动线程内**采集：
    // 2026-12 真机事故：从 A 会话切到"每周任务"会话时，A 的消息被 display:none
    // 保留在 DOM，而新线程还没渲染 → 只可见 0 条时旧实现"退回全量"，
    // 把 A 的消息挂到 B 会话下（归档里出现 A 的提问 + B 的周报）。
    const root = this.getMessageRoot(ctx);
    const scope: ParentNode = root ?? ctx.document;
    // 新旧版并集；按文档顺序合并。
    // 注意：输入框 .text-size-chat.whitespace-pre-wrap 与消息同 class，必须用气泡祖先区分
    const userNodes = Array.from(
      scope.querySelectorAll('.text-size-chat.whitespace-pre-wrap'),
    ).filter((el) => el.closest('[class*=bg-user-message]') !== null);
    // 纯图片消息没有文字气泡：用"带附件图但没有文字节点"的容器补上，
    // 否则用户上传图片的那一轮整条不会出现在归档里。
    // 注意 group/user-message 会嵌套两层，只取最外层（内层不含附件）
    const candidates = Array.from(scope.querySelectorAll('[class*="group/user-message"]')).filter(
      (wrap) =>
        wrap.querySelector('img') !== null &&
        wrap.querySelector('.text-size-chat.whitespace-pre-wrap') === null,
    );
    const attachmentOnlyTurns = candidates.filter(
      (wrap) => !candidates.some((other) => other !== wrap && other.contains(wrap)),
    );
    const assistantNodes = Array.from(
      scope.querySelectorAll('[data-markdown-text-style="assistant-message"], [class*=MarkdownRoot]'),
    );
    const nodes = [
      ...userNodes,
      ...attachmentOnlyTurns,
      ...assistantNodes,
      ...Array.from(scope.querySelectorAll(LEGACY_ROW)),
    ];
    // 去重（同一条消息可能同时命中新旧两个选择器）
    const unique = Array.from(new Set(nodes));
    const sorted = unique.sort((a, b) => {
      const pos = a.compareDocumentPosition(b);
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
    // 仍在隐藏祖先（display:none / visibility:hidden）下的一律丢弃：
    // 宁可这一波不采，也不能把别的会话的消息写进来
    return sorted.filter((n) => !isHidden(n));
  },

  parseMessage(node: Element, ctx: AdapterContext, frame?: ParseFrame): RawMessage | null {
    const nodes = frame?.nodes ?? this.getMessageNodes(ctx);
    const index = frame?.index ?? nodes.indexOf(node);
    const isUser =
      node.matches('.text-size-chat.whitespace-pre-wrap') ||
      node.matches('[class*="group/user-message"]') ||
      !!node.closest('[class*=bg-user-message]');
    const isAssistant = node.matches(
      '[data-markdown-text-style="assistant-message"], [class*=MarkdownRoot]',
    );
    if (isUser) {
      // 用户附件（图片）挂在气泡外层容器里，不在文字节点内——
      // 只取文字节点会把上传的图片整条丢掉（2026-12 反馈）
      const wrap = userTurnRoot(node) ?? node;
      const textEl = node.matches('.text-size-chat.whitespace-pre-wrap')
        ? node
        : wrap.querySelector('.text-size-chat.whitespace-pre-wrap');
      const text = textEl ? extractText(textEl) : '';
      if (wrap.querySelector('img') === null) {
        return { role: 'user', text, domIndex: index };
      }
      const clone = wrap.cloneNode(true) as Element;
      // 附件图包在按钮里：先取出图片再删按钮，否则图跟着按钮一起没了
      for (const btn of Array.from(clone.querySelectorAll('button'))) {
        const img = btn.querySelector('img');
        if (img) btn.replaceWith(img.cloneNode(true));
        else btn.remove();
      }
      for (const n of Array.from(
        clone.querySelectorAll('[data-conversation-role], .sr-only, [class*="print:hidden"]'),
      )) {
        n.remove();
      }
      applyLocalImages(clone);
      return {
        role: 'user',
        // 纯图片消息也要有文本，否则合并阶段会当成空消息丢弃
        text: text || '[图片]',
        html: extractHtml(clone),
        domIndex: index,
      };
    }
    if (isAssistant) {
      // 代码块头部工具条（语言标签"纯文本"+复制按钮）在正文容器内，剔除避免混入。
      // 2026-12 新 UI：工具条标记为 data-markdown-copy="exclude"（稳定）；
      // 旧 UI：class 含 ActionBar。代码换行对齐由 styles.css 的
      // .msg-body code white-space: pre 保障（ChatGPT 代码块是 <code> 非 <pre>，
      // 消毒后 class 被剥，默认 white-space 会把换行折叠）
      const clone = node.cloneNode(true) as Element;
      for (const n of Array.from(
        clone.querySelectorAll('[data-markdown-copy="exclude"], [class*=ActionBar]'),
      )) {
        n.remove();
      }
      // 引用来源卡片（button 包 64px 缩略图 + 站点名）是 UI 角标，不是正文配图：
      // 留下来会变成一堆小方图混在段落里（用户反馈"图片是乱的"）
      for (const n of Array.from(clone.querySelectorAll('button'))) n.remove();
      return {
        role: 'assistant',
        text: extractText(clone),
        html: extractHtml(clone),
        domIndex: index,
        streaming: index === nodes.length - 1 && this.isStreaming(ctx),
        model: extractModelHint(node),
      };
    }
    // 旧版整轮 article：拆出角色
    const legacy = node.querySelector('[data-message-author-role]');
    if (legacy) {
      const role = legacy.getAttribute('data-message-author-role') === 'user' ? 'user' : 'assistant';
      return {
        role,
        text: extractText(legacy),
        html: extractHtml(legacy),
        domIndex: index,
        platformMessageId: legacy.getAttribute('data-message-id') ?? undefined,
      };
    }
    return null;
  },

  isStreaming(ctx: AdapterContext): boolean {
    return Array.from(ctx.document.querySelectorAll('button')).some((b) =>
      /停止|stop/i.test(
        `${b.textContent ?? ''} ${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('data-testid') ?? ''}`,
      ),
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
