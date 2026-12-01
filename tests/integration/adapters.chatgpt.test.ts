// @vitest-environment jsdom
/**
 * ChatGPT 真实 DOM 验证（2026-11-02 DevTools 导出的水合后 <main>，新版 app-shell UI）。
 * 完整页面样例（chatgpt-chat.html）只用于 match/标题/账号；消息结构以导出的 <main> 为准。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatgptAdapter } from '../../src/content/adapters/chatgpt';
import { makeCtx } from '../../src/content/adapters/base';
import { mergeSnapshot } from '@core/merge/merge-snapshot';

const FIX = (name: string) => readFileSync(join(__dirname, 'fixtures/real', name), 'utf-8');
const docOf = (html: string) => new DOMParser().parseFromString(html, 'text/html');

describe('ChatGPT 导出 DOM（消息结构已实测）', () => {
  const ctx = makeCtx(
    'https://chatgpt.com/c/6abd1314-6c44-83ea-9ed7-69a23e89bda0',
    docOf(FIX('chatgpt-main.html')),
  );

  it('8 条消息：4 用户 + 4 助手，文档顺序正确', () => {
    const nodes = chatgptAdapter.getMessageNodes(ctx);
    expect(nodes).toHaveLength(8);
    const raws = nodes.map((n) => chatgptAdapter.parseMessage(n, ctx)).filter((r) => r !== null);
    const roles = raws.map((r) => r!.role);
    expect(roles.filter((r) => r === 'user')).toHaveLength(4);
    expect(roles.filter((r) => r === 'assistant')).toHaveLength(4);
    // 顺序应为 user/assistant 交替
    expect(roles.slice(0, 4)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raws[0]!.text).toBe('哥德巴赫猜想');
    expect(raws[1]!.text).toContain('Goldbach');
    expect(chatgptAdapter.diagnose(ctx).status).toBe('ok');
  });

  it('滚动容器是 thread-scroll-container', () => {
    const sc = chatgptAdapter.getScrollContainer(ctx);
    expect(sc?.className.toString()).toContain('thread-scroll-container');
  });

  it('样例 → merge：幂等', async () => {
    const raws = chatgptAdapter
      .getMessageNodes(ctx)
      .map((n) => chatgptAdapter.parseMessage(n, ctx))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const convId = 'chatgpt:aaaa1111bbbb:6abd1314-6c44-83ea-9ed7-69a23e89bda0';
    const first = await mergeSnapshot({ conversationId: convId, existing: [], raws, now: 1, adapterVersion: chatgptAdapter.version });
    const second = await mergeSnapshot({ conversationId: convId, existing: first.all, raws: raws.map((r) => ({ ...r })), now: 2, adapterVersion: chatgptAdapter.version });
    expect(second.inserted).toBe(0);
    expect(second.all).toHaveLength(8);
  });
});

describe('ChatGPT 完整页面样例（match/标题/账号）', () => {
  const ctx = makeCtx('https://chatgpt.com/c/6abd1314-6c44-83ea-9ed7-69a23e89bda0', docOf(FIX('chatgpt-chat.html')));

  it('match + 会话 ID + 标题 + 账号', () => {
    expect(chatgptAdapter.match(ctx.url)).toBe(true);
    expect(chatgptAdapter.getConversation(ctx)?.platformConversationId).toBe('6abd1314-6c44-83ea-9ed7-69a23e89bda0');
    expect(chatgptAdapter.getTitle(ctx)).toBe('解释哥德巴赫猜想');
    expect(chatgptAdapter.getAccountHint(ctx)?.rawId).toBe('user-0000000000000000000000a');
  });
});

describe('ChatGPT 用户上传图片（2026-12 反馈：上传的图没存）', () => {
  // 实测结构：group/user-message 嵌套两层——外层装附件按钮 + 文字气泡，
  // 内层只包文字气泡。closest() 取到内层会丢掉附件（本回归用例的来源）
  const html = `
    <main>
      <div class="thread-scroll-container">
        <div class="group/user-message flex flex-col items-end gap-2" data-chatgpt-search-unit-key="fallback-turn-0:0:user">
          <div class="flex flex-wrap items-end justify-end gap-2 self-end">
            <button type="button" aria-label="用户附件"><img class="h-full w-full" alt="用户附件" src="blob:https://chatgpt.com/3760500e-04f8"></button>
          </div>
          <div class="w-full">
            <div class="group/user-message flex w-full flex-col gap-1">
              <div data-user-message-bubble="true" class="bg-user-message">
                <div><div class="text-size-chat whitespace-pre-wrap">屁股钩拍到的，你能看出来是什么吗？</div></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>`;

  it('附件图在嵌套的外层容器里，也要并入用户消息（不能整条丢图）', () => {
    const ctx = makeCtx('https://chatgpt.com/c/6acb55c7-0c64-83ea-a2f8-dbdb8951c278', docOf(html));
    const nodes = chatgptAdapter.getMessageNodes(ctx);
    expect(nodes).toHaveLength(1);
    const raw = chatgptAdapter.parseMessage(nodes[0]!, ctx)!;
    expect(raw.role).toBe('user');
    expect(raw.text).toContain('屁股钩拍到');
    // 未本地化的 blob 图退化为占位文字，不留死链接
    expect(raw.html).toContain('[图片：用户附件]');
    expect(raw.html ?? '').not.toContain('blob:');
  });

  it('纯图片消息（没有文字）也要被采集', () => {
    const html = `
      <main>
        <div class="thread-scroll-container">
          <div class="group/user-message">
            <button aria-label="用户附件"><img alt="用户附件" src="blob:https://chatgpt.com/xyz"></button>
          </div>
        </div>
      </main>`;
    const ctx = makeCtx('https://chatgpt.com/c/6acb55c7-0c64-83ea-a2f8-dbdb8951c278', docOf(html));
    const nodes = chatgptAdapter.getMessageNodes(ctx);
    expect(nodes).toHaveLength(1);
    const raw = chatgptAdapter.parseMessage(nodes[0]!, ctx)!;
    expect(raw.role).toBe('user');
    expect(raw.text).toBe('[图片]');
    expect(raw.html).toContain('[图片：用户附件]');
  });

  it('引用来源卡片（button + 64px 缩略图）不进正文——避免小方图混在段落里', () => {
    const html = `
      <main>
        <div class="thread-scroll-container">
          <div data-markdown-text-style="assistant-message">
            <p>本周调研完成，核心结论如下。</p>
            <button class="flex w-full cursor-interaction gap-3">
              <span class="flex size-16 shrink-0"><img alt="" src="https://images.openai.com/static-rsc-4/abc?purpose=inline"></span>
              <span>云南电网无人机应用再添新手段</span>
            </button>
            <p>对考证通来说，这是一个重要发现。</p>
          </div>
        </div>
      </main>`;
    const ctx = makeCtx('https://chatgpt.com/c/6afa5c20-d084-83e9-85e5-dd967a5c5fbc', docOf(html));
    const raw = chatgptAdapter.parseMessage(
      ctx.document.querySelector('[data-markdown-text-style="assistant-message"]')!,
      ctx,
    )!;
    expect(raw.text).toContain('核心结论');
    expect(raw.text).not.toContain('云南电网');
    expect(raw.html ?? '').not.toContain('purpose=inline');
    expect(raw.html ?? '').not.toContain('<button');
  });
});

describe('SPA 切换会话：旧线程未渲染完时的消息串台（2026-12 真机事故）', () => {
  // 实测于 Edge：从 A 会话点进"每周任务"会话时，A 的线程以 display:none 留在 DOM
  // 且排在前面，新线程的滚动容器已经出现但正文还没渲染（0 条）。
  // 旧实现：pick() 取第一个 → 拿到隐藏的死容器；且"可见 0 条就退回全量" →
  // 把 A 的提问算进 B 会话（归档里出现「肩膀头子是有 3 块肌肉是吧？」+ B 的周报）。
  const html = `
    <main>
      <div class="thread-scroll-container" style="display:none">
        <div class="bg-user-message"><div class="text-size-chat whitespace-pre-wrap">肩膀头子是有 3 块肌肉是吧？</div></div>
        <div data-markdown-text-style="assistant-message">肩袖肌群回答</div>
      </div>
      <div class="thread-scroll-container"></div>
    </main>`;

  it('旧线程隐藏时不得回退全量：没有可见消息就是 0 条', () => {
    const ctx = makeCtx('https://chatgpt.com/c/6afa5c20-d084-83e9-85e5-dd967a5c5fbc', docOf(html));
    expect(chatgptAdapter.getMessageNodes(ctx)).toHaveLength(0);
    expect(chatgptAdapter.diagnose(ctx).messageCount).toBe(0);
  });

  it('消息根取可见线程，而不是 DOM 里排在前面的隐藏旧线程', () => {
    const ctx = makeCtx('https://chatgpt.com/c/6afa5c20-d084-83e9-85e5-dd967a5c5fbc', docOf(html));
    const root = chatgptAdapter.getMessageRoot(ctx);
    expect(root).not.toBeNull();
    expect(root!.getAttribute('style')).toBeNull(); // 隐藏的那个带 display:none
  });

  it('新线程渲染后只采新线程的消息，旧线程一条不混入', () => {
    const html2 = `
      <main>
        <div class="thread-scroll-container" style="display:none">
          <div class="bg-user-message"><div class="text-size-chat whitespace-pre-wrap">肩膀头子是有 3 块肌肉是吧？</div></div>
        </div>
        <div class="thread-scroll-container">
          <div data-markdown-text-style="assistant-message">考证通｜中国无人机就业市场周报</div>
        </div>
      </main>`;
    const ctx = makeCtx('https://chatgpt.com/c/6afa5c20-d084-83e9-85e5-dd967a5c5fbc', docOf(html2));
    const raws = chatgptAdapter
      .getMessageNodes(ctx)
      .map((n) => chatgptAdapter.parseMessage(n, ctx))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    expect(raws).toHaveLength(1);
    expect(raws[0]!.role).toBe('assistant');
    expect(raws[0]!.text).toContain('无人机就业市场周报');
    expect(raws.some((r) => r.text.includes('肩膀头子'))).toBe(false);
  });
});

describe('ChatGPT 可见性过滤与 GPTs URL（借鉴 pionxzh/chatgpt-exporter）', () => {
  // ChatGPT SPA 会把已切换走的旧会话保留在隐藏祖先下，必须只采可见节点
  const html = `
    <main>
      <div class="thread-scroll-container">
        <div class="bg-user-message"><div class="text-size-chat whitespace-pre-wrap">当前问题</div></div>
        <div class="MarkdownRoot">当前回答</div>
      </div>
      <div style="display:none">
        <div class="bg-user-message"><div class="text-size-chat whitespace-pre-wrap">旧会话问题</div></div>
        <div class="MarkdownRoot">旧会话回答</div>
      </div>
    </main>`;

  it('隐藏祖先下的旧会话节点被排除', () => {
    const ctx = makeCtx('https://chatgpt.com/c/6abd1314-6c44-83ea-9ed7-69a23e89bda0', docOf(html));
    const nodes = chatgptAdapter.getMessageNodes(ctx);
    expect(nodes).toHaveLength(2);
    const texts = nodes.map((n) => chatgptAdapter.parseMessage(n, ctx)?.text);
    expect(texts).toContain('当前问题');
    expect(texts).not.toContain('旧会话问题');
  });

  it('GPTs 对话 URL（/g/<slug>/c/<id>）可识别，会话 ID 取 /c/ 段', () => {
    const url = new URL('https://chatgpt.com/g/g-2fkFE8rbuD-dalle/c/6abd1314-6c44-83ea-9ed7-69a23e89bda0');
    expect(chatgptAdapter.match(url)).toBe(true);
    const ctx = makeCtx(url.href, docOf(html));
    expect(chatgptAdapter.getConversation(ctx)?.platformConversationId).toBe('6abd1314-6c44-83ea-9ed7-69a23e89bda0');
  });

  it('非对话页路径不匹配', () => {
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/'))).toBe(false);
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/share/abc-123'))).toBe(false);
  });

  it('代码块头部工具条（.ActionBar：语言标签+复制按钮）不混入正文', () => {
    const html = `
      <div class="MarkdownRoot">
        <p>你可以先做：</p>
        <div class="relative Root-iW7ipz">
          <div class="flex items-center ActionBar-KWWAct"><span>纯文本</span><button>复制</button></div>
          <div class="text-size-chat overflow-auto">
            <code class="whitespace-pre CodeContent-ybJ8Tl"><span>  ┌────┐
  │框 │
  └────┘</span></code>
          </div>
        </div>
      </div>`;
    const ctx = makeCtx('https://chatgpt.com/c/6abd1314-6c44-83ea-9ed7-69a23e89bda0', docOf(html));
    const raw = chatgptAdapter.parseMessage(ctx.document.querySelector('.MarkdownRoot')!, ctx);
    expect(raw!.text).toContain('┌────┐');
    expect(raw!.text).not.toContain('纯文本');
    expect(raw!.text).not.toContain('复制');
    expect(raw!.html).not.toContain('ActionBar');
    // 换行保留（对齐的关键）
    expect(raw!.text).toContain('\n  │框');
  });
});

describe('ChatGPT 2026-12 新 DOM（data-markdown-text-style）', () => {
  // 实测于 Edge + chatgpt.com/c/6b0850cb：.MarkdownRoot 类名变为哈希名
  // （rZKhxa00），助手正文只剩 data-markdown-text-style="assistant-message" 稳定；
  // 每轮前面有 sr-only 的 h4「你说：/ChatGPT 说：」，不能混入正文。
  const html = `
    <main>
      <div class="thread-scroll-container">
        <div data-talvt-turn-state="complete">
          <div>
            <h4 data-conversation-role="user"><span>你说：</span><span>你</span></h4>
            <div class="group/user-message" data-chatgpt-search-unit-key="fallback-turn-0:0:user">
              <div data-user-message-bubble="true" class="bg-user-message">
                <div><div><div class="text-size-chat whitespace-pre-wrap">如何理解注册资本？</div></div></div>
              </div>
            </div>
          </div>
          <div>
            <h4 data-conversation-role="assistant"><span>ChatGPT 说：</span><span>ChatGPT</span></h4>
            <div data-response-body="m1" data-chatgpt-assistant-response="">
              <div data-markdown-text-style="assistant-message">
                <p>注册资本原则上要缴足。</p>
                <div class="relative iW7ipzd2">
                  <div data-markdown-copy="exclude" class="flex KWWActt8"><div>纯文本</div><button aria-label="复制代码">复制</button></div>
                  <div class="text-size-chat overflow-auto">
                    <code data-language="text" class="whitespace-pre! block"><span>  ┌────┐
  │框 │
  └────┘</span></code>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>`;

  it('仍能提取 1 用户 + 1 助手，且不混入 sr-only 角色标题', () => {
    const ctx = makeCtx('https://chatgpt.com/c/6b0850cb-14bc-83e9-91a5-33ea628a8f2e', docOf(html));
    const nodes = chatgptAdapter.getMessageNodes(ctx);
    expect(nodes).toHaveLength(2);
    const raws = nodes
      .map((n) => chatgptAdapter.parseMessage(n, ctx))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    expect(raws.map((r) => r.role)).toEqual(['user', 'assistant']);
    expect(raws[0]!.text).toContain('注册资本');
    expect(raws[1]!.text).toContain('注册资本原则上要缴足');
    expect(raws[1]!.text).not.toContain('ChatGPT 说');
    expect(raws[0]!.text).not.toContain('你说');
    // 代码块头部工具条（data-markdown-copy="exclude"：语言标签+复制）不混入
    expect(raws[1]!.text).not.toContain('纯文本');
    expect(raws[1]!.html ?? '').not.toContain('纯文本');
    // 代码块换行保留（新 DOM 是 <code> 非 <pre>）
    expect(raws[1]!.text).toContain('\n  │框');
  });
});
