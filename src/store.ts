import type { App, TAbstractFile } from 'obsidian';
import { TFile, TFolder, normalizePath } from 'obsidian';
import type { LocationType, Memo, MemoflowSettings } from './types';
import { dateKey, extractDateFromName, formatDate, parseDateKey, pad2 } from './dateUtil';
import { cleanBlock, parseMarkdownMemos, serializeMemoBlock } from './parser';

export interface StorageAdapter {
  getApp(): App;
  getSettings(): MemoflowSettings;
}

export function ensureFolderPath(app: App, folderPath: string): Promise<void> {
  const clean = normalizePath(folderPath).replace(/\/$/, '');
  if (!clean) return Promise.resolve();
  const existing = app.vault.getAbstractFileByPath(clean);
  if (existing instanceof TFolder) return Promise.resolve();
  if (existing) throw new Error(`路径 ${clean} 已存在但不是文件夹`);
  return app.vault.createFolder(clean).then(() => undefined).catch(async (err) => {
    // Folder might have been created concurrently
    const recheck = app.vault.getAbstractFileByPath(clean);
    if (recheck instanceof TFolder) return;
    throw err;
  });
}

export async function ensureParentFolder(app: App, filePath: string): Promise<void> {
  const clean = normalizePath(filePath);
  const idx = clean.lastIndexOf('/');
  if (idx <= 0) return;
  await ensureFolderPath(app, clean.slice(0, idx));
}

export function getJournalPeriodInfo(date: Date, settings: MemoflowSettings): { folder: string; format: string; template: string } {
  const g = settings.journalGranularity;
  if (g === 'week') return settings.journal.week;
  if (g === 'month') return settings.journal.month;
  if (g === 'year') return settings.journal.year;
  return { folder: settings.dailyFolder, format: settings.dailyFormat, template: settings.dailyTemplate };
}

/** Apply Obsidian-like {{date}} / {{title}} template tokens. */
export function applyTemplate(tpl: string, date: Date, format: string, title = ''): string {
  return tpl
    .replace(/\{\{\s*date(?:\s*:\s*([^}]+))?\s*\}\}/gi, (_m, f) => formatDate(date, (f || format || 'YYYY-MM-DD').trim()))
    .replace(/\{\{\s*time\s*\}\}/gi, formatDate(date, 'HH:mm'))
    .replace(/\{\{\s*title\s*\}\}/gi, title);
}

/** Insert a markdown block into file content at top/bottom or under heading. */
export function insertBlockInMarkdown(content: string, block: string, mode: 'top' | 'bottom' | 'heading', headingTarget = ''): string {
  const lines = content.length ? content.split('\n') : [];
  const cleanLines = lines.slice();
  // normalize trailing newlines to exactly one newline at EOF when non-empty
  while (cleanLines.length && cleanLines[cleanLines.length - 1] === '') cleanLines.pop();

  if (mode === 'top') {
    // Insert after frontmatter if present, and after first H1 only if frontmatter+H1... keep simple: after frontmatter
    let insertAt = 0;
    if (cleanLines[0]?.trim() === '---') {
      for (let i = 1; i < cleanLines.length; i++) {
        if (cleanLines[i].trim() === '---' || cleanLines[i].trim() === '...') {
          insertAt = i + 1;
          break;
        }
      }
    }
    const before = cleanLines.slice(0, insertAt);
    const after = cleanLines.slice(insertAt);
    const res = [...before];
    if (res.length && res[res.length - 1].trim() !== '') res.push('');
    res.push(...block.split('\n'), '');
    if (after.length) res.push('', ...after);
    return res.join('\n') + '\n';
  }

  if (mode === 'heading' && headingTarget.trim()) {
    const target = headingTarget.replace(/^#+\s*/, '').trim();
    let headingIdx = -1;
    for (let i = 0; i < cleanLines.length; i++) {
      const m = /^#{1,6}\s+(.*?)\s*#*$/.exec(cleanLines[i]);
      if (m && (m[1] === target || m[1].includes(target))) {
        headingIdx = i;
        break;
      }
    }
    if (headingIdx === -1) {
      const out = [...cleanLines];
      if (out.length) out.push('');
      out.push(`## ${target}`, '', ...block.split('\n'));
      return out.join('\n') + '\n';
    }
    // Find end of this section (next heading of same or higher level)
    const lvl = (cleanLines[headingIdx].match(/^#+/) || ['#'])[0].length;
    let endIdx = cleanLines.length;
    for (let i = headingIdx + 1; i < cleanLines.length; i++) {
      const m = /^(#{1,6})\s+/.exec(cleanLines[i]);
      if (m && m[1].length <= lvl) {
        endIdx = i;
        break;
      }
    }
    // Walk back blank lines
    let insertAt = endIdx;
    while (insertAt > headingIdx + 1 && cleanLines[insertAt - 1].trim() === '') insertAt--;
    const before = cleanLines.slice(0, insertAt);
    const after = cleanLines.slice(endIdx);
    const res = [...before];
    if (res[res.length - 1].trim() !== '') res.push('');
    res.push(...block.split('\n'));
    if (after.length) res.push('', ...after);
    return res.join('\n') + '\n';
  }

  // bottom
  const out = [...cleanLines];
  if (out.length) out.push('');
  out.push(...block.split('\n'));
  return out.join('\n') + '\n';
}

export function extractInlineBody(body: string): { body: string; extraTags: string[] } {
  // Handle if user pasted multiple lines starting with "- HH:mm" -> keep as is (single memo multiline)
  return { body, extraTags: [] };
}

export class MemoStore {
  constructor(private app: App, private settingsFn: () => MemoflowSettings) {}

  getSettings(): MemoflowSettings { return this.settingsFn(); }

  private async readFileOrCreate(path: string, initial = ''): Promise<{ file: TFile; isNew: boolean }> {
    const clean = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(clean);
    if (existing instanceof TFile) return { file: existing, isNew: false };
    await ensureParentFolder(this.app, clean);
    const file = await this.app.vault.create(clean, initial);
    return { file, isNew: true };
  }

  /** Resolve target file path for a location & date. */
  resolveTargetPath(type: LocationType, date: Date, customTarget?: string): string {
    const s = this.getSettings();
    const loc = s.locations.find((l) => l.value === type);
    const target = (customTarget ?? loc?.target ?? '').trim();
    if (type === 'DAILY') {
      const folder = (target || s.dailyFolder || '').replace(/\/$/, '');
      const fname = formatDate(date, s.dailyFormat || 'YYYY-MM-DD') + '.md';
      return normalizePath(folder ? `${folder}/${fname}` : fname);
    }
    if (type === 'JOURNAL') {
      const info = getJournalPeriodInfo(date, s);
      const folder = (target || info.folder || '').replace(/\/$/, '');
      const fname = formatDate(date, info.format || 'YYYY-MM-DD') + '.md';
      return normalizePath(folder ? `${folder}/${fname}` : fname);
    }
    if (type === 'FILE') {
      const p = target || s.singleFilePath || 'MemoFlow/inbox.md';
      return normalizePath(p.endsWith('.md') ? p : `${p}.md`);
    }
    if (type === 'MULTI') {
      const folder = (target || s.multiFolder || 'MemoFlow/Thino').replace(/\/$/, '');
      const timePart = formatDate(date, 'HH-mm-ss');
      const fname = `${formatDate(date, 'YYYY-MM-DD')}-${timePart}`;
      return normalizePath(`${folder}/${fname}.md`);
    }
    if (type === 'CANVAS') {
      const p = target || s.canvasPath || 'MemoFlow/board.canvas';
      return normalizePath(p.endsWith('.canvas') ? p : `${p}.canvas`);
    }
    return normalizePath(`${s.dailyFolder}/${formatDate(date, 'YYYY-MM-DD')}.md`);
  }

  private buildBlock(body: string, date: Date): string {
    const s = this.getSettings();
    const autoTags = s.autoTagEnabled && s.autoTags.trim()
      ? '\n' + s.autoTags.trim().split(/\s+/).map((t) => (t.startsWith('#') ? t : '#' + t)).join(' ')
      : '';
    const fullBody = body.trim() + autoTags;
    const time = formatDate(date, s.insertTimeFormat || 'HH:mm');
    return serializeMemoBlock(fullBody, time, { prefix: s.defaultPrefix || '- ', timeFormat: 'HH:mm' });
  }

  async createMemo(body: string, locationType: LocationType, opts: { date?: Date; target?: string; task?: 'none' | 'todo' } = {}): Promise<Memo> {
    const now = opts.date ? new Date(opts.date.getTime()) : new Date();
    const text = opts.task === 'todo' && !body.trim().startsWith('[ ]') ? `[ ] ${body.trim()}` : body.trim();
    if (locationType === 'CANVAS') return this.createCanvasNode(text, now, opts.target);
    if (locationType === 'MULTI') {
      // Multi-file: each memo is its own note with frontmatter timestamp
      const path = this.resolveTargetPath('MULTI', now, opts.target);
      let finalPath = path;
      let n = 1;
      while (this.app.vault.getAbstractFileByPath(finalPath)) {
        finalPath = path.replace(/\.md$/, `-${n++}.md`);
      }
      const block = this.buildBlock(text, now);
      const s = this.getSettings();
      const content = `${formatDate(now, 'YYYY-MM-DD')} ${formatDate(now, s.insertTimeFormat || 'HH:mm')}\n\n${block}\n`;
      await ensureParentFolder(this.app, finalPath);
      const file = await this.app.vault.create(finalPath, content);
      return (await this.readMemoInFile(file, block))[0];
    }

    const s = this.getSettings();
    const path = this.resolveTargetPath(locationType, now, opts.target);
    const loc = s.locations.find((l) => l.value === locationType);
    let initial = '';
    if (locationType === 'DAILY' || locationType === 'JOURNAL') {
      const tplPath = locationType === 'DAILY'
        ? s.dailyTemplate
        : (getJournalPeriodInfo(now, s).template || s.dailyTemplate);
      if (tplPath) {
        const cleanTpl = normalizePath(tplPath.endsWith('.md') ? tplPath : `${tplPath}.md`);
        const tplFile = this.app.vault.getAbstractFileByPath(cleanTpl);
        if (tplFile instanceof TFile) {
          const tplText = await this.app.vault.cachedRead(tplFile);
          initial = applyTemplate(tplText, now, formatDate(now, locationType === 'DAILY' ? s.dailyFormat : getJournalPeriodInfo(now, s).format), extractDateFromName(path) || '');
        }
      }
      if (!initial) {
        const fmt = locationType === 'DAILY' ? s.dailyFormat : getJournalPeriodInfo(now, s).format;
        initial = applyTemplate('# {{date}}\n', now, formatDate(now, fmt));
      }
    }
    const block = this.buildBlock(text, now);
    const { file } = await this.readFileOrCreate(path, initial);
    await this.appendBlockToMarkdownFile(file, block, loc?.insert || 'bottom', loc?.value === 'DAILY' || loc?.value === 'JOURNAL' ? loc?.target : '');
    const found = await this.findBlockInFile(file, block);
    return found;
  }

  private async appendBlockToMarkdownFile(file: TFile, block: string, insertMode: 'top' | 'bottom' | 'heading', headingTarget: string): Promise<void> {
    await this.app.vault.process(file, (data) => insertBlockInMarkdown(data, block, insertMode, headingTarget));
  }

  private async findBlockInFile(file: TFile, blockSnippet: string): Promise<Memo> {
    const content = await this.app.vault.cachedRead(file);
    const opts = this.getParseOpts();
    const all = parseMarkdownMemos(content, file.path, { ...opts, fileMtime: file.stat.mtime });
    const needle = blockSnippet.replace(/^- \d{2}:\d{2}\s*/, '').trim();
    for (const m of all) {
      if (m.content.includes(needle.slice(0, 24)) || m.rawBlock.includes(needle.slice(0, 24))) {
        return m;
      }
    }
    // fallback re-read non-cached
    const fresh = await this.app.vault.read(file);
    const all2 = parseMarkdownMemos(fresh, file.path, { ...opts, fileMtime: file.stat.mtime });
    return all2[all2.length - 1];
  }

  private async readMemoInFile(file: TFile, blockSnippet: string): Promise<Memo[]> {
    const content = await this.app.vault.read(file);
    return parseMarkdownMemos(content, file.path, { ...this.getParseOpts(), fileMtime: file.stat.mtime });
  }

  getParseOpts() {
    const s = this.getSettings();
    return {
      pinTag: s.pinTag || 'pin',
      archiveTag: s.archiveTag || 'archived',
      trashFolder: 'MemoFlow/.trash',
    };
  }

  /** Check whether a file is within scan scope. */
  isInScanScope(path: string): boolean {
    const s = this.getSettings();
    if (!path.endsWith('.md')) return false;
    if (path.startsWith('90 Engineering/memoflow/')) return false;
    if (path.startsWith('90 Engineering/Templates/')) return false;
    if (path.startsWith('.obsidian/') || path.startsWith('.trash/')) return false;
    if (path.startsWith('MemoFlow/.trash')) return false;
    if (path.startsWith('.Trash-')) return false;

    if (s.scanAllVault) {
      // still avoid heavy non-memo folders? scanAllVault means scan all md for "- HH:mm" format
      return true;
    }
    const inDaily = s.dailyFolder && (path.startsWith(s.dailyFolder.replace(/\/$/, '') + '/') || path.startsWith('MemoFlow/'));
    if (inDaily) return true;
    const extras = (s.extraScanFolders || '').split('\n').map((x) => x.trim()).filter(Boolean);
    for (const f of extras) {
      if (path.startsWith(f.replace(/\/$/, '') + '/')) return true;
    }
    return false;
  }

  /** Scan all indexed markdown files and canvas boards into a unified Memo list. */
  async scanAllMemos(): Promise<Memo[]> {
    const s = this.getSettings();
    const files = this.app.vault.getMarkdownFiles();
    const opts = this.getParseOpts();
    const results: Memo[] = [];
    const fileList = files.filter((f) => this.isInScanScope(f.path));

    // Batch read with concurrency control
    const queue = [...fileList];
    const workers = Array.from({ length: 8 }, async () => {
      while (queue.length) {
        const file = queue.shift()!;
        let content = '';
        try {
          content = await this.app.vault.cachedRead(file);
        } catch {
          continue;
        }
        // Check trash folder explicitly
        const inTrash = file.path.startsWith('MemoFlow/.trash/');
        const parsed = parseMarkdownMemos(content, file.path, {
          ...opts,
          strict: !(s.extraScanFolders && s.extraScanFolders.split('\n').some((x) => x.trim() && file.path.startsWith(x.trim()))),
          fileMtime: file.stat.mtime,
          inTrash,
        });
        // In daily notes and MULTI files, also parse non-time top-level bullets? For MULTI non-time, keep all top-level bullets.
        results.push(...parsed);
      }
    });
    await Promise.all(workers);

    // Also parse canvas files that match configured canvas path or inside MemoFlow folder
    const canvasFiles = this.app.vault.getFiles().filter((f) =>
      f.extension === 'canvas' && (f.path === (s.canvasPath || 'MemoFlow/board.canvas') || f.path.startsWith('MemoFlow/'))
    );
    for (const cf of canvasFiles) {
      try {
        const txt = await this.app.vault.cachedRead(cf);
        results.push(...parseCanvasMemos(txt, cf.path, cf.stat.mtime));
      } catch { /* ignore malformed canvas */ }
    }

    // Trash log files (flat files in MemoFlow/.trash or single trash md)
    const trashFiles = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith('MemoFlow/.trash/'));
    for (const tf of trashFiles) {
      try {
        const txt = await this.app.vault.cachedRead(tf);
        const blocks = parseMarkdownMemos(txt, tf.path, { ...opts, inTrash: true, fileMtime: tf.stat.mtime });
        results.push(...blocks);
      } catch { /* ignore */ }
    }

    return results;
  }

  async updateMemo(memo: Memo, newBody: string): Promise<boolean> {
    if (memo.path.endsWith('.canvas')) return this.updateCanvasNode(memo, newBody);
    return this.mutateMemoBlock(memo, (rawBlock) => {
      const prefix = memo.rawBlock.startsWith('* ') ? '* ' : memo.rawBlock.startsWith('+ ') ? '+ ' : '- ';
      const newBlock = serializeMemoBlock(newBody.trim(), memo.time, {
        prefix,
        timeFormat: 'HH:mm',
        task: memo.task === 'none' ? undefined : memo.task,
        pinned: memo.pinned,
      });
      return newBlock;
    });
  }

  async toggleTask(memo: Memo): Promise<boolean> {
    const nextTask = memo.task === 'done' ? 'todo' : memo.task === 'todo' ? 'done' : 'todo';
    if (memo.path.endsWith('.canvas')) return this.updateCanvasNode(memo, memo.content);
    return this.mutateMemoBlock(memo, (rawBlock) => {
      const prefix = (rawBlock.match(/^(\s*[-*+]\s+)/) || ['', '- '])[1];
      const body = memo.content;
      return serializeMemoBlock(body, memo.time, {
        prefix: prefix.trimEnd().length ? prefix.replace(/^\s*/, '') : '- ',
        timeFormat: 'HH:mm',
        task: nextTask,
        pinned: memo.pinned,
      });
    });
  }

  async togglePin(memo: Memo): Promise<boolean> {
    const nextPinned = !memo.pinned;
    const pinTag = this.getSettings().pinTag || 'pin';
    if (memo.path.endsWith('.canvas')) return false;
    return this.mutateMemoBlock(memo, () => {
      // Reconstruct clean body with/without pin tag
      let body = memo.content;
      if (nextPinned) {
        body = `#${pinTag} ${body}`;
      }
      return serializeMemoBlock(body, memo.time, {
        prefix: memo.rawBlock.match(/^\s*([-*+])/)?.[1] ? memo.rawBlock.trimStart()[0] + ' ' : '- ',
        timeFormat: 'HH:mm',
        task: memo.task === 'none' ? undefined : memo.task,
        pinned: false, // pin expressed via #pin tag so cleanBlock removes it cleanly
      });
    });
  }

  async archiveMemo(memo: Memo): Promise<boolean> {
    const tag = this.getSettings().archiveTag || 'archived';
    if (memo.path.endsWith('.canvas')) return this.deleteCanvasNode(memo, true);
    if (memo.archived) {
      // unarchive: strip tag and move back? Keep simple: strip tag in place
      const body = memo.content;
      const rawWithoutTag = memo.rawBlock.replace(new RegExp(`(^|\\s)#${tag}(?=\\s|$)`), '$1');
      void body;
      return this.mutateMemoBlock(memo, () => rawWithoutTag);
    }
    // Archive: remove from source and append to Archive/MemoFlow-Archive.md (or tag)
    return this.moveMemoToFile(memo, `MemoFlow/归档-${new Date().getFullYear()}.md`, false, tag);
  }

  async deleteMemo(memo: Memo, toTrash = true): Promise<boolean> {
    if (memo.path.endsWith('.canvas')) return this.deleteCanvasNode(memo, toTrash);
    if (!toTrash) {
      return this.mutateMemoBlock(memo, () => '');
    }
    const trashFile = 'MemoFlow/.trash/deleted.md';
    return this.moveMemoToFile(memo, trashFile, true, undefined, memo.path);
  }

  async restoreMemo(memo: Memo): Promise<boolean> {
    if (!memo.inTrash) return false;
    const originalPath = memo.rawBlock.match(/<!--\s*from:\s*(.+?)\s*-->/m)?.[1]?.split('|')[0].trim();
    const targetPath = originalPath || this.resolveTargetPath('DAILY', parseDateKey(memo.dateStr) || new Date());
    return this.mutateMemoBlock(memo, () => '', async () => {
      const cleanBody = memo.content.replace(/<!--\s*from:\s*.*?-->/g, '').trim();
      const block = serializeMemoBlock(cleanBody, memo.time, { prefix: '- ', timeFormat: 'HH:mm', task: memo.task === 'none' ? undefined : memo.task, pinned: memo.pinned });
      const file = await this.ensureMdFile(targetPath);
      await this.app.vault.process(file, (data) => insertBlockInMarkdown(data, block, 'bottom'));
    });
  }

  async permanentDelete(memo: Memo): Promise<boolean> {
    return this.mutateMemoBlock(memo, () => '');
  }

  private async ensureMdFile(path: string): Promise<TFile> {
    const { file } = await this.readFileOrCreate(path, '');
    return file;
  }

  /** Mutate a memo block in its source file safely with concurrency checks. */
  private async mutateMemoBlock(memo: Memo, fn: (rawBlock: string) => string, afterDelete?: () => Promise<void>): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(memo.path);
    if (!(file instanceof TFile)) return false;
    const newBlock = fn(memo.rawBlock);
    let replaced = false;
    await this.app.vault.process(file, (data) => {
      const lines = data.split('\n');
      // First try exact range match by first line
      const start = memo.startLine;
      const end = memo.endLine;
      const slice = lines.slice(start, end + 1).join('\n');
      const normSlice = slice.replace(/<!--\s*from:.*?-->\s*/g, '').replace(/\n{3,}/g, '\n\n');
      const normRaw = memo.rawBlock.replace(/\n{3,}/g, '\n\n');
      if (slice.trim() === memo.rawBlock.trim() || normSlice.trim() === normRaw.trim()) {
        const rep = newBlock === '' ? [] : newBlock.split('\n');
        lines.splice(start, end - start + 1, ...rep);
        replaced = true;
        return lines.join('\n');
      }
      // Fallback: find block containing unique snippet
      const snippet = memo.content.slice(0, 40).trim();
      if (snippet) {
        for (let i = Math.max(0, start - 30); i < Math.min(lines.length, start + 30); i++) {
          if (lines[i].includes(snippet.slice(0, Math.min(20, snippet.length)))) {
            // find block extent
            const pm = /^(\s*)([-*+]|\d+[.)])\s+/.exec(lines[i]);
            const baseIndent = pm ? pm[1].length : 0;
            let j = i;
            while (j + 1 < lines.length) {
              const nl = lines[j + 1];
              if (nl.trim() === '') { j++; continue; }
              const lw = (nl.match(/^[ \t]*/) || [''])[0].replace(/\t/g, '    ').length;
              if (lw > baseIndent) j++;
              else break;
            }
            while (j > i && lines[j].trim() === '') j--;
            const rep = newBlock === '' ? [] : newBlock.split('\n');
            lines.splice(i, j - i + 1, ...rep);
            replaced = true;
            return lines.join('\n');
          }
        }
      }
      return data;
    });
    if (replaced && afterDelete) await afterDelete();
    return replaced;
  }

  /** Move a memo block from its source file to another markdown file. */
  private async moveMemoToFile(memo: Memo, destPath: string, trash: boolean, addTag?: string, fromPath?: string): Promise<boolean> {
    let movedBlock = '';
    // Prepare clean body block
    let cleanBody = memo.content;
    if (addTag && !cleanBody.includes(`#${addTag}`)) cleanBody = `${cleanBody} #${addTag}`;
    if (trash) cleanBody = `${cleanBody}\n\n<!-- from: ${fromPath || memo.path} -->`;
    movedBlock = serializeMemoBlock(cleanBody, memo.time, {
      prefix: '- ',
      timeFormat: 'HH:mm',
      task: memo.task === 'none' ? undefined : memo.task,
    });

    const ok = await this.mutateMemoBlock(memo, () => '');
    if (!ok) return false;
    const destFile = await this.ensureMdFile(destPath);
    await this.app.vault.process(destFile, (data) => insertBlockInMarkdown(data, movedBlock, 'bottom'));
    return true;
  }

  // ---------- Canvas (.canvas) support (Obsidian native JSON canvas format) ----------

  private async ensureCanvasFile(path: string): Promise<TFile> {
    const clean = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(clean);
    if (existing instanceof TFile) return existing;
    await ensureParentFolder(this.app, clean);
    return this.app.vault.create(clean, JSON.stringify({ nodes: [], edges: [] }, null, 2));
  }

  private async readCanvasData(file: TFile): Promise<{ nodes: any[]; edges: any[] }> {
    try {
      const raw = await this.app.vault.read(file);
      const data = JSON.parse(raw || '{}');
      if (!Array.isArray(data.nodes)) data.nodes = [];
      if (!Array.isArray(data.edges)) data.edges = [];
      return data;
    } catch {
      return { nodes: [], edges: [] };
    }
  }

  async createCanvasNode(text: string, date: Date, target?: string): Promise<Memo> {
    const s = this.getSettings();
    const path = this.resolveTargetPath('CANVAS', date, target);
    const file = await this.ensureCanvasFile(path);
    const data = await this.readCanvasData(file);

    // Layout: arrange in 3-column masonry-ish grid
    const cols = 3;
    const cardW = 380;
    const cardH = 200;
    const gap = 40;
    const count = data.nodes.length;
    const col = count % cols;
    const row = Math.floor(count / cols);
    // compute max y in chosen column to avoid overlap
    let y = 0;
    for (const n of data.nodes) {
      if ((n.x ?? 0) <= col * (cardW + gap) && (n.x ?? 0) >= col * (cardW + gap) - 100) {
        y = Math.max(y, (n.y ?? 0) + (n.height ?? cardH) + gap);
      }
    }
    const x = col * (cardW + gap);
    const id = 'mf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const prefix = dateKey(date) + (s.insertTimeFormat ? ' ' + formatDate(date, s.insertTimeFormat) : '') + '\n\n';
    data.nodes.push({
      id,
      type: 'text',
      text: `${prefix}${text.trim()}`,
      x,
      y,
      width: cardW,
      height: cardH,
      color: '4',
    });
    await this.app.vault.modify(file, JSON.stringify(data, null, 2));
    return this.parseCanvasNodeToMemo(data.nodes[data.nodes.length - 1], path, file.stat.mtime, date);
  }

  private parseCanvasNodeToMemo(n: any, path: string, mtime: number, date: Date): Memo {
    const raw = String(n.text || '');
    const cleaned = raw.replace(/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*\n+/, '');
    const tm = cleaned.match(/^(\d{2}:\d{2})\s*/);
    return {
      id: `canvas:${path}:${n.id}`,
      path,
      fileName: (path.split('/').pop() || path).replace(/\.canvas$/, '') + ` · ${n.id.slice(0, 6)}`,
      startLine: 0,
      endLine: 0,
      rawBlock: raw,
      content: tm ? cleaned.slice(tm[0].length).trim() : cleaned.trim(),
      time: tm ? tm[1] : formatDate(date, 'HH:mm'),
      timestamp: date.getTime(),
      dateStr: dateKey(date),
      tags: [],
      links: [],
      task: 'none',
      pinned: false,
      archived: false,
      inTrash: false,
    };
  }

  private async updateCanvasNode(memo: Memo, newBody: string): Promise<boolean> {
    const nodeId = memo.id.split(':').pop() || '';
    const file = this.app.vault.getAbstractFileByPath(memo.path);
    if (!(file instanceof TFile)) return false;
    const data = await this.readCanvasData(file);
    const node = data.nodes.find((n: any) => n.id === nodeId);
    if (!node) return false;
    node.text = `${memo.dateStr} ${memo.time || '00:00'}\n\n${newBody.trim()}`;
    await this.app.vault.modify(file, JSON.stringify(data, null, 2));
    return true;
  }

  private async deleteCanvasNode(memo: Memo, toTrash: boolean): Promise<boolean> {
    const nodeId = memo.id.split(':').pop() || '';
    const file = this.app.vault.getAbstractFileByPath(memo.path);
    if (!(file instanceof TFile)) return false;
    const data = await this.readCanvasData(file);
    data.nodes = data.nodes.filter((n: any) => n.id !== nodeId);
    data.edges = data.edges.filter((e: any) => e.fromNode !== nodeId && e.toNode !== nodeId);
    await this.app.vault.modify(file, JSON.stringify(data, null, 2));
    if (toTrash) {
      const body = `${memo.content}\n\n<!-- from: ${memo.path} (Canvas 节点) | ${memo.dateStr} ${memo.time} -->`;
      const block = serializeMemoBlock(body, memo.time || '00:00', { prefix: '- ', timeFormat: 'HH:mm' });
      const trashFile = await this.ensureMdFile('MemoFlow/.trash/deleted.md');
      await this.app.vault.process(trashFile, (data) => insertBlockInMarkdown(data, block, 'bottom'));
    }
    return true;
  }
}

export function parseCanvasMemos(raw: string, path: string, mtime: number): Memo[] {
  try {
    const data = JSON.parse(raw || '{}');
    if (!Array.isArray(data.nodes)) return [];
    return data.nodes
      .filter((n: any) => n.type === 'text' && n.text && String(n.text).trim().length > 0)
      .map((n: any) => {
        const text = String(n.text);
        const dm = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*\n+([\s\S]*)$/.exec(text);
        const dateStr = dm ? dm[1] : (extractDateFromName(path) || formatDate(new Date(mtime), 'YYYY-MM-DD'));
        const time = dm?.[2] || '00:00';
        const body = dm ? dm[3].trim() : text.trim();
        const ts = parseDateKey(dateStr)?.getTime() || mtime;
        return {
          id: `canvas:${path}:${n.id}`,
          path,
          fileName: (path.split('/').pop() || path).replace(/\.canvas$/, '') + ` · ${String(n.id).slice(0, 6)}`,
          startLine: 0,
          endLine: 0,
          rawBlock: text,
          content: body,
          time,
          timestamp: ts + timeToMs(time),
          dateStr,
          tags: extractTagsFromText(body),
          links: extractLinksFromText(body),
          task: /^\[[ xX]\]/.test(body) ? (/^\[x\]/i.test(body) ? 'done' : 'todo') : 'none',
          pinned: false,
          archived: false,
          inTrash: false,
        };
      });
  } catch {
    return [];
  }
}

function timeToMs(t: string): number {
  const m = /(\d+):(\d+)/.exec(t);
  return m ? (Number(m[1]) * 60 + Number(m[2])) * 60000 : 0;
}

function extractTagsFromText(t: string): string[] {
  const out = new Set<string>();
  const re = /(?:^|\s)#([^\s#,，。；：！？!?()[\]{}"'`<>|/\\]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) out.add(m[1]);
  return Array.from(out);
}

function extractLinksFromText(t: string): string[] {
  const out = new Set<string>();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) out.add(m[1].trim());
  return Array.from(out);
}

/** CMS flow promotion helpers: turn a memo into Inbox / Incubation / Content Idea / Task. */
export function formatCmsPromotion(kind: 'inbox' | 'incubation' | 'content-idea', memo: Memo, sourceLink: string): { title: string; markdown: string } {
  const cleanPreview = memo.content.split('\n')[0].slice(0, 28).replace(/[#*`\[\]]/g, '') || '未命名捕获';
  if (kind === 'inbox') {
    return {
      title: `${memo.dateStr} ${cleanPreview}`.trim(),
      markdown: [
        `# ${memo.dateStr} 捕获`,
        '',
        '## 事实',
        '',
        `- ${memo.content.replace(/\n/g, '\n  ')}`,
        '',
        '## 来源',
        '',
        `- 原始记录：${sourceLink}`,
        `- 捕获时间：${memo.dateStr} ${memo.time || ''}`,
        '',
        '## 暂不处理',
        '',
        '- 不总结',
        '- 不下结论',
        '- 不直接建模',
      ].join('\n'),
    };
  }
  if (kind === 'incubation') {
    return {
      title: cleanPreview,
      markdown: `| ${cleanPreview} | ${sourceLink} | 1 | 待补充：这个现象能解释什么？ | 待验证 | 继续收集 2 次以上类似案例，验证边界 |`,
    };
  }
  return {
    title: cleanPreview,
    markdown: [
      '---',
      `created: ${memo.dateStr}`,
      `source: "${sourceLink}"`,
      'status: idea',
      '---',
      '',
      `# ${cleanPreview}`,
      '',
      '## 原始观察',
      '',
      memo.content,
      '',
      '## 传播角度（待定）',
      '',
      '> 它对应哪类读者痛点？能提炼什么反常识观点？',
      '',
      '## 溯源',
      '',
      `- 原始 Memo：${sourceLink}`,
    ].join('\n'),
  };
}
