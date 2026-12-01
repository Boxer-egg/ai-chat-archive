/**
 * 归档页：会话列表 + 详情 + 搜索 + 导出/导入
 *
 * ⚠️ Preact 不会给数字型内联样式自动补单位（实测 preact 11：`maxWidth: 760` 会渲染成
 * `max-width: 760`，浏览器视为非法声明直接丢弃）。所有带单位的样式值必须显式写成
 * 字符串（如 `maxWidth: '760px'`）；`fontWeight`、`flex`、`margin: 0` 等无单位值不受影响。
 */
import { render, type ComponentChildren } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import '../styles.css';
import { api } from '../api';
import { sanitizeHtml } from '../../core/sanitize';
import { exportFileName } from '../../core/export/filename';
import { conversationToMarkdown } from '../../core/export/markdown';
import type { BackupFile } from '../../core/export/json';
import { ARCHIVE_CHANNEL } from '../../shared/constants';
import type { Account, Conversation, Message } from '../../core/types';
import type { SearchHitConversation } from '../../core/protocol';

const PLATFORM_LABEL: Record<string, string> = {
  deepseek: 'DeepSeek',
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  kimi: 'Kimi',
  grok: 'Grok',
};

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function download(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- 消息渲染（消毒后的 HTML，渲染前再清一次） ----------

function MessageBody({ html, text }: { html?: string; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && html) {
      // 入库时已消毒；渲染前再过一遍白名单（纵深防御，技术方案 §10.3）
      ref.current.innerHTML = '';
      const tpl = document.createElement('template');
      tpl.innerHTML = sanitizeHtml(html);
      ref.current.appendChild(tpl.content.cloneNode(true));
    }
  }, [html]);
  if (!html) return <div class="msg-body" style={{ whiteSpace: 'pre-wrap' }}>{text}</div>;
  return <div ref={ref} class="msg-body" />;
}

function RoleBadge({ role }: { role: string }) {
  const label = role === 'user' ? '用户' : role === 'assistant' ? '助手' : role;
  const color = role === 'user' ? 'var(--accent)' : '#16a34a';
  return (
    <span style={{ color, fontWeight: 600, marginRight: '8px', fontSize: '12px' }}>{label}</span>
  );
}

// ---------- 主组件 ----------

function App() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [platform, setPlatform] = useState('');
  const [accountKey, setAccountKey] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ conversation: Conversation; messages: Message[] } | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<SearchHitConversation[] | null>(null);
  const [notice, setNotice] = useState('');
  const [imageMode, setImageMode] = useState<'link' | 'omit'>('link');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api.getSettings().then((s) => setImageMode(s.imageExportMode));
  }, []);

  const reload = useCallback(async () => {
    try {
      const [convs, accs] = await Promise.all([
        api.listConversations(platform ? { platform } : accountKey ? { accountKey } : undefined),
        api.listAccounts(),
      ]);
      setConversations(convs as Conversation[]);
      setAccounts(accs as Account[]);
    } catch (err) {
      setNotice(`读取归档失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [platform, accountKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // SW 同步完成 → 自动刷新（技术方案 §2.2 第 7 步；500ms 节流合并连续通知）
  useEffect(() => {
    const ch = new BroadcastChannel(ARCHIVE_CHANNEL);
    let timer: number | undefined;
    ch.onmessage = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void reload();
      }, 500);
    };
    return () => {
      ch.close();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [reload]);

  const openConversation = async (id: string) => {
    setSelectedId(id);
    try {
      setDetail((await api.getMessages(id)) as { conversation: Conversation; messages: Message[] });
      setHits(null);
    } catch (err) {
      setNotice(`读取会话失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const doSearch = async () => {
    if (!query.trim()) {
      setHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = (await api.search({
        query,
        platform: platform || undefined,
        accountKey: accountKey || undefined,
      })) as { hits: SearchHitConversation[]; total: number };
      setHits(res.hits);
    } catch (err) {
      setNotice(`搜索失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSearching(false);
    }
  };

  const doExportJson = async (conversationId?: string) => {
    try {
      const { backup } = (await api.exportJson(conversationId)) as { backup: unknown };
      download(
        exportFileName(
          conversationId ? detail?.conversation.title : undefined,
          new Date().toISOString().slice(0, 10),
          'json',
        ),
        JSON.stringify(backup, null, 2),
        'application/json',
      );
    } catch (err) {
      setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** Markdown 转换在 UI 侧进行（core 依赖 DOM，SW 环境没有 document） */
  const doExportMarkdown = async (conversationId?: string) => {
    try {
      const { backup } = (await api.exportJson(conversationId)) as { backup: BackupFile };
      const parts = backup.conversations.map((c) =>
        conversationToMarkdown(
          c,
          backup.messages
            .filter((m) => m.conversationId === c.id)
            .sort((a, b) => a.order - b.order),
          { imageMode },
        ),
      );
      download(
        exportFileName(
          conversationId ? detail?.conversation.title : undefined,
          new Date().toISOString().slice(0, 10),
          'md',
        ),
        parts.join('\n\n---\n\n'),
        'text/markdown',
      );
    } catch (err) {
      setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** OpenAI 官方 conversations.json 格式（可被 SillyTavern 等工具读取） */
  const doExportOpenAI = async (conversationId?: string) => {
    try {
      const { openaiJson } = (await api.exportOpenAI(conversationId)) as { openaiJson: unknown };
      download(
        exportFileName(
          conversationId ? `${detail?.conversation.title ?? ''}-openai` : 'openai-format',
          new Date().toISOString().slice(0, 10),
          'json',
        ),
        JSON.stringify(openaiJson, null, 2),
        'application/json',
      );
    } catch (err) {
      setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const doImport = async (file: File) => {
    try {
      const text = await file.text();
      const preview = (await api.importPreview(text)) as {
        plan: { conversations: number; messages: number; estimateBytes?: number };
      };
      const warn =
        (preview.plan.estimateBytes ?? 0) > 50 * 1024 * 1024
          ? '\n\n⚠️ 备份体积超过 50MB，导入可能较慢并占用大量内存，建议分平台导出后再导入。'
          : '';
      if (!confirm(`将导入 ${preview.plan.conversations} 个会话、${preview.plan.messages} 条消息。${warn}\n继续？`)) return;
      const result = (await api.importApply(text)) as { inserted: number; updated: number };
      setNotice(`导入完成：新增 ${result.inserted} 条，更新 ${result.updated} 条`);
      await reload();
    } catch (err) {
      setNotice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const list = useMemo(
    () =>
      (hits
        ? hits.map((x) => ({
            id: x.conversationId,
            title: x.title,
            platform: x.platform,
            accountLabel: x.accountLabel,
            messageCount: x.messages.length,
            updatedAt: x.updatedAt,
            url: x.url,
          }))
        : conversations) as Array<{
        id: string;
        title: string;
        platform: string;
        accountLabel: string;
        messageCount: number;
        updatedAt: number;
        url: string;
      }>,
    [hits, conversations],
  );

  const toolbar: ComponentChildren = (
    <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
      <input
        type="text"
        placeholder="搜索标题与消息内容…"
        value={query}
        onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && void doSearch()}
        style={{ width: '220px' }}
      />
      <button class="primary" onClick={doSearch} disabled={searching}>
        {searching ? '搜索中…' : '搜索'}
      </button>
      <select value={platform} onChange={(e) => setPlatform((e.target as HTMLSelectElement).value)}>
        <option value="">全部平台</option>
        {Object.entries(PLATFORM_LABEL).map(([k, v]) => (
          <option key={k} value={k}>{v}</option>
        ))}
      </select>
      <select value={accountKey} onChange={(e) => setAccountKey((e.target as HTMLSelectElement).value)}>
        <option value="">全部账号</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.accountKey}>{a.label}</option>
        ))}
      </select>
      <select
        value={imageMode}
        title="Markdown 导出时图片的处理方式"
        onChange={(e) => {
          const mode = (e.target as HTMLSelectElement).value as 'link' | 'omit';
          setImageMode(mode);
          void api.setSettings({ imageExportMode: mode });
        }}
      >
        <option value="link">图片：链接</option>
        <option value="omit">图片：省略</option>
      </select>
      <span class="grow" />
      <button onClick={() => void doExportMarkdown()}>导出 Markdown</button>
      <button onClick={() => void doExportJson()}>导出备份</button>
      <button onClick={() => void doExportOpenAI()}>OpenAI 格式</button>
      <button onClick={() => fileRef.current?.click()}>导入</button>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          if (f) void doImport(f);
          (e.target as HTMLInputElement).value = '';
        }}
      />
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <header class="row" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', gap: '10px' }}>
        <strong style={{ fontSize: '15px' }}>AI 对话归档</strong>
        {toolbar}
      </header>
      {notice && (
        <div style={{ padding: '6px 14px', borderBottom: '1px solid var(--border)' }} class="muted">
          {notice}
        </div>
      )}
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {/* 会话列表 */}
        <aside style={{ width: '320px', borderRight: '1px solid var(--border)', overflowY: 'auto' }}>
          {list.length === 0 && <div class="muted" style={{ padding: '16px' }}>暂无归档</div>}
          {list.map((c) => (
            <div
              key={c.id}
              onClick={() => void openConversation(c.id)}
              style={{
                padding: '10px 14px',
                cursor: 'pointer',
                background: selectedId === c.id ? 'var(--chip)' : 'transparent',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.title}
              </div>
              <div class="muted" style={{ fontSize: '12px' }}>
                {PLATFORM_LABEL[c.platform] ?? c.platform} · {c.accountLabel} · {c.messageCount} 条 ·{' '}
                {fmtTime(c.updatedAt)}
              </div>
              {hits &&
                hits
                  .find((x) => x.conversationId === c.id)
                  ?.messages.map((m) => (
                    <div key={m.id} class="muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                      <RoleBadge role={m.role} />
                      {m.snippet}
                    </div>
                  ))}
            </div>
          ))}
        </aside>

        {/* 详情：窄栏阅读宽度（类 ChatGPT/Kimi 消息列） */}
        <main style={{ flex: 1, overflowY: 'auto', padding: '16px 22px' }}>
          {!detail ? (
            <div class="muted" style={{ marginTop: '40px', textAlign: 'center' }}>
              选择左侧会话查看详情
            </div>
          ) : (
            <div style={{ maxWidth: '760px', margin: '0 auto' }}>
              <div class="row" style={{ marginBottom: '12px', gap: '8px' }}>
                <h2 style={{ margin: 0, fontSize: '17px' }} class="grow">
                  {detail.conversation.title}
                </h2>
                <button onClick={() => chrome.tabs.create({ url: detail.conversation.url })}>
                  打开原网页
                </button>
                <button onClick={() => void doExportMarkdown(detail.conversation.id)}>导出 MD</button>
                <button onClick={() => void doExportOpenAI(detail.conversation.id)}>OpenAI</button>
                <button
                  class="danger"
                  onClick={() => {
                    if (confirm('删除该会话的本地归档？')) {
                      void api
                        .deleteConversation(detail.conversation.id)
                        .then(() => {
                          setDetail(null);
                          setSelectedId(null);
                          void reload();
                        })
                        .catch((err: unknown) =>
                          setNotice(`删除失败：${err instanceof Error ? err.message : String(err)}`),
                        );
                    }
                  }}
                >
                  删除
                </button>
              </div>
              <div class="muted" style={{ marginBottom: '16px', fontSize: '12px' }}>
                {PLATFORM_LABEL[detail.conversation.platform]} · {detail.conversation.accountLabel} ·{' '}
                {detail.messages.filter((m) => m.status === 'complete').length} 条 · 更新于{' '}
                {fmtTime(detail.conversation.updatedAt)}
              </div>
              {detail.messages
                .filter((m) => m.status === 'complete')
                .map((m) => (
                  <div key={m.id} class={`msg${m.role === 'user' ? ' msg-user' : ''}`}>
                    <div class="msg-head">
                      <RoleBadge role={m.role} />
                      <span class="muted" style={{ fontSize: '11px' }}>
                        {m.timestamp ? fmtTime(m.timestamp) : ''}
                      </span>
                    </div>
                    <MessageBody html={m.contentHtml} text={m.contentText} />
                  </div>
                ))}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

render(<App />, document.body);
