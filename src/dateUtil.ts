const pad = (n: number) => String(n).padStart(2, '0');

export function pad2(n: number): string {
  return pad(n);
}

export function formatDate(d: Date, fmt = 'YYYY-MM-DD'): string {
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const MM = pad(d.getMonth() + 1);
  const DD = pad(d.getDate());
  const HH = pad(d.getHours());
  const mm = pad(d.getMinutes());
  const ss = pad(d.getSeconds());
  // ISO week number
  const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const isoYear = tmp.getUTCFullYear();
  return fmt
    .replace(/YYYY/g, String(yyyy))
    .replace(/gggg/g, String(isoYear))
    .replace(/ww/g, pad(week))
    .replace(/MM/g, MM)
    .replace(/DD/g, DD)
    .replace(/HH/g, HH)
    .replace(/mm/g, mm)
    .replace(/ss/g, ss);
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, days: number): Date {
  const c = new Date(d.getTime());
  c.setDate(c.getDate() + days);
  return c;
}

export function dateKey(d: Date): string {
  return formatDate(d, 'YYYY-MM-DD');
}

export function parseDateKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(key);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Best-effort extract YYYY-MM-DD from a filename or path. */
export function extractDateFromName(name: string): string | null {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(name);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function computeTimestamp(dateStr: string, time: string, fallback: number): number {
  const d = parseDateKey(dateStr) || new Date(fallback);
  if (time) {
    const m = /^(\d{1,2}):(\d{2})/.exec(time);
    if (m) {
      d.setHours(Number(m[1]), Number(m[2]), 0, 0);
      return d.getTime();
    }
  }
  return d.getTime();
}

export function relativeDayLabel(dateStr: string, now = new Date()): string {
  const today = dateKey(now);
  if (dateStr === today) return '今天';
  if (dateStr === dateKey(addDays(now, -1))) return '昨天';
  if (dateStr === dateKey(addDays(now, 1))) return '明天';
  return dateStr;
}
