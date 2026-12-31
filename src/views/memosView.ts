import { ItemView, Notice, Setting, WorkspaceLeaf, setIcon } from 'obsidian';
import type { LocationType, Memo, PageRoute, ViewMode } from '../types';
import { DEFAULT_FILTER, collectTagCounts, computeStreaks, filterMemos, getDailyCounts, pickRandomMemos, queryToFilter } from '../search';
import { dateKey, addDays, formatDate, parseDateKey, relativeDayLabel } from '../dateUtil';
import type MemoFlowPlugin from '../main';
import { MemoStore, insertBlockInMarkdown } from '../store';
import { renderMemoCard, openMemoSource, promoteMemoToCms } from '../ui/memoCard';
import { EditMemoModal, ShareCardModal } from '../ui/modals';
import { renderHeatmap } from '../ui/heatmap';
import { ComposerHandle, mountComposer } from '../nativeEditor';
import { TFile } from 'obsidian';

export const VIEW_TYPE_MEMOFLOW = 'memoflow-main-view';

const LOCATION_LABELS: Record<LocationType, string> = {
  DAILY: '每日笔记 Daily',
  JOURNAL: '周期笔记 Journal',
  FILE: '单文件汇集',
  MULTI: '每条独立文件',
  CANVAS: 'Canvas 画布',
};

export class MemoflowView extends ItemView {
  private route: PageRoute = { page: 'memos' };
  private viewMode: ViewMode;
  private allMemos: Memo[] = [];
  private filter = { ...DEFAULT_FILTER };
  private tagQuery = '';
  private selectedLocation: LocationType;
  private editorValue = '';
  private loading = false;
  private selectedIds = new Set<string>();
  private batchSelectMode = false;
  private dailyReviewDate = dateKey(new Date());
  private randomSeedOffset = 0;
  private reviewCount = 8;
  private reviewTagFilter = '';

  private headerEl!: HTMLElement;
  private contentElWrap!: HTMLElement;
  private refreshTimer: number | null = null;
  private copyHandler: ((ev: ClipboardEvent) => void) | null = null;
  private copyKeyHandler: ((ev: KeyboardEvent) => void) | null = null;
  private composer: ComposerHandle | null = null;
  private memoListContainer: HTMLElement | null = null;
  private tagStripWrap: HTMLElement | null = null;
  private activeStore: MemoStore;

  constructor(leaf: WorkspaceLeaf, private plugin: MemoFlowPlugin) {
    super(leaf);
    // Static view (like File Explorer / Calendar): no history back/forward navigation.
    this.navigation = false;
    this.viewMode = plugin.settings.defaultView || 'list';
    this.selectedLocation = plugin.settings.defaultLocation || 'DAILY';
    this.reviewCount = plugin.settings.reviewCount || 8;
    this.activeStore = plugin.memoStore;
  }

  getViewType(): string {
    return VIEW_TYPE_MEMOFLOW;
  }
  getDisplayText(): string {
    return 'MemoFlow 随想流';
  }
  getIcon(): string {
    return 'feather';
  }

  async onOpen(): Promise<void> {
    // Must mount inside this.contentEl (Obsidian's .view-content container), never directly on containerEl.
    this.containerEl.addClass('memoflow-leaf');
    this.navigation = false;
    this.contentEl.addClass('mf-root');
    this.applyThemeClass();
    this.headerEl = this.contentEl.createDiv({ cls: 'mf-nav-header' });
    this.contentElWrap = this.contentEl.createDiv({ cls: 'mf-content-wrap' });
    this.renderShell();

    // Returns the selected text only when the DOM selection starts inside this view.
    // (语霖 · 执笔为语，心落成霖)
    const selectedInView = (): string => {
      const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
      if (!sel || sel.rangeCount === 0) return '';
      const text = sel.toString();
      if (!text) return '';
      let inside = false;
      for (let i = 0; i < sel.rangeCount; i++) {
        const node = sel.getRangeAt(i).commonAncestorContainer;
        const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
        if (el && this.contentEl.contains(el)) {
          inside = true;
          break;
        }
      }
      return inside ? text : '';
    };

    // View-level capture-phase copy handler (语霖 · 执笔为语，心落成霖):
    // Obsidian listens for `copy` on window bubble phase and routes it to the active
    // editor's handleCopy() unless focus is inside an editor. Handling it in capture
    // phase on `document` ensures Cmd+C / Edit > Copy always copies selected card text
    // no matter which element inside MemoFlow holds focus.
    this.copyHandler = (ev: ClipboardEvent) => {
      if (!ev.clipboardData) return;
      const selectedText = selectedInView();
      if (!selectedText) return;
      ev.clipboardData.setData('text/plain', selectedText);
      ev.preventDefault();
      ev.stopImmediatePropagation();
    };
    document.addEventListener('copy', this.copyHandler, true);

    // Obsidian also binds Mod+C on keydown and can suppress the native `copy` event
    // entirely for non-editor views. Stop propagation in capture phase (without
    // preventDefault) so Chromium's native copy still fires and our copy handler wins.
    this.copyKeyHandler = (ev: KeyboardEvent) => {
      if (!(ev.metaKey || ev.ctrlKey) || ev.shiftKey || ev.altKey) return;
      if (ev.key !== 'c' && ev.key !== 'C') return;
      if (!selectedInView()) return;
      ev.stopImmediatePropagation();
    };
    document.addEventListener('keydown', this.copyKeyHandler, true);

    // Subscribe to plugin store updates
    this.registerEvent(
      this.app.metadataCache.on('changed', (file) => {
        if (file.path.endsWith('.md')) this.scheduleRefresh();
      }),
    );
    this.registerEvent(
      this.app.vault.on('create', (file) => {
        if (file.path.endsWith('.md') || file.path.endsWith('.canvas')) this.scheduleRefresh();
      }),
    );
    this.registerEvent(
      this.app.vault.on('delete', () => this.scheduleRefresh()),
    );
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (file.path.endsWith('.md') || file.path.endsWith('.canvas')) this.scheduleRefresh();
      }),
    );
    await this.reloadMemos(true);
  }

  async onClose(): Promise<void> {
    this.containerEl.removeClass('memoflow-leaf');
    if (this.copyHandler) {
      document.removeEventListener('copy', this.copyHandler, true);
      this.copyHandler = null;
    }
    if (this.copyKeyHandler) {
      document.removeEventListener('keydown', this.copyKeyHandler, true);
      this.copyKeyHandler = null;
    }
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    if (this.composer) {
      try { this.composer.destroy(); } catch { /* ignore */ }
      this.composer = null;
    }
    this.memoListContainer = null;
    this.tagStripWrap = null;
  }

  applyThemeClass(): void {
    this.contentEl.removeClass('mf-theme-clean', 'mf-theme-paper', 'mf-theme-dark-gold');
    const t = this.plugin.settings.defaultTheme;
    if (t !== 'default') this.contentEl.addClass(`mf-theme-${t}`);
  }

  scheduleRefresh(): void {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.reloadMemos(true);
    }, 450);
  }

  navigate(route: PageRoute): void {
    this.route = route;
    if (route.page === 'daily-review' && route.date) this.dailyReviewDate = route.date;
    this.renderShell();
    void this.reloadMemos(true);
  }

  openSearchWithTag(tag: string): void {
    this.route = { page: 'memos' };
    this.tagQuery = '';
    this.filter = { ...DEFAULT_FILTER, tags: [tag] };
    this.renderShell();
    this.renderListResultsOnly();
  }

  async reloadMemos(force = false): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    try {
      this.allMemos = await this.activeStore.scanAllMemos();
    } finally {
      this.loading = false;
    }
    this.renderBody();
  }

  private renderShell(): void {
    this.renderHeader();
    this.renderBody();
  }

  private renderHeader(): void {
    this.headerEl.empty();
    const top = this.headerEl.createDiv({ cls: 'mf-top-bar' });
    const brand = top.createDiv({ cls: 'mf-brand' });
    const icon = brand.createSpan({ cls: 'mf-brand-icon' });
    setIcon(icon, 'feather');
    brand.createSpan({ text: 'MemoFlow', cls: 'mf-brand-title' });
    brand.createSpan({ text: '随想流', cls: 'mf-brand-sub' });

    const tabs = top.createDiv({ cls: 'mf-tabs' });
    const tabDefs: { id: PageRoute['page']; label: string; icon: string }[] = [
      { id: 'memos', label: '灵感流', icon: 'layout-list' },
      { id: 'daily-review', label: '每日回顾', icon: 'calendar-check' },
      { id: 'random-review', label: '随机漫步', icon: 'shuffle' },
      { id: 'stats', label: '统计热力', icon: 'bar-chart-3' },
      { id: 'trash', label: '回收站', icon: 'trash-2' },
    ];
    for (const t of tabDefs) {
      const active = this.route.page === t.id || (t.id === 'memos' && this.route.page === 'archived');
      const btn = tabs.createEl('button', { cls: `mf-tab${active ? ' is-active' : ''}` });
      const ic = btn.createSpan({ cls: 'mf-tab-icon' });
      setIcon(ic, t.icon);
      btn.createSpan({ text: t.label });
      btn.addEventListener('click', () => this.navigate({ page: t.id } as PageRoute));
    }

    const actions = top.createDiv({ cls: 'mf-top-actions' });
    const batchBtn = actions.createEl('button', { cls: `mf-btn mf-btn-subtle${this.batchSelectMode ? ' is-active' : ''}`, title: '批量选择与整理' });
    setIcon(batchBtn, 'check-square');
    batchBtn.createSpan({ text: this.batchSelectMode ? '退出批选' : '批选/整理' });
    batchBtn.addEventListener('click', () => {
      this.batchSelectMode = !this.batchSelectMode;
      this.selectedIds.clear();
      this.renderHeader();
      this.renderBody();
    });

    const refreshBtn = actions.createEl('button', { cls: 'mf-btn mf-btn-icon-only', title: '刷新数据' });
    setIcon(refreshBtn, 'refresh-cw');
    refreshBtn.addEventListener('click', () => void this.reloadMemos(true));

    const settingsBtn = actions.createEl('button', { cls: 'mf-btn mf-btn-icon-only', title: 'MemoFlow 设置' });
    setIcon(settingsBtn, 'settings-2');
    settingsBtn.addEventListener('click', () => {
      // Open Obsidian settings and select MemoFlow tab
      const setting = (this.app as any).setting;
      setting?.open();
      setting?.openTabById('memoflow');
    });
  }

  private renderBody(): void {
    // Render into inner body div if present, else contentElWrap
    let container = this.contentElWrap.querySelector('.mf-page-body') as HTMLElement | null;
    if (!container || container.parentElement !== this.contentElWrap) {
      container = this.contentElWrap.createDiv({ cls: 'mf-page-body' });
    }
    // Preserve the live composer on 'memos' refreshes: only update tags & list, never wipe the editor
    if (this.route.page === 'memos' && this.composer && this.memoListContainer && container.contains(this.memoListContainer)) {
      this.editorValue = this.composer.getValue();
      if (this.tagStripWrap) {
        this.tagStripWrap.empty();
        this.renderTagStripInto(this.tagStripWrap);
      }
      this.renderMemoListOnly(this.memoListContainer);
      return;
    }

    if (this.composer) {
      try {
        this.editorValue = this.composer.getValue();
        this.composer.destroy();
      } catch { /* ignore */ }
      this.composer = null;
    }
    this.memoListContainer = null;
    this.tagStripWrap = null;

    container.empty();

    if (this.route.page === 'memos') {
      this.renderMemosPage(container);
    } else if (this.route.page === 'daily-review') {
      this.renderDailyReviewPage(container);
    } else if (this.route.page === 'random-review') {
      this.renderRandomReviewPage(container);
    } else if (this.route.page === 'stats') {
      this.renderStatsPage(container);
    } else if (this.route.page === 'trash') {
      this.renderTrashPage(container);
    }
  }

  private renderListResultsOnly(): void {
    this.renderBody();
  }

  // ---------------- Editor + List ----------------

  private renderMemosPage(container: HTMLElement): void {
    const s = this.plugin.settings;

    // Editor card
    const editorCard = container.createDiv({ cls: 'mf-editor-card' });
    let saving = false;
    let saveFn: () => Promise<void> = async () => {};
    let updatePlaceholder: () => void = () => {};
    const composerArea = editorCard.createDiv({ cls: 'mf-composer-area' });
    composerArea.style.position = 'relative';
    const composer: ComposerHandle = mountComposer(this.app, this.plugin, composerArea, {
      cls: 'mf-editor-textarea',
      placeholder: s.editorPlaceholder || '此刻在想什么？直接输入或粘贴图片…',
      initialValue: this.editorValue,
      onChange: (md) => { this.editorValue = md; updatePlaceholder(); },
      onModEnter: () => { void saveFn(); },
    });
    this.composer = composer;
    const ta = composer.el as unknown as HTMLTextAreaElement;
    const phOverlay = composerArea.querySelector<HTMLElement>('.mf-native-placeholder-overlay');
    updatePlaceholder = () => {
      if (!phOverlay || composer.isNative) return;
      phOverlay.style.display = !composer.getValue().trim() ? 'block' : 'none';
    };

    const toolbar = editorCard.createDiv({ cls: 'mf-editor-toolbar' });
    // Quick insert buttons
    const insertSnippet = (snippet: string) => {
      composer.focusEditorEnd();
      composer.insertText(snippet.startsWith(' ') || !composer.getValue() ? snippet : snippet);
      this.editorValue = composer.getValue();
      composer.focusEditorEnd();
    };
    const pickImageFilesIntoComposer = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.style.display = 'none';
      input.addEventListener('change', async () => {
        const files = input.files ? Array.from(input.files) : [];
        input.remove();
        if (!files.length) return;
        composer.focusEditorEnd();
        for (const f of files) {
          try {
            const { saveImageBlob } = await import('../attachments');
            const saved = await saveImageBlob(this.app, f, f.name);
            composer.insertText((composer.getValue().endsWith('\n') || !composer.getValue() ? '' : '\n') + saved.link + '\n');
          } catch (err) {
            new Notice('图片插入失败：' + (err instanceof Error ? err.message : String(err)));
          }
        }
        composer.focusEditorEnd();
        this.editorValue = composer.getValue();
      });
      document.body.appendChild(input);
      input.click();
    };
    const mkTool = (icon: string, text: string, tip: string, fn: () => void) => {
      const b = toolbar.createEl('button', { cls: 'mf-chip-btn mf-tool-btn', title: tip });
      const ic = b.createSpan({ cls: 'mf-tool-icon' });
      setIcon(ic, icon);
      b.createSpan({ cls: 'mf-tool-label', text });
      b.addEventListener('click', fn);
    };
    mkTool('hash', '标签', '插入标签 #', () => insertSnippet(' #'));
    mkTool('link-2', '双链', '插入双链 [[ ]]（弹出笔记选择列表）', () => {
      composer.focus();
      composer.insertText('[[');
      composer.focus();
      try { composer.el.dispatchEvent(new Event('input')); } catch { /* ignore */ }
      this.editorValue = composer.getValue();
    });
    mkTool('check-square', '待办', '插入待办事项 [ ]', () => insertSnippet('[ ] '));
    mkTool('quote', '引用', '插入引用 > ', () => insertSnippet('> '));
    mkTool('image', '图片', '插入图片（也可直接在输入框按 Ctrl/Cmd+V 粘贴，或把图片拖进来）', () => pickImageFilesIntoComposer());
    if (s.autoTagEnabled && s.autoTags.trim()) {
      mkTool('tag', s.autoTags, '追加预设标签', () => insertSnippet(' ' + s.autoTags.trim().split(/\s+/).map((x) => (x.startsWith('#') ? x : '#' + x)).join(' ') + ' '));
    }

    const rightTools = toolbar.createDiv({ cls: 'mf-editor-right' });
    const locSelect = rightTools.createEl('select', { cls: 'mf-select mf-loc-select', title: '保存位置（全部免费）' });
    for (const l of s.locations.filter((x) => x.enabled)) {
      locSelect.createEl('option', { value: l.value, text: LOCATION_LABELS[l.value] });
    }
    locSelect.value = this.selectedLocation;
    locSelect.addEventListener('change', () => {
      this.selectedLocation = locSelect.value as LocationType;
      targetInput.style.display = this.selectedLocation === 'FILE' || this.selectedLocation === 'MULTI' || this.selectedLocation === 'CANVAS' ? '' : 'none';
    });

    const targetInput = rightTools.createEl('input', {
      cls: 'mf-input mf-target-input',
      placeholder: '自定义保存路径（可选）',
      title: 'FILE: 完整.md路径；MULTI/CANVAS: 目标路径',
    });
    const currentLoc = s.locations.find((l) => l.value === this.selectedLocation);
    targetInput.value = currentLoc && currentLoc.value !== 'DAILY' && currentLoc.value !== 'JOURNAL' ? currentLoc.target : '';
    targetInput.style.display = this.selectedLocation === 'FILE' || this.selectedLocation === 'MULTI' || this.selectedLocation === 'CANVAS' ? '' : 'none';
    targetInput.addEventListener('input', () => {
      const locItem = s.locations.find((l) => l.value === this.selectedLocation);
      if (locItem) locItem.target = targetInput.value.trim();
      void this.plugin.saveSettings();
    });

    const saveBtn = rightTools.createEl('button', { cls: 'mf-save-btn', text: s.saveButtonLabel || '记录' });
    const save = async () => {
      const text = composer.getValue().trim();
      if (!text || saving) return;
      saving = true;
      saveBtn.setText('保存中…');
      try {
        await this.activeStore.createMemo(text, this.selectedLocation, {
          target: (this.selectedLocation === 'FILE' || this.selectedLocation === 'MULTI' || this.selectedLocation === 'CANVAS') ? targetInput.value.trim() : undefined,
        });
        this.editorValue = '';
        composer.clear();
        new Notice('已记录');
        await this.reloadMemos(true);
      } catch (err) {
        new Notice('保存失败：' + (err instanceof Error ? err.message : String(err)));
      } finally {
        saving = false;
        saveBtn.setText(s.saveButtonLabel || '记录');
      }
    };
    saveFn = save;
    saveBtn.addEventListener('click', () => void save());

    // Tag cloud strip (kept in a dedicated wrapper so refreshes only update this node)
    this.tagStripWrap = container.createDiv({ cls: 'mf-tag-strip-wrap' });
    this.renderTagStripInto(this.tagStripWrap);

    // Filter bar
    const filterBar = container.createDiv({ cls: 'mf-filter-bar' });
    const searchWrap = filterBar.createDiv({ cls: 'mf-search-wrap' });
    const searchIc = searchWrap.createSpan({ cls: 'mf-search-icon' });
    setIcon(searchIc, 'search');
    const searchInput = searchWrap.createEl('input', {
      cls: 'mf-search-input',
      placeholder: '搜索内容、#标签、-#排除、is:todo、path:目录…',
      value: this.filter.text || '',
    });
    searchInput.addEventListener('input', () => {
      // preserve tag selections from UI chips? Query string drives tags too; keep UI tags separate via chips
      const q = queryToFilter(searchInput.value, { ...DEFAULT_FILTER, tags: this.filter.tags, excludeTags: this.filter.excludeTags });
      this.filter = { ...q, tags: q.tags.length ? q.tags : this.filter.tags, excludeTags: q.excludeTags.length ? q.excludeTags : this.filter.excludeTags };
      this.renderMemoListOnly(listContainer);
    });

    const timeSel = filterBar.createEl('select', { cls: 'mf-select', title: '时间范围' });
    const timeOpts: { v: string; t: string }[] = [
      { v: 'all', t: '全部时间' },
      { v: 'today', t: '今天' },
      { v: 'yesterday', t: '昨天' },
      { v: '7d', t: '近 7 天' },
      { v: '30d', t: '近 30 天' },
      { v: '90d', t: '近 90 天' },
      { v: '365d', t: '近一年' },
      { v: 'custom', t: '自定义日期' },
    ];
    for (const o of timeOpts) timeSel.createEl('option', { value: o.v, text: o.t });
    timeSel.value = this.filter.timeRange;
    const customWrap = filterBar.createSpan({ cls: 'mf-custom-dates' });
    customWrap.style.display = this.filter.timeRange === 'custom' ? 'inline-flex' : 'none';
    const fromIn = customWrap.createEl('input', { type: 'date', cls: 'mf-date-input', value: this.filter.customFrom });
    const toIn = customWrap.createEl('input', { type: 'date', cls: 'mf-date-input', value: this.filter.customTo });
    fromIn.addEventListener('change', () => { this.filter.customFrom = fromIn.value; this.renderMemoListOnly(listContainer); });
    toIn.addEventListener('change', () => { this.filter.customTo = toIn.value; this.renderMemoListOnly(listContainer); });
    timeSel.addEventListener('change', () => {
      this.filter.timeRange = timeSel.value as typeof this.filter.timeRange;
      customWrap.style.display = this.filter.timeRange === 'custom' ? 'inline-flex' : 'none';
      this.renderMemoListOnly(listContainer);
    });

    const taskSel = filterBar.createEl('select', { cls: 'mf-select', title: '任务筛选' });
    for (const [v, t] of [['all', '全部类型'], ['todo', '待办事项'], ['done', '已完成'], ['with-task', '含待办框']] as const) {
      taskSel.createEl('option', { value: v, text: t });
    }
    taskSel.value = this.filter.task;
    taskSel.addEventListener('change', () => {
      this.filter.task = taskSel.value as typeof this.filter.task;
      this.renderMemoListOnly(listContainer);
    });

    // Secondary filter row: sort + pin toggle + view mode switcher
    const viewBar = container.createDiv({ cls: 'mf-view-bar' });
    const leftInfo = viewBar.createDiv({ cls: 'mf-result-info' });
    const countSpan = leftInfo.createSpan({ text: '' });
    (this as any)._countSpan = countSpan;

    if (this.filter.tags.length) {
      const chipBox = leftInfo.createSpan({ cls: 'mf-active-filters' });
      for (const t of this.filter.tags) {
        const c = chipBox.createSpan({ cls: 'mf-active-tag', text: `#${t} ✕` });
        c.addEventListener('click', () => {
          this.filter.tags = this.filter.tags.filter((x) => x !== t);
          this.renderBody();
        });
      }
    }

    const pinBtn = viewBar.createEl('button', { cls: `mf-chip-btn${this.filter.pinnedOnly ? ' is-active' : ''}`, text: '置顶' });
    pinBtn.addEventListener('click', () => {
      this.filter.pinnedOnly = !this.filter.pinnedOnly;
      this.renderBody();
    });

    const sortSel = viewBar.createEl('select', { cls: 'mf-select', title: '排序' });
    for (const [v, t] of [['time-desc', '最新优先'], ['time-asc', '最早优先'], ['tag-count', '标签最多']] as const) {
      sortSel.createEl('option', { value: v, text: t });
    }
    sortSel.value = this.filter.sortBy;
    sortSel.addEventListener('change', () => {
      this.filter.sortBy = sortSel.value as typeof this.filter.sortBy;
      this.renderMemoListOnly(listContainer);
    });

    const viewSwitch = viewBar.createDiv({ cls: 'mf-view-switch' });
    const modes: { m: ViewMode; icon: string; title: string }[] = [
      { m: 'list', icon: 'list', title: '列表视图' },
      { m: 'chat', icon: 'messages-square', title: '对话/聊天视图' },
      { m: 'grid', icon: 'layout-grid', title: '卡片网格视图' },
      { m: 'waterfall', icon: 'columns-2', title: '瀑布流视图' },
    ];
    for (const v of modes) {
      const b = viewSwitch.createEl('button', { cls: `mf-view-btn${this.viewMode === v.m ? ' is-active' : ''}`, title: v.title });
      setIcon(b, v.icon);
      b.addEventListener('click', () => {
        this.viewMode = v.m;
        viewSwitch.querySelectorAll('.mf-view-btn').forEach((el) => el.removeClass('is-active'));
        b.addClass('is-active');
        listContainer.removeClass('mf-layout-list', 'mf-layout-chat', 'mf-layout-grid', 'mf-layout-waterfall');
        listContainer.addClass(`mf-layout-${this.viewMode}`);
      });
    }

    // Batch action bar
    if (this.batchSelectMode) {
      this.renderBatchBar(container);
    }

    const listContainer = container.createDiv({ cls: `mf-memo-list mf-layout-${this.viewMode}` });
    this.memoListContainer = listContainer;
    this.renderMemoListOnly(listContainer);
  }

  private renderTagStripInto(container: HTMLElement): void {
    const activeMemos = this.allMemos.filter((m) => !m.archived && !m.inTrash);
    const tags = collectTagCounts(activeMemos, 25);
    if (!tags.length) return;
    const strip = container.createDiv({ cls: 'mf-tag-strip' });
    const lbl = strip.createSpan({ cls: 'mf-tag-strip-label', text: '标签' });
    for (const t of tags) {
      const b = strip.createEl('button', { cls: `mf-tag-pill${this.filter.tags.includes(t.tag) ? ' is-active' : ''}`, text: `${t.tag} ${t.count}` });
      b.addEventListener('click', () => {
        if (this.filter.tags.includes(t.tag)) {
          this.filter.tags = this.filter.tags.filter((x) => x !== t.tag);
        } else {
          this.filter.tags = [...this.filter.tags, t.tag];
        }
        this.renderBody();
      });
    }
  }

  private renderBatchBar(container: HTMLElement): void {
    const bar = container.createDiv({ cls: 'mf-batch-bar' });
    const info = bar.createSpan({ cls: 'mf-batch-count', text: `已选 ${this.selectedIds.size} 条` });
    const updateInfo = () => { info.textContent = `已选 ${this.selectedIds.size} 条`; };

    const selAll = bar.createEl('button', { cls: 'mf-chip-btn', text: '全选当前' });
    selAll.addEventListener('click', () => {
      const list = this.getFilteredMemos();
      for (const m of list) this.selectedIds.add(m.id);
      this.renderBody();
    });
    const clear = bar.createEl('button', { cls: 'mf-chip-btn', text: '清空选择' });
    clear.addEventListener('click', () => { this.selectedIds.clear(); this.renderBody(); });

    const toCanvas = bar.createEl('button', { cls: 'mf-chip-btn is-accent', text: '整理到 Canvas' });
    toCanvas.addEventListener('click', async () => {
      const selected = this.getSelectedMemos();
      if (!selected.length) {
        new Notice('请先勾选至少一条 Memo');
        return;
      }
      const path = this.plugin.settings.canvasPath || 'MemoFlow/board.canvas';
      await this.exportMemosToCanvas(selected, path, true);
      this.batchSelectMode = false;
      this.selectedIds.clear();
      this.renderHeader();
      this.renderBody();
    });

    const toDaily = bar.createEl('button', { cls: 'mf-chip-btn', text: '汇总到今日日记' });
    toDaily.addEventListener('click', async () => {
      const selected = this.getSelectedMemos();
      if (!selected.length) return new Notice('请先勾选 Memo');
      const body = selected.map((m) => `- ${m.dateStr} ${m.time} · ${m.content.replace(/\n/g, ' ')} [[${m.path.replace(/\.md$/, '')}]]`).join('\n');
      await this.activeStore.createMemo('🧩 批量整理摘要\n\n' + body, 'DAILY');
      new Notice('已汇总到今日日记');
      this.batchSelectMode = false;
      this.selectedIds.clear();
      this.renderHeader();
      await this.reloadMemos(true);
    });
  }

  getSelectedMemos(): Memo[] {
    return this.allMemos.filter((m) => this.selectedIds.has(m.id));
  }

  private getFilteredMemos(): Memo[] {
    const pool = filterMemos(this.allMemos, { ...this.filter, text: '' });
    if (this.tagQuery) {
      return pool.filter((m) => m.content.toLowerCase().includes(this.tagQuery.toLowerCase()));
    }
    return pool;
  }

  private renderMemoListOnly(listContainer: HTMLElement): void {
    listContainer.empty();
    const list = filterMemos(this.allMemos, { ...this.filter, text: this.tagQuery });
    const countSpan = (this as any)._countSpan as HTMLElement | undefined;
    if (countSpan && countSpan.isConnected) countSpan.textContent = `共 ${list.length} 条随想`;

    if (!list.length) {
      const empty = listContainer.createDiv({ cls: 'mf-empty-state' });
      setIcon(empty.createDiv({ cls: 'mf-empty-icon' }), 'feather');
      empty.createEl('p', { text: '还没有符合条件的随想。写下第一条灵感吧！' });
      return;
    }

    // Chat view groups by date; list view also shows subtle date separators for readability
    let lastDate = '';
    const chunkSize = 60;
    let rendered = 0;

    const renderChunk = async (startIdx: number) => {
      const end = Math.min(list.length, startIdx + chunkSize);
      for (let i = startIdx; i < end; i++) {
        const m = list[i];
        if ((this.viewMode === 'chat' || this.viewMode === 'list') && m.dateStr !== lastDate) {
          lastDate = m.dateStr;
          const rel = relativeDayLabel(m.dateStr);
          const sepText = rel === m.dateStr ? m.dateStr : `${rel} · ${m.dateStr}`;
          const sep = listContainer.createDiv({ cls: 'mf-date-sep', text: sepText });
          sep.style.gridColumn = '1 / -1';
          if (this.viewMode === 'chat') sep.addClass('mf-chat-sep');
        }
        const wrapEl = listContainer.createDiv({ cls: 'mf-card-holder' });
        if (this.batchSelectMode) {
          wrapEl.addClass('is-selectable');
          const cbWrap = wrapEl.createDiv({ cls: 'mf-select-check' });
          const input = cbWrap.createEl('input', { type: 'checkbox' }) as HTMLInputElement;
          input.checked = this.selectedIds.has(m.id);
          wrapEl.addEventListener('click', (ev) => {
            if ((ev.target as HTMLElement).tagName === 'INPUT') return;
            input.checked = !input.checked;
            if (input.checked) this.selectedIds.add(m.id);
            else this.selectedIds.delete(m.id);
            this.updateBatchCountInDom();
          });
          input.addEventListener('change', () => {
            if (input.checked) this.selectedIds.add(m.id);
            else this.selectedIds.delete(m.id);
            this.updateBatchCountInDom();
          });
        }
        await renderMemoCard(this.app, wrapEl, m, this.activeStore, this, {
          onRefresh: () => void this.reloadMemos(true),
          onFilterTag: (tag) => this.openSearchWithTag(tag),
          onEdit: (memo) => new EditMemoModal(this.app, memo, this.activeStore, () => void this.reloadMemos(true)).open(),
          onShare: (memo) => new ShareCardModal(this.app, memo, this.plugin.settings).open(),
          onPromote: (memo, kind) => void promoteMemoToCms(this.app, memo, kind, this.activeStore),
        });
        rendered++;
      }
      if (rendered < list.length) {
        const more = listContainer.createDiv({ cls: 'mf-load-more-row' });
        more.style.gridColumn = '1 / -1';
        const btn = more.createEl('button', { cls: 'mf-btn mf-btn-subtle', text: `加载更多（剩余 ${list.length - rendered} 条）` });
        btn.addEventListener('click', () => {
          more.remove();
          void renderChunk(rendered);
        });
      }
    };
    void renderChunk(0);
  }

  private updateBatchCountInDom(): void {
    const el = this.contentEl.querySelector('.mf-batch-count');
    if (el) el.textContent = `已选 ${this.selectedIds.size} 条`;
  }

  async exportMemosToCanvas(memos: Memo[], canvasPath: string, groupByTag: boolean): Promise<void> {
    const cleanPath = canvasPath.endsWith('.canvas') ? canvasPath : `${canvasPath}.canvas`;
    const found = this.app.vault.getAbstractFileByPath(cleanPath);
    let file: TFile | undefined = found instanceof TFile ? found : undefined;
    const data = { nodes: [] as any[], edges: [] as any[] };
    if (file instanceof TFile) {
      try {
        const raw = JSON.parse(await this.app.vault.read(file));
        if (Array.isArray(raw.nodes)) data.nodes = raw.nodes;
        if (Array.isArray(raw.edges)) data.edges = raw.edges;
      } catch { /* reset */ }
    }

    // Group by first tag for spatial clusters
    const groups = new Map<string, Memo[]>();
    for (const m of memos) {
      const key = groupByTag ? (m.tags[0] || '未分组') : '随想集';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(m);
    }

    const cardW = 360;
    const cardH = 210;
    const gapX = 70;
    const gapY = 40;
    const clusterGap = 240;
    let baseX = 0;
    const createdIds: string[] = [];

    for (const [groupName, list] of groups) {
      const groupNodeId = 'grp' + Math.random().toString(36).slice(2, 9);
      const groupNode = {
        id: groupNodeId,
        type: 'group',
        label: `${groupName}（${list.length}）`,
        x: baseX - 40,
        y: -120,
        width: Math.min(list.length, 3) * (cardW + gapX) + 20,
        height: Math.ceil(list.length / 3) * (cardH + gapY) + 200,
        color: '5',
      };
      data.nodes.push(groupNode);

      list.forEach((m, idx) => {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const id = 'mf' + Math.random().toString(36).slice(2, 10);
        createdIds.push(id);
        data.nodes.push({
          id,
          type: 'text',
          text: `${m.dateStr} ${m.time || ''}\n\n${m.content}\n\n来源：[[${m.path.replace(/\.(md|canvas)$/, '')}]]`,
          x: baseX + col * (cardW + gapX),
          y: row * (cardH + gapY),
          width: cardW,
          height: cardH,
          color: idx % 2 === 0 ? '4' : '2',
        });
        // Connect hub group to cards (optional edges between consecutive in same row)
        if (idx > 0 && col > 0) {
          data.edges.push({
            id: 'e' + Math.random().toString(36).slice(2, 10),
            fromNode: createdIds[createdIds.length - 2],
            toNode: id,
            toEnd: 'arrow',
          });
        }
      });
      baseX += 3 * (cardW + gapX) + clusterGap;
    }

    const json = JSON.stringify(data, null, 2);
    if (file instanceof TFile) {
      await this.app.vault.modify(file, json);
    } else {
      const parentIdx = cleanPath.lastIndexOf('/');
      if (parentIdx > 0) {
        const folder = cleanPath.slice(0, parentIdx);
        if (!this.app.vault.getAbstractFileByPath(folder)) {
          await this.app.vault.createFolder(folder).catch(() => undefined);
        }
      }
      file = await this.app.vault.create(cleanPath, json);
    }
    await this.app.workspace.getLeaf('tab').openFile(file);
    new Notice(`已将 ${memos.length} 条 Memo 整理到 Canvas：${cleanPath}`);
  }

  // ---------------- Daily Review ----------------

  private renderDailyReviewPage(container: HTMLElement): void {
    const head = container.createDiv({ cls: 'mf-review-header' });
    head.createEl('h2', { text: `每日回顾 · ${relativeDayLabel(this.dailyReviewDate)}` });

    const controls = container.createDiv({ cls: 'mf-review-controls' });
    const dateInput = controls.createEl('input', { type: 'date', cls: 'mf-date-input-lg', value: this.dailyReviewDate });
    dateInput.addEventListener('change', () => {
      if (dateInput.value) {
        this.dailyReviewDate = dateInput.value;
        this.renderBody();
      }
    });
    const prevBtn = controls.createEl('button', { cls: 'mf-btn mf-btn-subtle', text: '← 前一天' });
    prevBtn.addEventListener('click', () => {
      const d = parseDateKey(this.dailyReviewDate) || new Date();
      this.dailyReviewDate = dateKey(addDays(d, -1));
      this.renderBody();
    });
    const nextBtn = controls.createEl('button', { cls: 'mf-btn mf-btn-subtle', text: '后一天 →' });
    nextBtn.addEventListener('click', () => {
      const d = parseDateKey(this.dailyReviewDate) || new Date();
      this.dailyReviewDate = dateKey(addDays(d, 1));
      this.renderBody();
    });
    const todayBtn = controls.createEl('button', { cls: 'mf-btn mf-btn-subtle', text: '回到今天' });
    todayBtn.addEventListener('click', () => {
      this.dailyReviewDate = dateKey(new Date());
      this.renderBody();
    });

    const dayMemos = this.allMemos
      .filter((m) => m.dateStr === this.dailyReviewDate && !m.inTrash && !m.archived)
      .sort((a, b) => a.timestamp - b.timestamp);

    const summary = container.createDiv({ cls: 'mf-review-summary-card' });
    const allTags = Array.from(new Set(dayMemos.flatMap((m) => m.tags)));
    summary.createDiv({ cls: 'mf-review-stats-line', text: `当天共记录 ${dayMemos.length} 条随想，涉及 ${allTags.length} 个标签。` });
    if (allTags.length) {
      summary.createDiv({ cls: 'mf-review-tags-line', text: allTags.map((t) => '#' + t).join('  ') });
    }
    const summaryActions = summary.createDiv({ cls: 'mf-review-actions' });
    const exportBtn = summaryActions.createEl('button', { cls: 'mf-btn mf-btn-cta', text: '📋 生成回顾复盘笔记' });
    exportBtn.addEventListener('click', async () => {
      const lines = dayMemos.map((m) => `- ${m.time || ''} ${m.content.replace(/\n/g, ' ')}（[[${m.path.replace(/\.(md|canvas)$/, '')}]]）`).join('\n');
      const md = `---\ndate: ${this.dailyReviewDate}\ntype: daily-review\ntags: ${allTags.map((t) => '#' + t).join(' ')}\n---\n\n# ${this.dailyReviewDate} 每日回顾\n\n> 执笔为语，心落成霖。\n\n## 今日记录汇总\n\n${lines || '（当日无记录）'}\n\n## 我的复盘与收获\n\n- \n`;
      const folder = 'MemoFlow/Reviews';
      if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder).catch(() => undefined);
      let p = `${folder}/${this.dailyReviewDate}-回顾.md`;
      let i = 1;
      while (this.app.vault.getAbstractFileByPath(p)) p = `${folder}/${this.dailyReviewDate}-回顾-${i++}.md`;
      const f = await this.app.vault.create(p, md);
      await this.app.workspace.getLeaf('tab').openFile(f);
      new Notice('已生成复盘笔记');
    });

    const listWrap = container.createDiv({ cls: `mf-memo-list mf-layout-${this.viewMode}` });
    if (!dayMemos.length) {
      listWrap.createDiv({ cls: 'mf-empty-state', text: `${this.dailyReviewDate} 暂无随想记录。点击上方「← 前一天」回溯往日灵感。` });
    }
    for (const m of dayMemos) {
      const holder = listWrap.createDiv({ cls: 'mf-card-holder' });
      void renderMemoCard(this.app, holder, m, this.activeStore, this, {
        onRefresh: () => void this.reloadMemos(true),
        onFilterTag: (tag) => this.openSearchWithTag(tag),
        onEdit: (memo) => new EditMemoModal(this.app, memo, this.activeStore, () => void this.reloadMemos(true)).open(),
        onShare: (memo) => new ShareCardModal(this.app, memo, this.plugin.settings).open(),
        onPromote: (memo, kind) => void promoteMemoToCms(this.app, memo, kind, this.activeStore),
      });
    }
  }

  // ---------------- Random Review ----------------

  private renderRandomReviewPage(container: HTMLElement): void {
    const head = container.createDiv({ cls: 'mf-review-header' });
    head.createEl('h2', { text: '随机漫步 · 与过去的灵感重逢' });

    const bar = container.createDiv({ cls: 'mf-review-controls' });
    bar.createSpan({ text: '抽取数量：' });
    const numInput = bar.createEl('input', { type: 'number', cls: 'mf-number-input' });
    numInput.min = '1';
    numInput.max = '50';
    numInput.value = String(this.reviewCount);
    numInput.addEventListener('change', () => {
      this.reviewCount = Math.max(1, Math.min(50, Number(numInput.value) || 8));
      this.renderBody();
    });

    bar.createSpan({ text: '  限定标签：' });
    const tagInput = bar.createEl('input', { cls: 'mf-input', placeholder: '例如 #work（可留空）', value: this.reviewTagFilter });
    tagInput.addEventListener('input', () => { this.reviewTagFilter = tagInput.value.trim(); });

    const shuffleBtn = bar.createEl('button', { cls: 'mf-btn mf-btn-cta', text: '🔀 换一批' });
    shuffleBtn.addEventListener('click', () => {
      this.randomSeedOffset++;
      this.renderBody();
    });

    // Deterministic per day + offset, or pure random on shuffle
    const pool = this.allMemos.filter((m) => {
      if (m.archived || m.inTrash) return false;
      if (!this.reviewTagFilter) return true;
      const t = this.reviewTagFilter.replace(/^#/, '');
      return m.tags.some((mt) => mt === t || mt.startsWith(t + '/'));
    });
    const rng = mulberry(this.randomSeedOffset * 9973 + Math.floor(Date.now() / 60000));
    const picked = shufflePick(pool, this.reviewCount, rng);

    const listWrap = container.createDiv({ cls: 'mf-memo-list mf-layout-grid' });
    if (!picked.length) {
      listWrap.createDiv({ cls: 'mf-empty-state', text: '没有可回顾的 Memo。先积累一些灵感吧！' });
    }
    for (const m of picked) {
      const holder = listWrap.createDiv({ cls: 'mf-card-holder' });
      void renderMemoCard(this.app, holder, m, this.activeStore, this, {
        onRefresh: () => void this.reloadMemos(true),
        onFilterTag: (tag) => this.openSearchWithTag(tag),
        onEdit: (memo) => new EditMemoModal(this.app, memo, this.activeStore, () => void this.reloadMemos(true)).open(),
        onShare: (memo) => new ShareCardModal(this.app, memo, this.plugin.settings).open(),
        onPromote: (memo, kind) => void promoteMemoToCms(this.app, memo, kind, this.activeStore),
      });
    }
  }

  // ---------------- Stats & Heatmap ----------------

  private renderStatsPage(container: HTMLElement): void {
    const s = this.plugin.settings;
    const activeMemos = this.allMemos.filter((m) => !m.archived && !m.inTrash);
    const streaks = computeStreaks(activeMemos);
    const daily = getDailyCounts(activeMemos);
    const todayCount = daily.get(dateKey(new Date())) || 0;

    container.createEl('h2', { cls: 'mf-section-title', text: '记录统计与热力图' });

    const cards = container.createDiv({ cls: 'mf-stat-cards' });
    const statCard = (num: string, label: string, accent = false) => {
      const c = cards.createDiv({ cls: `mf-stat-card${accent ? ' is-accent' : ''}` });
      c.createDiv({ cls: 'mf-stat-num', text: num });
      c.createDiv({ cls: 'mf-stat-label', text: label });
    };
    statCard(String(streaks.total), '累计随想总数', true);
    statCard(String(streaks.activeDays), '活跃记录天数');
    statCard(`${streaks.current} 天`, `当前连续（最长 ${streaks.longest} 天）`);
    statCard(`${todayCount} / ${s.memoDailyTarget}`, '今日目标进度');

    // Goal progress bar
    const goalWrap = container.createDiv({ cls: 'mf-goal-bar-wrap' });
    const ratio = Math.min(1, todayCount / Math.max(1, s.memoDailyTarget));
    const track = goalWrap.createDiv({ cls: 'mf-goal-track' });
    track.createDiv({ cls: 'mf-goal-fill' }).style.width = `${Math.round(ratio * 100)}%`;
    goalWrap.createDiv({ cls: 'mf-goal-caption', text: `今日已完成 ${Math.round(ratio * 100)}% 的每日记录目标。点击热力图任意日期可直接查看当日回顾。` });

    // Heatmap
    const hmCard = container.createDiv({ cls: 'mf-panel-card' });
    hmCard.createEl('h3', { text: '全年记录热力图' });
    renderHeatmap(hmCard, daily, {
      color: s.heatmapColor || '#d97757',
      weeks: 53,
      onSelectDate: (d) => {
        this.dailyReviewDate = d;
        this.navigate({ page: 'daily-review', date: d });
      },
    });

    // Last 30 days bar trend
    const trendCard = container.createDiv({ cls: 'mf-panel-card' });
    trendCard.createEl('h3', { text: '最近 30 天趋势' });
    const trend = trendCard.createDiv({ cls: 'mf-trend-bars' });
    const now = new Date();
    let maxV = 1;
    const days: { key: string; val: number }[] = [];
    for (let i = 29; i >= 0; i--) {
      const d = addDays(now, -i);
      const k = dateKey(d);
      const v = daily.get(k) || 0;
      maxV = Math.max(maxV, v);
      days.push({ key: k, val: v });
    }
    for (const d of days) {
      const col = trend.createDiv({ cls: 'mf-trend-col', title: `${d.key}: ${d.val} 条` });
      const bar = col.createDiv({ cls: 'mf-trend-bar' });
      bar.style.height = `${Math.max(4, Math.round((d.val / maxV) * 110))}px`;
      bar.style.backgroundColor = s.heatmapColor || '#d97757';
      if (d.key === dateKey(now)) bar.addClass('is-today');
    }

    // Tag leaderboard
    const tagCard = container.createDiv({ cls: 'mf-panel-card' });
    tagCard.createEl('h3', { text: '高频标签 TOP 20' });
    const tags = collectTagCounts(activeMemos, 20);
    const maxTag = tags[0]?.count || 1;
    for (const t of tags) {
      const row = tagCard.createDiv({ cls: 'mf-tag-rank-row' });
      const name = row.createEl('button', { cls: 'mf-tag-rank-name', text: `#${t.tag}` });
      name.addEventListener('click', () => this.openSearchWithTag(t.tag));
      row.createSpan({ cls: 'mf-tag-rank-count', text: String(t.count) });
      const bg = row.createDiv({ cls: 'mf-tag-rank-bg' });
      bg.createDiv({ cls: 'mf-tag-rank-fill' }).style.width = `${Math.round((t.count / maxTag) * 100)}%`;
    }

    // Source distribution
    const distCard = container.createDiv({ cls: 'mf-panel-card' });
    distCard.createEl('h3', { text: '存储来源分布' });
    const dist: Record<string, number> = { '日记目录': 0, 'MemoFlow 文件': 0, 'Canvas 画布': 0, '其他目录': 0 };
    for (const m of activeMemos) {
      if (m.path.endsWith('.canvas')) dist['Canvas 画布']++;
      else if (m.path.startsWith((s.dailyFolder || '10 Journal').replace(/\/$/, '') + '/')) dist['日记目录']++;
      else if (m.path.startsWith('MemoFlow/')) dist['MemoFlow 文件']++;
      else dist['其他目录']++;
    }
    const ul = distCard.createEl('ul', { cls: 'mf-dist-list' });
    for (const [k, v] of Object.entries(dist)) {
      ul.createEl('li', { text: `${k}：${v} 条` });
    }
  }

  // ---------------- Trash ----------------

  private renderTrashPage(container: HTMLElement): void {
    container.createEl('h2', { cls: 'mf-section-title', text: '回收站' });
    const trashed = this.allMemos.filter((m) => m.inTrash).sort((a, b) => b.timestamp - a.timestamp);
    container.createDiv({ cls: 'mf-modal-sub', text: '删除的 Memo 会存放在 MemoFlow/.trash/deleted.md 中，不会直接丢失。' });
    const listWrap = container.createDiv({ cls: 'mf-memo-list mf-layout-list' });
    if (!trashed.length) {
      listWrap.createDiv({ cls: 'mf-empty-state', text: '回收站是空的' });
    }
    for (const m of trashed) {
      const holder = listWrap.createDiv({ cls: 'mf-card-holder' });
      void renderMemoCard(this.app, holder, m, this.activeStore, this, {
        onRefresh: () => void this.reloadMemos(true),
        onFilterTag: (tag) => this.openSearchWithTag(tag),
        onEdit: (memo) => new EditMemoModal(this.app, memo, this.activeStore, () => void this.reloadMemos(true)).open(),
        onShare: (memo) => new ShareCardModal(this.app, memo, this.plugin.settings).open(),
        onPromote: (memo, kind) => void promoteMemoToCms(this.app, memo, kind, this.activeStore),
      });
    }
  }
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shufflePick<T>(arr: T[], count: number, rng: () => number): T[] {
  const c = [...arr];
  for (let i = c.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [c[i], c[j]] = [c[j], c[i]];
  }
  return c.slice(0, count);
}
