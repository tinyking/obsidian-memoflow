// Minimal mock of Obsidian API for integration testing plugin runtime & store.
import { EventEmitter } from 'node:events';

export const editorLivePreviewField = { name: 'editorLivePreviewField' };
export class Component {
  private _children: any[] = [];
  addChild<T>(c: T): T { this._children.push(c); return c; }
  removeChild<T>(c: T): T { this._children = this._children.filter((x) => x !== c); (c as any)?.unload?.(); return c; }
  registerEvent(_ref: any) {}
  register(_cb: () => any) {}
  onload() {}
  onunload() {}
}

export class App {
  vault: Vault;
  metadataCache = Object.assign(new EventEmitter(), { getFirstLinkpathDest: (_link: string, _src: string) => null });
  workspace = new WorkspaceMock();
  setting = { open() {}, openTabById() {} };
  constructor(vault: Vault) {
    this.vault = vault;
  }
}

export class TAbstractFile {
  path: string;
  name: string;
  constructor(path: string) {
    this.path = path;
    this.name = path.split('/').pop() || path;
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

export class TFile extends TAbstractFile {
  extension: string;
  stat = { ctime: Date.now(), mtime: Date.now(), size: 0 };
  content = '';
  constructor(path: string, content = '') {
    super(path);
    this.extension = path.split('.').pop() || '';
    this.content = content;
    this.stat.size = content.length;
  }
}

export class Vault {
  files = new Map<string, TFile>();
  folders = new Set<string>();
  emitter = new EventEmitter();
  createError = false;
  config: Record<string, any> = { attachmentFolderPath: '', useMarkdownLinks: false };
  getConfig(key: string): any { return this.config[key]; }
  getResourcePath(file: TFile): string { return 'app://local/' + encodeURI(file.path); }
  async createBinary(path: string, data: ArrayBuffer): Promise<TFile> {
    const clean = normalizePath(path);
    const existing = this.files.get(clean);
    if (existing) return existing;
    this.ensureParents(clean);
    const f = new TFile(clean);
    f.stat = { ctime: Date.now(), mtime: Date.now(), size: data.byteLength || 0 };
    (f as any).binary = data;
    this.files.set(clean, f);
    this.emitter.emit('create', f);
    return f;
  }

  constructor(initial: Record<string, string> = {}) {
    for (const [p, c] of Object.entries(initial)) {
      this.ensureParents(p);
      this.files.set(p, new TFile(p, c));
    }
  }

  private ensureParents(p: string) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) {
      this.folders.add(parts.slice(0, i).join('/'));
    }
  }

  on(ev: string, cb: (...args: any[]) => any) {
    this.emitter.on(ev, cb);
    return { e: this.emitter, ev, cb };
  }

  getAbstractFileByPath(path: string): TAbstractFile | null {
    const clean = normalizePath(path);
    if (this.files.has(clean)) return this.files.get(clean)!;
    if (this.folders.has(clean)) {
      const tf = new TFolder(clean);
      for (const f of this.files.values()) if (f.path.startsWith(clean + '/')) tf.children.push(f);
      return tf;
    }
    return null;
  }

  async create(path: string, content: string): Promise<TFile> {
    const clean = normalizePath(path);
    this.ensureParents(clean);
    if (this.files.has(clean)) throw new Error('File already exists: ' + clean);
    const f = new TFile(clean, content);
    this.files.set(clean, f);
    this.emitter.emit('create', f);
    return f;
  }

  async createFolder(path: string): Promise<TFolder> {
    const clean = normalizePath(path).replace(/\/$/, '');
    this.ensureParents(clean + '/x');
    this.folders.add(clean);
    return new TFolder(clean);
  }

  async cachedRead(file: TFile): Promise<string> {
    return file.content;
  }
  async read(file: TFile): Promise<string> {
    return file.content;
  }
  async modify(file: TFile, content: string): Promise<void> {
    file.content = content;
    file.stat.mtime = Date.now();
    file.stat.size = content.length;
    this.emitter.emit('modify', file);
  }
  async process(file: TFile, fn: (data: string) => string): Promise<string> {
    const next = fn(file.content);
    await this.modify(file, next);
    return next;
  }

  getMarkdownFiles(): TFile[] {
    return [...this.files.values()].filter((f) => f.extension === 'md');
  }
  getFiles(): TFile[] {
    return [...this.files.values()];
  }
}

export class WorkspaceLeaf {
  view: any;
  async setViewState(state: any) {}
  async openFile(_file: any, _opts?: any) {}
}

export class WorkspaceMock extends EventEmitter {
  leaves: WorkspaceLeaf[] = [];
  on(ev: string, cb: (...args: any[]) => any): any {
    super.on(ev, cb);
    return { ev, cb };
  }
  getLeavesOfType(type: string): WorkspaceLeaf[] {
    return this.leaves.filter((l) => l.view?.getViewType?.() === type);
  }
  getMostRecentLeaf(): WorkspaceLeaf | null {
    return this.leaves[0] || null;
  }
  getLeaf(_newLeaf?: any): WorkspaceLeaf {
    return new WorkspaceLeaf();
  }
  getRightLeaf(_split?: boolean): WorkspaceLeaf {
    return new WorkspaceLeaf();
  }
  async revealLeaf(_leaf: WorkspaceLeaf) {}
  detachLeavesOfType(type: string) {
    this.leaves = this.leaves.filter((l) => l.view?.getViewType?.() !== type);
  }
  onLayoutReady(cb: () => void) {
    cb();
  }
  async openLinkText(_link: string, _src: string, _newLeaf?: any) {}
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\//, '');
}

export function setIcon(el: any, _icon: string) {}
export class Notice {
  static messages: string[] = [];
  constructor(msg: string) {
    Notice.messages.push(msg);
  }
}
export class Platform {}
Platform.isMobile = false;

export class Modal {
  app: any;
  _children: any[] = [];
  addChild<T>(c: T): T { this._children.push(c); return c; }
  removeChild<T>(c: T): T { this._children = this._children.filter((x) => x !== c); (c as any)?.unload?.(); return c; }
  contentEl: any = { empty() {}, addClass() {}, createEl() { return this; }, createDiv() { return this; } };
  constructor(app: any) {
    this.app = app;
  }
  open() {}
  close() {}
}

export const pluginDataHolder: { data: any } = { data: null };

export class Plugin {
  app: App;
  manifest: any;
  _data: any = null;
  private _cmds: Record<string, any> = {};
  constructor(app: App, manifest: any) {
    this.app = app;
    this.manifest = manifest;
  }
  async loadData() { return pluginDataHolder.data !== null ? pluginDataHolder.data : this._data; }
  async saveData(d: any) { this._data = d; }
  registerView(_type: string, _fn: any) {}
  addSettingTab(_tab: any) {}
  addRibbonIcon(_icon: string, _title: string, cb: () => void) { return { addClass() {}, onClick: cb }; }
  addCommand(cmd: any) { this._cmds[cmd.id] = cmd; }
  getCommandById(id: string) { return this._cmds[id]; }
  registerEvent(_ev: any) {}
  registerObsidianProtocolHandler(id: string, handler: (p: any) => any) { (this as any)._protocols = { ...(this as any)._protocols, [id]: handler }; }
}

export class PluginSettingTab {}
export class Setting {
  constructor(_el: any) {}
  setName() { return this; }
  setDesc() { return this; }
  setTooltip() { return this; }
  addToggle(cb: any) { cb({ setValue() { return this; }, onChange() { return this; } }); return this; }
  addButton(cb: any) { cb({ setButtonText() { return this; }, setCta() { return this; }, setWarning() { return this; }, onClick() { return this; } }); return this; }
  addText(cb: any) { cb({ setPlaceholder() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addTextArea(cb: any) { cb({ inputEl: { rows: 1 }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addDropdown(cb: any) { cb({ addOption() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addColorPicker(cb: any) { cb({ setValue() { return this; }, onChange() { return this; } }); return this; }
}
export class Menu {
  addItem(cb: any) { cb({ setTitle() { return this; }, setIcon() { return this; }, onClick() { return this; } }); return this; }
  addSeparator() { return this; }
  showAtMouseEvent() {}
}
export class ItemView {
  app: any;
  containerEl: any;
  contentEl: any;
  constructor(public leaf: any) {
    this.app = new App(new Vault());
    const doc = (globalThis as any).document;
    if (doc?.createElement) {
      this.containerEl = doc.createElement('div');
      this.containerEl.addClass('workspace-leaf-content');
      this.contentEl = doc.createElement('div');
      this.contentEl.addClass('view-content');
      this.containerEl.appendChild(this.contentEl);
    } else {
      const make = (): any => ({ addClass() {}, removeClass() {}, createDiv() { return make(); }, querySelector() { return null; } });
      this.containerEl = make();
      this.contentEl = make();
    }
  }
  registerEvent(_e: any) {}
}
export const MarkdownRenderer = { renderMarkdown: async () => {} };
export const requestUrl = async () => ({ status: 200, json: {} });

export function addIcon(_id: string, _svg: string) {}
