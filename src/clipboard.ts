// Author: 语霖 · 执笔为语，心落成霖
/**
 * Multi-tier clipboard write helper for Electron/Obsidian custom views.
 * 1. Electron native clipboard (works regardless of document focus / permissions)
 * 2. navigator.clipboard.writeText
 * 3. Fallback hidden <textarea> + execCommand('copy')
 */
export async function writeClipboardText(text: string): Promise<boolean> {
  // 1. Electron clipboard via require (available in Obsidian desktop renderer)
  try {
    const req = (window as unknown as { require?: (m: string) => unknown }).require
      || (globalThis as unknown as { require?: (m: string) => unknown }).require;
    if (req) {
      const electron = req('electron') as { clipboard?: { writeText?: (s: string) => void } } | undefined;
      if (electron?.clipboard && typeof electron.clipboard.writeText === 'function') {
        electron.clipboard.writeText(text);
        return true;
      }
    }
  } catch { /* continue to next tier */ }

  // 2. Async Clipboard API
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* continue to DOM fallback */ }

  // 3. Legacy DOM copy
  try {
    const doc = document;
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
