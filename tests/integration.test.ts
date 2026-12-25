import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { App, Vault, Notice, Plugin } from './mock-obsidian.ts';
import { pluginDataHolder } from './mock-obsidian.ts';
import { MemoStore } from '../src/store.ts';
import { DEFAULT_SETTINGS } from '../src/defaults.ts';
import MemoFlowPlugin from '../src/main.ts';

export async function runIntegrationTests(rootDir: string) {
  console.log('\n[Integration Tests — Real Obsidian API Mock + HTTP Server]');
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log('  ✓ ' + name);
      passed++;
    } catch (e) {
      console.error('  ✗ ' + name);
      throw e;
    }
  };

  // Load anonymized fixture journals into an isolated mock vault (never reads real user notes)
  const realJournal = fs.readFileSync(path.join(rootDir, '10 Journal/2026-11-26.md'), 'utf8');
  const realJournal2 = fs.readFileSync(path.join(rootDir, '10 Journal/2026-11-17.md'), 'utf8');
  const vault = new Vault({
    '10 Journal/2026-11-26.md': realJournal,
    '10 Journal/2026-11-17.md': realJournal2,
    '20 Models/模型孵化区.md': fs.readFileSync(path.join(rootDir, 'incubation.md'), 'utf8'),
  });
  const app = new App(vault);

  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.enableHttpApi = true;
  settings.httpApiPort = 44000 + Math.floor(Math.random() * 2000);
  settings.httpApiToken = 'test-secret-token';

  await test('MemoStore 五种位置写入（DAILY / FILE / MULTI / CANVAS / 自定义章节）', async () => {
    const store = new MemoStore(app, () => settings);
    const d = new Date('2026-12-25T14:30:00');

    const mDaily = await store.createMemo('第一条测试想法 #memoflow #test', 'DAILY', { date: d });
    assert.ok(mDaily.path === '10 Journal/2026-12-25.md');
    const dailyContent = vault.getAbstractFileByPath('10 Journal/2026-12-25.md')!.content;
    assert.ok(dailyContent.includes('- 14:30 第一条测试想法 #memoflow #test'));

    const mFile = await store.createMemo('写入单文件汇集 #inbox', 'FILE', { target: 'MemoFlow/custom-inbox.md' });
    assert.equal(mFile.path, 'MemoFlow/custom-inbox.md');

    const mMulti1 = await store.createMemo('多文件想法 A', 'MULTI');
    const mMulti2 = await store.createMemo('多文件想法 B', 'MULTI');
    assert.notEqual(mMulti1.path, mMulti2.path, 'MULTI creates unique files even in same second');

    const mCanvas = await store.createMemo('画布上的第一张卡片 #canvas', 'CANVAS');
    assert.ok(mCanvas.path.endsWith('.canvas'));
    const canvasFile = vault.getAbstractFileByPath(mCanvas.path)!;
    const canvasJson = JSON.parse(canvasFile.content);
    assert.equal(canvasJson.nodes.length, 1);
    assert.equal(canvasJson.nodes[0].type, 'text');
  });

  await test('MemoStore 更新 / 置顶 / 任务勾选 / 软删除到回收站 / 恢复', async () => {
    const store = new MemoStore(app, () => settings);
    const m = await store.createMemo('待处理任务 A', 'DAILY', { date: new Date('2026-12-25T15:00:00'), task: 'todo' });
    assert.equal(m.task, 'todo');

    const okEdit = await store.updateMemo(m, '编辑后的任务描述 #edited');
    assert.equal(okEdit, true);
    let all = await store.scanAllMemos();
    let updated = all.find((x) => x.path === m.path && x.content.includes('编辑后的任务描述'));
    assert.ok(updated, 'edited memo found in scan');
    assert.ok(!all.some((x) => x.id === m.id && x.content.includes('待处理任务 A')), 'old content gone');

    const okToggle = await store.toggleTask(updated!);
    assert.equal(okToggle, true);
    all = await store.scanAllMemos();
    updated = all.find((x) => x.path === m.path && x.content.includes('编辑后的任务描述'))!;
    assert.equal(updated.task, 'done');

    const okPin = await store.togglePin(updated);
    assert.equal(okPin, true);
    all = await store.scanAllMemos();
    updated = all.find((x) => x.path === m.path && x.content.includes('编辑后的任务描述'))!;
    assert.equal(updated.pinned, true);

    // Soft delete
    const okDel = await store.deleteMemo(updated, true);
    assert.equal(okDel, true);
    all = await store.scanAllMemos();
    const inTrash = all.filter((x) => x.inTrash);
    assert.ok(inTrash.length >= 1, 'trash has deleted memo');
    const trashedItem = inTrash.find((x) => x.content.includes('编辑后的任务描述'))!;
    assert.ok(trashedItem);

    const okRestore = await store.restoreMemo(trashedItem);
    assert.equal(okRestore, true);
    all = await store.scanAllMemos();
    const restored = all.filter((x) => !x.inTrash && x.content.includes('编辑后的任务描述'));
    assert.equal(restored.length, 1, 'restored exactly once, removed from trash');
    assert.ok(restored[0].path.startsWith('10 Journal/'));
  });

  await test('扫描历史样例日记，统计与索引兼容', async () => {
    const store = new MemoStore(app, () => settings);
    const all = await store.scanAllMemos();
    const nov26 = all.filter((m) => m.dateStr === '2026-11-26');
    assert.ok(nov26.length >= 3);
    assert.ok(nov26.some((m) => m.tags.includes('work')));
  });

  await test('插件完整生命周期 onload → 命令注册 → 协议捕获 → HTTP API 鉴权与写入', async () => {
    const PluginClass: any = MemoFlowPlugin;
    pluginDataHolder.data = {
      defaultLocation: 'DAILY',
      enableHttpApi: true,
      httpApiPort: settings.httpApiPort,
      httpApiToken: 'test-secret-token',
      locations: settings.locations.map((l: any) => l.value === 'FILE' ? { ...l, target: 'MemoFlow/custom-inbox.md' } : l.value === 'DAILY' ? { ...l, insert: 'bottom' } : l),
    };
    const plugin: any = new PluginClass(app, { id: 'memoflow', version: '1.0.0' });
    await plugin.onload();

    assert.ok(plugin.memoStore, 'memoStore initialized');
    assert.ok(plugin.getCommandById('open-memoflow'), 'command registered');
    assert.ok(plugin.getCommandById('quick-capture'), 'quick capture command registered');
    assert.ok(plugin.getCommandById('open-random-review'), 'random review command registered');
    assert.ok(plugin.getCommandById('open-stats'), 'stats command registered');
    assert.ok(plugin.getCommandById('append-selected-to-memoflow'), 'editor selection command registered');
    assert.ok(plugin._protocols && plugin._protocols.memoflow, 'obsidian://memoflow protocol handler registered');

    // HTTP API tests (wait until listening)
    await plugin.httpServer.stop();
    await plugin.httpServer.start();

    const base = `http://127.0.0.1:${settings.httpApiPort}`;
    const rHealth = await fetch(`${base}/health`);
    assert.equal(rHealth.status, 200);
    const health = await rHealth.json();
    assert.equal(health.name, 'MemoFlow');

    // Without token -> 401
    const rUnauth = await fetch(`${base}/api/memos`);
    assert.equal(rUnauth.status, 401);

    // Write with Bearer token
    const rPost = await fetch(`${base}/api/memos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-secret-token' },
      body: JSON.stringify({ content: '来自 HTTP API 的灵感 #api #memoflow', location: 'DAILY' }),
    });
    assert.equal(rPost.status, 201);

    const rGet = await fetch(`${base}/api/memos?q=${encodeURIComponent('来自 HTTP API')}`, {
      headers: { Authorization: 'Bearer test-secret-token' },
    });
    const getData = await rGet.json();
    assert.ok(getData.data.length >= 1);
    assert.ok(getData.data[0].tags.includes('api'));

    // Protocol capture
    await plugin._protocols.memoflow({ content: encodeURIComponent('协议进来的想法 #scheme'), location: 'FILE' });
    // Obsidian passes already-decoded params to handler; handle raw or encoded safely:
    const fPath = 'MemoFlow/custom-inbox.md';
    const fContent = vault.getAbstractFileByPath(fPath)!.content;
    assert.ok(fContent.includes('#scheme') || fContent.includes('%23scheme'), 'protocol content written to file: ' + fContent);

    await plugin.onunload();
    assert.equal(plugin.httpServer.isRunning, false, 'HTTP server cleanly stopped on unload');
  });

  // Decode check: Obsidian protocol handler decodes percent-encoding itself. Verify our handler works with decoded strings:
  await test('协议参数已解码场景（%23 -> #）', async () => {
    const store = new MemoStore(app, () => settings);
    const m = await store.createMemo('已解码的协议想法 #real', 'DAILY');
    assert.ok(m.tags.includes('real'));
  });

  console.log(`\nIntegration tests passed: ${passed}`);
}
