import type { App, TFile } from 'obsidian';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|tiff?)$/i;

export function isImageFilename(name: string): boolean {
  return IMAGE_EXT.test(name.split(/[?#]/)[0]);
}

/** Resolve a wiki link / markdown link target to an image TFile in the vault. */
export function resolveImageFile(app: App, ref: string, sourcePath = ''): TFile | null {
  const raw = decodeURIComponent(String(ref || '').trim()).replace(/^<|>$/g, '');
  if (!raw) return null;
  const clean = raw.split(/[|#]/)[0].trim();
  if (!clean) return null;

  let found: TFile | null = null;
  try {
    found = app.metadataCache.getFirstLinkpathDest(clean, sourcePath) || null;
  } catch {
    found = null;
  }
  if (found && !isImageFilename(found.name)) return null;
  if (found) return found;

  const byPath = app.vault.getAbstractFileByPath(clean);
  if (byPath && 'extension' in byPath && isImageFilename(byPath.name)) return byPath as TFile;

  const base = clean.replace(/\.[^.]+$/, '');
  const all = app.vault.getFiles();
  return (
    all.find((f) => isImageFilename(f.name) && (f.path === clean || f.name === clean)) ||
    all.find((f) => isImageFilename(f.name) && f.basename === base) ||
    null
  );
}

/**
 * Obsidian's MarkdownRenderer turns `![[image.png]]` into an `.internal-embed`
 * placeholder that does not always load its <img> inside detached/custom views.
 * Replace those placeholders (and unresolved markdown images) with real <img>
 * elements using vault.getResourcePath(), which is the same API used by the
 * composer's thumbnail preview bar.
 */
export function hydrateCardImages(app: App, root: HTMLElement, sourcePath = ''): void {
  const embeds = Array.from(root.querySelectorAll<HTMLElement>('.internal-embed, .image-embed'));
  for (const el of embeds) {
    const ref =
      el.getAttribute('src') ||
      el.getAttribute('data-src') ||
      el.getAttribute('alt') ||
      (el.textContent || '').trim();
    if (!ref || !isImageFilename(ref)) continue;
    const file = resolveImageFile(app, ref, sourcePath);
    if (!file) continue;
    const src = app.vault.getResourcePath(file);
    if (!src) continue;

    const img = document.createElement('img');
    img.className = 'mf-card-image';
    img.setAttribute('src', src);
    img.setAttribute('alt', file.name);
    img.setAttribute('data-mf-image', file.path);
    el.empty();
    el.appendChild(img);
    el.addClass('mf-image-embed-loaded');
  }

  // Also fix standard markdown image syntax ![...](...) whose src is left blank
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('img'));
  for (const img of imgs) {
    if (img.getAttribute('src')) continue;
    const raw = img.getAttribute('data-src') || img.getAttribute('alt') || '';
    const file = resolveImageFile(app, raw, sourcePath);
    if (file) {
      img.setAttribute('src', app.vault.getResourcePath(file));
    }
  }
}

/** Extract distinct image references from a markdown string in document order. */
export function extractImageRefsFromMarkdown(content: string): string[] {
  const refs: string[] = [];
  const re = /!\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]|!\[[^\]]*\]\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const ref = (m[1] || m[2] || '').trim();
    if (ref && isImageFilename(ref) && !refs.includes(ref)) refs.push(ref);
  }
  return refs;
}
