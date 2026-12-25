import type { Memo } from './types';
import { computeTimestamp, extractDateFromName, pad2 } from './dateUtil';

const TIME_RE = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function leadingWidth(ws: string): number {
  let w = 0;
  for (const ch of ws) w += ch === '\t' ? 4 : 1;
  return w;
}

/** Extract #tags excluding code blocks and inline backtick spans. */
export function extractTags(text: string): string[] {
  const withoutCode = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const tags = new Set<string>();
  // Match #tag not preceded by word char (to avoid hex colors like #ffffff partially) and allow unicode
  const re = /(?:^|[\s,，、;；:：(|（【\[])(#([^\s#,，。；：！？!?()[\]{}"'`<>|/\\]+))/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withoutCode)) !== null) {
    const t = m[2].trim();
    if (!t || /^[0-9a-fA-F]{3,8}$/.test(t) && /[0-9]/.test(t) && !/[a-zA-Z\u4e00-\u9fa5]/.test(t) && t.length <= 8) {
      // likely hex color; only skip if pure hex letters+digits
      if (/^[0-9a-fA-F]+$/.test(t)) continue;
    }
    if (/^\d+$/.test(t)) continue; // pure number like #1 maybe order, still skip for tag list cleanliness? keep? -> skip pure digits
    if (t) tags.add(t);
  }
  return Array.from(tags);
}

export function extractLinks(text: string): string[] {
  const out = new Set<string>();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1].trim()) out.add(m[1].trim());
  }
  return Array.from(out);
}

export function hashString(str: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x12345678;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export interface ParseOptions {
  pinTag: string;
  archiveTag: string;
  trashFolder?: string;
  /** Only parse memo-looking list items (time prefix or tag/checkbox) vs all top-level list items. */
  strict?: boolean;
  fileMtime?: number;
  fileCtime?: number;
  inTrash?: boolean;
}

function detectTask(text: string): Memo['task'] {
  if (/^\s*\[[xX]\]\s*/.test(text) || /^-?\s*\[[xX]\]/.test(text)) return 'done';
  if (/^\s*\[\s\]\s*/.test(text)) return 'todo';
  return 'none';
}

/**
 * Parse a markdown document into memo blocks.
 * A memo block starts at a top-level (no leading whitespace, or indent smaller than base) list item.
 * Continuation lines belong to it if:
 *   - blank line (kept if followed by indented lines belonging to same block)
 *   - indented more than the list marker's indent
 * A top-level non-list line (heading, paragraph) ends the current memo block (blank lines at tail are trimmed).
 */
export function parseMarkdownMemos(content: string, filePath: string, opts: ParseOptions): Memo[] {
  const lines = content.split('\n');
  const fileName = filePath.split('/').pop() || filePath;
  const baseName = fileName.replace(/\.md$/i, '');
  const dateStr = extractDateFromName(baseName) || extractDateFromName(filePath) || '';
  const mtime = opts.fileMtime ?? Date.now();
  const memos: Memo[] = [];

  let cur: { startLine: number; lines: string[]; baseIndent: number; firstContent: string } | null = null;

  const flush = (endLine: number) => {
    if (!cur) return;
    // trim trailing blank lines from block range
    let realEnd = endLine;
    while (cur.lines.length > 0 && cur.lines[cur.lines.length - 1].trim() === '') {
      cur.lines.pop();
      realEnd--;
    }
    if (cur.lines.length === 0) {
      cur = null;
      return;
    }
    const rawBlock = cur.lines.join('\n');
    const cleaned = cleanBlock(cur.lines, opts);
    const bodyText = cleaned.body;
    if (!bodyText.trim() && cleaned.task === 'none') {
      cur = null;
      return;
    }
    const tags = extractTags(bodyText);
    const links = extractLinks(bodyText);
    const pinned = new RegExp(`(^|\\s)#${escapeRegExp(opts.pinTag)}(?=\\s|$)`).test(rawBlock) || rawBlock.includes('📌');
    const archived = new RegExp(`(^|\\s)#${escapeRegExp(opts.archiveTag)}(?=\\s|$)`).test(rawBlock);
    const ts = computeTimestamp(dateStr, cleaned.time, mtime);
    const fallbackDate = new Date(ts);
    const effectiveDate = dateStr || `${fallbackDate.getFullYear()}-${pad2(fallbackDate.getMonth() + 1)}-${pad2(fallbackDate.getDate())}`;
    memos.push({
      id: hashString(`${filePath}:${cur.startLine}:${cleaned.time}`),
      path: filePath,
      fileName: baseName,
      startLine: cur.startLine,
      endLine: realEnd,
      rawBlock,
      content: bodyText,
      time: cleaned.time,
      timestamp: ts,
      dateStr: effectiveDate,
      tags,
      links,
      task: cleaned.task,
      pinned,
      archived,
      inTrash: !!opts.inTrash,
    });
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lm = LIST_RE.exec(line);
    if (lm) {
      const indent = leadingWidth(lm[1]);
      const markerRest = lm[3];
      if (!cur) {
        const timeM = TIME_RE.exec(markerRest);
        if (opts.strict && !timeM && !/^\[[ xX]\]/.test(markerRest)) {
          continue;
        }
        cur = { startLine: i, lines: [line], baseIndent: indent, firstContent: markerRest };
        continue;
      }
      if (indent <= cur.baseIndent) {
        flush(i - 1);
        const timeM = TIME_RE.exec(markerRest);
        if (opts.strict && !timeM && !/^\[[ xX]\]/.test(markerRest)) {
          continue;
        }
        cur = { startLine: i, lines: [line], baseIndent: indent, firstContent: markerRest };
        continue;
      }
      // deeper nested list item -> belongs to current block
      cur.lines.push(line);
      continue;
    }

    if (!cur) continue;
    if (line.trim() === '') {
      // keep potential internal blank line; trailing ones trimmed on flush
      cur.lines.push(line);
      continue;
    }
    const lw = leadingWidth(line.match(/^[ \t]*/)?.[0] || '');
    // continuation requires indentation beyond baseIndent (or blockquote / heading inside memo indented)
    if (lw > cur.baseIndent) {
      cur.lines.push(line);
    } else {
      flush(i - 1);
      i--; // reprocess non-indented line outside cur
    }
  }
  flush(lines.length - 1);
  return memos;
}

export function cleanBlock(lines: string[], opts: Pick<ParseOptions, 'pinTag' | 'archiveTag'>): { body: string; time: string; task: Memo['task'] } {
  if (lines.length === 0) return { body: '', time: '', task: 'none' };
  const first = LIST_RE.exec(lines[0]);
  let rest = first ? first[3] : lines[0];
  let time = '';
  const tm = TIME_RE.exec(rest);
  if (tm) {
    time = tm[1].length === 5 ? tm[1] : tm[1].slice(0, 5);
    rest = rest.slice(tm[0].length);
  }
  // Remove trailing redundant time tag like -> HH:mm if present? keep original unless explicit trailing marker
  rest = rest.replace(/\s*<!--\s*mf:(\d+)\s*-->\s*$/, '').trimEnd();

  // Strip list indent from continuation lines based on first marker indent + 2
  const baseIndent = first ? first[1].length + 2 : 0;
  const cont: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') {
      cont.push('');
      continue;
    }
    // strip up to baseIndent spaces, converting tabs to 2 spaces width
    let col = 0;
    let idx = 0;
    while (idx < l.length && col < baseIndent && (l[idx] === ' ' || l[idx] === '\t')) {
      col += l[idx] === '\t' ? 2 : 1;
      idx++;
    }
    cont.push(l.slice(idx));
  }
  // trim leading/trailing blank lines in cont
  while (cont.length && cont[0] === '') cont.shift();
  while (cont.length && cont[cont.length - 1] === '') cont.pop();

  const full = [rest, ...cont].join('\n').trim();
  const task = detectTask(full);
  const body = full
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\[[ xX]\]\s*/i, '')
    .replace(new RegExp(`(^|\\s)#${escapeRegExp(opts.pinTag)}(?=\\s|$)`, 'g'), '$1')
    .replace(new RegExp(`(^|\\s)#${escapeRegExp(opts.archiveTag)}(?=\\s|$)`, 'g'), '$1')
    .replace(/^\s*📌\s*/, '')
    .replace(/\s{2,}/g, (s) => (s.includes('\n') ? s : ' '))
    .replace(/[ \t]+\n/g, '\n')
    .trim();

  return { body, time, task };
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Serialize a memo's clean content into markdown list block. */
export function serializeMemoBlock(
  body: string,
  time: string,
  opts: { prefix: string; timeFormat: string; task?: Memo['task']; pinned?: boolean },
): string {
  const taskPrefix = opts.task === 'todo' ? '[ ] ' : opts.task === 'done' ? '[x] ' : '';
  const pinPrefix = opts.pinned ? '📌 ' : '';
  const timePart = time ? `${time} ` : '';
  const text = `${timePart}${pinPrefix}${taskPrefix}${body}`.trimEnd();
  const lines = text.split('\n');
  const prefix = opts.prefix || '- ';
  const out = [prefix + lines[0]];
  for (let i = 1; i < lines.length; i++) {
    out.push(lines[i].trim() === '' ? '' : `\t${lines[i]}`);
  }
  return out.join('\n');
}

/** Strip our own body back from a raw block (for editing roundtrip). */
export function replaceBlockBody(rawBlock: string, newBody: string, time: string, prefix: string, task: Memo['task'], pinned: boolean): string {
  return serializeMemoBlock(newBody, time, { prefix, timeFormat: 'HH:mm', task, pinned });
}
