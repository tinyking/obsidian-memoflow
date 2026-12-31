import { App, Component, editorLivePreviewField, TFile } from 'obsidian';
import { bindImageSupport } from './attachments';
import { attachLinkSuggest, type LinkSuggestController } from './ui/linkSuggest';

/**
 * MemoFlow Composer — wraps Obsidian's own native CodeMirror MarkdownEditor.
 *
 * Mounts Obsidian's internal editor in its native Live Preview mode so users get
 * the exact same behavior as the main note editor (left pane):
 *  - Native Cmd/Ctrl+V image paste into the configured attachment folder
 *  - Native Live Preview (image links render as inline images when cursor leaves them)
 *  - Native cursor/selection handling, IME composition, undo/redo (Cmd+Z)
 *
 * Falls back to a plain <textarea> (with image paste support) if the internal API changes.
 */

export interface ComposerHandle {
  /** Focusable element (CodeMirror contentDOM or textarea). */
  el: HTMLElement;
  getValue: () => string;
  setValue: (v: string) => void;
  clear: () => void;
  focus: () => void;
  /** Insert text at current cursor position (or selection start). */
  insertText: (text: string) => void;
  /** Current cursor offset in plain text (0-based). */
  getCursorOffset: () => number;
  /** Replace text in [from, to) with insert and place cursor after it. */
  replaceRange: (from: number, to: number, insert: string) => void;
  focusEditorEnd: () => void;
  destroy: () => void;
  isNative: boolean;
}

type NativeEditorInstance = {
  get: () => string;
  set: (v: string, focus?: boolean) => void;
  editorSuggest?: unknown;
  editor?: {
    replaceSelection: (text: string) => void;
    focus?: () => void;
  };
  owner?: Record<string, unknown>;
  cm?: {
    state: {
      doc: { length: number; toString?: () => string };
      selection?: { main: { head: number; anchor: number } };
      field?: (f: unknown, defaultVal?: unknown) => unknown;
    };
    dispatch: (tr: unknown) => void;
    posAtCoords?: (coords: { x: number; y: number }) => number | null;
    coordsAtPos?: (pos: number) => { left: number; right: number; top: number; bottom: number } | null;
    focus?: () => void;
    dom?: HTMLElement;
    contentDOM?: HTMLElement;
  };
  toggleSource?: () => void;
  destroy?: () => void;
};

interface MarkdownEditorCtor {
  new (app: App, containerEl: HTMLElement, owner: Record<string, unknown>): NativeEditorInstance;
}

let cachedCtor: MarkdownEditorCtor | null | undefined;

/**
 * Resolve Obsidian's internal MarkdownEditor constructor via the markdown embed registry,
 * the same verified mechanism Thino uses.
 */
function resolveMarkdownEditorCtor(app: App): MarkdownEditorCtor | null {
  if (cachedCtor) return cachedCtor;
  try {
    const reg = (app as unknown as { embedRegistry?: Record<string, unknown> }).embedRegistry as
      | { embedByExtension?: Record<string, unknown> }
      | undefined;
    const factory = reg?.embedByExtension?.md as
      | ((ctx: { app: App; containerEl: HTMLElement }, file: unknown, subpath: string) => {
          editable?: boolean;
          set?: (v: string) => void;
          showEditor?: () => void;
          editMode?: { constructor?: unknown } | null;
          unload?: () => void;
        })
      | undefined;
    if (!factory) return null;
    const probeContainer = document.createElement('div');
    const probe = factory({ app, containerEl: probeContainer }, null, '');
    try {
      probe.editable = true;
      probe.set?.('');
      probe.showEditor?.();
      if (!probe.editMode) return null;
      // Walk prototype chain to find the base editor class whose constructor takes (app, containerEl, owner)
      // and does not write to a real file: Thino uses Object.getPrototypeOf(Object.getPrototypeOf(editMode)).constructor
      // i.e. two prototypes up. We verify it has get/set and is not the file-bound embed editMode itself.
      let proto: Record<string, unknown> | null = Object.getPrototypeOf(probe.editMode) as Record<string, unknown> | null;
      const editModeCtor = proto?.constructor;
      // Step up twice: editMode is subclass (DV, 1-arg ctor), parent is base editor ($v, 3-arg ctor).
      const parentProto = Object.getPrototypeOf(probe.editMode) as Record<string, unknown> | null;
      void proto;
      void editModeCtor;
      const candidate = parentProto ? Object.getPrototypeOf(parentProto)?.constructor : null;
      if (typeof candidate === 'function' && parentProto && typeof parentProto.get === 'function' && typeof parentProto.set === 'function') {
        cachedCtor = candidate as MarkdownEditorCtor;
        return cachedCtor;
      }
      return null;
    } finally {
      try { probe.unload?.(); } catch { /* ignore probe cleanup */ }
      probeContainer.remove();
    }
  } catch {
    return null;
  }
}

export interface NativeComposerOptions {
  placeholder: string;
  initialValue?: string;
  cls?: string;
  onChange?: (value: string) => void;
  onModEnter?: () => void;
  rows?: number;
}

export function mountComposer(
  app: App,
  host: Component,
  parent: HTMLElement,
  opts: NativeComposerOptions,
): ComposerHandle {
  const Ctor = resolveMarkdownEditorCtor(app);

  if (Ctor) {
    try {
      // Pass a clean staging div so MarkdownEditor builds its own native DOM hierarchy
      // (markdown-source-view.mod-cm6 -> cm-scroller -> .cm-editor).
      const staging = document.createElement('div');
      parent.appendChild(staging);

      const refFile: TFile | null = app.vault.getMarkdownFiles()[0] || null;
      let instance: NativeEditorInstance | null = null;
      let ready = false;
      let syncPhPlaceholder: () => void = () => {};

      class ComposerEditor extends Ctor {
        updateBottomPadding(): void { /* keep inline composer compact */ }
        onUpdate(changeSet: unknown, update: unknown): void {
          const base = Object.getPrototypeOf(ComposerEditor.prototype) as unknown as { onUpdate?: (cs: unknown, u: unknown) => void };
          if (base && typeof base.onUpdate === 'function') {
            try { base.onUpdate.call(this, changeSet, update); } catch { /* ignore base hook errors */ }
          }
          if (ready && instance) {
            try { opts.onChange?.(instance.get()); } catch { /* ignore */ }
            try { syncPhPlaceholder(); } catch { /* ignore */ }
          }
        }
      }

      const owner: Record<string, unknown> = {
        app,
        editorEl: null, // will be set to instance.editorEl by MarkdownEditor itself
        showSearch: () => {},
        toggleMode: () => {},
        syncScroll: () => {},
        onMarkdownScroll: () => {},
        saveImmediately: () => {},
        onMarkdownFold: () => {},
        save: () => {},
        getMode: () => 'source',
        getViewType: () => 'markdown',
        handlePaste: () => false,
        handleDrop: () => false,
        id: 'memoflow-composer-' + Math.random().toString(36).slice(2, 8),
        scroll: 0,
        editMode: null,
        get file(): TFile | null { return refFile; },
        get path(): string { return refFile ? refFile.path : ''; },
      };

      instance = new ComposerEditor(app, staging, owner);

      // Isolate this MemoFlow composer instance from Obsidian's global editorSuggest
      // (native `[[` link popup, slash-command suggest, third-party EditorSuggest popups).
      // We ONLY replace the instance field on this composer — app.workspace.editorSuggest
      // and other plugins (Thino, main note editor, etc.) remain completely untouched.
      try {
        const noopSuggest = {
          trigger: () => {},
          close: () => {},
          reposition: () => {},
          setCurrentSuggest: () => {},
          isShowingSuggestion: () => false,
          addSuggest: () => {},
          removeSuggest: () => {},
          suggests: [],
          currentSuggest: null,
        };
        instance.editorSuggest = noopSuggest;
      } catch { /* ignore if internal shape changes */ }
      let attachedViaHost = false;
      const hostComp = host as unknown as { addChild?: (c: unknown) => unknown; removeChild?: (c: unknown) => void };
      if (typeof hostComp.addChild === 'function') {
        try {
          hostComp.addChild(instance);
          attachedViaHost = true;
        } catch { attachedViaHost = false; }
      }
      if (!attachedViaHost) {
        try {
          const raw = instance as unknown as { load?: () => void; onload?: () => void };
          if (typeof raw.load === 'function') raw.load();
          else if (typeof raw.onload === 'function') raw.onload();
        } catch { /* continue even if lifecycle hook missing */ }
      }
      if (!owner.editorEl && (instance as unknown as Record<string, unknown>).editorEl) {
        owner.editorEl = (instance as unknown as Record<string, unknown>).editorEl;
      }
      owner.editMode = instance;
      if (instance.owner) instance.owner.editor = instance.editor;

      const initial = opts.initialValue ?? '';
      instance.set(initial, false);
      ready = true;
      opts.onChange?.(instance.get());

      const cm = instance.cm;
      // Move the native root element (cm.dom.parentElement) into our parent wrapper
      const rootEl: HTMLElement | null = (cm?.dom?.parentElement as HTMLElement | undefined) || staging.firstElementChild as HTMLElement | null;
      const wrap = parent.createDiv({ cls: 'mf-native-editor-shell' });
      if (opts.placeholder) {
        const ph = wrap.createDiv({ cls: 'mf-native-placeholder-overlay', text: opts.placeholder });
        const syncPh = () => {
          try { ph.style.display = !instance?.get?.().trim() ? 'block' : 'none'; } catch { ph.style.display = 'block'; }
        };
        wrap.setAttribute('data-mf-sync-ph', '');
        syncPhPlaceholder = syncPh;
        syncPh();
      }
      if (rootEl) wrap.appendChild(rootEl);
      if (staging.parentElement === parent) staging.remove();

      // Enable Live Preview so image links render inline like the main editor
      if (cm) {
        try {
          if (cm.state.field && cm.state.field(editorLivePreviewField as unknown as never, false) === false) {
            instance.toggleSource?.();
          }
        } catch { /* default mode */ }
        // Put cursor at end of restored draft without stealing focus
        try {
          if (initial && cm.dispatch) cm.dispatch({ selection: { anchor: cm.state.doc.length } });
        } catch { /* ignore */ }
      }

      const contentEl = (cm?.contentDOM as HTMLElement) || (cm?.dom as HTMLElement) || wrap;
      if (opts.cls) contentEl.addClass(...opts.cls.split(/\s+/).filter(Boolean));

      // Mark this composer shell so document-level capture handler can target it safely
      wrap.setAttribute('data-mf-composer', '1');

      // Mod+Enter save — capture phase on wrapper
      wrap.addEventListener('keydown', (ev: KeyboardEvent) => {
        if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && (ev.key === 'Enter' || ev.code === 'Enter' || ev.keyCode === 13)) {
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          opts.onModEnter?.();
        }
      }, true);

      // Document-level capture fallback: CodeMirror / Obsidian hotkeys may intercept events
      // before they reach our wrapper. Intercept Mod+Enter at document capture when focus is inside us.
      const docKeyHandler = (ev: KeyboardEvent) => {
        if (!((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey)) return;
        if (ev.key !== 'Enter' && ev.code !== 'Enter' && ev.keyCode !== 13) return;
        const target = ev.target as Node | null;
        const active = document.activeElement;
        const insideTarget = !!(target && typeof wrap.contains === 'function' && wrap.contains(target));
        const insideActive = !!(active && typeof wrap.contains === 'function' && wrap.contains(active));
        if (!insideTarget && !insideActive) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        opts.onModEnter?.();
      };
      document.addEventListener('keydown', docKeyHandler, true);

      // Clean up document listener when composer is destroyed
      const origDestroyWrap = wrap;
      const origHandleDestroyCleanup = () => {
        try { document.removeEventListener('keydown', docKeyHandler, true); } catch { /* ignore */ }
        origDestroyWrap.remove();
      };
      // Store cleanup hook on the element for destroy()
      (wrap as unknown as { _mfCleanupKey?: () => void })._mfCleanupKey = origHandleDestroyCleanup;

      // Click anywhere in the composer box (including empty space below the prompt text):
      // place the cursor at the clicked text position, or at the end of the document for blank areas.
      const placeCursorAtCoords = (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        const hasClosest = !!target && typeof target.closest === 'function';
        if (hasClosest && target!.closest('button, a, img, .image-embed')) return;
        // If user clicked directly on an existing character inside a line, let CodeMirror handle it natively
        const onLine = hasClosest && !!target!.closest('.cm-line');
        try {
          let pos: number | null = null;
          if (cm?.posAtCoords) pos = cm.posAtCoords({ x: ev.clientX, y: ev.clientY });
          if (pos === null && cm?.state?.doc) pos = cm.state.doc.length;
          if (cm && typeof pos === 'number') {
            cm.dispatch({ selection: { anchor: pos } });
          }
        } catch { /* fallback to focus end */ }
        try {
          if (cm?.contentDOM) cm.contentDOM.focus();
          else cm?.focus?.();
          instance?.editor?.focus?.();
        } catch { /* ignore */ }
        if (!onLine) ev.preventDefault();
      };
      wrap.addEventListener('click', placeCursorAtCoords);
      wrap.addEventListener('mousedown', (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        const cls = target?.classList;
        // Only intercept clicks on blank shell/scroller areas, not on actual text lines
        if (target === wrap || (cls && typeof cls.contains === 'function' && (cls.contains('cm-scroller') || cls.contains('markdown-source-view')))) {
          ev.preventDefault();
          placeCursorAtCoords(ev);
        }
      });
      // Also allow clicking blank padding of the outer editor card (above/below composer, outside toolbar)
      try {
        const outerCard = typeof parent.closest === 'function' ? (parent.closest('.mf-editor-card') as HTMLElement | null) : null;
        if (outerCard && typeof outerCard.addEventListener === 'function') {
          outerCard.addEventListener('click', (ev: MouseEvent) => {
            const target = ev.target as HTMLElement | null;
            if (!target) return;
            const matches = (sel: string) => typeof target.closest === 'function' && !!target.closest(sel);
            if (matches('.mf-editor-toolbar, .mf-editor-right, button, select')) return;
            if (matches('.mf-native-editor-shell') && matches('.cm-line')) return;
            placeCursorAtCoords(ev);
          });
        }
      } catch { /* ignore optional outer-card click delegation */ }

      const handle: ComposerHandle = {
        el: contentEl,
        isNative: true,
        getValue: () => {
          try { return instance?.get?.() ?? ''; } catch { return ''; }
        },
        setValue: (v: string) => {
          try { instance?.set?.(v ?? '', false); } catch { /* ignore */ }
          syncPhPlaceholder();
          opts.onChange?.(v ?? '');
        },
        clear: () => {
          try { instance?.set?.('', false); } catch { /* ignore */ }
          syncPhPlaceholder();
          opts.onChange?.('');
        },
        focus: () => {
          try {
            if (cm?.contentDOM) cm.contentDOM.focus();
            else instance?.editor?.focus?.();
          } catch { /* ignore */ }
        },
        focusEditorEnd: () => {
          try {
            if (cm && cm.dispatch) {
              cm.dispatch({ selection: { anchor: cm.state.doc.length } });
              cm.contentDOM?.focus?.();
            } else {
              instance?.editor?.focus?.();
            }
          } catch { /* ignore */ }
        },
        insertText: (text: string) => {
          try {
            instance?.editor?.replaceSelection(text);
            opts.onChange?.(handle.getValue());
          } catch {
            const cur = handle.getValue();
            handle.setValue(cur ? `${cur} ${text}` : text);
          }
        },
        getCursorOffset: () => {
          try {
            const head = cm?.state?.selection?.main?.head;
            if (typeof head === 'number') return head;
          } catch { /* ignore */ }
          return handle.getValue().length;
        },
        replaceRange: (from: number, to: number, insert: string) => {
          const cur = handle.getValue();
          const safeFrom = Math.max(0, Math.min(cur.length, from));
          const safeTo = Math.max(safeFrom, Math.min(cur.length, to));
          try {
            if (cm && cm.dispatch) {
              cm.dispatch({
                changes: { from: safeFrom, to: safeTo, insert },
                selection: { anchor: safeFrom + insert.length },
              });
              cm.contentDOM?.focus?.();
            } else {
              const next = cur.slice(0, safeFrom) + insert + cur.slice(safeTo);
              instance?.set?.(next, false);
              const head = safeFrom + insert.length;
              cm?.dispatch?.({ selection: { anchor: head } });
            }
          } catch {
            handle.setValue(cur.slice(0, safeFrom) + insert + cur.slice(safeTo));
          }
          syncPhPlaceholder();
          opts.onChange?.(handle.getValue());
        },
        destroy: () => {
          try {
            const cleanup = (wrap as unknown as { _mfCleanupKey?: () => void })._mfCleanupKey;
            if (typeof cleanup === 'function') cleanup();
          } catch { /* ignore */ }
          try {
            instance?.destroy?.();
          } catch { /* ignore */ }
          try {
            if (instance) {
              if (attachedViaHost && typeof hostComp.removeChild === 'function') hostComp.removeChild(instance);
              else {
                const raw = instance as unknown as { unload?: () => void; onunload?: () => void };
                if (typeof raw.unload === 'function') raw.unload();
                else if (typeof raw.onunload === 'function') raw.onunload();
              }
            }
          } catch { /* ignore */ }
          wrap.remove();
          staging.remove();
          try { linkSuggest?.destroy(); } catch { /* ignore */ }
        },
      };
      let linkSuggest: LinkSuggestController | null = null;
      try { linkSuggest = attachLinkSuggest(app, handle); } catch { /* ignore */ }
      return handle;
    } catch (err) {
      console.warn('[MemoFlow] Native editor mount failed, falling back to textarea:', err);
    }
  }

  // Fallback: standard textarea with image paste support
  const ta = parent.createEl('textarea', {
    cls: (opts.cls || '') + ' mf-editor-textarea mf-fallback-textarea',
    placeholder: opts.placeholder,
  });
  ta.value = opts.initialValue ?? '';
  ta.rows = opts.rows ?? 4;
  const previewBar = parent.createDiv({ cls: 'mf-img-previews' });
  previewBar.style.display = ta.value.includes('![') ? '' : 'none';

  const imgSupport = bindImageSupport(app, ta, previewBar, (val) => opts.onChange?.(val));
  imgSupport.refreshPreview();
  previewBar.style.display = ta.value.includes('![') ? '' : 'none';

  ta.addEventListener('input', () => {
    opts.onChange?.(ta.value);
    previewBar.style.display = ta.value.includes('![') ? '' : 'none';
  });
  ta.addEventListener('keydown', (ev: KeyboardEvent) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
      ev.preventDefault();
      opts.onModEnter?.();
    }
  });

  const handle: ComposerHandle = {
    el: ta,
    isNative: false,
    getValue: () => ta.value,
    setValue: (v: string) => {
      ta.value = v ?? '';
      imgSupport.refreshPreview();
      previewBar.style.display = ta.value.includes('![') ? '' : 'none';
      opts.onChange?.(ta.value);
    },
    clear: () => {
      ta.value = '';
      imgSupport.refreshPreview();
      previewBar.style.display = 'none';
      opts.onChange?.('');
    },
    focus: () => ta.focus(),
    focusEditorEnd: () => {
      ta.focus();
      try { ta.selectionStart = ta.selectionEnd = ta.value.length; } catch { /* ignore */ }
    },
    insertText: (text: string) => {
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
      try { ta.selectionStart = ta.selectionEnd = start + text.length; } catch { /* ignore */ }
      opts.onChange?.(ta.value);
    },
    getCursorOffset: () => {
      try { return ta.selectionStart ?? ta.value.length; } catch { return ta.value.length; }
    },
    replaceRange: (from: number, to: number, insert: string) => {
      const safeFrom = Math.max(0, Math.min(ta.value.length, from));
      const safeTo = Math.max(safeFrom, Math.min(ta.value.length, to));
      ta.value = ta.value.slice(0, safeFrom) + insert + ta.value.slice(safeTo);
      try { ta.selectionStart = ta.selectionEnd = safeFrom + insert.length; } catch { /* ignore */ }
      ta.focus();
      opts.onChange?.(ta.value);
    },
    destroy: () => {
      try { linkSuggest?.destroy(); } catch { /* ignore */ }
      ta.remove();
      previewBar.remove();
    },
  };
  let linkSuggest: LinkSuggestController | null = null;
  try { linkSuggest = attachLinkSuggest(app, handle); } catch { /* ignore */ }
  return handle;
}
