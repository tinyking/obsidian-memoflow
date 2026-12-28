import type { App, TFile } from 'obsidian';
import type { Memo, MemoflowSettings } from '../types';
import { resolveImageFile } from './imageEmbed';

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

const MAX_IMAGES_ON_CARD = 4;
const MAX_TEXT_LINES = 22;

interface ParsedBody {
  text: string;
  imageRefs: string[];
}

/** Split out embedded markdown/wikilink images from memo body text. */
export function splitShareBody(content: string): ParsedBody {
  const imageRefs: string[] = [];
  // Strip image embeds: drop whole line when standalone, or inline space when mid-sentence
  const IMG_RE = /!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|!\[([^\]]*)\]\(([^)]+)\)/g;
  let text = content
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (IMG_RE.test(trimmed)) {
        IMG_RE.lastIndex = 0;
        // Standalone line containing only image embed(s)
        const rest = trimmed.replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|!\[([^\]]*)\]\(([^)]+)\)/g, '').trim();
        if (!rest) {
          for (const m of trimmed.matchAll(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|!\[([^\]]*)\]\(([^)]+)\)/g)) {
            const r = (m[1] || m[3] || '').trim().replace(/^<|>$/g, '');
            if (r) imageRefs.push(r);
          }
          return '';
        }
      }
      return line.replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|!\[([^\]]*)\]\(([^)]+)\)/g, (_full, wikiRef: string | undefined, _alt: string | undefined, mdRef: string | undefined) => {
        const r = (wikiRef || mdRef || '').trim().replace(/^<|>$/g, '');
        if (r) imageRefs.push(r);
        return ' ';
      });
    })
    .join('\n');
  text = text
    .replace(/^[xX]\]\s*/, '')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\|([^\]]*)\]\]/g, '$2')
    .replace(/\[\[([^\]|#]+)\]\]/g, '$1')
    .replace(/\[\]/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Dedup refs, keep order
  const uniq: string[] = [];
  for (const r of imageRefs) if (!uniq.includes(r)) uniq.push(r);
  return { text, imageRefs: uniq };
}

function loadHtmlImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => resolve(null), 8000);
      img.onload = () => {
        clearTimeout(timer);
        resolve(img.naturalWidth > 0 ? img : null);
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      img.src = src;
    } catch {
      resolve(null);
    }
  });
}

/** Resolve vault image references into loaded HTMLImageElement objects. */
export async function loadShareImages(app: App, refs: string[], sourcePath: string): Promise<HTMLImageElement[]> {
  const limited = refs.slice(0, MAX_IMAGES_ON_CARD);
  const results = await Promise.all(
    limited.map(async (ref) => {
      let file: TFile | null = null;
      // Allow direct external https/http image URLs too
      if (/^https?:\/\//i.test(ref)) {
        return loadHtmlImage(ref);
      }
      file = resolveImageFile(app, ref, sourcePath);
      if (!file) return null;
      const resourcePath = app.vault.getResourcePath(file);
      if (!resourcePath) return null;
      return loadHtmlImage(resourcePath);
    }),
  );
  return results.filter((x): x is HTMLImageElement => !!x);
}

/** Draw a quote card on HTMLCanvasElement (2x scale). Resolves when all embedded images are drawn. */
export async function renderShareCardCanvas(
  memo: Memo,
  style: ShareCardStyle,
  settings: MemoflowSettings,
  canvas: HTMLCanvasElement,
  app?: App | null,
): Promise<void> {
  const scale = 2;
  const width = 1080;
  const bodyFontSize = 42;
  const lineHeight = bodyFontSize * 1.62;
  const cardTextWidth = width - 160 - 112; // card width minus inner left/right padding

  const { text: cleanText, imageRefs } = splitShareBody(memo.content);

  // Pre-measure with a detached context
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d')!;
  mctx.font = `${bodyFontSize}px "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif`;
  const lines = wrapChineseLines(mctx, cleanText, cardTextWidth, MAX_TEXT_LINES);

  const images: HTMLImageElement[] = app ? await loadShareImages(app, imageRefs, memo.path) : [];

  const innerX = 136; // cx(80) + 56
  const innerW = width - innerX * 2; // 808
  const maxImgHeight = 560;
  const minImgHeight = 200;

  // Compute laid-out image boxes
  const imgBoxes = images.map((img) => {
    let w = innerW;
    let h = Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * w);
    if (h > maxImgHeight) {
      h = maxImgHeight;
    }
    if (h < minImgHeight) {
      h = minImgHeight;
    }
    if (h >= maxImgHeight) {
      // wide enough, center-crop vertically to look balanced; portrait images use natural ratio up to cap
      const ratio = h / w;
      if (ratio < 0.55) {
        // extremely wide short banner -> fill inner width
        h = Math.max(minImgHeight, Math.round(w * 0.56));
      } else if (ratio < 1.2) {
        w = Math.min(innerW, Math.round(h * ratio));
      }
    }
    return { img, w, h };
  });

  const textHeight = lines.length ? Math.min(lines.length, MAX_TEXT_LINES) * lineHeight : 0;
  const imagesHeight = imgBoxes.reduce((acc, b) => acc + b.h + 24, 0);
  const contentHeight = textHeight + (images.length ? imagesHeight + 12 : 0);
  const minHeight = images.length ? 640 + imagesHeight : 640;
  const cardHeight = Math.max(minHeight, Math.ceil(contentHeight + 360));
  const totalHeight = cardHeight + 200;

  canvas.width = width * scale;
  canvas.height = totalHeight * scale;
  const ctx = canvas.getContext('2d')!;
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

  let cursorY = cy + 215;

  // Body text
  ctx.fillStyle = style.text;
  ctx.font = `${bodyFontSize}px "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif`;
  const drawLines = lines.length > MAX_TEXT_LINES ? [...lines.slice(0, MAX_TEXT_LINES - 1), lines[MAX_TEXT_LINES - 1] + ' …'] : lines;
  drawLines.forEach((line, i) => {
    ctx.fillText(line, innerX, cursorY + i * lineHeight);
  });
  if (drawLines.length) {
    cursorY += drawLines.length * lineHeight + 12;
  }

  // Embedded images
  for (const box of imgBoxes) {
    const drawX = innerX + Math.round((innerW - box.w) / 2);
    ctx.save();
    roundRect(ctx, drawX, cursorY, box.w, box.h, 16);
    ctx.fillStyle = style.light ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.05)';
    ctx.fill();
    ctx.clip();
    // cover-fit inside the box
    const srcW = box.img.naturalWidth;
    const srcH = box.img.naturalHeight;
    const boxRatio = box.w / box.h;
    const srcRatio = srcW / srcH;
    let sx = 0, sy = 0, sw = srcW, sh = srcH;
    if (srcRatio > boxRatio) {
      sw = srcH * boxRatio;
      sx = (srcW - sw) / 2;
    } else {
      sh = srcW / boxRatio;
      sy = (srcH - sh) / 2;
    }
    ctx.drawImage(box.img, sx, sy, sw, sh, drawX, cursorY, box.w, box.h);
    ctx.restore();
    cursorY += box.h + 24;
  }

  // Tags footer inside card
  if (memo.tags.length) {
    ctx.fillStyle = style.accent;
    ctx.font = '500 27px "PingFang SC", sans-serif';
    ctx.fillText(memo.tags.slice(0, 5).map((t) => '#' + t).join('  '), innerX, cy + ch - 64);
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
