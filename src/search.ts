import type { FilterState, Memo } from './types';
import { dateKey, addDays } from './dateUtil';

export const DEFAULT_FILTER: FilterState = {
  text: '',
  tags: [],
  excludeTags: [],
  task: 'all',
  pinnedOnly: false,
  timeRange: 'all',
  customFrom: '',
  customTo: '',
  pathPrefix: '',
  sortBy: 'time-desc',
};

/** Tokenize search query supporting #tag, -#tag, "quoted phrase", path:xxx, is:todo/is:done */
export function queryToFilter(q: string, base: FilterState = DEFAULT_FILTER): FilterState {
  const next: FilterState = { ...base, tags: [...base.tags], excludeTags: [...base.excludeTags] };
  const tokens = q.match(/"[^"]+"|\S+/g) || [];
  const texts: string[] = [];
  for (const tok of tokens) {
    if (tok.startsWith('#')) {
      const tag = tok.slice(1);
      if (tag) next.tags.push(tag);
    } else if (tok.startsWith('-#')) {
      const tag = tok.slice(2);
      if (tag) next.excludeTags.push(tag);
    } else if (tok.startsWith('path:')) {
      next.pathPrefix = tok.slice(5);
    } else if (tok === 'is:todo') {
      next.task = 'todo';
    } else if (tok === 'is:done') {
      next.task = 'done';
    } else if (tok === 'is:pin' || tok === 'is:pinned') {
      next.pinnedOnly = true;
    } else {
      texts.push(tok.replace(/^"|"$/g, ''));
    }
  }
  next.text = texts.join(' ').trim();
  return next;
}

export function filterMemos(memos: Memo[], f: FilterState, now = new Date()): Memo[] {
  let fromTime = 0;
  let toTime = Number.MAX_SAFE_INTEGER;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (f.timeRange) {
    case 'today':
      fromTime = today.getTime();
      break;
    case 'yesterday':
      fromTime = addDays(today, -1).getTime();
      toTime = today.getTime();
      break;
    case '7d':
      fromTime = addDays(today, -6).getTime();
      break;
    case '30d':
      fromTime = addDays(today, -29).getTime();
      break;
    case '90d':
      fromTime = addDays(today, -89).getTime();
      break;
    case '365d':
      fromTime = addDays(today, -364).getTime();
      break;
    case 'custom': {
      if (f.customFrom) {
        const d = new Date(`${f.customFrom}T00:00:00`);
        if (!isNaN(d.getTime())) fromTime = d.getTime();
      }
      if (f.customTo) {
        const d = new Date(`${f.customTo}T23:59:59.999`);
        if (!isNaN(d.getTime())) toTime = d.getTime();
      }
      break;
    }
    default:
      break;
  }

  const textTerms = f.text.toLowerCase().split(/\s+/).filter(Boolean);

  const out = memos.filter((m) => {
    if (m.archived) return false;
    if (m.inTrash) return false;
    if (m.timestamp < fromTime || m.timestamp >= toTime) return false;
    if (f.pinnedOnly && !m.pinned) return false;
    if (f.pathPrefix && !m.path.toLowerCase().includes(f.pathPrefix.toLowerCase())) return false;

    if (f.task === 'todo' && m.task !== 'todo') return false;
    if (f.task === 'done' && m.task !== 'done') return false;
    if (f.task === 'with-task' && m.task === 'none') return false;

    for (const t of f.tags) {
      if (!m.tags.some((mt) => mt === t || mt.startsWith(t + '/'))) return false;
    }
    for (const t of f.excludeTags) {
      if (m.tags.some((mt) => mt === t || mt.startsWith(t + '/'))) return false;
    }

    if (textTerms.length > 0) {
      const hay = (m.content + ' ' + m.path + ' ' + m.tags.join(' ')).toLowerCase();
      for (const term of textTerms) {
        if (!hay.includes(term)) return false;
      }
    }
    return true;
  });

  out.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    switch (f.sortBy) {
      case 'time-asc':
        return a.timestamp - b.timestamp;
      case 'tag-count':
        return b.tags.length - a.tags.length || b.timestamp - a.timestamp;
      case 'time-desc':
      default:
        return b.timestamp - a.timestamp || b.startLine - a.startLine;
    }
  });
  return out;
}

export interface TagStat {
  tag: string;
  count: number;
}

export function collectTagCounts(memos: Memo[], limit = 200): TagStat[] {
  const map = new Map<string, number>();
  for (const m of memos) {
    if (m.archived || m.inTrash) continue;
    for (const t of m.tags) map.set(t, (map.get(t) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit);
}

export function getDailyCounts(memos: Memo[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const m of memos) {
    if (m.archived || m.inTrash) continue;
    map.set(m.dateStr, (map.get(m.dateStr) || 0) + 1);
  }
  return map;
}

export function computeStreaks(memos: Memo[], now = new Date()): { current: number; longest: number; activeDays: number; total: number } {
  const counts = getDailyCounts(memos);
  let activeDays = 0;
  for (const c of counts.values()) if (c > 0) activeDays++;

  // Longest streak
  const dates = Array.from(counts.keys()).sort();
  let longest = 0;
  let run = 0;
  let prevTime = 0;
  for (const d of dates) {
    const t = new Date(`${d}T00:00:00`).getTime();
    if (prevTime && t - prevTime === 86400000) {
      run++;
    } else {
      run = 1;
    }
    longest = Math.max(longest, run);
    prevTime = t;
  }

  // Current streak (today counts, or if today empty yet allow starting from yesterday)
  let cur = 0;
  let cursor = todayStart(now);
  if (!counts.has(dateKey(cursor))) {
    cursor = addDays(cursor, -1);
  }
  while (counts.has(dateKey(cursor)) && counts.get(dateKey(cursor))! > 0) {
    cur++;
    cursor = addDays(cursor, -1);
  }

  const total = Array.from(counts.values()).reduce((a, b) => a + b, 0);
  return { current: cur, longest, activeDays, total };
}

function todayStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Seeded PRNG (mulberry32) so a given date yields stable "daily review" selection. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickRandomMemos(memos: Memo[], count: number, rng: () => number = Math.random): Memo[] {
  const pool = memos.filter((m) => !m.archived && !m.inTrash);
  const arr = [...pool];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, Math.max(0, count));
}
