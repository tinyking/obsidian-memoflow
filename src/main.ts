import { Notice, Plugin, WorkspaceLeaf, addIcon } from 'obsidian';
import type { MemoflowSettings, LocationType } from './types';
import { DEFAULT_SETTINGS } from './defaults';
import { MemoStore } from './store';
import { MemoflowView, VIEW_TYPE_MEMOFLOW } from './views/memosView';
import { MemoflowSettingTab } from './settingsTab';
import { MemoFlowHttpServer } from './httpServer';
import { QuickCaptureModal } from './ui/modals';

const CUSTOM_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/></svg>`;

export default class MemoFlowPlugin extends Plugin {
  settings: MemoflowSettings = { ...DEFAULT_SETTINGS };
  memoStore!: MemoStore;
  httpServer!: MemoFlowHttpServer;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.memoStore = new MemoStore(this.app, () => this.settings);

    addIcon('memoflow-icon', CUSTOM_ICON);

    this.registerView(VIEW_TYPE_MEMOFLOW, (leaf) => new MemoflowView(leaf, this));
    this.addSettingTab(new MemoflowSettingTab(this.app, this));

    this.httpServer = new MemoFlowHttpServer({
      store: this.memoStore,
      getSettings: () => this.settings,
      onChange: () => this.refreshOpenViews(),
      log: (msg) => console.info('[MemoFlow]', msg),
    });
    // Defer HTTP startup slightly so workspace settles
    this.app.workspace.onLayoutReady(() => {
      void this.httpServer.start().catch((e) => {
        console.error('[MemoFlow] HTTP API start failed:', e);
        new Notice('MemoFlow 本地 HTTP API 启动失败（端口可能被占用）：' + (e as Error).message);
      });
    });

    // Ribbon button
    this.addRibbonIcon('memoflow-icon', 'MemoFlow 随想流', () => {
      void this.activateView({ page: 'memos' });
    });

    // Commands — all free
    this.addCommand({
      id: 'open-memoflow',
      name: '打开 MemoFlow 主界面',
      callback: () => void this.activateView({ page: 'memos' }),
    });
    this.addCommand({
      id: 'open-in-sidebar',
      name: '在右侧边栏打开 MemoFlow',
      callback: async () => {
        await this.activateView({ page: 'memos' }, 'right');
      },
    });
    this.addCommand({
      id: 'quick-capture',
      name: '快速捕获一条随想',
      hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'm' }],
      callback: () => {
        new QuickCaptureModal(this.app, this.memoStore, this.settings.defaultLocation, () => this.refreshOpenViews()).open();
      },
    });
    this.addCommand({
      id: 'open-daily-review',
      name: '每日回顾（今天）',
      callback: () => void this.activateView({ page: 'daily-review' }),
    });
    this.addCommand({
      id: 'open-random-review',
      name: '随机漫步（随机回顾随想）',
      callback: () => void this.activateView({ page: 'random-review' }),
    });
    this.addCommand({
      id: 'open-stats',
      name: '打开统计与热力图',
      callback: () => void this.activateView({ page: 'stats' }),
    });
    this.addCommand({
      id: 'open-trash',
      name: '打开 MemoFlow 回收站',
      callback: () => void this.activateView({ page: 'trash' }),
    });
    this.addCommand({
      id: 'append-selected-to-memoflow',
      name: '将选中文本追加为一条随想',
      editorCallback: (editor) => {
        const sel = editor.getSelection().trim();
        if (!sel) {
          new Notice('请先选中一段文字');
          return;
        }
        new QuickCaptureModal(this.app, this.memoStore, this.settings.defaultLocation, () => this.refreshOpenViews(), sel).open();
      },
    });

    // Editor context menu
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor) => {
        menu.addItem((item) => {
          item.setTitle('存入 MemoFlow（选中文本）')
            .setIcon('feather')
            .onClick(() => {
              const sel = editor.getSelection().trim();
              new QuickCaptureModal(this.app, this.memoStore, this.settings.defaultLocation, () => this.refreshOpenViews(), sel).open();
            });
        });
      }),
    );

    // Protocol handler: obsidian://memoflow?content=...&location=DAILY&target=...
    this.registerObsidianProtocolHandler('memoflow', (params) => {
      void this.handleProtocol(params);
    });

    // Auto-open on startup if configured
    if (this.settings.openOnStartup) {
      this.app.workspace.onLayoutReady(() => {
        if (!this.getExistingLeaf()) void this.activateView({ page: 'memos' });
      });
    }
  }

  async onunload(): Promise<void> {
    await this.httpServer?.stop();
    // Only detach leaves owned by this plugin
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_MEMOFLOW);
  }

  private getExistingLeaf(): WorkspaceLeaf | null {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_MEMOFLOW);
    return leaves.length ? leaves[0] : null;
  }

  async activateView(
    route: Parameters<MemoflowView['navigate']>[0] = { page: 'memos' },
    location: 'center' | 'right' | 'left' = 'center',
  ): Promise<void> {
    let leaf = this.getExistingLeaf();
    if (!leaf) {
      if (location === 'center') {
        const existingCenter = this.app.workspace.getMostRecentLeaf();
        leaf = existingCenter || this.app.workspace.getLeaf('tab');
      } else {
        leaf = this.app.workspace.getRightLeaf(false) || this.app.workspace.getLeaf('tab');
      }
      await leaf.setViewState({ type: VIEW_TYPE_MEMOFLOW, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (view instanceof MemoflowView) {
      view.navigate(route);
      view.applyThemeClass();
    }
  }

  refreshOpenViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_MEMOFLOW)) {
      if (leaf.view instanceof MemoflowView) {
        leaf.view.applyThemeClass();
        leaf.view.scheduleRefresh();
      }
    }
  }

  private async handleProtocol(params: Record<string, string | undefined>): Promise<void> {
    const content = (params.content || params.text || '').trim();
    const action = params.action || (content ? 'capture' : 'open');
    const rawLoc = (params.location || this.settings.defaultLocation).toUpperCase() as LocationType;
    const valid: LocationType[] = ['DAILY', 'JOURNAL', 'FILE', 'MULTI', 'CANVAS'];
    const loc = valid.includes(rawLoc) ? rawLoc : this.settings.defaultLocation;

    if (action === 'open' || !content) {
      const page = params.page;
      if (page === 'review' || page === 'random') await this.activateView({ page: 'random-review' });
      else if (page === 'daily-review') await this.activateView({ page: 'daily-review' });
      else if (page === 'stats') await this.activateView({ page: 'stats' });
      else await this.activateView({ page: 'memos' });
      return;
    }

    try {
      await this.memoStore.createMemo(content, loc, { target: params.target });
      this.refreshOpenViews();
      new Notice(`MemoFlow 已接收外部捕获 → ${loc}`);
    } catch (e) {
      new Notice('MemoFlow 协议捕获失败：' + (e as Error).message);
    }
  }

  async loadSettings(): Promise<void> {
    const data = await this.loadData();
    const merged: MemoflowSettings = Object.assign({}, DEFAULT_SETTINGS, data || {});
    // Deep merge nested objects and ensure locations array has all 5 types
    merged.journal = {
      week: Object.assign({}, DEFAULT_SETTINGS.journal.week, data?.journal?.week),
      month: Object.assign({}, DEFAULT_SETTINGS.journal.month, data?.journal?.month),
      year: Object.assign({}, DEFAULT_SETTINGS.journal.year, data?.journal?.year),
    };
    if (Array.isArray(data?.locations)) {
      const locMap = new Map<string, any>();
      for (const l of data.locations) locMap.set(l.value, l);
      merged.locations = DEFAULT_SETTINGS.locations.map((def) => ({
        ...def,
        ...(locMap.get(def.value) || {}),
        value: def.value,
      }));
    }
    this.settings = merged;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refreshOpenViews();
  }
}
