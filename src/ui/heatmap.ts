import { addDays, dateKey } from '../dateUtil';

export interface HeatmapOptions {
  color: string;
  weeks?: number; // default 53
  onSelectDate?: (dateStr: string) => void;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (isNaN(n)) return [217, 119, 87];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Render GitHub-style contribution heatmap for the last N weeks. */
export function renderHeatmap(container: HTMLElement, counts: Map<string, number>, opts: HeatmapOptions): void {
  const weeks = opts.weeks || 53;
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // Align end of grid to coming Saturday (or today)
  const endDate = addDays(todayStart, (6 - todayStart.getDay()));
  const startDate = addDays(endDate, -weeks * 7 + 1);

  const wrap = container.createDiv({ cls: 'mf-heatmap-wrap' });
  const grid = wrap.createDiv({ cls: 'mf-heatmap-grid' });
  const [r, g, b] = hexToRgb(opts.color);
  const maxCount = Math.max(4, ...Array.from(counts.values()));

  // Month labels row
  const monthsRow = wrap.createDiv({ cls: 'mf-heatmap-months' });
  let lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    const cellDate = addDays(startDate, w * 7);
    const lbl = monthsRow.createSpan({ cls: 'mf-heatmap-month-label' });
    if (cellDate.getMonth() !== lastMonth && cellDate.getDate() <= 14) {
      lbl.textContent = `${cellDate.getMonth() + 1}月`;
      lastMonth = cellDate.getMonth();
    }
  }

  for (let d = 0; d < weeks * 7; d++) {
    const day = addDays(startDate, d);
    const key = dateKey(day);
    const count = counts.get(key) || 0;
    const cell = grid.createDiv({ cls: 'mf-heatmap-cell' });
    cell.setAttribute('aria-label', `${key}: ${count} 条记录`);
    if (day.getTime() > todayStart.getTime()) {
      cell.style.opacity = '0.2';
    }
    if (count === 0) {
      cell.style.backgroundColor = 'var(--background-modifier-hover)';
    } else {
      const ratio = Math.min(1, count / maxCount);
      const alpha = 0.28 + ratio * 0.72;
      cell.style.backgroundColor = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
    }
    if (opts.onSelectDate && day.getTime() <= todayStart.getTime()) {
      cell.addEventListener('click', () => opts.onSelectDate!(key));
    } else {
      cell.addClass('is-static');
    }
  }
}
