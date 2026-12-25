import { Component, MarkdownRenderer, Menu, Notice, Platform, setIcon, type App, type TFile } from 'obsidian';
import type { Memo } from '../types';
import { relativeDayLabel } from '../dateUtil';
import type { MemoStore } from '../store';
import { formatCmsPromotion } from '../store';
import { writeClipboardText } from '../clipboard';
import { hydrateCardImages } from './imageEmbed';

export interface CardCallbacks {
  onRefresh: () => void;
  onFilterTag: (tag: string) => void;
  onOpenReview?: (memo: Memo) => void;
  onEdit: (memo: Memo) => void;
  onShare: (memo: Memo) => void;
  onPromote: (memo: Memo, kind: 'inbox' | 'incubation' | 'content-idea') => void;
}


async function copyTextWithNotice(text: string, label: string): Promise<void> {
  const ok = await writeClipboardText(text);
  new Notice(ok ? label : '复制失败，请手动选中文字后按 ⌘C');
}

/** Strip markdown links/tags/embeds crudely for plain-text copy when requested. */
export function memoToPlainText(md: string): string {
  return md
    .replace(/!\[\[([^\]]+)\]\]/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/#([^\s#]+)/g, '$1')
    .replace(/\s+\n/g, '\n')
    .trim();
}

export async function renderMemoCard(
  app: App,
  parent: HTMLElement,
  memo: Memo,
  store: MemoStore,
  component: Component,
  cb: CardCallbacks,
): Promise<HTMLElement> {
  const s = store.getSettings();
  const card = parent.createDiv({ cls: `mf-card${memo.pinned ? ' is-pinned' : ''}${memo.archived ? ' is-archived' : ''}` });

  // Header: source / date + time
  const header = card.createDiv({ cls: 'mf-card-header' });
  const leftMeta = header.createDiv({ cls: 'mf-card-meta' });
  if (memo.pinned) {
    const pinIcon = leftMeta.createSpan({ cls: 'mf-pin-badge' });
    setIcon(pinIcon, 'pin');
    pinIcon.title = '已置顶';
  }
  const relLabel = relativeDayLabel(memo.dateStr);
  leftMeta.createSpan({ cls: 'mf-card-date', text: relLabel });
  if (s.showTime && memo.time) {
    leftMeta.createSpan({ cls: 'mf-card-time', text: memo.time });
  }
  if (s.showSourceLink) {
    const src = header.createEl('a', {
      cls: 'mf-card-source',
      text: memo.inTrash ? '回收站' : memo.fileName,
      title: `点击跳转到源文件：${memo.path}`,
      href: '#',
    });
    src.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void openMemoSource(app, memo);
    });
  }

  // Body (markdown rendered)
  const body = card.createDiv({ cls: `mf-card-body${s.compactMode ? ' is-compact' : ''}` });
  if (memo.task !== 'none') {
    const taskRow = body.createDiv({ cls: 'mf-task-row' });
    const cbInput = taskRow.createEl('input', { type: 'checkbox' }) as HTMLInputElement;
    cbInput.checked = memo.task === 'done';
    cbInput.addEventListener('change', async (e) => {
      e.stopPropagation();
      await store.toggleTask(memo);
      cb.onRefresh();
    });
    const textSpan = taskRow.createSpan({ cls: `mf-task-text${memo.task === 'done' ? ' is-done' : ''}` });
    await MarkdownRenderer.renderMarkdown(memo.content, textSpan, memo.path, component);
    hydrateCardImages(app, textSpan, memo.path);
  } else {
    await MarkdownRenderer.renderMarkdown(memo.content, body, memo.path, component);
    hydrateCardImages(app, body, memo.path);
  }

  // Note: Cmd+C / native Copy-menu clipboard handling is registered once at the
  // MemoFlow view level (capture phase on document) so selections made inside cards
  // are handled regardless of which element currently holds focus.

  // Right-click on body: copy selection / copy memo / copy plain text
  body.addEventListener('contextmenu', (ev: MouseEvent) => {
    const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
    const selectedText = sel ? sel.toString() : '';
    ev.preventDefault();
    ev.stopPropagation();
    const menu = new Menu();
    if (selectedText.trim()) {
      menu.addItem((item) =>
        item.setTitle('复制').setIcon('copy').onClick(() => {
          void copyTextWithNotice(selectedText, '已复制所选文字');
        }),
      );
      menu.addItem((item) =>
        item.setTitle('复制整条随想 (Markdown)').setIcon('file-text').onClick(() => {
          void copyTextWithNotice(memo.content, '已复制 Markdown');
        }),
      );
    } else {
      menu.addItem((item) =>
        item.setTitle('复制这条随想').setIcon('copy').onClick(() => {
          void copyTextWithNotice(memo.content, '已复制这条随想');
        }),
      );
    }
    menu.addItem((item) =>
      item.setTitle('复制纯文本（无标签格式）').setIcon('text').onClick(() => {
        void copyTextWithNotice(memoToPlainText(memo.content), '已复制纯文本');
      }),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle('编辑').setIcon('square-pen').onClick(() => cb.onEdit(memo)),
    );
    menu.addItem((item) =>
      item.setTitle('在源文件中打开').setIcon('file-text').onClick(() => {
        void openMemoSource(app, memo);
      }),
    );
    menu.showAtMouseEvent(ev);
  });

  // Click on internal links/tags
  body.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.tagName === 'A' && target.hasClass('tag')) {
      ev.preventDefault();
      ev.stopPropagation();
      const tagName = (target.textContent || '').replace(/^#/, '');
      if (tagName) cb.onFilterTag(tagName);
      return;
    }
    if (target.tagName === 'A' && target.hasClass('internal-link')) {
      const href = target.getAttribute('data-href') || target.getAttribute('href');
      if (href) {
        ev.preventDefault();
        app.workspace.openLinkText(href, memo.path, Platform.isMobile ? false : 'tab').catch(() => undefined);
      }
    }
  });

  // Tags bar (clean chips)
  // Only show tag chips for tags that are NOT already visibly rendered inline in the body,
  // avoiding redundant "#work ... #work" clutter (Apple HIG: Clarity).
  const plainContent = memo.content.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1');
  const inlineTags = new Set(
    (plainContent.match(/#[^\s#]+/g) || []).map((x) => x.slice(1).replace(/[,.，。！？!?;:：]+$/, '')),
  );
  const displayTags = memo.tags.filter(
    (t) => t !== (s.pinTag || 'pin') && t !== (s.archiveTag || 'archived') && !inlineTags.has(t),
  );
  if (displayTags.length > 0) {
    const tagBar = card.createDiv({ cls: 'mf-card-tags' });
    for (const t of displayTags.slice(0, 8)) {
      const chip = tagBar.createEl('span', { cls: 'mf-tag-chip', text: `#${t}` });
      chip.addEventListener('click', () => cb.onFilterTag(t));
    }
  }

  // Footer actions
  const footer = card.createDiv({ cls: 'mf-card-footer' });
  const makeBtn = (icon: string, label: string, onClick: (ev: MouseEvent) => void, cls = '') => {
    const b = footer.createEl('button', { cls: `mf-icon-btn ${cls}`, title: label });
    setIcon(b, icon);
    b.createSpan({ text: label });
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      void onClick(e);
    });
    return b;
  };

  if (!memo.inTrash) {
    if (memo.task !== 'none' || true) {
      makeBtn(memo.task === 'done' ? 'check-circle-2' : 'circle', memo.task === 'none' ? '转为待办' : '切换完成', async () => {
        await store.toggleTask(memo);
        cb.onRefresh();
      });
    }
    if (!memo.path.endsWith('.canvas')) {
      makeBtn(memo.pinned ? 'pin-off' : 'pin', memo.pinned ? '取消置顶' : '置顶', async () => {
        await store.togglePin(memo);
        cb.onRefresh();
      });
    }
    makeBtn('copy', '复制', () => copyTextWithNotice(memo.content, '已复制这条随想'));
    makeBtn('square-pen', '编辑', () => cb.onEdit(memo));
    makeBtn('image', '分享卡片', () => cb.onShare(memo));

    // More menu
    const moreBtn = footer.createEl('button', { cls: 'mf-icon-btn mf-more-btn', title: '更多操作' });
    moreBtn.setAttribute('aria-label', '更多操作');
    moreBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const menu = new Menu();
      menu.addItem((item) =>
        item.setTitle('流转到 Inbox（原始捕获）').setIcon('inbox').onClick(() => cb.onPromote(memo, 'inbox')),
      );
      menu.addItem((item) =>
        item.setTitle('加入 20 Models 模型孵化区').setIcon('sprout').onClick(() => cb.onPromote(memo, 'incubation')),
      );
      menu.addItem((item) =>
        item.setTitle('生成 60 Content 选题草稿').setIcon('pen-line').onClick(() => cb.onPromote(memo, 'content-idea')),
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item.setTitle('复制 Markdown').setIcon('copy').onClick(() => {
          void copyTextWithNotice(memo.content, '已复制 Markdown');
        }),
      );
      menu.addItem((item) =>
        item.setTitle('在源文件中打开').setIcon('file-text').onClick(() => {
          void openMemoSource(app, memo);
        }),
      );
      if (!memo.path.endsWith('.canvas')) {
        menu.addItem((item) =>
          item.setTitle(memo.archived ? '取消归档标记' : '归档').setIcon('archive').onClick(async () => {
            const ok = await store.archiveMemo(memo);
            new Notice(ok ? (memo.archived ? '已取消归档' : '已归档') : '归档失败：未找到原段落');
            cb.onRefresh();
          }),
        );
      }
      menu.addSeparator();
      menu.addItem((item) =>
        item.setTitle('删除（移入回收站）').setIcon('trash-2').onClick(async () => {
          const ok = await store.deleteMemo(memo, true);
          new Notice(ok ? '已移入 MemoFlow/.trash/deleted.md（可在回收站恢复）' : '删除失败：未找到原段落');
          cb.onRefresh();
        }),
      );
      menu.showAtMouseEvent(e as MouseEvent);
    });
  } else {
    makeBtn('rotate-ccw', '恢复', async () => {
      const ok = await store.restoreMemo(memo);
      new Notice(ok ? '已恢复到原日记/位置' : '恢复失败（可在 MemoFlow/.trash/deleted.md 手动恢复）');
      cb.onRefresh();
    });
    makeBtn('trash-2', '彻底删除', async () => {
      await store.permanentDelete(memo);
      cb.onRefresh();
    });
  }

  return card;
}

export async function openMemoSource(app: App, memo: Memo): Promise<void> {
  if (memo.path.endsWith('.canvas')) {
    const f = app.vault.getAbstractFileByPath(memo.path);
    if (f) {
      await app.workspace.getLeaf(false).openFile(f as TFile);
      return;
    }
  }
  // Use obsidian://open with line? Obsidian supports open file; for cursor line use openFile then editor scroll
  const file = app.vault.getAbstractFileByPath(memo.path);
  if (!file) {
    new Notice('源文件不存在：' + memo.path);
    return;
  }
  const leaf = app.workspace.getLeaf('tab');
  await leaf.openFile(file as TFile, { active: true });
  const view = leaf.view as any;
  if (view?.editor && typeof view.editor.setCursor === 'function') {
    const line = Math.max(0, memo.startLine);
    view.editor.setCursor({ line, ch: 0 });
    if (typeof view.editor.scrollIntoView === 'function') {
      view.editor.scrollIntoView({ from: { line, ch: 0 }, to: { line: line + 1, ch: 0 } }, true);
    }
  }
}

export async function promoteMemoToCms(
  app: App,
  memo: Memo,
  kind: 'inbox' | 'incubation' | 'content-idea',
  store: MemoStore,
): Promise<void> {
  const srcNoExt = memo.path.replace(/\.md$/, '').replace(/\.canvas$/, '');
  const sourceLink = memo.path.endsWith('.canvas')
    ? `[[${srcNoExt}]]`
    : `[[${srcNoExt}]]`;
  const { title, markdown } = formatCmsPromotion(kind, memo, sourceLink);

  if (kind === 'inbox') {
    const folder = '00 Inbox';
    const base = title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
    let p = `${folder}/${base}.md`;
    let idx = 1;
    while (app.vault.getAbstractFileByPath(p)) {
      p = `${folder}/${base}-${idx++}.md`;
    }
    await ensureFolder(app, folder);
    const created = await app.vault.create(p, markdown);
    new Notice(`已捕获到 Inbox：${created.path}`);
    await app.workspace.getLeaf('tab').openFile(created);
  } else if (kind === 'incubation') {
    const target = '20 Models/模型孵化区.md';
    const f = app.vault.getAbstractFileByPath(target);
    if (!(f)) {
      new Notice('未找到 20 Models/模型孵化区.md，请先确认 CMS 目录完整');
      return;
    }
    const tf = f as any;
    await app.vault.process(tf, (data) => {
      const lines = data.split('\n');
      const row = markdown;
      const markerIdx = lines.findIndex((l) => l.trim().startsWith('## ') && l.includes('候选模型'));
      if (markerIdx === -1) return data.trimEnd() + '\n\n## 候选模型\n\n' + row + '\n';

      // Find existing table lines (starting with |) after the heading
      let firstTable = -1;
      let lastTable = -1;
      for (let i = markerIdx + 1; i < lines.length; i++) {
        if (lines[i].trim().startsWith('## ')) break;
        if (lines[i].trim().startsWith('|')) {
          if (firstTable === -1) firstTable = i;
          lastTable = i;
        }
      }
      if (lastTable !== -1) {
        lines.splice(lastTable + 1, 0, row);
        return lines.join('\n');
      }
      // No table yet: create header + row right under heading
      lines.splice(markerIdx + 1, 0, '', '| 候选名称 | 来源事件 | 已出现次数 | 能解释什么 | 是否能指导行为 | 下一步 |', '| --- | --- | --- | --- | --- | --- |', row);
      return lines.join('\n');
    });
    new Notice('已添加到「20 Models/模型孵化区.md」候选模型表格（已带溯源链接）');
  } else {
    const folder = '60 Content/Ideas';
    const base = title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
    let p = `${folder}/${base}.md`;
    let idx = 1;
    while (app.vault.getAbstractFileByPath(p)) {
      p = `${folder}/${base}-${idx++}.md`;
    }
    await ensureFolder(app, folder);
    const created = await app.vault.create(p, markdown);
    new Notice(`已创建选题草稿：${created.path}`);
    await app.workspace.getLeaf('tab').openFile(created);
  }
}

async function ensureFolder(app: App, path: string): Promise<void> {
  if (app.vault.getAbstractFileByPath(path)) return;
  try {
    await app.vault.createFolder(path);
  } catch { /* ignore */ }
}
