import type { App, TFile } from 'obsidian';
import qrcode from 'qrcode-generator';
import type { Memo, MemoflowSettings } from '../types';
import { resolveImageFile } from './imageEmbed';

export interface ShareCardStyle {
  id: string;
  name: string;
  outerBg: string;
  cardBg: string;
  text: string;
  muted: string;
  accent: string;
  frameLine: string;
  divider: string;
  light: boolean;
}

/** Framed literary excerpt palettes inspired by WeRead book-note cards. */
export const SHARE_STYLES: ShareCardStyle[] = [
  { id: 'ink', name: '墨金典藏', outerBg: '#222324', cardBg: '#2e2e30', text: '#ece1c9', muted: '#a59f90', accent: '#d8b775', frameLine: 'rgba(236,225,201,0.22)', divider: 'rgba(236,225,201,0.16)', light: false },
  { id: 'paper', name: '宣纸素白', outerBg: '#e9e2d4', cardBg: '#faf7f0', text: '#2c2924', muted: '#847a6b', accent: '#b85a3c', frameLine: 'rgba(80,66,50,0.18)', divider: 'rgba(80,66,50,0.14)', light: true },
  { id: 'sage', name: '青黛竹影', outerBg: '#1e2e28', cardBg: '#273b33', text: '#e8efe8', muted: '#9fb5a8', accent: '#b7d3a8', frameLine: 'rgba(232,239,232,0.2)', divider: 'rgba(232,239,232,0.14)', light: false },
  { id: 'terracotta', name: '暖陶旧信', outerBg: '#4a3228', cardBg: '#f7efe3', text: '#3a2a22', muted: '#8c7463', accent: '#b55335', frameLine: 'rgba(247,239,227,0.28)', divider: 'rgba(58,42,34,0.16)', light: true },
];

const SERIF = '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, serif';
const SANS = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif';

const MAX_TEXT_LINES = 16;
const MAX_IMAGES_ON_CARD = 3;

export interface ShareParts {
  bodyText: string;
  sourceLines: string[];
  imageRefs: string[];
}

/** Separate body prose, attribution/source lines (来源/出自/双链书目), and embedded images. */
export function splitShareBody(content: string): ShareParts {
  const imageRefs: string[] = [];
  const bodyParas: string[] = [];
  const sourceLines: string[] = [];

  const IMG_RE = /!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|!\[([^\]]*)\]\(([^)]+)\)/g;
  const collectImgs = (s: string) => {
    for (const m of s.matchAll(IMG_RE)) {
      const r = (m[1] || m[3] || '').trim().replace(/^<|>$/g, '');
      if (r && !imageRefs.includes(r)) imageRefs.push(r);
    }
  };

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line) {
      if (bodyParas.length && bodyParas[bodyParas.length - 1] !== '') bodyParas.push('');
      continue;
    }
    collectImgs(line);
    // Pure-image line(s) -> handled by image renderer
    const noImg = line.replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|!\[([^\]]*)\]\(([^)]+)\)/g, '').trim();
    if (!noImg) continue;

    // Source / attribution lines: 来源：xxx / 来源: xxx / 出自 xxx / 摘自 xxx / —— xxx
    const srcMatch = line.match(/^(?:来源|出自|摘自|书摘来源)\s*[:：]\s*(.+)$/);
    if (srcMatch) {
      sourceLines.push(cleanInlineMd(srcMatch[1]));
      continue;
    }
    bodyParas.push(noImg.replace(/[ \t]+/g, ' ').trim());
  }

  // If there are wikilinks in a short source line, treat it as citation hint
  const bodyText = bodyParas
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[\s\n]+|[\s\n]+$/g, '');

  return {
    bodyText: cleanInlineMd(bodyText),
    sourceLines: sourceLines.slice(0, 3),
    imageRefs,
  };
}

function cleanInlineMd(s: string): string {
  return s
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\|([^\]]*)\]\]/g, '$2')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim();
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

async function resolveShareImages(app: App, refs: string[], sourcePath: string): Promise<HTMLImageElement[]> {
  const results = await Promise.all(
    refs.slice(0, MAX_IMAGES_ON_CARD).map(async (ref) => {
      if (/^https?:\/\//i.test(ref)) return loadHtmlImage(ref);
      const file: TFile | null = resolveImageFile(app, ref, sourcePath);
      if (!file) return null;
      const resourcePath = app.vault.getResourcePath(file);
      return resourcePath ? loadHtmlImage(resourcePath) : null;
    }),
  );
  return results.filter((x): x is HTMLImageElement => !!x);
}

async function resolveVaultOrUrlImage(app: App | undefined, rawPath: string | undefined): Promise<HTMLImageElement | null> {
  const raw = (rawPath || '').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) {
    return loadHtmlImage(raw);
  }
  if (!app) return null;
  // Try exact vault path first (for jpg/png), then fuzzy link resolution
  const byExact = app.vault.getAbstractFileByPath(raw.replace(/^\/+/, ''));
  let file: TFile | null = byExact && 'extension' in byExact ? (byExact as TFile) : null;
  if (!file) file = resolveImageFile(app, raw, '');
  if (!file) return null;
  const res = app.vault.getResourcePath(file);
  return res ? loadHtmlImage(res) : null;
}

function deriveAuthorName(settings: MemoflowSettings): string {
  const custom = (settings.shareAuthorName || '').trim();
  if (custom) return custom;
  const seg = (settings.footerSignature || '语霖').split(/[·・|｜-]/)[0].trim();
  return seg || '语霖';
}

/** Compute drawImage cover-fit source rect. */
function coverSrcRect(nw: number, nh: number, w: number, h: number) {
  const srcRatio = nw / Math.max(1, nh);
  const boxRatio = w / Math.max(1, h);
  let sx = 0, sy = 0, sw = nw, sh = nh;
  if (srcRatio > boxRatio) {
    sw = nh * boxRatio;
    sx = (nw - sw) / 2;
  } else {
    sh = nw / boxRatio;
    sy = (nh - sh) / 2;
  }
  return { sx, sy, sw, sh };
}

function drawQrMatrix(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number): void {
  try {
    const qr = qrcode(0, 'M');
    qr.addData(text.length > 180 ? text.slice(0, 177) + '...' : text, 'Byte');
    qr.make();
    const count = qr.getModuleCount();
    // White quiet zone backing (2 modules padding) ensures reliable scanning on dark themes too
    const quiet = 2;
    const cell = size / (count + quiet * 2);
    const pad = cell * quiet;
    ctx.save();
    ctx.fillStyle = '#f7f5ef';
    roundRect(ctx, x - pad - 4, y - pad - 4, size + (pad + 4) * 2, size + (pad + 4) * 2, 8);
    ctx.fill();
    ctx.fillStyle = '#1e1e1e';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect(Math.floor(x + c * cell), Math.floor(y + r * cell), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
    ctx.restore();
  } catch {
    // Never let QR failure break card rendering
  }
}

/** Draw a framed literary quote card on HTMLCanvasElement (2x scale). */
export async function renderShareCardCanvas(
  memo: Memo,
  style: ShareCardStyle,
  settings: MemoflowSettings,
  canvas: HTMLCanvasElement,
  app?: App | null,
): Promise<void> {
  const scale = 2;
  const W = 1080;
  const outerPad = 44;
  const frameInset = 10;
  const cardX = 68;
  const cardW = W - cardX * 2; // 944
  const padX = 68;
  const innerW = cardW - padX * 2; // 808
  const innerLeft = cardX + padX;

  const authorName = deriveAuthorName(settings);
  const { bodyText, sourceLines, imageRefs } = splitShareBody(memo.content);

  // Preload images, avatar & custom QR image in parallel
  const qrEnabled = settings.shareQrEnabled !== false;
  const [images, avatarImg, customQrImg] = await Promise.all([
    app ? resolveShareImages(app, imageRefs, memo.path) : Promise.resolve([]),
    resolveVaultOrUrlImage(app || undefined, settings.shareAvatarPath),
    qrEnabled ? resolveVaultOrUrlImage(app || undefined, settings.shareQrImagePath) : Promise.resolve(null),
  ]);

  // Measure wrapped body with CJK kinsoku (avoid leading closing punctuation on a new line)
  const mCanvas = document.createElement('canvas');
  const mctx = mCanvas.getContext('2d')!;
  const bodyFontSize = 42;
  const lineHeight = Math.round(bodyFontSize * 1.88);
  mctx.font = `500 ${bodyFontSize}px ${SERIF}`;
  if ('letterSpacing' in mctx) (mctx as unknown as { letterSpacing: string }).letterSpacing = '1.5px';

  const lines = wrapLiteraryLines(mctx, bodyText || ' ', innerW, MAX_TEXT_LINES);

  const bodyHeight = lines.length * lineHeight;

  // Image boxes layout
  const imgBoxes = images.map((img) => {
    let w = innerW;
    let h = Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * w);
    const maxH = 560;
    if (h > maxH) h = maxH;
    if (h < 180) h = 180;
    return { img, w, h };
  });
  const imagesHeight = imgBoxes.reduce((acc, b) => acc + b.h + 26, 0);

  // Source / citation block height
  const citations: string[] = [...sourceLines];
  if (!citations.length && memo.tags && memo.tags.length) {
    citations.push(memo.tags.slice(0, 4).map((t) => '#' + t).join('   '));
  }
  const citationFontSize = 29;
  const citationLineHeight = 46;
  const citationsLines: string[] = [];
  mctx.font = `${citationFontSize}px ${SERIF}`;
  for (const c of citations.slice(0, 3)) {
    citationsLines.push(...wrapLiteraryLines(mctx, c, innerW, 2));
  }
  const citationsHeight = citationsLines.length ? citationsLines.length * citationLineHeight + 36 : 0;

  // Header block & footer block heights
  const headerH = 226;
  const footerH = qrEnabled ? 204 : 124;

  const topPad = 62;
  const bottomPad = 58;
  const contentH = bodyHeight + (images.length ? 18 + imagesHeight : 0) + citationsHeight;
  const minCardH = qrEnabled ? 980 : 900;
  const cardH = Math.max(minCardH, Math.ceil(headerH + topPad + contentH + bottomPad + footerH));
  const H = cardY() + cardH + 68;

  function cardY() {
    return 72;
  }
  const cardTop = cardY();

  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // 1. Outer matte background
  ctx.fillStyle = style.outerBg;
  ctx.fillRect(0, 0, W, H);

  // 2. Double hairline mounting frame (classic print framing)
  ctx.strokeStyle = style.frameLine;
  ctx.lineWidth = 2;
  ctx.strokeRect(outerPad, outerPad, W - outerPad * 2, H - outerPad * 2);
  ctx.lineWidth = 1.2;
  ctx.strokeRect(outerPad + frameInset, outerPad + frameInset, W - (outerPad + frameInset) * 2, H - (outerPad + frameInset) * 2);

  // 3. Inner paper / panel
  ctx.fillStyle = style.cardBg;
  ctx.fillRect(cardX, cardTop, cardW, cardH);

  // 4. Header: avatar + name + date
  const avSize = 112;
  const avX = innerLeft;
  const avY = cardTop + 54;
  ctx.save();
  ctx.beginPath();
  ctx.arc(avX + avSize / 2, avY + avSize / 2, avSize / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = style.accent;
  ctx.fill();
  ctx.clip();
  if (avatarImg) {
    const r = coverSrcRect(avatarImg.naturalWidth, avatarImg.naturalHeight, avSize, avSize);
    ctx.drawImage(avatarImg, r.sx, r.sy, r.sw, r.sh, avX, avY, avSize, avSize);
  } else {
    // Monogram seal with first character of author name
    ctx.fillStyle = style.light ? '#ffffff' : style.cardBg;
    ctx.font = `600 56px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((authorName[0] || '语'), avX + avSize / 2, avY + avSize / 2 + 4);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();

  const nameX = avX + avSize + 32;
  ctx.fillStyle = style.text;
  ctx.font = `700 44px ${SERIF}`;
  ctx.fillText(authorName, nameX, avY + 48);

  ctx.fillStyle = style.muted;
  ctx.font = `400 29px ${SERIF}`;
  const dateLabel = memo.dateStr ? memo.dateStr.replace(/-/g, '/') : '';
  const timeLabel = memo.time ? memo.time.slice(0, 5) : '';
  const meta = [dateLabel, timeLabel].filter(Boolean).join(' · ') || 'MemoFlow';
  ctx.fillText(meta, nameX, avY + 102);

  // Header divider line
  const headerDivY = cardTop + headerH - 4;
  drawLine(ctx, cardX, headerDivY, cardX + cardW, headerDivY, style.divider, 1.5);

  // 5. Body prose in serif
  let y = headerDivY + topPad + bodyFontSize;
  ctx.fillStyle = style.text;
  ctx.font = `500 ${bodyFontSize}px ${SERIF}`;
  if ('letterSpacing' in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = '1.5px';
  for (const line of lines) {
    if (line) ctx.fillText(line, innerLeft, y);
    y += lineHeight;
  }
  if ('letterSpacing' in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = '0px';

  // Embedded images
  if (imgBoxes.length) y += 18;
  for (const box of imgBoxes) {
    const drawX = innerLeft + Math.round((innerW - box.w) / 2);
    ctx.save();
    roundRect(ctx, drawX, y - bodyFontSize + 12, box.w, box.h, 8);
    ctx.fillStyle = style.outerBg;
    ctx.fill();
    ctx.clip();
    const r = coverSrcRect(box.img.naturalWidth, box.img.naturalHeight, box.w, box.h);
    ctx.drawImage(box.img, r.sx, r.sy, r.sw, r.sh, drawX, y - bodyFontSize + 12, box.w, box.h);
    ctx.restore();
    // subtle border around image
    ctx.save();
    ctx.strokeStyle = style.divider;
    ctx.lineWidth = 1.2;
    roundRect(ctx, drawX, y - bodyFontSize + 12, box.w, box.h, 8);
    ctx.stroke();
    ctx.restore();
    y += box.h + 26;
  }

  // 6. Source / citation lines (muted serif, smaller)
  if (citationsLines.length) {
    y += 26;
    ctx.fillStyle = style.muted;
    ctx.font = `400 ${citationFontSize}px ${SERIF}`;
    for (const cl of citationsLines) {
      ctx.fillText(cl, innerLeft, y);
      y += citationLineHeight;
    }
  }

  // 7. Footer: divider + brand left + QR right
  const footerDivY = cardTop + cardH - footerH;
  drawLine(ctx, cardX, footerDivY, cardX + cardW, footerDivY, style.divider, 1.5);

  ctx.fillStyle = style.muted;
  ctx.font = `500 30px ${SANS}`;
  const brandLabel = 'MemoFlow · 随想';
  ctx.fillText(brandLabel, innerLeft, footerDivY + 84);

  ctx.font = `400 23px ${SERIF}`;
  const sig = settings.footerSignature || '执笔为语，心落成霖';
  ctx.fillText(sig, innerLeft, footerDivY + 126);

  const qrCaption = (settings.shareQrCaption || '').trim();
  if (qrCaption && customQrImg) {
    ctx.font = `400 22px ${SERIF}`;
    ctx.fillText(qrCaption, innerLeft, footerDivY + 168);
  }

  if (qrEnabled) {
    if (customQrImg) {
      // Draw the uploaded QR image as-is (square box, contained) so center logo stays untouched
      const boxSize = 146;
      const boxX = cardX + cardW - padX - boxSize;
      const boxY = footerDivY + (footerH - boxSize) / 2 - 6;
      ctx.save();
      ctx.fillStyle = '#ffffff';
      roundRect(ctx, boxX, boxY, boxSize, boxSize, 10);
      ctx.fill();
      ctx.strokeStyle = style.divider;
      ctx.lineWidth = 1.5;
      roundRect(ctx, boxX, boxY, boxSize, boxSize, 10);
      ctx.stroke();
      ctx.beginPath();
      roundRect(ctx, boxX + 3, boxY + 3, boxSize - 6, boxSize - 6, 8);
      ctx.clip();
      ctx.drawImage(customQrImg, boxX + 3, boxY + 3, boxSize - 6, boxSize - 6);
      ctx.restore();
    } else {
      const qrSize = 126;
      const qrX = cardX + cardW - padX - qrSize;
      const qrY = footerDivY + (footerH - qrSize) / 2 - 4;
      const qrText = `「${bodyText.replace(/\s+/g, ' ').slice(0, 100)}」 —— ${authorName}`.trim();
      drawQrMatrix(ctx, qrText || 'MemoFlow', qrX, qrY, qrSize);
    }
  }
}

/** Greedy CJK/English line wrapping with basic kinsoku (no leading closing punctuation). */
export function wrapLiteraryLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const out: string[] = [];
  const paragraphs = text.split('\n');
  const closePunct = '，。；：？！、）】》」』,.!?;:)\]}%"\'’';
  const openPunct = '（【《「『([{"\'‘';

  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p].trim();
    if (!para) {
      // collapse multiple blank lines into small half-break
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    let line = '';
    let i = 0;
    while (i < para.length) {
      const ch = para[i];
      // attach opening quote/bracket to following char so it isn't orphaned at line end
      const nextCh = i + 1 < para.length ? para[i + 1] : '';
      const test = line + ch;
      if (line && ctx.measureText(test).width > maxWidth) {
        // Kinsoku: if current ch is closing punctuation, keep it on this line
        if (closePunct.includes(ch)) {
          out.push(test);
          line = '';
          i++;
          if (out.length >= maxLines) return finalizeTruncated(out, maxLines);
          continue;
        }
        // Kinsoku: if last char of line is opening bracket, move it down to next line
        if (openPunct.includes(line[line.length - 1]) && line.length > 1) {
          const moved = line[line.length - 1];
          out.push(line.slice(0, -1));
          line = moved + ch + (nextCh && openPunct.includes(ch) ? nextCh : '');
          i += nextCh && openPunct.includes(ch) ? 2 : 1;
        } else {
          out.push(line);
          line = ch;
          i++;
        }
        if (out.length >= maxLines) return finalizeTruncated(out, maxLines);
      } else {
        line += ch;
        i++;
      }
    }
    if (line) out.push(line);
    if (out.length >= maxLines) return finalizeTruncated(out, maxLines);
  }
  return out.filter((l, idx) => !(l === '' && idx === out.length - 1)).slice(0, maxLines);
}

function finalizeTruncated(lines: string[], maxLines: number): string[] {
  const sliced = lines.slice(0, maxLines);
  if (sliced.length) {
    let last = sliced[sliced.length - 1].replace(/[…\s]+$/, '');
    while (last.length > 4 && last.endsWith('…')) last = last.slice(0, -1);
    sliced[sliced.length - 1] = last + '…';
  }
  return sliced;
}

function drawLine(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width: number): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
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
