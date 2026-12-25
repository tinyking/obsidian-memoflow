import { Notice, TFile, type App, normalizePath } from 'obsidian';

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
};

export function extFromMime(mime: string): string {
  const clean = (mime || '').split(';')[0].trim().toLowerCase();
  return MIME_EXT[clean] || 'png';
}

/** Resolve the vault-relative folder for new attachments, honoring Obsidian's attachment folder setting. */
export function resolveAttachmentFolder(app: App, notePath: string): string {
  let folder = '';
  try {
    folder = String((app.vault as any).getConfig('attachmentFolderPath') || '').trim();
  } catch { /* fallback below */ }
  if (folder === '' || folder === '/') {
    return ''; // vault root, or parent folder logic handled below
  }
  if (folder === './' || folder.startsWith('./')) {
    const parent = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : '';
    const sub = folder.slice(2).replace(/\/$/, '');
    return sub ? normalizePath(parent ? `${parent}/${sub}` : sub) : parent;
  }
  return normalizePath(folder);
}

async function ensureFolderPath(app: App, folder: string): Promise<void> {
  if (!folder) return;
  if (app.vault.getAbstractFileByPath(folder)) return;
  try {
    await app.vault.createFolder(folder);
  } catch {
    // Folder may have been created concurrently; verify.
    if (!app.vault.getAbstractFileByPath(folder)) throw new Error(`无法创建附件目录：${folder}`);
  }
}

function safeBaseName(name: string): string {
  return name
    .replace(/\.[a-zA-Z0-9]{1,5}$/, '')
    .replace(/[\\/:*?"<>|#[\]^]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
}

export function formatTimestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Format an Obsidian-compatible markdown link (wikilink or markdown link) for an attachment file. */
export function formatAttachmentLink(app: App, file: TFile): string {
  try {
    const mdLink: string | undefined = (app.fileManager as any)?.generateMarkdownLink?.(file, '');
    if (mdLink) return mdLink;
  } catch { /* fallback */ }
  const useWiki = (() => {
    try { return Boolean((app.vault as any).getConfig('useMarkdownLinks')) === false; } catch { return true; }
  })();
  if (useWiki) return `![[${file.path}]]`;
  return `![](${encodeURI(file.path).replace(/%20/g, '%20')})`;
}

export interface SavedImage {
  file: TFile;
  link: string;
  name: string;
}

/** Save one image Blob/File into the vault following Obsidian's attachment folder settings. */
export async function saveImageBlob(app: App, blob: Blob, originalName?: string): Promise<SavedImage> {
  const ext = extFromMime(blob.type || 'image/png');
  // Resolve target note folder context from daily folder if possible
  let noteContext = 'MemoFlow/note.md';
  try {
    noteContext = (app.vault as any).getConfig('newFileLocation') === 'folder' ? `${(app.vault as any).getConfig('newFileFolderPath') || ''}/note.md` : noteContext;
  } catch { /* ignore */ }
  const folder = resolveAttachmentFolder(app, noteContext);
  await ensureFolderPath(app, folder);

  const cleanName = originalName ? safeBaseName(originalName) : '';
  const base = cleanName && !/^image$/i.test(cleanName) ? cleanName : `Pasted image ${formatTimestamp()}`;
  let candidate = `${folder ? folder + '/' : ''}${base}.${ext}`;
  let i = 1;
  while (app.vault.getAbstractFileByPath(candidate)) {
    candidate = `${folder ? folder + '/' : ''}${base}-${i++}.${ext}`;
  }
  const buf = await blob.arrayBuffer();
  const file = await app.vault.createBinary(candidate, buf);
  return { file, link: formatAttachmentLink(app, file), name: base };
}

/** Extract image files from a DataTransfer (paste or drop). Returns empty array when none present. */
export function extractImageFiles(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items && dt.items.length) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) out.push(f);
      }
    }
  }
  if (!out.length && dt.files && dt.files.length) {
    for (const f of Array.from(dt.files)) {
      if (f.type.startsWith('image/')) out.push(f);
    }
  }
  return out;
}

/** Find file referenced by a wiki embed ![[...]] or markdown image ![](...) in memo content. */
function extractImageRefs(content: string): string[] {
  const refs: string[] = [];
  const wikiRe = /!\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(content))) refs.push(m[1].trim());
  const mdRe = /!\[[^\]]*\]\(([^)]+)\)/g;
  while ((m = mdRe.exec(content))) refs.push(decodeURI(m[1].trim()));
  return refs;
}

/** Render image thumbnails (resolved via vault.getResourcePath) under an editor textarea. */
export function renderImagePreviews(
  parent: HTMLElement,
  app: App,
  content: string,
  onRemove?: (ref: string) => void,
): HTMLElement | null {
  const refs = extractImageRefs(content);
  if (!refs.length) {
    parent.style.display = 'none';
    parent.empty();
    return null;
  }
  parent.style.display = 'flex';
  parent.empty();
  for (const ref of refs) {
    const item = parent.createDiv({ cls: 'mf-img-preview-item' });
    const file = app.metadataCache.getFirstLinkpathDest(ref, '') || app.vault.getFiles().find((f) => f.path === ref || f.name === ref || f.basename === ref.replace(/\.[^.]+$/, ''));
    if (file) {
      const src = app.vault.getResourcePath(file);
      const img = item.createEl('img', { cls: 'mf-img-thumb' });
      img.setAttribute('src', src);
      img.setAttribute('alt', file.name);
      img.title = file.path;
    } else {
      const ph = item.createDiv({ cls: 'mf-img-thumb mf-img-missing', text: '🖼' });
      ph.title = `未找到图片：${ref}`;
    }
    item.createSpan({ cls: 'mf-img-name', text: ref.split('/').pop() || ref });
    if (onRemove) {
      const btn = item.createEl('button', { cls: 'mf-img-remove', text: '✕', title: '移除图片链接（不会删除附件文件）' });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onRemove(ref);
      });
    }
  }
  return parent;
}

export interface ImageSupportHandle {
  refreshPreview: () => void;
  pickImages: () => void;
}

/** Attach paste/drag-drop/file-picker image handling to a textarea with a thumbnail preview bar. */
export function bindImageSupport(
  app: App,
  ta: HTMLTextAreaElement,
  previewBar: HTMLElement,
  onContentChange: (val: string) => void,
  onUploadStart?: () => void,
  onUploadEnd?: () => void,
): ImageSupportHandle {
  const notifyInput = () => {
    onContentChange(ta.value);
    handle.refreshPreview();
  };

  const insertLinks = (links: string[]) => {
    if (!links.length) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    const before = ta.value.slice(0, start);
    const after = ta.value.slice(end);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    const insertion = `${prefix}${links.join('\n')}\n`;
    ta.value = before + insertion + after;
    ta.selectionStart = ta.selectionEnd = (before + insertion).length;
    notifyInput();
    ta.focus();
  };

  const uploadFiles = async (files: File[]) => {
    if (!files.length) return;
    onUploadStart?.();
    try {
      const links: string[] = [];
      for (const f of files) {
        const saved = await saveImageBlob(app, f, f.name);
        links.push(saved.link);
      }
      insertLinks(links);
      new Notice(`已添加 ${links.length} 张图片`);
    } catch (err) {
      new Notice('图片保存失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      onUploadEnd?.();
    }
  };

  ta.addEventListener('paste', (ev: ClipboardEvent) => {
    const files = extractImageFiles(ev.clipboardData);
    if (files.length) {
      ev.preventDefault();
      void uploadFiles(files);
    }
  });

  ta.addEventListener('dragover', (ev: DragEvent) => {
    if (ev.dataTransfer && Array.from(ev.dataTransfer.types || []).includes('Files')) {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      ta.addClass('mf-drag-over');
    }
  });
  ta.addEventListener('dragleave', () => ta.removeClass('mf-drag-over'));
  ta.addEventListener('drop', (ev: DragEvent) => {
    ta.removeClass('mf-drag-over');
    const files = extractImageFiles(ev.dataTransfer);
    if (files.length) {
      ev.preventDefault();
      void uploadFiles(files);
    }
  });

  const handle: ImageSupportHandle = {
    refreshPreview: () => {
      renderImagePreviews(previewBar, app, ta.value, (refToRemove) => {
        // Remove the line containing ![[ref]] or ![](ref)
        const escaped = refToRemove.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        ta.value = ta.value
          .split('\n')
          .filter((line) => {
            if (!line.includes(refToRemove)) return true;
            if (!line.includes('![')) return true;
            const stripped = line
              .replace(new RegExp(`!?\\[\\[[^\\]]*${escaped}[^\\]]*\\]\\]`, 'g'), '')
              .replace(new RegExp(`!\\[[^\\]]*\\]\\([^)]*\\)`, 'g'), '')
              .trim();
            return stripped !== '';
          })
          .join('\n')
          .replace(/^\n+/, '');
        notifyInput();
      });
    },
    pickImages: () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const files = input.files ? Array.from(input.files) : [];
        input.remove();
        void uploadFiles(files);
      });
      document.body.appendChild(input);
      input.click();
    },
  };
  return handle;
}
