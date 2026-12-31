import type { App, TFile } from 'obsidian';
import { setIcon } from 'obsidian';
import type { ComposerHandle } from '../nativeEditor';

interface SuggestionItem {
  file?: TFile;
  insertText: string; // e.g. "Note Name" or "Note Name|alias"
  label: string;
  sub?: string;
}

/** Parse an open wikilink trigger before cursor position. */
export function findWikiLinkQuery(text: string, cursorOffset: number): { start: number; query: string } | null {
  const before = text.slice(0, cursorOffset);
  const openIdx = before.lastIndexOf('[[');
  if (openIdx === -1) return null;
  const seg = before.slice(openIdx + 2);
  // Abort if link already closed or crossed a newline (unless intentional single-line link target)
  if (seg.includes(']') || seg.includes('\n')) return null;
  // Support alias separator '|' — query should be after '|' if user is typing alias? Keep target before '|' only
  const query = seg.split('|')[0].trim();
  return { start: openIdx, query };
}

export function rankLinkSuggestions(app: App, query: string, limit = 50): SuggestionItem[] {
  const files = app.vault.getMarkdownFiles();
  const q = query.toLowerCase().trim();
  const items: { item: SuggestionItem; score: number }[] = [];

  for (const f of files) {
    const nameLower = f.basename.toLowerCase();
    const pathLower = f.path.toLowerCase();
    let score = -1;

    if (!q) {
      score = 10;
    } else if (nameLower === q) {
      score = 120;
    } else if (nameLower.startsWith(q)) {
      score = 100 - Math.min(30, f.basename.length - q.length) * 0.3;
    } else if (nameLower.includes(q)) {
      score = 70 - nameLower.indexOf(q);
    } else if (pathLower.includes(q)) {
      score = 40;
    }

    // Alias match via metadata cache frontmatter aliases
    let matchedAlias: string | null = null;
    try {
      const cache = app.metadataCache.getFileCache(f);
      const aliases = (cache?.frontmatter as Record<string, unknown> | undefined)?.aliases
        || (cache?.frontmatter as Record<string, unknown> | undefined)?.alias;
      const arr = Array.isArray(aliases) ? aliases.map(String) : aliases ? [String(aliases)] : [];
      if (q) {
        for (const al of arr) {
          const alLow = al.toLowerCase();
          if (alLow === q || alLow.startsWith(q) || alLow.includes(q)) {
            matchedAlias = al;
            score = Math.max(score, 85);
            break;
          }
        }
      }
    } catch { /* ignore metadata errors */ }

    if (score >= 0) {
      items.push({
        item: {
          file: f,
          insertText: matchedAlias ? `${f.basename}|${matchedAlias}` : f.basename,
          label: matchedAlias ? `${f.basename} (${matchedAlias})` : f.basename,
          sub: f.parent && f.parent.path !== '/' ? f.parent.path : undefined,
        },
        score,
      });
    }
  }

  items.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label, 'zh-CN'));
  const top = items.slice(0, limit).map((x) => x.item);

  // Offer option to create/insert literal typed text when nothing matches or query is non-empty
  if (q && (top.length === 0 || top[0].label.toLowerCase() !== query.trim().toLowerCase())) {
    top.push({
      insertText: query.trim(),
      label: `直接使用「${query.trim()}」`,
      sub: '按 Enter 插入该名称作为双链',
    });
  }
  return top.slice(0, limit + 1);
}

export interface LinkSuggestController {
  refresh: () => void;
  close: () => void;
  isOpen: () => boolean;
  destroy: () => void;
}

export function attachLinkSuggest(app: App, composer: ComposerHandle, opts?: { anchorEl?: HTMLElement }): LinkSuggestController {
  let menuEl: HTMLDivElement | null = null;
  let items: SuggestionItem[] = [];
  let activeIndex = 0;
  let currentQuery: { start: number; query: string } | null = null;

  const close = () => {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
    currentQuery = null;
  };

  const positionMenu = () => {
    if (!menuEl) return;
    const el = (composer.isNative ? composer.el.closest('.mf-native-editor-shell') : composer.el) || opts?.anchorEl || composer.el;
    const rect = (el as HTMLElement).getBoundingClientRect
      ? (el as HTMLElement).getBoundingClientRect()
      : { left: 40, top: 120, bottom: 240, width: 480 };
    const menuHeight = Math.min(340, menuEl.offsetHeight || 260);
    const belowY = rect.bottom + 6;
    const aboveY = rect.top - menuHeight - 6;
    // Prefer opening above composer if there is more space below with toolbar underneath; place above input top
    let top = aboveY >= 80 ? aboveY : belowY;
    if (belowY + menuHeight > window.innerHeight - 12 && aboveY < 80) {
      top = Math.max(12, window.innerHeight - menuHeight - 12);
    }
    menuEl.style.left = `${Math.round(Math.max(12, rect.left))}px`;
    menuEl.style.top = `${Math.round(top)}px`;
    menuEl.style.width = `${Math.round(Math.min(460, Math.max(280, rect.width * 0.72)))}px`;
  };

  const applySelection = (item: SuggestionItem) => {
    if (!currentQuery) return;
    const value = composer.getValue();
    const cursor = composer.getCursorOffset();
    const openIdx = currentQuery.start;
    // Check if closing ']]' already exists right after current cursor (or cursor+alias segment)
    const rest = value.slice(cursor);
    const closeExists = rest.startsWith(']]');
    const afterPipePart = value.slice(openIdx + 2).startsWith('|') ? '' : '';
    void afterPipePart;
    const insert = item.insertText;
    // Consume any already-typed characters in the query segment up to cursor, or up to an existing closing ']]'
    let to = cursor;
    if (!closeExists && rest.startsWith(']]') === false) {
      const closeAt = value.indexOf(']]', openIdx + 2);
      // Only consume up to existing close if it belongs to this link (no intervening newline)
      if (closeAt !== -1 && closeAt < cursor) {
        // cursor already past close
      }
    }
    const replacement = closeExists ? `[[${insert}` : `[[${insert}]]`;
    composer.replaceRange(openIdx, to, replacement);
    close();
  };

  const renderMenu = () => {
    if (!currentQuery) {
      close();
      return;
    }
    items = rankLinkSuggestions(app, currentQuery.query, 40);
    activeIndex = Math.min(activeIndex, Math.max(0, items.length - 1));
    if (activeIndex < 0) activeIndex = 0;

    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.className = 'mf-link-suggest';
      // Prevent mousedown from blurring editor before click handler fires
      menuEl.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
      });
      document.body.appendChild(menuEl);
    }
    menuEl.empty();

    if (!items.length) {
      menuEl.createDiv({ cls: 'mf-link-suggest-empty', text: '没有匹配的笔记' });
    } else {
      items.forEach((item, idx) => {
        const row = menuEl!.createDiv({ cls: `mf-link-suggest-item${idx === activeIndex ? ' is-active' : ''}` });
        const ic = row.createSpan({ cls: 'mf-link-suggest-icon' });
        try { setIcon(ic, 'file-text'); } catch { ic.textContent = '🔗'; }
        const textWrap = row.createDiv({ cls: 'mf-link-suggest-text' });
        textWrap.createDiv({ cls: 'mf-link-suggest-label', text: item.label });
        if (item.sub) textWrap.createDiv({ cls: 'mf-link-suggest-sub', text: item.sub });
        row.addEventListener('mouseenter', () => {
          if (activeIndex !== idx) {
            activeIndex = idx;
            updateActiveHighlight();
          }
        });
        row.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          applySelection(item);
        });
      });
    }
    positionMenu();
    suppressForeignSuggestPopups();
  };

  /** Hide Thino / other global editor extensions' suggestion popups inside MemoFlow composer only. */
  const suppressForeignSuggestPopups = () => {
    try {
      const wrap = composer.el.closest('.mf-native-editor-shell') || composer.el.parentElement;
      const scopes: (Element | Document)[] = [];
      if (wrap) scopes.push(wrap);
      // CodeMirror tooltips may be appended to document.body or workspace container
      scopes.push(document.body);
      for (const scope of scopes) {
        const cmTips = scope.querySelectorAll<HTMLElement>('.cm-tooltip-autocomplete, .cm-tooltip');
        cmTips.forEach((el) => {
          if (menuEl && (el === menuEl || el.contains(menuEl) || menuEl.contains(el))) return;
          // Only suppress tooltips belonging to this composer OR foreign suggestion lists
          const belongsHere = wrap ? wrap.contains(el) || el.closest('.mf-root') != null || el.closest('.mf-modal') != null : false;
          if (belongsHere) {
            el.style.display = 'none';
            el.setAttribute('data-mf-suppressed', '1');
          }
        });
      }
    } catch { /* ignore */ }
  };

  const updateActiveHighlight = () => {
    if (!menuEl) return;
    const rows = menuEl.querySelectorAll('.mf-link-suggest-item');
    rows.forEach((r, i) => {
      r.toggleClass('is-active', i === activeIndex);
      if (i === activeIndex) {
        try { (r as HTMLElement).scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ }
      }
    });
  };

  const refresh = () => {
    try {
      const val = composer.getValue();
      const cur = composer.getCursorOffset();
      const q = findWikiLinkQuery(val, cur);
      if (!q) {
        // Restore any previously suppressed editor tooltips once user leaves [[ ... context
        document.querySelectorAll<HTMLElement>('[data-mf-suppressed="1"]').forEach((el) => {
          el.style.display = '';
          el.removeAttribute('data-mf-suppressed');
        });
        close();
        return;
      }
      const isSame = currentQuery && currentQuery.start === q.start;
      currentQuery = q;
      if (!isSame) activeIndex = 0;
      renderMenu();
    } catch {
      close();
    }
  };

  // Listen on input events (CodeMirror contentDOM is contenteditable so fires 'input')
  const onInput = () => refresh();
  composer.el.addEventListener('input', onInput);

  const onKeyDownCapture = (ev: KeyboardEvent) => {
    if (!menuEl || !currentQuery) return;
    const target = ev.target as Node | null;
    const active = document.activeElement;
    const containsTarget = (target && composer.el.contains(target)) || target === composer.el;
    const containsActive = (active && composer.el.contains(active)) || active === composer.el;
    // Also check wrapper contains active (CodeMirror sometimes focuses cm-editor root)
    const wrap = composer.el.closest('.mf-native-editor-shell');
    const inWrap = !!(wrap && ((target && wrap.contains(target)) || (active && wrap.contains(active))));
    if (!containsTarget && !containsActive && !inWrap) return;

    if (ev.key === 'ArrowDown' || (ev.ctrlKey && ev.key === 'n')) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (items.length) {
        activeIndex = (activeIndex + 1) % items.length;
        updateActiveHighlight();
      }
    } else if (ev.key === 'ArrowUp' || (ev.ctrlKey && ev.key === 'p')) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (items.length) {
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        updateActiveHighlight();
      }
    } else if (ev.key === 'Enter' || ev.key === 'Tab') {
      // Do not hijack Cmd/Ctrl+Enter (should save the memo directly)
      if (ev.metaKey || ev.ctrlKey) {
        close();
        return;
      }
      if (items[activeIndex]) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        applySelection(items[activeIndex]);
      } else {
        close();
      }
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
    } else if (ev.key === ']') {
      // Typing closing bracket closes link -> close menu on next refresh
      setTimeout(refresh, 0);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      setTimeout(refresh, 0);
    }
  };
  document.addEventListener('keydown', onKeyDownCapture, true);

  const onDocClick = (ev: MouseEvent) => {
    if (!menuEl) return;
    const t = ev.target as Node | null;
    if (!t) return;
    if (menuEl.contains(t)) return;
    if (composer.el.contains(t) || composer.el === t) return;
    close();
  };
  document.addEventListener('mousedown', onDocClick, true);

  // Fallback polling for programmatic value changes (e.g. toolbar button inserted "[[" via replaceSelection).
  // Only enabled in real browsers with active element support.
  const canPoll = typeof setInterval === 'function' && typeof document !== 'undefined';
  const rawTimer = canPoll ? setInterval(() => {
    // Only refresh when editor has focus and value/cursor context has an open link
    const wrap = typeof composer.el.closest === 'function' ? composer.el.closest('.mf-native-editor-shell') : null;
    const active = document.activeElement;
    const hasFocus = !!(wrap && active && wrap.contains(active)) || active === composer.el;
    if (!hasFocus) {
      if (menuEl) close();
      return;
    }
    if (currentQuery || findWikiLinkQuery(composer.getValue(), composer.getCursorOffset())) refresh();
  }, 250) : null;
  // In Node test environments, do not keep the event loop alive
  if (rawTimer && typeof (rawTimer as unknown as { unref?: () => void }).unref === 'function') {
    (rawTimer as unknown as { unref: () => void }).unref();
  }
  const timer: unknown = rawTimer;

  // Suppress CodeMirror autocomplete tooltips immediately as soon as they appear inside this composer
  let observer: MutationObserver | null = null;
  try {
    if (typeof MutationObserver !== 'undefined') {
      const rootToWatch = composer.el.closest('.mf-native-editor-shell') || composer.el;
      observer = new MutationObserver(() => {
        if (menuEl) suppressForeignSuggestPopups();
      });
      observer.observe(rootToWatch, { childList: true, subtree: true });
    }
  } catch { observer = null; }

  return {
    refresh,
    close,
    isOpen: () => !!menuEl,
    destroy: () => {
      if (observer) { try { observer.disconnect(); } catch { /* ignore */ } }
      document.querySelectorAll<HTMLElement>('[data-mf-suppressed="1"]').forEach((el) => {
        el.style.display = '';
        el.removeAttribute('data-mf-suppressed');
      });
      if (timer !== null) (globalThis as unknown as { clearInterval: (t: unknown) => void }).clearInterval(timer);
      composer.el.removeEventListener('input', onInput);
      document.removeEventListener('keydown', onKeyDownCapture, true);
      document.removeEventListener('mousedown', onDocClick, true);
      close();
    },
  };
}
