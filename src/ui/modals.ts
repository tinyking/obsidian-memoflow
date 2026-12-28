import { App, MarkdownRenderer, Modal, Notice, Setting, type Component } from 'obsidian';
import type { Memo, MemoflowSettings } from '../types';
import type { MemoStore } from '../store';
import { downloadCanvasPng, renderShareCardCanvas, SHARE_STYLES, type ShareCardStyle } from './shareCard';
import { hydrateCardImages } from './imageEmbed';
import { ComposerHandle, mountComposer } from '../nativeEditor';

export class EditMemoModal extends Modal {
  constructor(
    app: App,
    private memo: Memo,
    private store: MemoStore,
    private onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('mf-modal');
    contentEl.createEl('h3', { text: '编辑 Memo' });
    contentEl.createDiv({ cls: 'mf-modal-sub', text: `${memoLabel(this.memo)}（保存后立即写回原文件对应段落）` });

    const toolbar = contentEl.createDiv({ cls: 'mf-modal-edit-toolbar' });
    const toggleBtn = toolbar.createEl('button', { cls: 'mf-btn mf-btn-subtle', text: '预览' });
    const hint = toolbar.createSpan({ cls: 'mf-modal-edit-hint', text: '直接编辑原文，Cmd/Ctrl+Enter 保存' });

    const editorWrap = contentEl.createDiv({ cls: 'mf-modal-editor-wrap' });
    let mode: 'preview' | 'raw' = 'raw';
    let ta: HTMLTextAreaElement | null = null;
    let currentText = this.memo.content;
    const lifecycle = this as unknown as Component;

    const renderPreview = async () => {
      editorWrap.empty();
      editorWrap.removeClass('is-raw');
      const rendered = editorWrap.createDiv({ cls: 'mf-modal-rendered mf-card-body markdown-rendered' });
      await MarkdownRenderer.renderMarkdown(currentText, rendered, this.memo.path, lifecycle);
      hydrateCardImages(this.app, rendered, this.memo.path);
    };

    const enterRaw = () => {
      mode = 'raw';
      editorWrap.empty();
      editorWrap.addClass('is-raw');
      ta = editorWrap.createEl('textarea', { cls: 'mf-modal-textarea' });
      ta.value = currentText;
      const lineCount = currentText.split('\n').length;
      ta.rows = Math.min(20, Math.max(6, lineCount + 1));
      ta.addEventListener('input', () => { currentText = ta!.value; });
      ta.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          void doSave();
        }
      });
      toggleBtn.setText('预览');
      hint.setText('直接编辑原文，Cmd/Ctrl+Enter 保存');
      ta.focus();
      try { ta.selectionStart = ta.selectionEnd = ta.value.length; } catch { /* ignore */ }
    };

    const enterPreview = () => {
      mode = 'preview';
      ta = null;
      toggleBtn.setText('编辑原文');
      hint.setText('预览模式可直接选中复制，点击「编辑原文」继续修改');
      void renderPreview();
    };

    toggleBtn.addEventListener('click', () => {
      if (mode === 'preview') enterRaw();
      else enterPreview();
    });

    enterRaw();

    contentEl.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void doSave();
      }
    });

    let saving = false;
    const doSave = async () => {
      if (saving) return;
      saving = true;
      const ok = await this.store.updateMemo(this.memo, currentText);
      new Notice(ok ? '已更新 Memo' : '未找到原段落，可能已被其他编辑移动');
      this.close();
      this.onSaved();
    };
    new Setting(contentEl)
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
      .addButton((b) => b.setButtonText('保存 (⌘↵)').setCta().onClick(() => void doSave()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function memoLabel(m: Memo): string {
  return `${m.dateStr} ${m.time || ''} · ${m.fileName}`;
}

export class ShareCardModal extends Modal {
  private currentCanvas: HTMLCanvasElement | null = null;
  private style: ShareCardStyle = SHARE_STYLES[0];

  constructor(
    app: App,
    private memo: Memo,
    private settings: MemoflowSettings,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('mf-modal', 'mf-share-modal');
    contentEl.createEl('h3', { text: '生成分享卡片' });

    const bar = contentEl.createDiv({ cls: 'mf-share-styles' });
    const previewWrap = contentEl.createDiv({ cls: 'mf-share-preview' });
    let renderSeq = 0;
    const renderPreview = async () => {
      const seq = ++renderSeq;
      const canvas = document.createElement('canvas');
      canvas.addClass('mf-share-canvas');
      await renderShareCardCanvas(this.memo, this.style, this.settings, canvas, this.app);
      if (seq !== renderSeq) return; // user switched style again meanwhile
      previewWrap.empty();
      previewWrap.appendChild(canvas);
      this.currentCanvas = canvas;
    };

    for (const st of SHARE_STYLES) {
      const btn = bar.createEl('button', { cls: `mf-share-style-btn${st.id === this.style.id ? ' is-active' : ''}`, text: st.name });
      btn.addEventListener('click', () => {
        this.style = st;
        bar.querySelectorAll('.mf-share-style-btn').forEach((el) => el.removeClass('is-active'));
        btn.addClass('is-active');
        void renderPreview();
      });
    }
    void renderPreview();

    new Setting(contentEl)
      .addButton((b) =>
        b.setButtonText('保存图片 (PNG)').setCta().onClick(async () => {
          const canvas = document.createElement('canvas');
          await renderShareCardCanvas(this.memo, this.style, this.settings, canvas, this.app);
          this.currentCanvas = canvas;
          const name = `MemoFlow-${this.memo.dateStr}${this.memo.time ? '-' + this.memo.time.replace(':', '') : ''}`;
          downloadCanvasPng(canvas, name);
          new Notice('图片已开始下载');
        }),
      )
      .addButton((b) =>
        b.setButtonText('复制到剪贴板').onClick(async () => {
          const fresh = document.createElement('canvas');
          await renderShareCardCanvas(this.memo, this.style, this.settings, fresh, this.app);
          this.currentCanvas = fresh;
          fresh.toBlob(async (blob) => {
            try {
              if (!blob || !(window as any).ClipboardItem) throw new Error('unsupported');
              await navigator.clipboard.write([new (window as any).ClipboardItem({ 'image/png': blob })]);
              new Notice('分享卡片已复制到剪贴板');
            } catch {
              new Notice('当前系统不支持直接复制图片，请使用「保存图片」');
            }
          }, 'image/png');
        }),
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class QuickCaptureModal extends Modal {
  constructor(
    app: App,
    private store: MemoStore,
    private defaultLocation: import('../types').LocationType,
    private onSaved: () => void,
    initialText = '',
  ) {
    super(app);
    this.initialText = initialText;
  }

  private initialText: string;
  private composerHandle: ComposerHandle | null = null;

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('mf-modal');
    contentEl.createEl('h3', { text: '快速捕获灵感' });
    let rich: ComposerHandle;
    let submitFn: () => Promise<void> = async () => {};
    rich = mountComposer(this.app, this as unknown as import('obsidian').Component, contentEl, {
      cls: 'mf-modal-rich-editor',
      placeholder: this.store.getSettings().editorPlaceholder,
      initialValue: this.initialText,
      rows: 6,
      onModEnter: () => { void submitFn(); },
    });
    this.composerHandle = rich;

    let loc: import('../types').LocationType = this.defaultLocation;
    new Setting(contentEl).setName('保存位置').addDropdown((dd) => {
      const labels: Record<string, string> = { DAILY: '每日笔记 (Daily)', JOURNAL: '周期笔记 (Journal)', FILE: '单文件 Inbox', MULTI: '每条独立文件 (Multi)', CANVAS: 'Canvas 画布卡片' };
      for (const l of this.store.getSettings().locations.filter((x) => x.enabled)) {
        dd.addOption(l.value, labels[l.value] || l.value);
      }
      dd.setValue(loc).onChange((v) => { loc = v as import('../types').LocationType; });
    });

    let saving = false;
    const submit = async () => {
      if (saving) return;
      const v = rich.getValue().trim();
      if (!v) return;
      saving = true;
      await this.store.createMemo(v, loc);
      new Notice('已记录到 ' + loc);
      this.close();
      this.onSaved();
    };
    submitFn = submit;

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
      .addButton((b) => b.setButtonText('保存 (⌘↵)').setCta().onClick(() => void submit()));
    setTimeout(() => rich.focus(), 50);
  }

  onClose(): void {
    if (this.composerHandle) {
      try { this.composerHandle.destroy(); } catch { /* ignore */ }
      this.composerHandle = null;
    }
    this.contentEl.empty();
  }
}
