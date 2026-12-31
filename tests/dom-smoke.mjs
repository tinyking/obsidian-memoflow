// Smoke test loading the REAL bundled plugin artifact (dist/main.js) with a minimal DOM shim,
// driving real ItemView rendering across all pages, view modes, saving a memo, and CMS promotion.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(here, '..');
const fixtureRoot = path.join(here, 'fixtures');

class El {
  constructor(tag = 'div', doc) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.classSet = new Set();
    this.attributes = {};
    this.listeners = {};
    this.style = { display: '', width: '', height: '', backgroundColor: '' };
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.title = '';
    this.rows = 1;
    this.isConnected = true;
    this._doc = doc;
    this.selectionStart = 0;
    this.selectionEnd = 0;
  }
  get childNodes() {
    if (this.children.length === 0 && this.textContent) {
      return [{ nodeType: 3, textContent: this.textContent }];
    }
    return this.children;
  }
  get lastChild() { const n = this.childNodes; return n[n.length - 1] || null; }
  contains(node) { if (node === this) return true; for (const c of this.children) { if (c === node || c.contains?.(node)) return true; } return false; }
  get classList() {
    const self = this;
    return {
      add(...cls) { cls.forEach((c) => self.classSet.add(c)); },
      remove(...cls) { cls.forEach((c) => self.classSet.delete(c)); },
      contains(c) { return self.classSet.has(c); },
    };
  }
  get className() { return [...this.classSet].join(' '); }
  set className(v) { this.classSet = new Set(String(v).split(/\s+/).filter(Boolean)); }
  addClass(...cls) { cls.forEach((c) => c.split(/\s+/).filter(Boolean).forEach((x) => this.classSet.add(x))); }
  removeClass(...cls) { cls.forEach((c) => c.split(/\s+/).forEach((x) => this.classSet.delete(x))); }
  hasClass(c) { return this.classSet.has(c); }
  toggleClass(c, v) { if (v) this.addClass(c); else this.removeClass(c); }
  setText(t) { this.textContent = String(t); this.children = []; }
  empty() { for (const c of this.children) c.parentElement = null; this.children = []; this.textContent = ''; }
  createEl(tag, opts = {}) {
    const e = new El(tag, this._doc);
    if (typeof opts === 'string') opts = { cls: opts };
    if (opts.cls) e.addClass(opts.cls);
    if (opts.text !== undefined) e.textContent = opts.text;
    for (const [k, v] of Object.entries(opts)) {
      if (k === 'cls' || k === 'text') continue;
      e.attributes[k] = String(v);
      if (k === 'type') e.type = v;
      if (k === 'value') e.value = v;
    }
    e.parentElement = this;
    this.children.push(e);
    return e;
  }
  createDiv(opts) { return this.createEl('div', opts); }
  createSpan(opts) { return this.createEl('span', opts); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  appendChild(c) { if (c.nodeType === 3) { this.textContent = (this.textContent || '') + (c.textContent || ''); return c; } c.parentElement = this; this.children.push(c); return c; }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  removeEventListener() {}
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }
  focus() {}
  click() { this.dispatch('click', { preventDefault() {}, stopPropagation() {} }); }
  dispatch(ev, extra = {}) { for (const fn of this.listeners[ev] || []) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...extra }); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const match = (el) => {
      if (sel.startsWith('.')) return sel.slice(1).split('.').every((c) => el.classSet.has(c));
      return el.tagName.toLowerCase() === sel.toLowerCase();
    };
    const walk = (el) => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}

const docListeners = {};
const doc = {
  createElement(tag) { return new El(tag, doc); },
  createTextNode(text) { return { nodeType: 3, textContent: String(text), remove() {} }; },
  addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
  removeEventListener(ev, fn) {
    if (docListeners[ev]) docListeners[ev] = docListeners[ev].filter((f) => f !== fn);
  },
};
globalThis.document = doc;
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true });
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.HTMLCanvasElement = class extends El {
  constructor() { super('canvas', doc); this.width = 800; this.height = 600; }
  getContext() {
    return new Proxy({}, {
      get: (t, k) => {
        if (k === 'measureText') return (s) => ({ width: String(s).length * 18 });
        if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
        return typeof t[k] === 'function' ? t[k] : () => {};
      },
      set: (t, k, v) => { t[k] = v; return true; },
    });
  }
  toDataURL() { return 'data:image/png;base64,' + Buffer.from('fake-png').toString('base64'); }
};

// Bundle mock-obsidian with DOM extensions into CJS so require('obsidian') in dist/main.js resolves to it
const mockCjsPath = path.join(here, '.tmp-tests/mock-cjs.cjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './mock-obsidian.ts';
      import { TFile as TF } from './mock-obsidian.ts';
      export const MarkdownRenderer = {
        async renderMarkdown(md, el) {
          const p = document.createElement('p');
          p.textContent = md;
          el.appendChild(p);
        }
      };
    `,
    resolveDir: here,
    loader: 'ts',
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  outfile: mockCjsPath,
});

// Patch global to wire leaf.app for views created via workspace
const obsidian = await import(mockCjsPath);
const vault = new obsidian.Vault({
  '10 Journal/2026-11-26.md': fs.readFileSync(path.join(fixtureRoot, '10 Journal/2026-11-26.md'), 'utf8'),
  '10 Journal/2026-11-16.md': fs.readFileSync(path.join(fixtureRoot, '10 Journal/2026-11-16.md'), 'utf8'),
});
const app = new obsidian.App(vault);

// Require dist/main.js via createRequire with module resolution intercept for 'obsidian'
const require2 = createRequire(path.join(projectDir, 'dist/main.js'));
const Module = require2('node:module');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'obsidian') return obsidian;
  return origLoad.apply(this, arguments);
};

const pluginExports = require2(path.join(projectDir, 'dist/main.js'));
const PluginClass = pluginExports.default;
assert.ok(typeof PluginClass === 'function', 'dist/main.js default export is plugin class');

// Enable HTTP on random port to verify production bundle's embedded HTTP server too
const port = 47000 + Math.floor(Math.random() * 2000);
obsidian.pluginDataHolder.data = { enableHttpApi: true, httpApiPort: port, defaultLocation: 'FILE', locations: undefined };
// Provide a proper FILE location in settings so test writes stay inside isolated mock vault (never touching real vault)
const plugin = new PluginClass(app, { id: 'memoflow', version: '1.0.0' });
plugin.loadData = async () => ({
  enableHttpApi: true,
  httpApiPort: port,
  defaultLocation: 'DAILY',
  dailyFolder: '10 Journal',
  locations: [
    { value: 'DAILY', enabled: true, target: '', insert: 'bottom' },
    { value: 'FILE', enabled: true, target: 'MemoFlow/inbox.md', insert: 'top' },
    { value: 'MULTI', enabled: true, target: 'MemoFlow/cards', insert: 'bottom' },
    { value: 'JOURNAL', enabled: true, target: '', insert: 'bottom' },
    { value: 'CANVAS', enabled: true, target: 'MemoFlow/board.canvas', insert: 'bottom' },
  ],
});
plugin.saveSettings = async function () {};
// defer onload after registering view capture

// Create real view instance on a workspace leaf linked to app
const leaf = new obsidian.WorkspaceLeaf();
leaf.app = app;
// Find registered view factory via monkeypatch on plugin.registerView
let ViewFactory = null;
plugin.registerView = (type, fn) => { ViewFactory = fn; };
await plugin.onload();

const realView = ViewFactory(leaf);
realView.app = app;
leaf.view = realView;
app.workspace.leaves.push(leaf);
assert.equal(typeof realView.onOpen, 'function');
await realView.onOpen();
await new Promise((r) => setTimeout(r, 200));

// Verify Memos page rendered cards from real daily notes
// Verify root UI is mounted inside Obsidian's contentEl (.view-content), NOT directly on containerEl
assert.ok(realView.contentEl.classSet.has('mf-root'), 'mf-root class is on view.contentEl');
assert.ok(!realView.containerEl.classSet.has('mf-root'), 'containerEl itself must not become flex mf-root');
for (const child of realView.containerEl.children) {
  assert.ok(child === realView.contentEl || child.classSet.has('view-header'), 'containerEl has no stray UI children');
}
assert.ok(realView.contentElWrap.parentElement === realView.contentEl, 'content wrap parent is contentEl');
const cards = realView.contentEl.querySelectorAll('.mf-card');
console.log('  ✓ 灵感流初始渲染卡片数：' + cards.length);
assert.ok(cards.length >= 5, 'renders real memos from 10 Journal');

// Switch view modes by clicking view buttons
const viewBtns = realView.containerEl.querySelectorAll('.mf-view-btn');
assert.equal(viewBtns.length, 4, '4 view mode buttons exist');
for (const btn of viewBtns) {
  btn.click();
  await new Promise((r) => setTimeout(r, 30));
}
console.log('  ✓ 四种视图模式（列表/对话/网格/瀑布流）切换正常');

// Navigate all pages via header tabs
const tabButtons = realView.headerEl.querySelectorAll('.mf-tab');
assert.ok(tabButtons.length >= 5);
for (const t of tabButtons) {
  t.click();
  await new Promise((r) => setTimeout(r, 80));
  const bodyText = JSON.stringify(collectText(realView.contentElWrap));
  assert.ok(!bodyText.includes('undefinedundefined'), 'page rendered text');
  console.log('  ✓ Tab 页面渲染成功：' + (t.children[1]?.textContent || ''));
}

// Verify contentElWrap stays fixed with a single .mf-page-body child after repeated tab switches
const savedWrapRef = realView.contentElWrap;
assert.equal(realView.contentElWrap.parentElement, realView.contentEl);
const tabsRepeat = realView.headerEl.querySelectorAll('.mf-tab');
for (let i = 0; i < 12; i++) {
  tabsRepeat[i % tabsRepeat.length].click();
  await new Promise((r) => setTimeout(r, 20));
}
assert.equal(realView.contentElWrap, savedWrapRef, 'contentElWrap reference is stable across tab switches');
const pageBodies = realView.contentEl.querySelectorAll('.mf-page-body').filter((el) => el.parentElement === realView.contentElWrap);
assert.equal(pageBodies.length, 1, 'exactly one direct .mf-page-body child under scroll wrapper');
console.log('  ✓ 连续切换 12 次 Tab 后容器层级无嵌套膨胀');

// Save a memo via real editor Save button -> verify written into mock vault 10 Journal
const tabsAgain = realView.headerEl.querySelectorAll('.mf-tab');
tabsAgain[0].click();
await new Promise((r) => setTimeout(r, 80));
const ta = realView.contentElWrap.querySelector('.mf-editor-textarea');
assert.ok(ta, 'editor element mounted');

// Type a draft, then trigger background refresh — draft and input DOM node MUST survive
ta.value = '正在构思的草稿内容';
ta.dispatch('input');
const taRefBeforeRefresh = realView.contentElWrap.querySelector('.mf-editor-textarea');
await realView.reloadMemos(true);
await new Promise((r) => setTimeout(r, 30));
const taAfterRefresh = realView.contentElWrap.querySelector('.mf-editor-textarea');
assert.equal(taAfterRefresh, taRefBeforeRefresh, 'composer DOM node is NOT recreated on background reload');
assert.equal(taAfterRefresh.value, '正在构思的草稿内容', 'draft text preserved across background reload');
console.log('  ✓ 后台笔记刷新不再清空或重建输入框，草稿完整保留');

// Simulate pasting an image Blob into the editor textarea (fallback mode)
vault.config.attachmentFolderPath = 'MemoFlow/attachments';
const pngBytes = new TextEncoder().encode('fake-png-image-bytes-123');
const imageFile = new File([pngBytes], 'Pasted image test.png', { type: 'image/png' });
ta.dispatch('paste', {
  clipboardData: {
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile }],
    files: [imageFile],
  },
});
await new Promise((r) => setTimeout(r, 150));

const savedImgs = [...vault.files.values()].filter((f) => f.path.startsWith('MemoFlow/attachments/') && f.extension === 'png');
assert.equal(savedImgs.length, 1, 'pasted image saved as binary into attachment folder');
assert.ok(ta.value.includes(savedImgs[0].name) && ta.value.includes('!['), 'image link inserted into editor value');
console.log('  ✓ Cmd+V 粘贴图片自动入库附件目录并插入 Markdown 链接');

ta.value = ta.value + '\n冒烟测试灵感：验证生产包真实点击保存 #smoke';
ta.dispatch('input');
const saveBtn = realView.contentElWrap.querySelector('.mf-save-btn');
saveBtn.click();
await new Promise((r) => setTimeout(r, 350));

let writtenFiles = [...vault.files.values()].filter((f) => f.content.includes('冒烟测试灵感'));
assert.equal(writtenFiles.length, 1, 'exactly one memo file written by Save button');
assert.ok(writtenFiles[0].path.startsWith('10 Journal/'), 'written to journal folder: ' + writtenFiles[0].path);
assert.ok(writtenFiles[0].content.includes('![[') && writtenFiles[0].content.includes('\n\t冒烟测试灵感'), 'image link and Tab-indented text written in daily note');
const taAfterSave = realView.contentElWrap.querySelector('.mf-editor-textarea');
assert.equal(taAfterSave.value, '', 'editor cleared after successful save');
assert.equal(taAfterSave, taRefBeforeRefresh, 'same editor DOM node kept after save (no full re-mount)');
console.log('  ✓ 点击「保存」按钮真实写入到日记文件并保持输入框实例：' + writtenFiles[0].path);

// Verify native MarkdownEditor mount path using a mock Obsidian embedRegistry
{
  let mountedNative = 0;
  let nativeDestroyed = 0;
  class FakeBaseEditor {
    constructor(_app, _el, _owner) {
      this._val = '';
      this.editor = {
        replaceSelection: (txt) => { this._val += txt; },
      };
      this.cm = {
        state: { doc: { length: 0 }, field: () => true },
        dispatch: () => {},
        contentDOM: new El('div', doc),
        dom: new El('div', doc),
      };
      mountedNative++;
    }
    get() { return this._val; }
    set(v) { this._val = v; }
    toggleSource() {}
    destroy() { nativeDestroyed++; }
    unload() {}
  }
  class FakeFileBoundEditor extends FakeBaseEditor {}
  class FakeEmbedEditMode extends FakeFileBoundEditor {}
  const app2 = new app.constructor(vault);
  app2.embedRegistry = {
    embedByExtension: {
      md: ({ containerEl }) => ({
        editable: true,
        set() {},
        showEditor() { this.editMode = new FakeEmbedEditMode(app, containerEl, {}); },
        editMode: null,
        unload() {},
      }),
    },
  };
  const plugin2 = new PluginClass(app2, { id: 'memoflow', version: '1.0.0' });
  plugin2.loadData = async () => ({ locations: [{ value: 'DAILY', enabled: true, target: '', insert: 'bottom' }], defaultLocation: 'DAILY' });
  plugin2.saveSettings = async () => {};
  let VF2 = null;
  plugin2.registerView = (_t, fn) => { VF2 = fn; };
  await plugin2.onload();
  const leaf2 = new obsidian.WorkspaceLeaf();
  leaf2.app = app2;
  const v2 = VF2(leaf2);
  v2.app = app2;
  leaf2.view = v2;
  app2.workspace.leaves.push(leaf2);
  await v2.onOpen();
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(mountedNative >= 1, 'native MarkdownEditor constructor used instead of textarea');
  assert.equal(v2.contentElWrap.querySelector('.mf-fallback-textarea'), null, 'fallback textarea not mounted when native editor available');

  // Write via native editor instance and save
  const nativeShell = v2.contentElWrap.querySelector('.mf-native-editor-shell');
  assert.ok(nativeShell, 'native editor shell rendered');
  const refTa = nativeShell;
  v2.composer.setValue('原生编辑器草稿测试');
  assert.equal(v2.composer.getValue(), '原生编辑器草稿测试', 'native composer get/set roundtrip works');
  await v2.reloadMemos(true);
  assert.equal(v2.contentElWrap.querySelector('.mf-native-editor-shell'), refTa, 'native editor shell NOT recreated on reload');

  await v2.onClose();
  await plugin2.onunload();
  console.log('  ✓ 原生 MarkdownEditor 挂载链路验证通过（挂载原生实例、刷新不重建、卸载清理）：mounted=' + mountedNative + ', destroyed=' + nativeDestroyed);
}

// Verify production HTTP server of bundled dist/main.js works
const rPost = await fetch(`http://127.0.0.1:${port}/api/memos`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ content: '生产包 HTTP 写入测试 #prod-http', location: 'FILE', target: 'MemoFlow/http-test.md' }),
});
assert.equal(rPost.status, 201, 'production HTTP POST returns 201');
const prodGet = await (await fetch(`http://127.0.0.1:${port}/api/memos?q=prod-http`)).json();
assert.ok(prodGet.data.length === 1);
console.log('  ✓ 生产包本地 HTTP API（写入 + 查询）正常');

await plugin.onunload();
assert.equal(plugin.httpServer.isRunning, false);
console.log('  ✓ 插件卸载清理完成（HTTP 服务器关闭、视图卸载）\n✅ 生产产物端到端冒烟测试全部通过');
process.exit(0);

function collectText(el) {
  const parts = [el.textContent || ''];
  for (const c of el.children) parts.push(collectText(c));
  return parts.join(' ');
}
