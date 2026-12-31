import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseMarkdownMemos, serializeMemoBlock } from '../src/parser.ts';
import { insertBlockInMarkdown, formatCmsPromotion } from '../src/store.ts';
import { DEFAULT_FILTER, computeStreaks, filterMemos, queryToFilter, seededRandom, pickRandomMemos } from '../src/search.ts';
import { formatDate } from '../src/dateUtil.ts';
import { DEFAULT_SETTINGS } from '../src/defaults.ts';

const opts = { pinTag: 'pin', archiveTag: 'archived' };

export function runCoreTests(rootDir: string) {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    try {
      fn();
      console.log('  ✓ ' + name);
      passed++;
    } catch (e) {
      console.error('  ✗ ' + name);
      throw e;
    }
  };

  console.log('\n[Core Unit Tests]');

  test('解析样例日记 2026-11-26.md（多行缩进、子列表、标签）', () => {
    const raw = fs.readFileSync(`${rootDir}/10 Journal/2026-11-26.md`, 'utf8');
    const memos = parseMarkdownMemos(raw, '10 Journal/2026-11-26.md', { ...opts, fileMtime: 1764100000000 });
    assert.ok(memos.length >= 3, `expected >= 3 memos, got ${memos.length}`);
    const first = memos[0];
    assert.equal(first.time, '09:24');
    assert.ok(first.tags.includes('work'), 'should extract #work tag');
    assert.ok(first.content.includes('示例项目组'));
    assert.ok(first.content.includes('研发提效显著'), 'sub-bullets should belong to same memo');
    assert.ok(!memos.some((m) => m.content.startsWith('研发提效显著')), 'sub-bullets must NOT become separate memos');
  });

  test('解析样例日记 2026-11-17.md（Tab 缩进多段正文合成 1 条 Memo）', () => {
    const raw = fs.readFileSync(`${rootDir}/10 Journal/2026-11-17.md`, 'utf8');
    const memos = parseMarkdownMemos(raw, '10 Journal/2026-11-17.md', { ...opts, fileMtime: 1763300000000 });
    assert.equal(memos.length, 1);
    assert.equal(memos[0].time, '13:45');
    assert.ok(memos[0].content.includes('focus mode 插件'));
    assert.ok(memos[0].content.includes('Antigravity CLI'), 'tab-indented continuation paragraphs belong to the memo');
  });

  test('解析样例日记 2026-11-16.md 与 2026-11-27.md（收藏链接、续行与双链）', () => {
    const raw16 = fs.readFileSync(`${rootDir}/10 Journal/2026-11-16.md`, 'utf8');
    const m16 = parseMarkdownMemos(raw16, '10 Journal/2026-11-16.md', { ...opts, fileMtime: 1763300000000 });
    assert.equal(m16.length, 3, '2026-11-16 has exactly 3 top-level memos');
    assert.ok(m16[0].tags.includes('收藏'));
    assert.ok(m16[1].links.some((l) => l.includes('Claude')));
    assert.ok(m16[2].content.includes('复盘') && m16[2].content.includes('筛选'), 'blank-line separated indented paragraphs stay in same memo');

    const raw27 = fs.readFileSync(`${rootDir}/10 Journal/2026-11-27.md`, 'utf8');
    const m27 = parseMarkdownMemos(raw27, '10 Journal/2026-11-27.md', { ...opts, fileMtime: 1764200000000 });
    assert.ok(m27.some((m) => m.links.includes('DSH 使用笔记')));
  });

  test('非时间列表在 strict 模式下被忽略（非 strict 保留）', () => {
    const md = '# 标题\n\n- 普通购物清单\n\t- 苹果\n\n- 10:30 带时间前缀的想法\n';
    const strict = parseMarkdownMemos(md, '10 Journal/2026-01-01.md', { ...opts, strict: true, fileMtime: 1 });
    assert.equal(strict.length, 1);
    assert.equal(strict[0].time, '10:30');
    const loose = parseMarkdownMemos(md, 'memo.md', { ...opts, strict: false, fileMtime: 1 });
    assert.equal(loose.length, 2);
  });

  test('serialize + parse 往返一致（多行 + 待办）', () => {
    const body = '这个想法很重要 #insight\n第二行补充\n\n- 子要点 A\n- 子要点 B';
    const block = serializeMemoBlock(body, '14:25', { prefix: '- ', timeFormat: 'HH:mm', task: 'todo' });
    const md = '# 2026-12-25\n\n' + block + '\n\n- 15:00 另一条\n';
    const memos = parseMarkdownMemos(md, '10 Journal/2026-12-25.md', { ...opts, fileMtime: 1 });
    assert.equal(memos.length, 2);
    assert.equal(memos[0].task, 'todo');
    assert.equal(memos[0].time, '14:25');
    assert.ok(memos[0].content.includes('子要点 B'));
    assert.ok(memos[0].tags.includes('insight'));
    assert.equal(memos[1].content, '另一条');
  });

  test('置顶标签解析与 cleanBlock 去标记', () => {
    const block = serializeMemoBlock('置顶内容', '09:00', { prefix: '- ', timeFormat: 'HH:mm' });
    const md = block.replace('- 09:00', '- 09:00 #pin ');
    const memos = parseMarkdownMemos(md, '10 Journal/2026-12-25.md', { ...opts });
    assert.equal(memos.length, 1);
    assert.equal(memos[0].pinned, true);
    assert.ok(!memos[0].content.includes('#pin'), 'content should strip #pin');
  });

  test('insertBlockInMarkdown: bottom / top(避开 frontmatter) / heading', () => {
    const src = '---\ntags: [a]\n---\n\n# 2026-12-25\n\n## 想法\n\n- 08:00 已有\n\n## 其他\n\n- 12:00 别的\n';
    const btm = insertBlockInMarkdown(src, '- 18:00 底部', 'bottom');
    assert.ok(btm.includes('- 12:00 别的\n\n- 18:00 底部'));
    const top = insertBlockInMarkdown(src, '- 07:00 顶部', 'top');
    assert.ok(top.startsWith('---\ntags: [a]\n---\n\n- 07:00 顶部'));
    const hd = insertBlockInMarkdown(src, '- 09:00 插入到想法', 'heading', '想法');
    assert.ok(hd.indexOf('- 09:00 插入到想法') > hd.indexOf('## 想法'));
    assert.ok(hd.indexOf('- 09:00 插入到想法') < hd.indexOf('## 其他'));
  });

  test('筛选器：queryToFilter 与 filterMemos 标签/时间/任务组合', () => {
    const now = new Date('2026-12-25T15:00:00');
    const raw = [
      '- 09:00 #work #ai 写代码',
      '- 10:00 #life 喝咖啡 [ ]',
      '- [ ] 11:00 是待办任务 #todo',
      '- [x] 12:00 已完成任务',
      '- 13:00 #archived 已归档内容',
    ].join('\n') + '\n';
    const base = new Date('2026-12-25T00:00:00').getTime();
    const memos = parseMarkdownMemos(raw, '10 Journal/2026-12-25.md', { ...opts, fileMtime: base });
    // Force exact timestamps for determinism
    memos[0].timestamp = base + 9 * 3600e3;
    memos[1].timestamp = base + 10 * 3600e3;
    const taskTodo = memos.find((m) => m.content.includes('是待办任务'));
    assert.equal(taskTodo?.task, 'todo');

    const f = queryToFilter('#work 代码', DEFAULT_FILTER);
    assert.deepEqual(f.tags, ['work']);
    assert.equal(f.text, '代码');
    const res = filterMemos(memos, f, now);
    assert.equal(res.length, 1);
    assert.ok(res[0].content.includes('写代码'));

    const exclude = queryToFilter('-#work', DEFAULT_FILTER);
    const res2 = filterMemos(memos, exclude, now);
    assert.ok(res2.every((m) => !m.tags.includes('work')));
    assert.ok(res2.every((m) => !m.archived), 'archived excluded by default');

    const todayRes = filterMemos(memos, { ...DEFAULT_FILTER, timeRange: 'today' }, now);
    assert.equal(todayRes.length, 4);
    const tomorrowRes = filterMemos(memos, { ...DEFAULT_FILTER, timeRange: 'today' }, new Date('2026-12-26T08:00:00'));
    assert.equal(tomorrowRes.length, 0);
  });

  test('统计连续天数与热力图计数', () => {
    const now = new Date('2026-12-25T12:00:00');
    const mk = (d: string) => ({ dateStr: d, archived: false, inTrash: false });
    const streak = computeStreaks([mk('2026-12-23'), mk('2026-12-24'), mk('2026-12-25'), mk('2026-12-01')] as any, now);
    assert.equal(streak.current, 3);
    assert.equal(streak.longest, 3);
    assert.equal(streak.activeDays, 4);
    assert.equal(streak.total, 4);
  });

  test('随机种子抽取数量与日期格式工具', () => {
    const pool = Array.from({ length: 30 }, (_, i) => ({ id: String(i), archived: false, inTrash: false })) as any;
    const rng = seededRandom(42);
    const a = pickRandomMemos(pool, 10, rng);
    const rng2 = seededRandom(42);
    const b = pickRandomMemos(pool, 10, rng2);
    assert.equal(a.length, 10);
    assert.deepEqual(a.map((x: any) => x.id), b.map((x: any) => x.id));
    assert.equal(formatDate(new Date('2026-12-25T13:05:00'), 'YYYY-MM-DD HH:mm'), '2026-12-25 13:05');
    assert.ok(formatDate(new Date('2026-12-25'), 'gggg-[W]ww').includes('W'));
  });

  test('CMS 流转模板保留溯源与作者规范', () => {
    const memo: any = { content: '团队 AI 采纳率超过 80% #work', dateStr: '2026-11-26', time: '09:24', path: '10 Journal/2026-11-26.md' };
    const inbox = formatCmsPromotion('inbox', memo, '[[10 Journal/2026-11-26]]');
    assert.ok(inbox.markdown.includes('[[10 Journal/2026-11-26]]'));
    assert.ok(inbox.markdown.includes('不直接建模'));
    const inc = formatCmsPromotion('incubation', memo, '[[10 Journal/2026-11-26]]');
    assert.ok(inc.markdown.startsWith('| '));
    assert.equal(inc.markdown.split('|').length, 8, '7-column markdown table row');
    const idea = formatCmsPromotion('content-idea', memo, '[[10 Journal/2026-11-26]]');
    assert.ok(idea.markdown.includes('原始观察'));
    assert.ok(idea.markdown.includes('[[10 Journal/2026-11-26]]'));
    assert.ok(DEFAULT_SETTINGS.footerSignature.includes('执笔为语，心落成霖'));
  });

  console.log(`\nCore tests passed: ${passed}`);
}

export async function runHeatmapTests() {
  const { heatmapLevel } = await import('../src/ui/heatmap.ts');
  const { splitShareBody } = await import('../src/ui/shareCard.ts');
  const { findWikiLinkQuery } = await import('../src/ui/linkSuggest.ts');
  assert.equal(heatmapLevel(0, 10), 0);
  assert.equal(heatmapLevel(1, 10), 1);
  assert.equal(heatmapLevel(2, 10), 2);
  assert.equal(heatmapLevel(4, 10), 3);
  assert.equal(heatmapLevel(10, 10), 4);
  console.log('  ✓ 热力图 5 档色阶分级正确');
  const sp = splitShareBody('![[Pasted image 20261228103238.png]]\n接下来我要清理一下文件夹 #work\n来源：纳瓦尔宝典');
  assert.deepEqual(sp.imageRefs, ['Pasted image 20261228103238.png']);
  assert.ok(!sp.bodyText.includes('Pasted image') && !sp.bodyText.includes('!'), 'image markup removed from text: ' + sp.bodyText);
  assert.ok(sp.bodyText.includes('接下来我要清理一下文件夹'));
  assert.deepEqual(sp.sourceLines, ['纳瓦尔宝典']);
  const sp2 = splitShareBody('看图 ![alt](https://example.com/a.png) 说明');
  assert.deepEqual(sp2.imageRefs, ['https://example.com/a.png']);
  assert.equal(sp2.bodyText, '看图 说明');
  console.log('  ✓ 分享卡片正确拆分内嵌图片引用与正文文本');
  assert.deepEqual(findWikiLinkQuery('想法 [[Cla', 8), { start: 3, query: 'Cla' });
  assert.deepEqual(findWikiLinkQuery('[[', 2), { start: 0, query: '' });
  assert.equal(findWikiLinkQuery('[[已经闭合]] 后文', 9), null);
  assert.equal(findWikiLinkQuery('普通文本没有括号', 8), null);
  console.log('  ✓ 双链 [[ 补全触发位置与关键词解析正确');
}
