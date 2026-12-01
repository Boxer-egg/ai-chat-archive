/**
 * UI 内联样式必须带单位（回归防护）。
 *
 * 实测 preact 11 不会给数字型 style 自动补 `px`：`style={{ maxWidth: 760 }}`
 * 渲染成 `max-width: 760`，浏览器视为非法声明直接丢弃——归档页窄栏一度因此失效。
 * 这里静态扫描 src/ui 下的 style 对象，禁止出现"需要单位却写成裸数字"的属性。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const UI_DIR = join(__dirname, '../../src/ui');

/** 无单位属性（React/Preact 中允许纯数字的 CSS 属性子集，本仓库实际用到的） */
const UNITLESS = new Set([
  'fontWeight',
  'flex',
  'flexGrow',
  'flexShrink',
  'opacity',
  'zIndex',
  'lineHeight',
  'order',
  'gridRow',
  'gridColumn',
]);

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsxFiles(full));
    else if (entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/** 提取 `style={{ ... }}` 的内容（不含嵌套对象，本仓库不涉及） */
function styleBlocks(source: string): string[] {
  const blocks: string[] = [];
  const re = /style=\{\{([\s\S]*?)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) blocks.push(m[1]!);
  return blocks;
}

describe('UI 内联样式单位', () => {
  it('style 对象里不出现无单位的长度数值（Preact 不自动补 px）', () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(UI_DIR)) {
      const source = readFileSync(file, 'utf8');
      const rel = relative(UI_DIR, file);
      for (const block of styleBlocks(source)) {
        for (const prop of block.split(',')) {
          const match = /^\s*([a-zA-Z]+)\s*:\s*(\d+)\s*$/.exec(prop);
          if (!match) continue;
          const name = match[1]!;
          const value = match[2]!;
          if (value === '0' || UNITLESS.has(name)) continue;
          offenders.push(`${rel}: ${name}: ${value}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
