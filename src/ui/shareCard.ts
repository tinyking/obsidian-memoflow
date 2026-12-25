import type { Memo, MemoflowSettings } from '../types';
import { dateKey } from '../dateUtil';

export interface ShareCardStyle {
  id: string;
  name: string;
  bgTop: string;
  bgBottom: string;
  cardBg: string;
  text: string;
  muted: string;
  accent: string;
  light: boolean;
}

export const SHARE_STYLES: ShareCardStyle[] = [
  { id: 'paper', name: '米白禅意', bgTop: '#f5efe6', bgBottom: '#e9dfd1', cardBg: '#fffdf9', text: '#2b2722', muted: '#8c8173', accent: '#c26d4b', light: true },
  { id: 'ink', name: '墨黑金句', bgTop: '#1a1d24', bgBottom: '#2b303c', cardBg: '#232833', text: '#f3ede2', muted: '#a5abb8', accent: '#e2b86b', light: false },
  { id: 'terracotta', name: '赤陶暖阳', bgTop: '#d97757', bgBottom: '#b95335', cardBg: '#fffaf6', text: '#2c2420', muted: '#8f7b70', accent: '#c45c3b', light: true },
  { id: 'sage', name: '青竹溪谷', bgTop: '#3f5f52', bgBottom: '#243d33', cardBg: '#f6f9f7', text: '#21352d', muted: '#6d857b', accent: '#3f7a62', light: true },
];

/** Draw a quote card on HTMLCanvasElement (2x scale for crispness). */
export function renderShareCardCanvas(memo: Memo, style: ShareCardStyle, settings: MemoflowSettings, canvas: HTMLCanvasElement): void {
  const scale = 2;
  const width = 1080;
  const bodyFontSize = 42;
  const lineHeight = bodyFontSize * 1.62;
  const padding = 90;

  const ctx = canvas.getContext('2d')!;
  const maxTextWidth = width - padding * 2 - 90;
  ctx.font = `${bodyFontSize}px "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif`;
  const cleanText = memo.content.replace(/^[xX]\]\s*/, '').replace(/\[\[/g, '').replace(/\]\]/g, '');
  const lines = wrapChineseLines(ctx, cleanText, maxTextWidth, 14);
  const contentHeight = Math.min(lines.length, 22) * lineHeight;
  const cardHeight = Math.max(640, Math.ceil(contentHeight + 360));
  const totalHeight = cardHeight + 200;

  canvas.width = width * scale;
  canvas.height = totalHeight * scale;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // Background gradient
  const grad = ctx.createLinearGradient(0, 0, width, totalHeight);
  grad.addColorStop(0, style.bgTop);
  grad.addColorStop(1, style.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, totalHeight);

  // Decorative soft circles
  ctx.save();
  ctx.globalAlpha = style.light ? 0.12 : 0.15;
  ctx.fillStyle = style.accent;
  ctx.beginPath();
  ctx.arc(width - 60, 80, 220, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(40, totalHeight - 60, 180, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Main card shadow & rounded rect
  const cx = 80, cy = 90, cw = width - 160, ch = cardHeight;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.14)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 16;
  roundRect(ctx, cx, cy, cw, ch, 32);
  ctx.fillStyle = style.cardBg;
  ctx.fill();
  ctx.restore();

  // Accent bar
  ctx.fillStyle = style.accent;
  roundRect(ctx, cx + 56, cy + 68, 10, 76, 5);
  ctx.fill();

  // Quote mark
  ctx.fillStyle = style.accent;
  ctx.globalAlpha = 0.18;
  ctx.font = 'bold 140px Georgia, "Songti SC", serif';
  ctx.fillText('“', cx + cw - 180, cy + 150);
  ctx.globalAlpha = 1;

  // Meta header
  ctx.fillStyle = style.muted;
  ctx.font = '500 28px "PingFang SC", sans-serif';
  const meta = memo.time ? `${memo.dateStr}  ·  ${memo.time}` : memo.dateStr;
  ctx.fillText(meta, cx + 86, cy + 95);

  // Body text
  ctx.fillStyle = style.text;
  ctx.font = `${bodyFontSize}px "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif`;
  const drawLines = lines.length > 22 ? [...lines.slice(0, 21), lines[21] + ' …'] : lines;
  const startY = cy + 215;
  drawLines.forEach((line, i) => {
    // Highlight #tags in accent color roughly
    ctx.fillText(line, cx + 56, startY + i * lineHeight);
  });

  // Tags footer inside card
  if (memo.tags.length) {
    ctx.fillStyle = style.accent;
    ctx.font = '500 27px "PingFang SC", sans-serif';
    ctx.fillText(memo.tags.slice(0, 5).map((t) => '#' + t).join('  '), cx + 56, cy + ch - 64);
  }

  // Brand footer below card
  ctx.fillStyle = style.light ? style.text : '#f3ede2';
  ctx.font = '600 28px "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(settings.footerSignature || '语霖 · 执笔为语，心落成霖', width / 2, totalHeight - 68);
  ctx.textAlign = 'left';
}

function wrapChineseLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const out: string[] = [];
  const paragraphs = text.split('\n');
  for (const para of paragraphs) {
    if (!para.trim()) {
      out.push('');
      continue;
    }
    let line = '';
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = ch;
        if (out.length >= maxLines) return out;
      } else {
        line = test;
      }
    }
    if (line) out.push(line);
    if (out.length >= maxLines) return out;
  }
  return out;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}

export function downloadCanvasPng(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.png') ? filename : `${filename}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }, 'image/png');
}
