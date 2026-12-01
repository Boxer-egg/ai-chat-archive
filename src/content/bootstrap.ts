/**
 * 内容脚本入口（技术方案 §2.1 bootstrap）。
 * 生命周期要点（2026-11-03 真机修复）：
 * - 消息监听必须**第一时间注册**，适配器按需解析——SPA（如 ChatGPT 首页 → /c/xxx）
 *   路由变化后要能重新初始化，不能因为首屏 URL 不支持就永远静默。
 *
 * 自动归档修复（2026-12 真机）：
 * - 旧实现只在首次 reevaluate 时绑定 MutationObserver，而且消息容器还没渲染时
 *   也会把 observersBound 置 true → SSR 壳被水合替换后，观察器挂在一个已脱离
 *   文档的节点上，之后再也没有自动触发，只能手动点"同步当前会话"。
 * - 现在观察 document.body（跨 SPA 路由、跨容器重建都存活），回调里按当前
 *   消息容器判断：容器出现/被替换/容器内有变化才触发快照；
 *   滚动监听按容器身份重绑；URL 变化重置会话状态并延迟一次采集等渲染完成。
 */
import { adapterForUrl } from './adapters/registry';
import type { PlatformAdapter } from '../core/types';
import { extractSnapshot } from './extractor';
import { resolveAccount, resetAccountCache } from './account';
import { debounce, mutationsTouchRoot } from './observer';
import { clearImageCache, prehydrateLocalImages } from './images';
import { PROTOCOL, type ContentStatus, type SnapshotPayload } from '../core/protocol';
import type { MergeResult } from '../core/types';
import { TIMING } from '../shared/constants';

declare global {
  interface Window {
    __AI_ARCHIVE_LOADED__?: boolean;
  }
}

interface SessionState {
  adapter: PlatformAdapter | null;
  lastSync: MergeResult | null;
  health: ContentStatus['health'];
  conversationId: string | null;
  accountLabel: string | null;
  title: string | null;
  rawCount: number;
  /** document.body 上的观察器（body 不会随 SPA 路由被替换） */
  mo: MutationObserver | null;
  /** 当前绑定的消息容器；容器被替换时重绑滚动监听 */
  boundRoot: Element | null;
  boundScroller: HTMLElement | null;
  routeTimer: number | null;
  /** 路由切换后的延迟采集（等新会话渲染） */
  navTimer: number | null;
  /** 发送失败的重试定时器 */
  retryTimer: number | null;
  lastHref: string;
}

const state: SessionState = {
  adapter: null,
  lastSync: null,
  health: 'unknown',
  conversationId: null,
  accountLabel: null,
  title: null,
  rawCount: 0,
  mo: null,
  boundRoot: null,
  boundScroller: null,
  routeTimer: null,
  navTimer: null,
  retryTimer: null,
  lastHref: location.href,
};

const urlNow = () => new URL(location.href);
const ctx = () => ({ url: urlNow(), document, now: Date.now() });

const sendSnapshot = debounce(() => void snapshotNow(), TIMING.DEBOUNCE_MS);
const onScroll = debounce(() => void snapshotNow(), TIMING.SCROLL_THROTTLE_MS);

function currentRoot(): Element | null {
  return state.adapter?.getMessageRoot(ctx()) ?? null;
}

/** 滚动容器可能随会话切换重建：按元素身份重新绑定 */
function bindScroll(): void {
  const scroller = state.adapter?.getScrollContainer(ctx()) ?? null;
  if (scroller === state.boundScroller) return;
  state.boundScroller?.removeEventListener('scroll', onScroll);
  state.boundScroller = scroller;
  scroller?.addEventListener('scroll', onScroll, { passive: true });
}

/**
 * 扩展被重载/更新后，页面里的旧内容脚本上下文失效（runtime.id 变 undefined），
 * 此后 sendMessage 一律抛 "Extension context invalidated"。检测到就彻底停机，
 * 免得定时器与重试不断刷错误日志；刷新页面即可拿到新脚本。
 */
function extensionAlive(): boolean {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function teardown(): void {
  state.mo?.disconnect();
  state.mo = null;
  state.boundScroller?.removeEventListener('scroll', onScroll);
  state.boundScroller = null;
  state.boundRoot = null;
  if (state.routeTimer !== null) clearInterval(state.routeTimer);
  if (state.navTimer !== null) clearTimeout(state.navTimer);
  if (state.retryTimer !== null) clearTimeout(state.retryTimer);
  state.routeTimer = null;
  state.navTimer = null;
  state.retryTimer = null;
}

/**
 * body 级变更回调：只有"消息容器出现/被替换/容器内部变化"才值得采集。
 * 页面其它区域（侧边栏动画、输入框打字等）的变更直接忽略，避免写放大。
 */
function onDomMutations(records: MutationRecord[]): void {
  if (!extensionAlive()) {
    teardown();
    return;
  }
  if (!state.adapter) return;
  const root = currentRoot();
  if (!root) return; // 消息容器还没渲染：等下一次 mutation 或路由延迟采集
  if (root !== state.boundRoot || !root.isConnected) {
    state.boundRoot = root;
    bindScroll();
    sendSnapshot();
    return;
  }
  if (mutationsTouchRoot(root, records)) sendSnapshot();
}

function ensureObserver(): void {
  if (state.mo) return;
  const mo = new MutationObserver(onDomMutations);
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  state.mo = mo;
}

function scheduleSnapshot(delay: number): void {
  if (state.navTimer !== null) clearTimeout(state.navTimer);
  state.navTimer = window.setTimeout(() => {
    state.navTimer = null;
    void snapshotNow();
  }, delay);
}

/** 按当前 URL 解析适配器；路由/会话变化时重置状态并重新绑定 */
function reevaluate(): void {
  const href = location.href;
  const urlChanged = href !== state.lastHref;
  state.lastHref = href;

  const adapter = adapterForUrl(urlNow());
  const adapterChanged = adapter?.id !== state.adapter?.id;
  if (adapterChanged) {
    state.boundScroller?.removeEventListener('scroll', onScroll);
    state.boundScroller = null;
    state.boundRoot = null;
    state.adapter = adapter;
  }
  if (adapterChanged || urlChanged) {
    state.conversationId = null;
    state.lastSync = null;
    state.health = 'unknown';
    state.title = null;
    state.rawCount = 0;
    if (urlChanged) clearImageCache(); // 换了会话，旧的 blob 图缓存不再有用
  }
  if (!state.adapter) return;

  ensureObserver();
  if (urlChanged) {
    // 同平台内切换会话（SPA）：DOM 会重建，延迟一会儿等新会话渲染完
    state.boundRoot = null;
    bindScroll();
    scheduleSnapshot(TIMING.NAV_SETTLE_MS);
    return;
  }
  if (!state.boundRoot) {
    const root = currentRoot();
    if (root) {
      state.boundRoot = root;
      bindScroll();
    }
  }
}

async function buildPayload(): Promise<SnapshotPayload | null> {
  if (!state.adapter) return null;
  const c = ctx();
  const conv = state.adapter.getConversation(c);
  if (!conv) return null; // 新会话还没 URL ID
  // 用户上传的图片是 blob: 地址，刷新即失效：采集前先转成本地副本
  const root = state.adapter.getMessageRoot(c);
  if (root) await prehydrateLocalImages(root, c.document);
  const account = await resolveAccount(state.adapter, c);
  const { raws, parseFailures } = extractSnapshot(state.adapter, c);
  const title = state.adapter.getTitle(c);
  state.conversationId = `${state.adapter.id}:${account.key}:${conv.platformConversationId}`;
  state.accountLabel = account.label;
  state.title = title;
  state.rawCount = raws.length;
  state.health = parseFailures > 0 ? 'degraded' : raws.length === 0 ? 'broken' : 'ok';
  return {
    accountKey: account.key,
    accountLabel: account.label,
    accountSource: 'default',
    conversation: conv,
    conversationUrl: c.url.href,
    title,
    raws,
    adapterId: state.adapter.id,
    adapterVersion: state.adapter.version,
    platformMessageCount: raws.length,
  };
}

/** SW 刚休眠/正在启动时消息可能丢失：有限次退避重试，避免"只有手动同步才成功" */
function scheduleRetry(attempt: number): void {
  if (attempt >= TIMING.SYNC_RETRY_MAX || state.retryTimer !== null) return;
  state.retryTimer = window.setTimeout(() => {
    state.retryTimer = null;
    void snapshotNow(attempt + 1);
  }, TIMING.SYNC_RETRY_MS * (attempt + 1));
}

async function snapshotNow(attempt = 0): Promise<MergeResult | null> {
  if (!extensionAlive()) {
    teardown();
    return null;
  }
  try {
    const payload = await buildPayload();
    if (!payload) return null;
    const res = (await chrome.runtime.sendMessage({
      type: PROTOCOL.UPSERT_SNAPSHOT,
      payload,
    })) as (MergeResult & { paused?: boolean; error?: string }) | undefined;
    if (!res) {
      scheduleRetry(attempt); // 接收端不存在（SW 正在启动/被回收）
      return null;
    }
    if (res.error) {
      scheduleRetry(attempt);
      return null;
    }
    state.lastSync = res;
    return res;
  } catch {
    scheduleRetry(attempt);
    return null;
  }
}

function main(): void {
  if (window.__AI_ARCHIVE_LOADED__) return;
  window.__AI_ARCHIVE_LOADED__ = true;

  // 1) 先装弹窗通信监听（最重要：无论当前页是否支持）
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === PROTOCOL.GET_CONTENT_STATUS) {
      reevaluate();
      const status: ContentStatus = {
        hasConversation: state.conversationId !== null,
        adapterId: state.adapter?.id ?? null,
        adapterVersion: state.adapter?.version ?? null,
        conversationId: state.conversationId,
        accountLabel: state.accountLabel,
        title: state.title,
        platformMessageCount: state.rawCount,
        lastSync: state.lastSync,
        health: state.health,
      };
      sendResponse(status);
      return false;
    }
    if (msg?.type === PROTOCOL.FORCE_SYNC) {
      void snapshotNow().then((r) => sendResponse(r));
      return true;
    }
    return false;
  });

  // 2) 初始化 + SPA 路由跟随（每秒检查 URL 变化，重建适配器与观察）
  reevaluate();
  state.routeTimer = window.setInterval(() => {
    if (location.href !== state.lastHref) {
      resetAccountCache();
      reevaluate();
    }
  }, 1000);

  // 3) 标签页从后台恢复时补一次（后台标签的定时器/观察回调会被节流）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sendSnapshot();
  });

  window.addEventListener('pagehide', () => {
    if (state.routeTimer !== null) clearInterval(state.routeTimer);
    if (state.navTimer !== null) clearTimeout(state.navTimer);
    if (state.retryTimer !== null) clearTimeout(state.retryTimer);
    sendSnapshot.flush();
  });

  // 4) 首次采集
  sendSnapshot();
}

main();
