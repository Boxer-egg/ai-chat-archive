/**
 * 图片本地化（2026-12 真机需求）：用户上传的图片在 ChatGPT 里是 `blob:` 地址，
 * 页面刷新/关闭即失效，直接存链接等于没存。采集前用 canvas 把 blob 图转成
 * 压缩后的 data URL，随消息 HTML 一起落库，归档页与导出都能离线看到。
 *
 * 红线：只用 canvas + toDataURL（本地像素操作），不发起任何网络请求——
 * 跨域图片会被 canvas 污染，转换直接失败并退化为占位文字，绝不绕过。
 */
import { TIMING } from '../shared/constants';

/** 长边上限：归档是阅读用途，1280px 足够，太大只是吃存储 */
const MAX_EDGE = 1280;
/** 逐级降质的候选（先大后小），命中大小上限即停 */
const ATTEMPTS: Array<{ edge: number; quality: number }> = [
  { edge: MAX_EDGE, quality: 0.82 },
  { edge: 900, quality: 0.75 },
  { edge: 640, quality: 0.7 },
];
/** 单张 data URL 上限：base64 膨胀约 33%，1.5MB ≈ 原图 1.1MB */
const MAX_DATA_URL_LENGTH = 1_500_000;

/** blob: URL → data URL（null = 转换失败，调用方退化占位） */
const cache = new Map<string, string | null>();

export function clearImageCache(): void {
  cache.clear();
}

function isLocalImageSrc(src: string): boolean {
  return src.startsWith('blob:') || src.startsWith('data:image/');
}

/** 等待图片加载完成（带超时，避免坏图卡住采集） */
function loadImage(src: string, timeoutMs: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      reject(new Error('image load timeout'));
    }, timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('image load failed'));
    };
    img.src = src;
  });
}

/** canvas 是否可用（jsdom 等无布局环境直接跳过） */
function canvasAvailable(doc: Document): boolean {
  try {
    return typeof doc.createElement('canvas').getContext === 'function';
  } catch {
    return false;
  }
}

function drawScaled(img: HTMLImageElement, edge: number): HTMLCanvasElement | null {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return null;
  const scale = Math.min(1, edge / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // JPEG 无透明通道：先铺白底，避免截图类图片变黑
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** 把一张已加载的图转成压缩 data URL；超限则逐级降质 */
async function toDataUrl(src: string): Promise<string | null> {
  try {
    const img = await loadImage(src, TIMING.IMAGE_CONVERT_MS);
    for (const attempt of ATTEMPTS) {
      const canvas = drawScaled(img, attempt.edge);
      if (!canvas) continue;
      const data = canvas.toDataURL('image/jpeg', attempt.quality);
      if (data.length <= MAX_DATA_URL_LENGTH) return data;
    }
    return null;
  } catch {
    return null; // 跨域污染 / 加载失败 / 超时：退化为占位
  }
}

/** 采集前预热：扫描容器内的 blob 图并转换（同一 blob URL 只转一次） */
export async function prehydrateLocalImages(root: ParentNode, doc: Document): Promise<void> {
  if (!canvasAvailable(doc)) return;
  const targets = Array.from(root.querySelectorAll('img'))
    .map((img) => img.getAttribute('src') ?? '')
    .filter((src) => src.startsWith('blob:') && !cache.has(src));
  const unique = Array.from(new Set(targets));
  if (unique.length === 0) return;
  await Promise.all(
    unique.map(async (src) => {
      cache.set(src, await toDataUrl(src));
    }),
  );
}

/**
 * 在克隆体上应用转换结果：命中缓存则改写成 data URL，
 * 否则把图片替换为占位文字（blob 失效/跨域不可转时不留死链接）。
 */
export function applyLocalImages(root: Element): void {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('blob:')) continue;
    const data = cache.get(src);
    if (data) {
      img.setAttribute('src', data);
      continue;
    }
    const span = root.ownerDocument.createElement('span');
    span.textContent = img.getAttribute('alt') ? `[图片：${img.getAttribute('alt')}]` : '[图片]';
    img.replaceWith(span);
  }
}

export { isLocalImageSrc };
