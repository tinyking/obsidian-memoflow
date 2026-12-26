import { addDays, dateKey } from '../dateUtil';

export interface HeatmapOptions {
  color: string;
  weeks?: number; // default 53 (1 year, GitHub style)
  onSelectDate?: (dateStr: string) => void;
}

const MONTH_NAMES = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
const WEEKDAY_LABELS = ['一', '', '三', '', '五', '', ''];

function hexToRgb(hex: string): [number, number, number] {
  const h = (hex || '#d97757').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (isNaN(n)) return [217, 119, 87];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Quantize daily count into 5 discrete levels (0..4), GitHub-contribution style. */
export function heatmapLevel(count: number, maxCount: number): number {
  if (count <= 0) return 0;
  const ceiling = Math.max(4, maxCount);
  if (count === 1) return 1;
  if (count <= ceiling * 0.34) return 2;
  if (count <= ceiling * 0.67) return 3;
  return 4;
}

/**
 * Render a GitHub-style contribution heatmap:
 * 7 rows (Mon-Sun) x N columns (one column per week), month labels aligned above columns,
 * weekday labels on the left, discrete color levels, and a Less -> More legend.
 */
export function renderHeatmap(container: HTMLElement, counts: Map<string, number>, opts: HeatmapOptions): void {
  const weeks = opts.weeks || 53;
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // Align columns by Monday-start weeks: end column is the current week (ending this Sunday)
  const dow = (todayStart.getDay() + 6) % 7; // Mon=0 ... Sun=6
  const endWeekSunday = addDays(todayStart, 6 - dow);
  const startMonday = addDays(endWeekSunday, -weeks * 7 + 1);

  const [r, g, b] = hexToRgb(opts.color);
  const maxCount = Math.max(0, ...Array.from(counts.values()));

  // Compute level backgrounds (5 shades from empty to full accent)
  const alphas = [0, 0.22, 0.42, 0.68, 0.95];
  const levelBg = (lvl: number) =>
    lvl === 0 ? 'var(--mf-heat-empty, rgba(127, 127, 127, 0.1))' : `rgba(${r}, ${g}, ${b}, ${alphas[lvl]})`;

  const wrap = container.createDiv({ cls: 'mf-heatmap-wrap' });

  // Header line: total in last year + legend hint
  let yearTotal = 0;
  for (let w = 0; w < weeks * 7; w++) {
    const day = addDays(startMonday, w);
    if (day.getTime() <= todayStart.getTime()) {
      yearTotal += counts.get(dateKey(day)) || 0;
    }
  }
  const head = wrap.createDiv({ cls: 'mf-heatmap-head' });
  head.createSpan({ cls: 'mf-heatmap-total', text: `近一年共记录 ${yearTotal} 条` });
  head.createSpan({ cls: 'mf-heatmap-hint', text: '点击任意格子查看当日回顾' });

  const body = wrap.createDiv({ cls: 'mf-heatmap-body' });

  // Left weekday column
  const weekdays = body.createDiv({ cls: 'mf-heatmap-weekdays' });
  for (let i = 0; i < 7; i++) {
    const wEl = weekdays.createSpan({ cls: 'mf-heatmap-weekday' });
    wEl.textContent = WEEKDAY_LABELS[i];
  }

  const right = body.createDiv({ cls: 'mf-heatmap-main' });

  // Month labels: positioned per column, shown when month changes at start of a week column
  const monthsRow = right.createDiv({ cls: 'mf-heatmap-months' });
  monthsRow.style.gridTemplateColumns = `repeat(${weeks}, minmax(0, 1fr))`;
  let lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    const colStart = addDays(startMonday, w * 7);
    const cell = monthsRow.createSpan({ cls: 'mf-heatmap-month-label' });
    const m = colStart.getMonth();
    if (m !== lastMonth) {
      // Avoid crowding the previous label when month flips on week 2nd day of a column
      if (w === 0 || colStart.getDate() <= 7) {
        cell.textContent = MONTH_NAMES[m];
        lastMonth = m;
      }
    }
  }

  // 7-row grid, column-major (each column = 1 week, Mon -> Sun)
  const grid = right.createDiv({ cls: 'mf-heatmap-grid' });
  grid.style.gridTemplateRows = 'repeat(7, minmax(0, 1fr))';
  grid.style.gridTemplateColumns = `repeat(${weeks}, minmax(0, 1fr))`;

  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const day = addDays(startMonday, w * 7 + d);
      const key = dateKey(day);
      const count = counts.get(key) || 0;
      const isFuture = day.getTime() > todayStart.getTime();
      const lvl = heatmapLevel(count, maxCount);
      const cell = grid.createDiv({ cls: 'mf-heatmap-cell' });
      const label = `${key} · ${count > 0 ? `${count} 条记录` : '无记录'}`;
      cell.title = label;
      cell.setAttribute('aria-label', label);
      cell.setAttribute('data-level', String(lvl));
      if (isFuture) {
        cell.classList.add('is-future');
        cell.style.backgroundColor = 'transparent';
        cell.style.borderColor = 'var(--mf-hairline)';
      } else {
        cell.style.backgroundColor = levelBg(lvl);
        if (count > 0 && lvl === 4) cell.classList.add('is-high');
      }
      if (opts.onSelectDate && !isFuture) {
        cell.addEventListener('click', () => opts.onSelectDate!(key));
      }
    }
  }

  // Footer legend: 少 [0][1][2][3][4] 多
  const legend = wrap.createDiv({ cls: 'mf-heatmap-legend' });
  legend.createSpan({ cls: 'mf-heatmap-legend-label', text: '少' });
  const swatches = legend.createDiv({ cls: 'mf-heatmap-legend-swatches' });
  for (let lvl = 0; lvl <= 4; lvl++) {
    const sq = swatches.createSpan({ cls: 'mf-heatmap-legend-cell' });
    sq.style.backgroundColor = levelBg(lvl);
  }
  legend.createSpan({ cls: 'mf-heatmap-legend-label', text: '多' });

  // Align weekday labels vertically with the first column's cells
  const syncWeekdayLabels = () => {
    const firstColCells = Array.from(grid.querySelectorAll<HTMLElement>('.mf-heatmap-cell')).slice(0, 7);
    if (!firstColCells.length || !firstColCells[0].offsetHeight) return;
    weekdays.style.height = `${grid.offsetHeight}px`;
    weekdays.style.marginTop = `${monthsRow.offsetHeight + 6}px`;
    const labels = Array.from(weekdays.children) as HTMLElement[];
    labels.forEach((lbl, i) => {
      lbl.style.height = `${firstColCells[i].offsetHeight}px`;
    });
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(syncWeekdayLabels);
  }
}
