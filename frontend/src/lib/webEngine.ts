/**
 * 100% In-Browser Lossless PDF Engine powered by MuPDF WebAssembly (`mupdf`).
 *
 * Mirrors every capability of the Python PyMuPDF desktop engine while running
 * completely inside the user's browser — zero server uploads, zero file size
 * upload caps, and full AES-256/AES-128 encryption & decryption support.
 */

import * as mupdf from 'mupdf';
import JSZip from 'jszip';
import type {
  CompressionAnalysis,
  CompressionOptions,
  CompressionPreviewResult,
  EditorAnnotation,
  ExtractedTextBlock,
  PageThumbnail,
  PdfDocumentInfo,
  PdfPermissions,
  PdfSecurityInfo,
  SignaturePlacement,
  WatermarkConfig,
} from '../types';
import {
  cleanSignatureDataUrl,
  dataUrlToUint8,
  deleteBrowserSignature,
  getStem,
  hexToRgbFloat,
  listBrowserSignatures,
  loadBrowserTheme,
  openBrowserFilePicker,
  parsePageRangeIndices,
  parseRangeGroups,
  prepareImageBytesWithOpacityAndRotation,
  reencodeRgbaToJpeg,
  resolvePageScope,
  rgbFloatToHex,
  sanitizeFilename,
  saveBrowserSignature,
  saveBrowserTheme,
  triggerBrowserDownload,
  uint8ToDataUrl,
} from './webHelpers.ts';

// ---------------------------------------------------------------------------
// Virtual In-Memory File Registry (Files never leave the browser)
// ---------------------------------------------------------------------------

interface VirtualFile {
  path: string;
  name: string;
  stem: string;
  bytes: Uint8Array;
  mime: string;
  updatedAt: number;
}

const virtualFiles = new Map<string, VirtualFile>();
const renderCache = new Map<string, string>();
let fileCounter = 0;

function trimRenderCache() {
  while (renderCache.size > 110) {
    const firstKey = renderCache.keys().next().value;
    if (firstKey !== undefined) renderCache.delete(firstKey);
    else break;
  }
}

export function registerVirtualFile(
  name: string,
  bytes: Uint8Array,
  mime = 'application/pdf',
  existingPath?: string
): VirtualFile {
  const safeName = name || 'document.pdf';
  const path = existingPath || `web://f${++fileCounter}/${safeName}`;
  const entry: VirtualFile = {
    path,
    name: safeName,
    stem: getStem(safeName),
    bytes,
    mime,
    updatedAt: Date.now(),
  };
  virtualFiles.set(path, entry);
  // Invalidate cached page renders for this path
  for (const key of Array.from(renderCache.keys())) {
    if (key.startsWith(`${path}|`)) renderCache.delete(key);
  }
  return entry;
}

export function getVirtualFile(path: string): VirtualFile {
  const f = virtualFiles.get(path);
  if (!f) throw new Error(`File not found in browser workspace: ${path}`);
  return f;
}

export function listRecentVirtualPdfs() {
  return Array.from(virtualFiles.values())
    .filter((f) => f.mime === 'application/pdf')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8)
    .map((f) => ({ path: f.path, name: f.name, sizeBytes: f.bytes.byteLength }));
}

export async function registerDroppedBrowserFiles(files: File[]): Promise<string[]> {
  const paths: string[] = [];
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const vf = registerVirtualFile(file.name, bytes, 'application/pdf');
    paths.push(vf.path);
  }
  return paths;
}

// ---------------------------------------------------------------------------
// PDF Helper Primitives (Fonts, Streams, Transforms, Permissions)
// ---------------------------------------------------------------------------

function openPdfFromBytes(bytes: Uint8Array): mupdf.PDFDocument {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF();
  if (!doc) throw new Error('The selected file is not a valid PDF document.');
  return doc;
}

function docHasEncryption(doc: mupdf.PDFDocument): boolean {
  if (doc.needsPassword()) return true;
  const encMeta = doc.getMetaData(mupdf.Document.META_ENCRYPTION);
  if (encMeta && encMeta.toLowerCase() !== 'none') return true;
  try {
    const encObj = doc.getTrailer().get('Encrypt');
    return Boolean(encObj && !encObj.isNull());
  } catch {
    return false;
  }
}

function decodeDocPermissions(doc: mupdf.PDFDocument): PdfPermissions {
  const allowPrintLow = doc.hasPermission('print');
  const allowPrintHq = doc.hasPermission('print-hq');
  const printMode: PdfPermissions['printMode'] =
    allowPrintLow && allowPrintHq ? 'high' : allowPrintLow ? 'low' : 'none';
  return {
    printMode,
    allowCopy: doc.hasPermission('copy'),
    allowModify: doc.hasPermission('edit'),
    allowAnnotate: doc.hasPermission('annotate'),
  };
}

function buildPermissionsBitmask(perms?: PdfPermissions): number {
  const p = perms ?? { printMode: 'high', allowCopy: true, allowModify: false, allowAnnotate: true };
  let mask = 0;
  if (p.printMode === 'high') mask |= 4 | 2048;
  else if (p.printMode === 'low') mask |= 4;
  if (p.allowCopy) mask |= 16 | 512;
  if (p.allowModify) mask |= 8 | 1024;
  if (p.allowAnnotate) mask |= 32 | 256;
  return mask;
}

function resolveBase14Name(family = 'helvetica', bold = false, italic = false): string {
  const fam = (family || 'helvetica').toLowerCase();
  if (fam === 'times') {
    if (bold && italic) return 'Times-BoldItalic';
    if (bold) return 'Times-Bold';
    if (italic) return 'Times-Italic';
    return 'Times-Roman';
  }
  if (fam === 'courier') {
    if (bold && italic) return 'Courier-BoldOblique';
    if (bold) return 'Courier-Bold';
    if (italic) return 'Courier-Oblique';
    return 'Courier';
  }
  if (bold && italic) return 'Helvetica-BoldOblique';
  if (bold) return 'Helvetica-Bold';
  if (italic) return 'Helvetica-Oblique';
  return 'Helvetica';
}

function escapePdfLiteralString(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x5c) out += '\\\\';
    else if (code === 0x28) out += '\\(';
    else if (code === 0x29) out += '\\)';
    else if (code >= 32 && code <= 126) out += text[i];
    else if (code <= 255) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return out;
}

function isLatinSafe(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 255) return false;
  }
  return true;
}

function measureTextWidthPt(font: mupdf.Font, text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    const gid = font.encodeCharacter(ch);
    w += font.advanceGlyph(gid, 0) * fontSize;
  }
  return w;
}

function wrapTextLines(font: mupdf.Font, text: string, fontSize: number, maxWidthPt: number): string[] {
  const result: string[] = [];
  const paragraphs = text.split(/\r?\n/);
  for (const para of paragraphs) {
    if (!para) {
      result.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (!current || measureTextWidthPt(font, candidate, fontSize) <= maxWidthPt) {
        current = candidate;
      } else {
        result.push(current);
        current = word;
      }
    }
    if (current) result.push(current);
  }
  return result.length > 0 ? result : [''];
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.abs(n) < 1e-6 ? '0' : Number(n.toFixed(4)).toString();
}

function getPageRotate(pageObj: mupdf.PDFObject): number {
  const r = pageObj.getInheritable('Rotate');
  if (r && !r.isNull()) {
    return (((Math.round(r.asNumber()) % 360) + 360) % 360);
  }
  return 0;
}

function setPageRotate(doc: mupdf.PDFDocument, pageObj: mupdf.PDFObject, angleDeg: number): void {
  const norm = (((Math.round(angleDeg) % 360) + 360) % 360);
  pageObj.put('Rotate', doc.newInteger(norm));
}

/**
 * Render non-Latin text (e.g. CJK / Emoji) cleanly onto a crisp high-DPI transparent
 * canvas PNG so Unicode edits and watermarks work in every browser seamlessly.
 */
function renderUnicodeTextToPng(
  text: string,
  widthPt: number,
  heightPt: number,
  fontSizePt: number,
  fontFamily: string,
  bold: boolean,
  italic: boolean,
  colorHex: string,
  align: string
): Uint8Array | null {
  if (typeof document === 'undefined') return null;
  const scale = 3; // 216 DPI crisp vector-like text raster
  const wPx = Math.max(24, Math.ceil(widthPt * scale));
  const hPx = Math.max(24, Math.ceil(Math.max(heightPt, fontSizePt * 1.6) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = wPx;
  canvas.height = hPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cssFam =
    fontFamily === 'times'
      ? 'Georgia, "Times New Roman", serif'
      : fontFamily === 'courier'
      ? '"Courier New", monospace'
      : '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.font = `${italic ? 'italic ' : ''}${bold ? '700 ' : '400 '}${fontSizePt * scale}px ${cssFam}`;
  ctx.fillStyle = colorHex;
  ctx.textBaseline = 'top';
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';

  const lines = text.split(/\r?\n/);
  const x = align === 'center' ? wPx / 2 : align === 'right' ? wPx - 4 : 4;
  const lineH = fontSizePt * scale * 1.25;
  lines.forEach((ln, idx) => {
    ctx.fillText(ln, x, 2 + idx * lineH);
  });
  return dataUrlToUint8(canvas.toDataURL('image/png'));
}

/**
 * Context for building pure lossless PDF vector & image content streams onto a page
 * in visual top-down coordinates (automatically transformed via `Matrix.invert(page.getTransform())`).
 */
class PageOverlayBuilder {
  private doc: mupdf.PDFDocument;
  private page: mupdf.PDFPage;
  private bounds: mupdf.Rect;
  private ops: string[] = [];
  private fonts = new Map<string, { resName: string; obj: mupdf.PDFObject; font: mupdf.Font }>();
  private gstates = new Map<string, { resName: string; obj: mupdf.PDFObject }>();
  private xobjects = new Map<string, mupdf.PDFObject>();
  private resCounter = 0;

  constructor(doc: mupdf.PDFDocument, page: mupdf.PDFPage) {
    this.doc = doc;
    this.page = page;
    this.bounds = page.getBounds();
  }

  get widthPt(): number {
    return Math.max(1, this.bounds[2] - this.bounds[0]);
  }

  get heightPt(): number {
    return Math.max(1, this.bounds[3] - this.bounds[1]);
  }

  normToRect(x: number, y: number, w: number, h: number): [number, number, number, number] {
    const x0 = this.bounds[0] + x * this.widthPt;
    const y0 = this.bounds[1] + y * this.heightPt;
    const x1 = x0 + w * this.widthPt;
    const y1 = y0 + h * this.heightPt;
    return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  }

  normToPoint(x: number, y: number): [number, number] {
    return [this.bounds[0] + x * this.widthPt, this.bounds[1] + y * this.heightPt];
  }

  private ensureFont(base14Name: string): { resName: string; font: mupdf.Font } {
    const existing = this.fonts.get(base14Name);
    if (existing) return existing;
    const resName = `JSF${++this.resCounter}`;
    const font = new mupdf.Font(base14Name);
    const obj = this.doc.addSimpleFont(font, 'Latin');
    this.fonts.set(base14Name, { resName, obj, font });
    return { resName, font };
  }

  private ensureAlpha(fillAlpha: number, strokeAlpha = fillAlpha): string {
    const fa = Math.max(0.01, Math.min(1, Number(fillAlpha.toFixed(3))));
    const sa = Math.max(0.01, Math.min(1, Number(strokeAlpha.toFixed(3))));
    const key = `${fa}_${sa}`;
    const existing = this.gstates.get(key);
    if (existing) return existing.resName;
    const resName = `JSGS${++this.resCounter}`;
    const dict = this.doc.newDictionary();
    dict.put('Type', this.doc.newName('ExtGState'));
    dict.put('ca', this.doc.newReal(fa));
    dict.put('CA', this.doc.newReal(sa));
    const obj = this.doc.addObject(dict);
    this.gstates.set(key, { resName, obj });
    return resName;
  }

  private wrapRotation(cx: number, cy: number, rotationDeg: number, body: string): string {
    const ang = ((rotationDeg || 0) % 360 + 360) % 360;
    if (Math.abs(ang) < 0.05) return body;
    const rad = (ang * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    // In visual top-down coordinates, positive angle rotates clockwise
    return (
      `q 1 0 0 1 ${fmt(cx)} ${fmt(cy)} cm ` +
      `${fmt(c)} ${fmt(s)} ${fmt(-s)} ${fmt(c)} 0 0 cm ` +
      `1 0 0 1 ${fmt(-cx)} ${fmt(-cy)} cm\n${body}\nQ\n`
    );
  }

  drawRect(
    rect: [number, number, number, number],
    opts: {
      fillRgb?: [number, number, number] | null;
      strokeRgb?: [number, number, number] | null;
      strokeWidth?: number;
      fillOpacity?: number;
      strokeOpacity?: number;
      rotationDeg?: number;
    }
  ): void {
    const [x0, y0, x1, y1] = rect;
    const w = x1 - x0;
    const h = y1 - y0;
    const gs = this.ensureAlpha(opts.fillOpacity ?? 1, opts.strokeOpacity ?? 1);
    const parts: string[] = [`q /${gs} gs`];
    if (opts.fillRgb) parts.push(`${fmt(opts.fillRgb[0])} ${fmt(opts.fillRgb[1])} ${fmt(opts.fillRgb[2])} rg`);
    if (opts.strokeRgb) {
      parts.push(`${fmt(opts.strokeRgb[0])} ${fmt(opts.strokeRgb[1])} ${fmt(opts.strokeRgb[2])} RG`);
      parts.push(`${fmt(Math.max(0.5, opts.strokeWidth ?? 1.5))} w`);
    }
    parts.push(`${fmt(x0)} ${fmt(y0)} ${fmt(w)} ${fmt(h)} re`);
    if (opts.fillRgb && opts.strokeRgb) parts.push('B');
    else if (opts.fillRgb) parts.push('f');
    else if (opts.strokeRgb) parts.push('S');
    parts.push('Q');
    const body = parts.join(' ');
    this.ops.push(this.wrapRotation((x0 + x1) / 2, (y0 + y1) / 2, opts.rotationDeg ?? 0, body));
  }

  drawEllipse(
    rect: [number, number, number, number],
    opts: {
      fillRgb?: [number, number, number] | null;
      strokeRgb?: [number, number, number] | null;
      strokeWidth?: number;
      fillOpacity?: number;
      strokeOpacity?: number;
      rotationDeg?: number;
    }
  ): void {
    const [x0, y0, x1, y1] = rect;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = (x1 - x0) / 2;
    const ry = (y1 - y0) / 2;
    const k = 0.5522847498;
    const ox = rx * k;
    const oy = ry * k;
    const gs = this.ensureAlpha(opts.fillOpacity ?? 1, opts.strokeOpacity ?? 1);

    const parts: string[] = [`q /${gs} gs`];
    if (opts.fillRgb) parts.push(`${fmt(opts.fillRgb[0])} ${fmt(opts.fillRgb[1])} ${fmt(opts.fillRgb[2])} rg`);
    if (opts.strokeRgb) {
      parts.push(`${fmt(opts.strokeRgb[0])} ${fmt(opts.strokeRgb[1])} ${fmt(opts.strokeRgb[2])} RG`);
      parts.push(`${fmt(Math.max(0.5, opts.strokeWidth ?? 1.5))} w`);
    }
    parts.push(`${fmt(cx + rx)} ${fmt(cy)} m`);
    parts.push(`${fmt(cx + rx)} ${fmt(cy + oy)} ${fmt(cx + ox)} ${fmt(cy + ry)} ${fmt(cx)} ${fmt(cy + ry)} c`);
    parts.push(`${fmt(cx - ox)} ${fmt(cy + ry)} ${fmt(cx - rx)} ${fmt(cy + oy)} ${fmt(cx - rx)} ${fmt(cy)} c`);
    parts.push(`${fmt(cx - rx)} ${fmt(cy - oy)} ${fmt(cx - ox)} ${fmt(cy - ry)} ${fmt(cx)} ${fmt(cy - ry)} c`);
    parts.push(`${fmt(cx + ox)} ${fmt(cy - ry)} ${fmt(cx + rx)} ${fmt(cy - oy)} ${fmt(cx + rx)} ${fmt(cy)} c h`);
    if (opts.fillRgb && opts.strokeRgb) parts.push('B');
    else if (opts.fillRgb) parts.push('f');
    else if (opts.strokeRgb) parts.push('S');
    parts.push('Q');
    this.ops.push(this.wrapRotation(cx, cy, opts.rotationDeg ?? 0, parts.join(' ')));
  }

  drawPolyline(
    pts: Array<[number, number]>,
    opts: { strokeRgb: [number, number, number]; strokeWidth: number; opacity: number; closeAndFill?: boolean }
  ): void {
    if (pts.length < 2) return;
    const gs = this.ensureAlpha(opts.opacity, opts.opacity);
    const [r, g, b] = opts.strokeRgb;
    const segs = pts.map(([x, y], i) => `${fmt(x)} ${fmt(y)} ${i === 0 ? 'm' : 'l'}`).join(' ');
    const op = opts.closeAndFill ? 'h B' : 'S';
    this.ops.push(
      `q /${gs} gs 1 J 1 j ${fmt(Math.max(0.6, opts.strokeWidth))} w ` +
        `${fmt(r)} ${fmt(g)} ${fmt(b)} RG ${opts.closeAndFill ? `${fmt(r)} ${fmt(g)} ${fmt(b)} rg ` : ''}` +
        `${segs} ${op} Q`
    );
  }

  drawTextBox(
    rect: [number, number, number, number],
    text: string,
    opts: {
      fontFamily?: string;
      fontSizePt?: number;
      bold?: boolean;
      italic?: boolean;
      colorHex?: string;
      align?: 'left' | 'center' | 'right';
      opacity?: number;
      rotationDeg?: number;
    }
  ): void {
    if (!text) return;
    const [x0, y0, x1, y1] = rect;
    const w = Math.max(20, x1 - x0);
    const h = Math.max(12, y1 - y0);
    const fs = Math.max(4, opts.fontSizePt ?? 14);
    const colorHex = opts.colorHex ?? '#111827';
    const align = opts.align ?? 'left';

    if (!isLatinSafe(text)) {
      const pngBytes = renderUnicodeTextToPng(
        text,
        w,
        h,
        fs,
        opts.fontFamily ?? 'helvetica',
        Boolean(opts.bold),
        Boolean(opts.italic),
        colorHex,
        align
      );
      if (pngBytes) {
        this.drawImage(rect, pngBytes, {
          opacity: opts.opacity ?? 1,
          rotationDeg: opts.rotationDeg ?? 0,
          keepProportion: false,
        });
        return;
      }
    }

    const base14 = resolveBase14Name(opts.fontFamily, opts.bold, opts.italic);
    const { resName, font } = this.ensureFont(base14);
    const rgb = hexToRgbFloat(colorHex, [0.07, 0.09, 0.15]);
    const gs = this.ensureAlpha(opts.opacity ?? 1, opts.opacity ?? 1);
    const lines = wrapTextLines(font, text, fs, Math.max(w, fs * 2));
    const lineH = fs * 1.24;

    const cmds: string[] = [
      `q /${gs} gs ${fmt(rgb[0])} ${fmt(rgb[1])} ${fmt(rgb[2])} rg BT /${resName} ${fmt(fs)} Tf`,
    ];
    lines.forEach((ln, idx) => {
      const lw = measureTextWidthPt(font, ln, fs);
      let tx = x0;
      if (align === 'center') tx = x0 + (w - lw) / 2;
      else if (align === 'right') tx = x1 - lw;
      const baselineY = y0 + fs * 0.92 + idx * lineH;
      // Local Y-flip (1 0 0 -1) keeps text right-side-up inside visual top-down coordinate space
      cmds.push(`1 0 0 -1 ${fmt(tx)} ${fmt(baselineY)} Tm (${escapePdfLiteralString(ln)}) Tj`);
    });
    cmds.push('ET Q');
    this.ops.push(this.wrapRotation((x0 + x1) / 2, (y0 + y1) / 2, opts.rotationDeg ?? 0, cmds.join('\n')));
  }

  drawCenteredLines(
    cx: number,
    cy: number,
    lines: string[],
    opts: {
      fontFamily?: string;
      fontSizePt: number;
      bold?: boolean;
      italic?: boolean;
      colorHex?: string;
      opacity?: number;
      rotationDeg?: number;
    }
  ): void {
    const joined = lines.join('\n');
    const fs = opts.fontSizePt;
    const base14 = resolveBase14Name(opts.fontFamily, opts.bold, opts.italic);
    const { resName, font } = this.ensureFont(base14);

    if (!isLatinSafe(joined)) {
      const estW = Math.max(fs * 4, Math.max(...lines.map((l) => l.length)) * fs * 0.9);
      const estH = lines.length * fs * 1.4;
      const pngBytes = renderUnicodeTextToPng(
        joined,
        estW,
        estH,
        fs,
        opts.fontFamily ?? 'helvetica',
        Boolean(opts.bold),
        Boolean(opts.italic),
        opts.colorHex ?? '#64748b',
        'center'
      );
      if (pngBytes) {
        this.drawImage(
          [cx - estW / 2, cy - estH / 2, cx + estW / 2, cy + estH / 2],
          pngBytes,
          { opacity: opts.opacity ?? 0.25, rotationDeg: opts.rotationDeg ?? 0, keepProportion: true }
        );
        return;
      }
    }

    const rgb = hexToRgbFloat(opts.colorHex ?? '#64748b', [0.39, 0.45, 0.55]);
    const gs = this.ensureAlpha(opts.opacity ?? 0.25, opts.opacity ?? 0.25);
    const lineH = fs * 1.2;
    const totalH = lineH * lines.length;
    const startY = cy - totalH / 2 + fs * 0.85;

    const cmds: string[] = [
      `q /${gs} gs ${fmt(rgb[0])} ${fmt(rgb[1])} ${fmt(rgb[2])} rg BT /${resName} ${fmt(fs)} Tf`,
    ];
    lines.forEach((ln, idx) => {
      const lw = measureTextWidthPt(font, ln, fs);
      const tx = cx - lw / 2;
      const ty = startY + idx * lineH;
      cmds.push(`1 0 0 -1 ${fmt(tx)} ${fmt(ty)} Tm (${escapePdfLiteralString(ln)}) Tj`);
    });
    cmds.push('ET Q');
    this.ops.push(this.wrapRotation(cx, cy, opts.rotationDeg ?? 0, cmds.join('\n')));
  }

  drawImage(
    rect: [number, number, number, number],
    imageBytes: Uint8Array,
    opts: { opacity?: number; rotationDeg?: number; keepProportion?: boolean } = {}
  ): void {
    const img = new mupdf.Image(imageBytes);
    const iw = Math.max(1, img.getWidth());
    const ih = Math.max(1, img.getHeight());
    const imgRef = this.doc.addImage(img);
    const resName = `JSIM${++this.resCounter}`;
    this.xobjects.set(resName, imgRef);

    let [x0, y0, x1, y1] = rect;
    let w = Math.max(1, x1 - x0);
    let h = Math.max(1, y1 - y0);

    if (opts.keepProportion !== false) {
      const imgAspect = iw / ih;
      const boxAspect = w / h;
      if (imgAspect > boxAspect) {
        const fitH = w / imgAspect;
        const dy = (h - fitH) / 2;
        y0 += dy;
        h = fitH;
      } else {
        const fitW = h * imgAspect;
        const dx = (w - fitW) / 2;
        x0 += dx;
        w = fitW;
      }
      x1 = x0 + w;
      y1 = y0 + h;
    }

    const gs = this.ensureAlpha(opts.opacity ?? 1, opts.opacity ?? 1);
    // Negative height (-h) with y0 + h flips unit image square upright inside visual top-down space
    const body = `q /${gs} gs ${fmt(w)} 0 0 ${fmt(-h)} ${fmt(x0)} ${fmt(y0 + h)} cm /${resName} Do Q`;
    this.ops.push(this.wrapRotation((x0 + x1) / 2, (y0 + y1) / 2, opts.rotationDeg ?? 0, body));
  }

  commit(overlay = true): void {
    if (this.ops.length === 0) return;

    const inv = mupdf.Matrix.invert(this.page.getTransform());
    const streamStr = `q\n${inv.map(fmt).join(' ')} cm\n${this.ops.join('\n')}\nQ\n`;
    const newStreamRef = this.doc.addStream(streamStr, this.doc.newDictionary());

    const pageObj = this.page.getObject();

    // Ensure /Resources dictionary exists and register our Font, ExtGState, XObject entries
    let resources = pageObj.get('Resources');
    if (!resources || resources.isNull()) {
      resources = this.doc.newDictionary();
      pageObj.put('Resources', resources);
    } else if (resources.isIndirect()) {
      // Clone/resolve safely so shared page resources don't collide
      resources = resources.resolve();
    }

    const mergeSubDict = (key: string, entries: Array<[string, mupdf.PDFObject]>) => {
      if (entries.length === 0) return;
      let sub = resources.get(key);
      if (!sub || sub.isNull()) {
        sub = this.doc.newDictionary();
        resources.put(key, sub);
      } else if (sub.isIndirect()) {
        sub = sub.resolve();
      }
      for (const [name, ref] of entries) {
        sub.put(name, ref);
      }
    };

    mergeSubDict(
      'Font',
      Array.from(this.fonts.values()).map((f) => [f.resName, f.obj])
    );
    mergeSubDict(
      'ExtGState',
      Array.from(this.gstates.values()).map((g) => [g.resName, g.obj])
    );
    mergeSubDict('XObject', Array.from(this.xobjects.entries()));

    // Wrap existing page contents cleanly with q ... Q so graphics state never leaks
    const qOpen = this.doc.addStream('q\n', this.doc.newDictionary());
    const qClose = this.doc.addStream('\nQ\n', this.doc.newDictionary());

    const existing = pageObj.get('Contents');
    const arr = this.doc.newArray();
    if (!overlay) arr.push(newStreamRef);

    if (existing && !existing.isNull()) {
      arr.push(qOpen);
      if (existing.isArray()) {
        for (let i = 0; i < existing.length; i++) {
          arr.push(existing.get(i));
        }
      } else {
        arr.push(existing);
      }
      arr.push(qClose);
    }

    if (overlay) arr.push(newStreamRef);
    pageObj.put('Contents', arr);
  }
}

function saveDocLosslessBytes(doc: mupdf.PDFDocument): Uint8Array {
  const buf = doc.saveToBuffer('compress,garbage=3');
  return new Uint8Array(buf.asUint8Array());
}

// ---------------------------------------------------------------------------
// 1. Inspect, Render & Text Extraction
// ---------------------------------------------------------------------------

export function webInspectPdf(path: string): PdfDocumentInfo {
  const vf = getVirtualFile(path);
  const doc = openPdfFromBytes(vf.bytes);
  try {
    const isEncrypted = docHasEncryption(doc);
    if (doc.needsPassword()) {
      return {
        path: vf.path,
        name: vf.name,
        stem: vf.stem,
        folder: 'Downloads',
        sizeBytes: vf.bytes.byteLength,
        pageCount: 0,
        title: '',
        author: '',
        subject: '',
        creator: '',
        isEncrypted: true,
        needsPassword: true,
        locked: true,
        pages: [],
      };
    }

    const pageCount = doc.countPages();
    const pages = [];
    for (let idx = 0; idx < pageCount; idx++) {
      const page = doc.loadPage(idx);
      const b = page.getBounds();
      const w = Math.max(1, b[2] - b[0]);
      const h = Math.max(1, b[3] - b[1]);
      pages.push({
        index: idx,
        widthPt: Number(w.toFixed(2)),
        heightPt: Number(h.toFixed(2)),
        rotation: getPageRotate(page.getObject()),
        aspectRatio: Number((w / h).toFixed(4)),
      });
    }

    return {
      path: vf.path,
      name: vf.name,
      stem: vf.stem,
      folder: 'Downloads',
      sizeBytes: vf.bytes.byteLength,
      pageCount,
      title: doc.getMetaData(mupdf.Document.META_INFO_TITLE) || '',
      author: doc.getMetaData(mupdf.Document.META_INFO_AUTHOR) || '',
      subject: doc.getMetaData(mupdf.Document.META_INFO_SUBJECT) || '',
      creator: doc.getMetaData(mupdf.Document.META_INFO_CREATOR) || '',
      isEncrypted,
      needsPassword: false,
      locked: false,
      permissions: decodeDocPermissions(doc),
      pages,
    };
  } finally {
    doc.destroy();
  }
}

export function webRenderPage(
  path: string,
  pageIndex: number,
  maxWidth = 1280,
  rotationDelta = 0
): { pageIndex: number; widthPt: number; heightPt: number; dataUrl: string } {
  const vf = getVirtualFile(path);
  const rot = (((Math.round(rotationDelta) % 360) + 360) % 360);
  const cacheKey = `${vf.path}|${vf.updatedAt}|p${pageIndex}|w${maxWidth}|r${rot}`;
  const doc = openPdfFromBytes(vf.bytes);

  try {
    const count = doc.countPages();
    if (pageIndex < 0 || pageIndex >= count) {
      throw new Error(`Page index ${pageIndex} out of range.`);
    }
    const pageObj = doc.findPage(pageIndex);
    if (rot) {
      setPageRotate(doc, pageObj, getPageRotate(pageObj) + rot);
    }
    const page = doc.loadPage(pageIndex);
    const b = page.getBounds();
    const wPt = Math.max(1, b[2] - b[0]);
    const hPt = Math.max(1, b[3] - b[1]);

    const cached = renderCache.get(cacheKey);
    if (cached) {
      return { pageIndex, widthPt: Number(wPt.toFixed(2)), heightPt: Number(hPt.toFixed(2)), dataUrl: cached };
    }

    const scale = Math.max(0.35, Math.min(3.0, maxWidth / wPt));
    const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
    const pngBytes = pix.asPNG();
    const dataUrl = uint8ToDataUrl(pngBytes, 'image/png');
    pix.destroy();

    renderCache.set(cacheKey, dataUrl);
    trimRenderCache();
    return { pageIndex, widthPt: Number(wPt.toFixed(2)), heightPt: Number(hPt.toFixed(2)), dataUrl };
  } finally {
    doc.destroy();
  }
}

export function webRenderThumbnails(
  path: string,
  maxDim = 220,
  pageIndices?: number[] | null
): PageThumbnail[] {
  const vf = getVirtualFile(path);
  const doc = openPdfFromBytes(vf.bytes);
  const out: PageThumbnail[] = [];
  try {
    const count = doc.countPages();
    const targets = pageIndices && pageIndices.length > 0 ? pageIndices : Array.from({ length: count }, (_, i) => i);
    for (const idx of targets) {
      if (idx < 0 || idx >= count) continue;
      const cacheKey = `${vf.path}|${vf.updatedAt}|t${idx}|d${maxDim}`;
      const page = doc.loadPage(idx);
      const b = page.getBounds();
      const wPt = Math.max(1, b[2] - b[0]);
      const hPt = Math.max(1, b[3] - b[1]);
      let dataUrl = renderCache.get(cacheKey);
      if (!dataUrl) {
        const scale = Math.max(0.18, Math.min(1.5, maxDim / Math.max(wPt, hPt)));
        const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
        const jpgBytes = pix.asJPEG(85);
        pix.destroy();
        dataUrl = uint8ToDataUrl(jpgBytes, 'image/jpeg');
        renderCache.set(cacheKey, dataUrl);
        trimRenderCache();
      }
      out.push({
        index: idx,
        widthPt: Number(wPt.toFixed(2)),
        heightPt: Number(hPt.toFixed(2)),
        dataUrl,
      });
    }
    return out;
  } finally {
    doc.destroy();
  }
}

export function webExtractTextBlocks(
  path: string,
  pageIndex: number,
  rotationDelta = 0
): ExtractedTextBlock[] {
  const vf = getVirtualFile(path);
  const rot = (((Math.round(rotationDelta) % 360) + 360) % 360);
  const doc = openPdfFromBytes(vf.bytes);
  try {
    if (pageIndex < 0 || pageIndex >= doc.countPages()) return [];
    const pageObj = doc.findPage(pageIndex);
    if (rot) setPageRotate(doc, pageObj, getPageRotate(pageObj) + rot);
    const page = doc.loadPage(pageIndex);
    const b = page.getBounds();
    const wPt = Math.max(1, b[2] - b[0]);
    const hPt = Math.max(1, b[3] - b[1]);

    const stext = page.toStructuredText('preserve-whitespace');
    const json = JSON.parse(stext.asJSON(1));
    stext.destroy();

    const blocks: ExtractedTextBlock[] = [];
    let counter = 0;

    for (const blk of json.blocks || []) {
      if (blk.type !== 'text') continue;
      for (const ln of blk.lines || []) {
        const text = String(ln.text || '').trim();
        if (!text || !ln.bbox) continue;
        const nx = (ln.bbox.x - b[0]) / wPt;
        const ny = (ln.bbox.y - b[1]) / hPt;
        const nw = ln.bbox.w / wPt;
        const nh = ln.bbox.h / hPt;
        if (nw <= 0.002 || nh <= 0.002) continue;

        const fontName = String(ln.font?.name || '').toLowerCase();
        const fontFam = String(ln.font?.family || '').toLowerCase();
        let family: 'helvetica' | 'times' | 'courier' = 'helvetica';
        if (fontName.includes('times') || fontFam === 'serif') family = 'times';
        else if (fontName.includes('cour') || fontFam === 'monospace') family = 'courier';

        const bold = ln.font?.weight === 'bold' || fontName.includes('bold');
        const italic = ln.font?.style === 'italic' || fontName.includes('italic') || fontName.includes('oblique');
        const size = Math.max(6, Math.min(96, Number((ln.font?.size || 12).toFixed(1))));

        blocks.push({
          id: `txt_${pageIndex}_${counter++}`,
          text,
          x: Number(Math.max(0, Math.min(1, nx)).toFixed(5)),
          y: Number(Math.max(0, Math.min(1, ny)).toFixed(5)),
          width: Number(Math.max(0.005, Math.min(1, nw)).toFixed(5)),
          height: Number(Math.max(0.005, Math.min(1, nh)).toFixed(5)),
          fontFamily: family,
          fontSizePt: size,
          bold,
          italic,
          color: '#111827',
        });
      }
    }
    return blocks;
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 2. Lossless Edit & Save (All 11 Annotation Types + True Redaction)
// ---------------------------------------------------------------------------

async function applyAnnotationToBuilder(
  builder: PageOverlayBuilder,
  ann: EditorAnnotation
): Promise<void> {
  const kind = ann.type;
  const opacity = Math.max(0, Math.min(1, ann.opacity ?? 1));
  const rotation = ann.rotation ?? 0;

  if (kind === 'text') {
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    if (ann.bgColor && ann.bgColor !== 'transparent') {
      builder.drawRect(rect, {
        fillRgb: hexToRgbFloat(ann.bgColor, [1, 1, 1]),
        fillOpacity: ann.bgOpacity ?? opacity,
        rotationDeg: rotation,
      });
    }
    builder.drawTextBox(rect, ann.text || '', {
      fontFamily: ann.fontFamily,
      fontSizePt: ann.fontSizePt ?? 14,
      bold: ann.bold,
      italic: ann.italic,
      colorHex: ann.color ?? '#111827',
      align: ann.align ?? 'left',
      opacity,
      rotationDeg: rotation,
    });
  } else if (kind === 'replace_text') {
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    // Cover box cleanly (even after trueRedact, guarantees chosen background fill color)
    const padRect: [number, number, number, number] = [rect[0] - 1, rect[1] - 1, rect[2] + 1, rect[3] + 1];
    builder.drawRect(padRect, {
      fillRgb: hexToRgbFloat(ann.bgColor ?? '#ffffff', [1, 1, 1]),
      fillOpacity: 1,
    });
    builder.drawTextBox(rect, ann.text || '', {
      fontFamily: ann.fontFamily,
      fontSizePt: ann.fontSizePt ?? 12,
      bold: ann.bold,
      italic: ann.italic,
      colorHex: ann.color ?? '#111827',
      align: ann.align ?? 'left',
      opacity,
    });
  } else if (kind === 'redact') {
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    builder.drawRect(rect, {
      fillRgb: hexToRgbFloat(ann.fillColor ?? '#ffffff', [1, 1, 1]),
      fillOpacity: opacity,
    });
  } else if (kind === 'highlight') {
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    builder.drawRect(rect, {
      fillRgb: hexToRgbFloat(ann.color ?? '#fde047', [0.99, 0.88, 0.28]),
      fillOpacity: Math.min(opacity, 0.55),
      rotationDeg: rotation,
    });
  } else if (kind === 'rect' || kind === 'ellipse') {
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    const strokeRgb =
      ann.strokeColor && ann.strokeColor !== 'transparent' ? hexToRgbFloat(ann.strokeColor) : null;
    const fillRgb =
      ann.fillColor && ann.fillColor !== 'transparent' ? hexToRgbFloat(ann.fillColor) : null;
    const opts = {
      strokeRgb,
      fillRgb,
      strokeWidth: ann.strokeWidthPt ?? 2,
      strokeOpacity: opacity,
      fillOpacity: opacity * (ann.fillOpacity ?? 1),
      rotationDeg: rotation,
    };
    if (kind === 'rect') builder.drawRect(rect, opts);
    else builder.drawEllipse(rect, opts);
  } else if (kind === 'line' || kind === 'arrow') {
    const p1 = builder.normToPoint(ann.x1 ?? ann.x, ann.y1 ?? ann.y);
    const p2 = builder.normToPoint(ann.x2 ?? ann.x + ann.width, ann.y2 ?? ann.y + ann.height);
    const rgb = hexToRgbFloat(ann.strokeColor ?? '#ef4444', [0.94, 0.27, 0.27]);
    const sw = Math.max(0.75, ann.strokeWidthPt ?? 2.5);
    builder.drawPolyline([p1, p2], { strokeRgb: rgb, strokeWidth: sw, opacity });

    if (kind === 'arrow') {
      const dx = p2[0] - p1[0];
      const dy = p2[1] - p1[1];
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        const ux = dx / len;
        const uy = dy / len;
        const headLen = Math.max(8, sw * 4.2);
        const headW = headLen * 0.52;
        const bx = p2[0] - ux * headLen;
        const by = p2[1] - uy * headLen;
        const left: [number, number] = [bx - uy * headW, by + ux * headW];
        const right: [number, number] = [bx + uy * headW, by - ux * headW];
        builder.drawPolyline([left, p2, right], {
          strokeRgb: rgb,
          strokeWidth: sw * 0.5,
          opacity,
          closeAndFill: true,
        });
      }
    }
  } else if (kind === 'ink') {
    const pts = (ann.points || []).map((pt) => builder.normToPoint(pt.x, pt.y));
    if (pts.length >= 2) {
      builder.drawPolyline(pts, {
        strokeRgb: hexToRgbFloat(ann.strokeColor ?? '#1d4ed8', [0.11, 0.31, 0.85]),
        strokeWidth: Math.max(0.75, ann.strokeWidthPt ?? 2.5),
        opacity,
      });
    }
  } else if (kind === 'image') {
    if (!ann.dataUrl) return;
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    const raw = dataUrlToUint8(ann.dataUrl);
    builder.drawImage(rect, raw, {
      opacity,
      rotationDeg: rotation,
      keepProportion: ann.keepProportion !== false,
    });
  } else if (kind === 'stamp') {
    const rect = builder.normToRect(ann.x, ann.y, ann.width, ann.height);
    const label = (ann.text || 'APPROVED').toUpperCase();
    const rgb = hexToRgbFloat(ann.color ?? '#dc2626', [0.86, 0.15, 0.15]);
    const w = rect[2] - rect[0];
    const h = rect[3] - rect[1];
    builder.drawRect(rect, {
      strokeRgb: rgb,
      fillRgb: rgb,
      strokeWidth: 2.2,
      strokeOpacity: opacity,
      fillOpacity: opacity * 0.08,
      rotationDeg: rotation,
    });
    const inset = Math.min(w, h) * 0.09;
    if (inset > 1.5 && w > inset * 4 && h > inset * 4) {
      builder.drawRect([rect[0] + inset, rect[1] + inset, rect[2] - inset, rect[3] - inset], {
        strokeRgb: rgb,
        strokeWidth: 0.9,
        strokeOpacity: opacity * 0.75,
        rotationDeg: rotation,
      });
    }
    const font = new mupdf.Font('Helvetica-Bold');
    const unitW = Math.max(0.5, measureTextWidthPt(font, label, 1));
    const fs = Math.max(6, Math.min(64, Math.min((w * 0.82) / unitW, h * 0.56)));
    builder.drawCenteredLines((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2, [label], {
      fontFamily: 'helvetica',
      fontSizePt: fs,
      bold: true,
      colorHex: ann.color ?? '#dc2626',
      opacity,
      rotationDeg: rotation,
    });
  }
}

export async function webSaveEditedPdf(
  sourcePath: string,
  outputPath: string,
  pagePlan: Array<{
    sourceIndex: number | null;
    rotationDelta?: number;
    blankWidthPt?: number;
    blankHeightPt?: number;
    annotations?: EditorAnnotation[];
  }>,
  autoDownload = true
) {
  const srcVf = getVirtualFile(sourcePath);
  if (!pagePlan || pagePlan.length === 0) {
    throw new Error('Cannot save a PDF with zero pages.');
  }

  const srcDoc = openPdfFromBytes(srcVf.bytes);
  const outDoc = new mupdf.PDFDocument();
  const graftMap = outDoc.newGraftMap();

  try {
    // Copy metadata
    for (const key of [
      mupdf.Document.META_INFO_TITLE,
      mupdf.Document.META_INFO_AUTHOR,
      mupdf.Document.META_INFO_SUBJECT,
      mupdf.Document.META_INFO_CREATOR,
    ]) {
      const val = srcDoc.getMetaData(key);
      if (val) outDoc.setMetaData(key, val);
    }

    for (const entry of pagePlan) {
      const rotDelta = (((Math.round(entry.rotationDelta ?? 0) % 360) + 360) % 360);
      if (entry.sourceIndex === null || entry.sourceIndex === undefined) {
        const bw = entry.blankWidthPt || 595.28;
        const bh = entry.blankHeightPt || 841.89;
        const blankObj = outDoc.addPage([0, 0, bw, bh], 0, outDoc.newDictionary(), '');
        outDoc.insertPage(-1, blankObj);
      } else {
        graftMap.graftPage(-1, srcDoc, entry.sourceIndex);
        if (rotDelta) {
          const newObj = outDoc.findPage(outDoc.countPages() - 1);
          setPageRotate(outDoc, newObj, getPageRotate(newObj) + rotDelta);
        }
      }

      const anns = entry.annotations || [];
      if (anns.length === 0) continue;

      const pageIdx = outDoc.countPages() - 1;
      const page = outDoc.loadPage(pageIdx);
      const bounds = page.getBounds();
      const wPt = Math.max(1, bounds[2] - bounds[0]);
      const hPt = Math.max(1, bounds[3] - bounds[1]);

      // Pass 1: True cryptographic PDF text redaction
      let hasTrueRedacts = false;
      for (const ann of anns) {
        if ((ann.type === 'redact' || ann.type === 'replace_text') && ann.trueRedact) {
          const rx0 = bounds[0] + ann.x * wPt;
          const ry0 = bounds[1] + ann.y * hPt;
          const rx1 = rx0 + ann.width * wPt;
          const ry1 = ry0 + ann.height * hPt;
          const redact = page.createAnnotation('Redact');
          redact.setRect([rx0, ry0, rx1, ry1]);
          redact.update();
          hasTrueRedacts = true;
        }
      }
      if (hasTrueRedacts) {
        page.applyRedactions(
          false,
          mupdf.PDFPage.REDACT_IMAGE_NONE,
          mupdf.PDFPage.REDACT_LINE_ART_NONE,
          mupdf.PDFPage.REDACT_TEXT_REMOVE
        );
      }

      // Pass 2: Pure vector edits, replacement text, shapes, ink, images, stamps
      const reloadedPage = outDoc.loadPage(pageIdx);
      const builder = new PageOverlayBuilder(outDoc, reloadedPage);
      for (const ann of anns) {
        await applyAnnotationToBuilder(builder, ann);
      }
      builder.commit(true);
    }

    const outBytes = saveDocLosslessBytes(outDoc);
    const outName = outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${srcVf.stem}_edited.pdf`;
    const isOverwrite = outputPath === sourcePath;
    const savedVf = registerVirtualFile(
      outName,
      outBytes,
      'application/pdf',
      isOverwrite ? sourcePath : undefined
    );
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      pageCount: outDoc.countPages(),
      originalSizeBytes: srcVf.bytes.byteLength,
      newSizeBytes: outBytes.byteLength,
      qualityPreserved: true,
    };
  } finally {
    graftMap.destroy();
    outDoc.destroy();
    srcDoc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 3. Lossless Merge (File Mode & Visual Page Interleave Mode)
// ---------------------------------------------------------------------------

export function webMergePdfs(
  payload: {
    outputPath: string;
    files?: Array<{ path: string; pageRange: string }>;
    pageItems?: Array<{ path: string; pageIndex: number; rotationDelta: number }>;
    addBookmarks: boolean;
  },
  autoDownload = true
) {
  const outDoc = new mupdf.PDFDocument();
  const opened = new Map<string, { doc: mupdf.PDFDocument; graft: mupdf.PDFGraftMap; vf: VirtualFile }>();
  const tocEntries: Array<{ title: string; page: number }> = [];
  let totalInputBytes = 0;

  const getSrc = (path: string) => {
    const hit = opened.get(path);
    if (hit) return hit;
    const vf = getVirtualFile(path);
    const doc = openPdfFromBytes(vf.bytes);
    if (doc.needsPassword()) {
      doc.destroy();
      throw new Error(`'${vf.name}' is password-protected. Unlock it in the Protect tab first.`);
    }
    const graft = outDoc.newGraftMap();
    const rec = { doc, graft, vf };
    opened.set(path, rec);
    return rec;
  };

  try {
    if (payload.pageItems && payload.pageItems.length > 0) {
      const seen = new Set<string>();
      let lastSrc = '';
      for (const item of payload.pageItems) {
        const src = getSrc(item.path);
        if (!seen.has(item.path)) {
          seen.add(item.path);
          totalInputBytes += src.vf.bytes.byteLength;
        }
        if (payload.addBookmarks && item.path !== lastSrc) {
          tocEntries.push({ title: src.vf.stem, page: outDoc.countPages() });
          lastSrc = item.path;
        }
        src.graft.graftPage(-1, src.doc, item.pageIndex);
        const rot = (((Math.round(item.rotationDelta || 0) % 360) + 360) % 360);
        if (rot) {
          const pObj = outDoc.findPage(outDoc.countPages() - 1);
          setPageRotate(outDoc, pObj, getPageRotate(pObj) + rot);
        }
      }
    } else if (payload.files && payload.files.length > 0) {
      for (const fSpec of payload.files) {
        const src = getSrc(fSpec.path);
        totalInputBytes += src.vf.bytes.byteLength;
        const indices = parsePageRangeIndices(fSpec.pageRange || 'all', src.doc.countPages());
        if (indices.length === 0) continue;
        if (payload.addBookmarks) {
          tocEntries.push({ title: src.vf.stem, page: outDoc.countPages() });
        }
        for (const idx of indices) {
          src.graft.graftPage(-1, src.doc, idx);
        }
      }
    } else {
      throw new Error('Add at least one PDF file to merge.');
    }

    if (outDoc.countPages() === 0) {
      throw new Error('Merged PDF has zero pages. Check your page ranges.');
    }

    // Add TOC Bookmarks if requested
    if (payload.addBookmarks && tocEntries.length > 0) {
      try {
        const iter = outDoc.outlineIterator();
        for (const entry of tocEntries) {
          iter.insert({
            title: entry.title,
            uri: outDoc.formatLinkURI({ type: 'Fit', chapter: 0, page: entry.page, x: 0, y: 0, width: 0, height: 0, zoom: 0 }),
            open: true,
          });
          iter.next();
        }
        iter.destroy();
      } catch {
        // Non-fatal if outline insertion isn't supported on edge documents
      }
    }

    const outBytes = saveDocLosslessBytes(outDoc);
    const outName = payload.outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || 'merged.pdf';
    const savedVf = registerVirtualFile(outName, outBytes, 'application/pdf');
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      pageCount: outDoc.countPages(),
      inputSizeBytes: totalInputBytes,
      newSizeBytes: outBytes.byteLength,
      qualityPreserved: true,
    };
  } finally {
    for (const rec of opened.values()) {
      rec.graft.destroy();
      rec.doc.destroy();
    }
    outDoc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 4. Lossless Split & Extract (Single PDF or ZIP Download)
// ---------------------------------------------------------------------------

export async function webSplitPdf(
  payload: {
    sourcePath: string;
    outputDir?: string;
    mode: 'extract_combined' | 'extract_separate' | 'ranges' | 'every_n' | 'cut_points';
    selectedPages?: number[];
    rangesSpec?: string;
    everyN?: number;
    cutAfterPages?: number[];
    prefix?: string;
    combinedOutputPath?: string;
  },
  autoDownload = true
) {
  const srcVf = getVirtualFile(payload.sourcePath);
  const srcDoc = openPdfFromBytes(srcVf.bytes);
  const safePrefix = sanitizeFilename(payload.prefix || srcVf.stem, 'split');

  try {
    const total = srcDoc.countPages();
    if (total === 0) throw new Error('Source PDF has no pages.');

    let groups: Array<[string, number[]]> = [];
    const m = payload.mode;

    if (m === 'extract_combined') {
      const pages = Array.from(new Set((payload.selectedPages || []).filter((i) => i >= 0 && i < total))).sort(
        (a, b) => a - b
      );
      if (pages.length === 0) throw new Error('Select at least one page to extract.');
      groups = [['extracted', pages]];
    } else if (m === 'extract_separate') {
      const pages = Array.from(new Set((payload.selectedPages || []).filter((i) => i >= 0 && i < total))).sort(
        (a, b) => a - b
      );
      if (pages.length === 0) throw new Error('Select at least one page to extract.');
      groups = pages.map((p) => [`page_${String(p + 1).padStart(3, '0')}`, [p]]);
    } else if (m === 'ranges') {
      groups = parseRangeGroups(payload.rangesSpec || '', total);
    } else if (m === 'every_n') {
      const n = Math.max(1, Math.round(payload.everyN || 1));
      let part = 1;
      for (let start = 0; start < total; start += n) {
        const end = Math.min(total, start + n);
        const label =
          end - start > 1
            ? `part_${String(part).padStart(2, '0')}_p${start + 1}-${end}`
            : `page_${String(start + 1).padStart(3, '0')}`;
        groups.push([label, Array.from({ length: end - start }, (_, k) => start + k)]);
        part++;
      }
    } else if (m === 'cut_points') {
      const cuts = Array.from(new Set((payload.cutAfterPages || []).filter((c) => c >= 0 && c < total - 1))).sort(
        (a, b) => a - b
      );
      let start = 0;
      let part = 1;
      for (const cut of [...cuts, total - 1]) {
        const end = cut + 1;
        if (end > start) {
          groups.push([
            `part_${String(part).padStart(2, '0')}_p${start + 1}-${end}`,
            Array.from({ length: end - start }, (_, k) => start + k),
          ]);
          part++;
          start = end;
        }
      }
    }

    const createdFiles: Array<{ path: string; name: string; pageCount: number; sizeBytes: number; bytes: Uint8Array }> = [];

    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const [label, pageList] = groups[gIdx];
      const outDoc = new mupdf.PDFDocument();
      const graft = outDoc.newGraftMap();
      for (const pIdx of pageList) {
        graft.graftPage(-1, srcDoc, pIdx);
      }
      const outBytes = saveDocLosslessBytes(outDoc);
      const count = outDoc.countPages();
      graft.destroy();
      outDoc.destroy();

      const fileName =
        m === 'extract_combined' && payload.combinedOutputPath && gIdx === 0
          ? payload.combinedOutputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${safePrefix}_extracted.pdf`
          : `${safePrefix}_${label}.pdf`;

      const vf = registerVirtualFile(fileName, outBytes, 'application/pdf');
      createdFiles.push({ path: vf.path, name: fileName, pageCount: count, sizeBytes: outBytes.byteLength, bytes: outBytes });
    }

    let zipPath = createdFiles[0]?.path ?? '';
    if (createdFiles.length === 1) {
      if (autoDownload) triggerBrowserDownload(createdFiles[0].bytes, createdFiles[0].name, 'application/pdf');
    } else if (createdFiles.length > 1) {
      const zip = new JSZip();
      for (const f of createdFiles) zip.file(f.name, f.bytes);
      const zipBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      const zipName = `${safePrefix}_split_${createdFiles.length}_files.zip`;
      const zipVf = registerVirtualFile(zipName, zipBytes, 'application/zip');
      zipPath = zipVf.path;
      if (autoDownload) triggerBrowserDownload(zipBytes, zipName, 'application/zip');
    }

    return {
      outputDir: zipPath,
      fileCount: createdFiles.length,
      files: createdFiles.map(({ path, name, pageCount, sizeBytes }) => ({ path, name, pageCount, sizeBytes })),
      qualityPreserved: true,
    };
  } finally {
    srcDoc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 5. Lossless Watermark (Text + Image/Logo + Real Live MuPDF Preview)
// ---------------------------------------------------------------------------

function anchorCenter(
  bounds: mupdf.Rect,
  position: string,
  marginX: number,
  marginY: number
): [number, number] {
  const pos = (position || 'center').toLowerCase();
  const cx = pos.includes('left')
    ? bounds[0] + marginX
    : pos.includes('right')
    ? bounds[2] - marginX
    : (bounds[0] + bounds[2]) / 2;
  const cy = pos.includes('top')
    ? bounds[1] + marginY
    : pos.includes('bottom')
    ? bounds[3] - marginY
    : (bounds[1] + bounds[3]) / 2;
  return [cx, cy];
}

async function stampWatermarkOnPage(
  doc: mupdf.PDFDocument,
  page: mupdf.PDFPage,
  config: WatermarkConfig
): Promise<void> {
  const builder = new PageOverlayBuilder(doc, page);
  const bounds = page.getBounds();
  const wPt = builder.widthPt;
  const hPt = builder.heightPt;
  const opacity = Math.max(0.03, Math.min(1, config.opacity ?? 0.25));
  const rotation = config.rotation ?? -35;
  const overlay = config.layer !== 'behind';
  const offsetX = ((config.offsetX || 0) / 100) * wPt;
  const offsetY = ((config.offsetY || 0) / 100) * hPt;

  if (config.type === 'text') {
    const text = (config.text || '').trim();
    if (!text) return;
    const fs = Math.max(8, Math.min(180, config.fontSizePt ?? 54));
    const lines = text.split(/\r?\n/);
    const base14 = resolveBase14Name(config.fontFamily, config.bold, config.italic);
    const font = new mupdf.Font(base14);
    const maxW = Math.max(...lines.map((ln) => measureTextWidthPt(font, ln, fs)), fs * 3);
    const totalH = fs * 1.2 * lines.length;

    const opts = {
      fontFamily: config.fontFamily,
      fontSizePt: fs,
      bold: config.bold,
      italic: config.italic,
      colorHex: config.color,
      opacity,
      rotationDeg: rotation,
    };

    if (config.tiled) {
      const stepX = maxW * 0.75 + Math.max(60, config.tileGapX ?? 160);
      const stepY = totalH + Math.max(60, config.tileGapY ?? 140);
      let rowIdx = 0;
      for (let y = bounds[1] - stepY * 0.5; y <= bounds[3] + stepY * 0.5; y += stepY) {
        const shift = rowIdx % 2 === 1 ? stepX * 0.5 : 0;
        for (let x = bounds[0] - stepX * 0.5 + shift; x <= bounds[2] + stepX * 0.5; x += stepX) {
          builder.drawCenteredLines(x, y, lines, opts);
        }
        rowIdx++;
      }
    } else {
      const marginX = Math.max(wPt * 0.14, Math.min(maxW * 0.52, wPt * 0.42));
      const marginY = Math.max(hPt * 0.1, Math.min(totalH * 0.65, hPt * 0.42));
      const [cx, cy] = anchorCenter(bounds, config.position, marginX, marginY);
      builder.drawCenteredLines(cx + offsetX, cy + offsetY, lines, opts);
    }
  } else if (config.type === 'image' && config.imageDataUrl) {
    const rawBytes = dataUrlToUint8(config.imageDataUrl);
    const prepared = await prepareImageBytesWithOpacityAndRotation(
      rawBytes,
      1.0, // Apply alpha via PDF ExtGState for pure quality
      0, // Apply rotation cleanly via PDF CTM
      Boolean(config.removeWhiteBg)
    );
    const aspect = prepared.height / Math.max(1, prepared.width);
    const scalePct = Math.max(5, Math.min(95, config.imageScalePct ?? 32)) / 100;
    let targetW = wPt * scalePct;
    let targetH = targetW * aspect;
    if (targetH > hPt * 0.85) {
      const k = (hPt * 0.85) / targetH;
      targetW *= k;
      targetH *= k;
    }

    if (config.tiled) {
      const stepX = targetW + Math.max(30, config.tileGapX ?? 120);
      const stepY = targetH + Math.max(30, config.tileGapY ?? 120);
      let rowIdx = 0;
      for (let y = bounds[1] + targetH * 0.5; y < bounds[3] + targetH * 0.5; y += stepY) {
        const shift = rowIdx % 2 === 1 ? stepX * 0.5 : 0;
        for (let x = bounds[0] + targetW * 0.5 + shift; x < bounds[2] + targetW * 0.5; x += stepX) {
          builder.drawImage(
            [x - targetW / 2, y - targetH / 2, x + targetW / 2, y + targetH / 2],
            prepared.bytes,
            { opacity, rotationDeg: rotation, keepProportion: true }
          );
        }
        rowIdx++;
      }
    } else {
      const marginX = Math.max(wPt * 0.06 + targetW / 2, targetW / 2);
      const marginY = Math.max(hPt * 0.06 + targetH / 2, targetH / 2);
      const [cx, cy] = anchorCenter(bounds, config.position, marginX, marginY);
      const x = cx + offsetX;
      const y = cy + offsetY;
      builder.drawImage(
        [x - targetW / 2, y - targetH / 2, x + targetW / 2, y + targetH / 2],
        prepared.bytes,
        { opacity, rotationDeg: rotation, keepProportion: true }
      );
    }
  }

  builder.commit(overlay);
}

export async function webPreviewWatermark(
  sourcePath: string,
  pageIndex: number,
  config: WatermarkConfig,
  maxWidth = 900
) {
  const vf = getVirtualFile(sourcePath);
  const srcDoc = openPdfFromBytes(vf.bytes);
  const previewDoc = new mupdf.PDFDocument();
  const graft = previewDoc.newGraftMap();

  try {
    const count = srcDoc.countPages();
    const safeIdx = Math.max(0, Math.min(count - 1, pageIndex));
    graft.graftPage(-1, srcDoc, safeIdx);
    const scope = resolvePageScope(config.pageScope, config.customRange, count);
    const applied = scope.has(safeIdx);
    const page = previewDoc.loadPage(0);
    if (applied) {
      await stampWatermarkOnPage(previewDoc, page, config);
    }
    const b = page.getBounds();
    const wPt = Math.max(1, b[2] - b[0]);
    const hPt = Math.max(1, b[3] - b[1]);
    const scale = Math.max(0.35, Math.min(2.4, maxWidth / wPt));
    const pix = previewDoc.loadPage(0).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
    const dataUrl = uint8ToDataUrl(pix.asPNG(), 'image/png');
    pix.destroy();
    return {
      pageIndex: safeIdx,
      appliedOnPage: applied,
      widthPt: Number(wPt.toFixed(2)),
      heightPt: Number(hPt.toFixed(2)),
      dataUrl,
    };
  } finally {
    graft.destroy();
    previewDoc.destroy();
    srcDoc.destroy();
  }
}

export async function webApplyWatermark(
  sourcePath: string,
  outputPath: string,
  config: WatermarkConfig,
  autoDownload = true
) {
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);
  try {
    if (doc.needsPassword()) throw new Error('Unlock this password-protected PDF first.');
    const count = doc.countPages();
    const scope = resolvePageScope(config.pageScope, config.customRange, count);
    if (scope.size === 0) throw new Error('Selected page scope matched zero pages.');

    for (const idx of Array.from(scope).sort((a, b) => a - b)) {
      const page = doc.loadPage(idx);
      await stampWatermarkOnPage(doc, page, config);
    }

    const outBytes = saveDocLosslessBytes(doc);
    const outName = outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${vf.stem}_watermarked.pdf`;
    const savedVf = registerVirtualFile(outName, outBytes, 'application/pdf');
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      pageCount: count,
      watermarkedPages: scope.size,
      originalSizeBytes: vf.bytes.byteLength,
      newSizeBytes: outBytes.byteLength,
      qualityPreserved: true,
    };
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 6. Lossless Sign PDF
// ---------------------------------------------------------------------------

export async function webApplySignatures(
  sourcePath: string,
  outputPath: string,
  placements: SignaturePlacement[],
  autoDownload = true
) {
  if (!placements || placements.length === 0) {
    throw new Error('Place at least one signature or field on the document first.');
  }
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);

  try {
    if (doc.needsPassword()) throw new Error('Unlock this password-protected PDF first.');
    const count = doc.countPages();
    const byPage = new Map<number, SignaturePlacement[]>();
    for (const item of placements) {
      if (item.pageIndex < 0 || item.pageIndex >= count) continue;
      const list = byPage.get(item.pageIndex) || [];
      list.push(item);
      byPage.set(item.pageIndex, list);
    }

    for (const [pIdx, items] of byPage.entries()) {
      const page = doc.loadPage(pIdx);
      const builder = new PageOverlayBuilder(doc, page);
      for (const item of items) {
        const rect = builder.normToRect(item.x, item.y, item.width, item.height);
        if (item.kind === 'signature' && item.dataUrl) {
          builder.drawImage(rect, dataUrlToUint8(item.dataUrl), {
            opacity: item.opacity ?? 1,
            rotationDeg: item.rotation ?? 0,
            keepProportion: true,
          });
        } else if (item.kind === 'checkmark') {
          const w = rect[2] - rect[0];
          const h = rect[3] - rect[1];
          builder.drawPolyline(
            [
              [rect[0] + w * 0.16, rect[1] + h * 0.54],
              [rect[0] + w * 0.42, rect[1] + h * 0.8],
              [rect[0] + w * 0.86, rect[1] + h * 0.22],
            ],
            {
              strokeRgb: hexToRgbFloat(item.color ?? '#111827', [0.07, 0.09, 0.15]),
              strokeWidth: Math.max(1.6, Math.min(w, h) * 0.14),
              opacity: item.opacity ?? 1,
            }
          );
        } else {
          builder.drawTextBox(rect, item.text || '', {
            fontFamily: item.fontFamily ?? 'helvetica',
            fontSizePt: item.fontSizePt ?? 12,
            bold: item.bold,
            colorHex: item.color ?? '#111827',
            opacity: item.opacity ?? 1,
            rotationDeg: item.rotation ?? 0,
          });
        }
      }
      builder.commit(true);
    }

    const outBytes = saveDocLosslessBytes(doc);
    const outName = outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${vf.stem}_signed.pdf`;
    const savedVf = registerVirtualFile(outName, outBytes, 'application/pdf');
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      pageCount: count,
      signedPages: byPage.size,
      placementCount: placements.length,
      originalSizeBytes: vf.bytes.byteLength,
      newSizeBytes: outBytes.byteLength,
      qualityPreserved: true,
    };
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 7. Export Pages as 300 DPI PNG
// ---------------------------------------------------------------------------

export async function webExportPagesPng(
  sourcePath: string,
  pageIndices?: number[] | null,
  dpi = 300,
  autoDownload = true
) {
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);
  const safeStem = sanitizeFilename(vf.stem, 'page');
  const scale = Math.max(72, Math.min(400, dpi)) / 72;

  try {
    const count = doc.countPages();
    const targets = pageIndices && pageIndices.length > 0 ? pageIndices : Array.from({ length: count }, (_, i) => i);
    const items: Array<{ name: string; bytes: Uint8Array; path: string }> = [];

    for (const idx of targets) {
      if (idx < 0 || idx >= count) continue;
      const pix = doc.loadPage(idx).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
      const pngBytes = new Uint8Array(pix.asPNG());
      pix.destroy();
      const name = `${safeStem}_page_${String(idx + 1).padStart(3, '0')}.png`;
      const saved = registerVirtualFile(name, pngBytes, 'image/png');
      items.push({ name, bytes: pngBytes, path: saved.path });
    }

    let outTarget = items[0]?.path || '';
    if (items.length === 1 && autoDownload) {
      triggerBrowserDownload(items[0].bytes, items[0].name, 'image/png');
    } else if (items.length > 1) {
      const zip = new JSZip();
      for (const it of items) zip.file(it.name, it.bytes);
      const zipBytes = await zip.generateAsync({ type: 'uint8array' });
      const zipName = `${safeStem}_pages_${dpi}dpi.zip`;
      const zipVf = registerVirtualFile(zipName, zipBytes, 'application/zip');
      outTarget = zipVf.path;
      if (autoDownload) triggerBrowserDownload(zipBytes, zipName, 'application/zip');
    }

    return {
      outputDir: outTarget,
      files: items.map((i) => i.path),
      count: items.length,
      dpi,
    };
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 8. Smart PDF Compression (Lossless + Quality-Aware Photo Optimization)
// ---------------------------------------------------------------------------

function collectUniqueImageObjects(doc: mupdf.PDFDocument) {
  const seenImages = new Map<number, { obj: mupdf.PDFObject; maxPageW: number; maxPageH: number }>();
  const seenFonts = new Set<number>();

  const walkResources = (res: mupdf.PDFObject | null, pageW: number, pageH: number, depth = 0) => {
    if (!res || res.isNull() || depth > 4) return;
    const r = res.resolve();
    const fonts = r.get('Font');
    if (fonts && !fonts.isNull()) {
      fonts.resolve().forEach((val) => {
        if (val && val.isIndirect()) seenFonts.add(val.asIndirect());
      });
    }
    const xobjs = r.get('XObject');
    if (xobjs && !xobjs.isNull()) {
      xobjs.resolve().forEach((val) => {
        if (!val || val.isNull()) return;
        const resolved = val.resolve();
        const subtype = resolved.get('Subtype');
        const stName = subtype && subtype.isName() ? subtype.asName() : '';
        if (stName === 'Image') {
          const num = val.isIndirect() ? val.asIndirect() : resolved.asIndirect();
          if (num > 0) {
            const existing = seenImages.get(num);
            if (!existing) {
              // Keep the indirect PDFObject (`val`) so readRawStream/writeRawStream/loadImage work!
              seenImages.set(num, { obj: val, maxPageW: pageW, maxPageH: pageH });
            } else {
              existing.maxPageW = Math.max(existing.maxPageW, pageW);
              existing.maxPageH = Math.max(existing.maxPageH, pageH);
            }
          }
        } else if (stName === 'Form') {
          walkResources(resolved.get('Resources'), pageW, pageH, depth + 1);
        }
      });
    }
  };

  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const b = page.getBounds();
    const pw = Math.max(1, b[2] - b[0]);
    const ph = Math.max(1, b[3] - b[1]);
    walkResources(page.getObject().get('Resources'), pw, ph, 0);
  }
  return { seenImages, seenFonts };
}

export function webAnalyzeCompression(sourcePath: string): CompressionAnalysis {
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);
  try {
    if (doc.needsPassword()) throw new Error('Unlock this password-protected PDF before compressing.');
    const { seenImages, seenFonts } = collectUniqueImageObjects(doc);
    let totalImageBytes = 0;
    let largeImageCount = 0;

    for (const { obj } of seenImages.values()) {
      try {
        const raw = obj.readRawStream();
        const len = raw.getLength();
        raw.destroy();
        totalImageBytes += len;
        const w = obj.get('Width')?.asNumber?.() ?? 0;
        const h = obj.get('Height')?.asNumber?.() ?? 0;
        if (len >= 120 * 1024 || Math.max(w, h) >= 1400) largeImageCount++;
      } catch {
        // ignore unreadable image streams
      }
    }

    const hasMetadata = [
      mupdf.Document.META_INFO_TITLE,
      mupdf.Document.META_INFO_AUTHOR,
      mupdf.Document.META_INFO_SUBJECT,
      mupdf.Document.META_INFO_CREATOR,
    ].some((k) => Boolean(doc.getMetaData(k)));

    const ratio = totalImageBytes / Math.max(1, vf.bytes.byteLength);
    return {
      sizeBytes: vf.bytes.byteLength,
      pageCount: doc.countPages(),
      imageCount: seenImages.size,
      largeImageCount,
      totalImageBytes,
      fontCount: seenFonts.size,
      hasMetadata,
      suggestedPreset: seenImages.size === 0 || ratio < 0.15 ? 'lossless' : 'high',
    };
  } finally {
    doc.destroy();
  }
}

export async function webCompressPdf(
  sourcePath: string,
  outputPath: string | null,
  options: CompressionOptions,
  previewPageIndex = 0,
  autoDownload = true
): Promise<CompressionPreviewResult & { outputPath?: string; fileName?: string }> {
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);
  const origSize = vf.bytes.byteLength;
  let imagesInspected = 0;
  let imagesOptimized = 0;

  try {
    if (doc.needsPassword()) throw new Error('Unlock this password-protected PDF before compressing.');
    const pageCount = doc.countPages();

    if (options.optimizeImages) {
      const { seenImages } = collectUniqueImageObjects(doc);
      const targetDpi = Math.max(72, Math.min(300, options.targetDpi || 180));
      const jpegQuality = Math.max(40, Math.min(95, options.jpegQuality || 82));

      for (const { obj, maxPageW, maxPageH } of seenImages.values()) {
        imagesInspected++;
        try {
          // Skip images with SMask / Mask (transparent logos & signatures stay 100% lossless)
          const smask = obj.get('SMask');
          const mask = obj.get('Mask');
          const isImgMask = obj.get('ImageMask');
          if ((smask && !smask.isNull()) || (mask && !mask.isNull()) || (isImgMask && isImgMask.asBoolean())) {
            continue;
          }

          const rawBuf = obj.readRawStream();
          const rawLen = rawBuf.getLength();
          rawBuf.destroy();
          if (rawLen < 6 * 1024) continue;

          const img = doc.loadImage(obj);
          const wPx = img.getWidth();
          const hPx = img.getHeight();
          if (wPx < 48 || hPx < 48) {
            img.destroy();
            continue;
          }

          const pix = img.toPixmap();
          img.destroy();

          const rgbPix =
            pix.getColorSpace()?.isRGB() && pix.getAlpha() === 0
              ? pix
              : pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, false);
          if (rgbPix !== pix) pix.destroy();

          // Estimate reasonable max dimensions based on page inches * targetDpi
          const maxW = Math.max(64, Math.round((maxPageW / 72) * targetDpi));
          const maxH = Math.max(64, Math.round((maxPageH / 72) * targetDpi));
          const scale = Math.min(1, maxW / wPx, maxH / hPx);
          const dstW = scale < 0.96 ? Math.max(48, Math.round(wPx * scale)) : wPx;
          const dstH = scale < 0.96 ? Math.max(48, Math.round(hPx * scale)) : hPx;

          let jpegBytes: Uint8Array | null = null;
          if (typeof document !== 'undefined') {
            // Convert RGB -> RGBA for crisp HTML5 Canvas downscaling & JPEG encoding
            const srcRgb = rgbPix.getPixels();
            const rgba = new Uint8ClampedArray(wPx * hPx * 4);
            for (let p = 0, q = 0; p < srcRgb.length; p += 3, q += 4) {
              rgba[q] = srcRgb[p];
              rgba[q + 1] = srcRgb[p + 1];
              rgba[q + 2] = srcRgb[p + 2];
              rgba[q + 3] = 255;
            }
            jpegBytes = await reencodeRgbaToJpeg(
              rgba,
              wPx,
              hPx,
              dstW,
              dstH,
              jpegQuality,
              Boolean(options.grayscaleImages)
            );
          } else {
            // Fallback for headless Node test runner (MuPDF native JPEG encoder)
            const targetPix = options.grayscaleImages
              ? rgbPix.convertToColorSpace(mupdf.ColorSpace.DeviceGray, false)
              : rgbPix;
            jpegBytes = new Uint8Array(targetPix.asJPEG(jpegQuality));
            if (targetPix !== rgbPix) targetPix.destroy();
          }
          rgbPix.destroy();

          if (jpegBytes && jpegBytes.byteLength < rawLen * 0.95) {
            obj.writeRawStream(jpegBytes);
            obj.put('Filter', doc.newName('DCTDecode'));
            obj.put('Width', doc.newInteger(typeof document !== 'undefined' ? dstW : wPx));
            obj.put('Height', doc.newInteger(typeof document !== 'undefined' ? dstH : hPx));
            obj.put('BitsPerComponent', doc.newInteger(8));
            obj.put('ColorSpace', doc.newName(options.grayscaleImages ? 'DeviceGray' : 'DeviceRGB'));
            obj.delete('DecodeParms');
            obj.delete('Decode');
            imagesOptimized++;
          }
        } catch {
          // Safely skip exotic image encodings
        }
      }
    }

    if (options.subsetFonts) {
      try {
        doc.subsetFonts();
      } catch {
        // ignore font subsetting edge cases
      }
    }

    if (options.stripMetadata) {
      for (const key of [
        mupdf.Document.META_INFO_TITLE,
        mupdf.Document.META_INFO_AUTHOR,
        mupdf.Document.META_INFO_SUBJECT,
        mupdf.Document.META_INFO_KEYWORDS,
        mupdf.Document.META_INFO_CREATOR,
        mupdf.Document.META_INFO_PRODUCER,
      ]) {
        try {
          doc.setMetaData(key, '');
        } catch {
          // ignore
        }
      }
      try {
        doc.getTrailer().get('Root')?.resolve()?.delete('Metadata');
      } catch {
        // ignore
      }
    }

    const saveOpts = 'compress,garbage=4,compress-images,compress-fonts';

    const outBytes = new Uint8Array(doc.saveToBuffer(saveOpts).asUint8Array());
    const newSize = outBytes.byteLength;
    const savedBytes = origSize - newSize;
    const savedPercent = Number(((savedBytes / Math.max(1, origSize)) * 100).toFixed(1));

    if (outputPath === null) {
      const cdoc = openPdfFromBytes(outBytes);
      const safeIdx = Math.max(0, Math.min(cdoc.countPages() - 1, previewPageIndex));
      const pg = cdoc.loadPage(safeIdx);
      const b = pg.getBounds();
      const scale = Math.max(0.35, Math.min(2.2, 860 / Math.max(1, b[2] - b[0])));
      const pix = pg.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
      const previewDataUrl = uint8ToDataUrl(pix.asPNG(), 'image/png');
      pix.destroy();
      cdoc.destroy();

      return {
        originalSizeBytes: origSize,
        newSizeBytes: newSize,
        savedBytes,
        savedPercent,
        imagesInspected,
        imagesOptimized,
        pageCount,
        lossless: !options.optimizeImages,
        previewDataUrl,
      };
    }

    const outName = outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${vf.stem}_compressed.pdf`;
    const isOverwrite = outputPath === sourcePath;
    const savedVf = registerVirtualFile(outName, outBytes, 'application/pdf', isOverwrite ? sourcePath : undefined);
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      originalSizeBytes: origSize,
      newSizeBytes: newSize,
      savedBytes,
      savedPercent,
      imagesInspected,
      imagesOptimized,
      pageCount,
      lossless: !options.optimizeImages,
      previewDataUrl: '',
    };
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// 9. PDF Password Protection (AES-256 / AES-128) & Unlocking
// ---------------------------------------------------------------------------

function sanitizeSaveOptionValue(val: string): string {
  // MuPDF save options are comma-separated key=value pairs; avoid breaking option parser
  if (val.includes(',')) {
    throw new Error('Passwords containing commas (",") are not supported in browser encryption mode.');
  }
  return val;
}

export function webInspectSecurity(sourcePath: string, password = ''): PdfSecurityInfo {
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);
  try {
    const isEncrypted = docHasEncryption(doc);
    const needsPassword = doc.needsPassword();
    let authLevel = 0;
    let authenticated = !needsPassword;

    if (needsPassword && password) {
      authLevel = doc.authenticatePassword(password);
      authenticated = authLevel > 0;
    } else if (isEncrypted && password) {
      authLevel = doc.authenticatePassword(password);
      authenticated = true;
    }

    let previewDataUrl: string | null = null;
    let pageCount = 0;
    let permissions: PdfPermissions | null = null;

    if (authenticated) {
      pageCount = doc.countPages();
      permissions = decodeDocPermissions(doc);
      if (pageCount > 0) {
        const pg = doc.loadPage(0);
        const b = pg.getBounds();
        const scale = Math.max(0.25, Math.min(1.5, 420 / Math.max(1, b[2] - b[0])));
        const pix = pg.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
        previewDataUrl = uint8ToDataUrl(pix.asPNG(), 'image/png');
        pix.destroy();
      }
    }

    return {
      path: vf.path,
      name: vf.name,
      stem: vf.stem,
      folder: 'Downloads',
      sizeBytes: vf.bytes.byteLength,
      isEncrypted,
      needsPassword,
      authenticated,
      authLevel,
      pageCount,
      permissions,
      previewDataUrl,
    };
  } finally {
    doc.destroy();
  }
}

export function webProtectPdf(
  payload: {
    sourcePath: string;
    outputPath: string;
    userPassword: string;
    ownerPassword: string;
    encryption: 'aes256' | 'aes128';
    permissions: PdfPermissions;
    currentPassword?: string;
  },
  autoDownload = true
) {
  const vf = getVirtualFile(payload.sourcePath);
  const userPw = payload.userPassword || '';
  let ownerPw = payload.ownerPassword || '';
  if (!userPw && !ownerPw) {
    throw new Error('Please enter an Open Password or a Permissions (Owner) Password.');
  }
  if (!ownerPw) ownerPw = userPw;

  const safeUser = sanitizeSaveOptionValue(userPw);
  const safeOwner = sanitizeSaveOptionValue(ownerPw);
  const encOpt = payload.encryption === 'aes128' ? 'aes-128' : 'aes-256';
  const permMask = buildPermissionsBitmask(payload.permissions);

  const doc = openPdfFromBytes(vf.bytes);
  try {
    if (doc.needsPassword()) {
      if (!payload.currentPassword || doc.authenticatePassword(payload.currentPassword) === 0) {
        throw new Error('Current password is required to modify this encrypted PDF.');
      }
    }
    const pageCount = doc.countPages();
    const opts = [
      'compress',
      'garbage=3',
      `encrypt=${encOpt}`,
      `user-password=${safeUser}`,
      `owner-password=${safeOwner}`,
      `permissions=${permMask}`,
    ].join(',');

    const outBytes = new Uint8Array(doc.saveToBuffer(opts).asUint8Array());
    const outName = payload.outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${vf.stem}_protected.pdf`;
    const savedVf = registerVirtualFile(outName, outBytes, 'application/pdf');
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      pageCount,
      encryption: encOpt === 'aes-128' ? 'AES-128' : 'AES-256',
      hasOpenPassword: Boolean(userPw),
      originalSizeBytes: vf.bytes.byteLength,
      newSizeBytes: outBytes.byteLength,
      qualityPreserved: true,
    };
  } finally {
    doc.destroy();
  }
}

export function webUnlockPdf(
  sourcePath: string,
  outputPath: string,
  password = '',
  autoDownload = true
) {
  const vf = getVirtualFile(sourcePath);
  const doc = openPdfFromBytes(vf.bytes);
  try {
    if (doc.needsPassword()) {
      if (!password) throw new Error('Enter the PDF password to unlock this file.');
      if (doc.authenticatePassword(password) === 0) {
        throw new Error('Incorrect password. Please double-check and try again.');
      }
    } else if (docHasEncryption(doc) && password) {
      doc.authenticatePassword(password);
    }

    const pageCount = doc.countPages();
    const outBytes = new Uint8Array(doc.saveToBuffer('compress,garbage=3,encrypt=none').asUint8Array());
    const outName = outputPath.replace(/^download:\/\//, '').split(/[\\/]/).pop() || `${vf.stem}_unlocked.pdf`;
    const savedVf = registerVirtualFile(outName, outBytes, 'application/pdf');
    if (autoDownload) triggerBrowserDownload(outBytes, outName, 'application/pdf');

    return {
      outputPath: savedVf.path,
      fileName: savedVf.name,
      pageCount,
      originalSizeBytes: vf.bytes.byteLength,
      newSizeBytes: outBytes.byteLength,
      qualityPreserved: true,
    };
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// Unified Web Adapter matching DesktopApi signatures
// ---------------------------------------------------------------------------

export async function handleWebApiCall(
  method: string,
  args: unknown[]
): Promise<Record<string, unknown>> {
  try {
    switch (method) {
      case 'get_app_info':
        return {
          ok: true,
          appName: 'PDF Studio by JS',
          version: '1.0.0',
          platform: 'web',
          engineVersion: 'MuPDF WebAssembly (In-Browser)',
          theme: loadBrowserTheme(),
          recentFiles: listRecentVirtualPdfs(),
          initialPaths: [],
        };

      case 'set_theme': {
        const next = args[0] === 'dark' ? 'dark' : 'light';
        saveBrowserTheme(next);
        return { ok: true, theme: next };
      }

      case 'clear_recent_files':
        return { ok: true };

      case 'pick_pdf_file': {
        const files = await openBrowserFilePicker('.pdf,application/pdf', false);
        if (files.length === 0) return { ok: true, cancelled: true, path: null };
        const bytes = new Uint8Array(await files[0].arrayBuffer());
        const vf = registerVirtualFile(files[0].name, bytes, 'application/pdf');
        return { ok: true, cancelled: false, path: vf.path };
      }

      case 'pick_pdf_files': {
        const files = await openBrowserFilePicker('.pdf,application/pdf', true);
        if (files.length === 0) return { ok: true, cancelled: true, paths: [] };
        const paths: string[] = [];
        for (const f of files) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          paths.push(registerVirtualFile(f.name, bytes, 'application/pdf').path);
        }
        return { ok: true, cancelled: false, paths };
      }

      case 'pick_image_file': {
        const files = await openBrowserFilePicker('image/png,image/jpeg,image/webp,image/bmp', false);
        if (files.length === 0) return { ok: true, cancelled: true, path: null };
        const f = files[0];
        const bytes = new Uint8Array(await f.arrayBuffer());
        const mime = f.type || 'image/png';
        const vf = registerVirtualFile(f.name, bytes, mime);
        return {
          ok: true,
          cancelled: false,
          path: vf.path,
          name: f.name,
          dataUrl: uint8ToDataUrl(bytes, mime),
        };
      }

      case 'pick_save_pdf_path': {
        let defaultName = String(args[1] || 'output.pdf');
        if (!defaultName.toLowerCase().endsWith('.pdf')) defaultName += '.pdf';
        return { ok: true, cancelled: false, path: `download://${defaultName}` };
      }

      case 'pick_output_folder':
        return { ok: true, cancelled: false, path: 'download://folder' };

      case 'reveal_path': {
        const target = String(args[0] || '');
        const vf = virtualFiles.get(target);
        if (vf) {
          triggerBrowserDownload(vf.bytes, vf.name, vf.mime);
          return { ok: true, revealed: true };
        }
        return { ok: true, revealed: false };
      }

      case 'inspect_pdf':
        return { ok: true, document: webInspectPdf(String(args[0])) };

      case 'render_page':
        return {
          ok: true,
          ...webRenderPage(String(args[0]), Number(args[1]), Number(args[2] ?? 1280), Number(args[3] ?? 0)),
        };

      case 'render_thumbnails':
        return {
          ok: true,
          thumbnails: webRenderThumbnails(
            String(args[0]),
            Number(args[1] ?? 220),
            (args[2] as number[] | null | undefined) ?? null
          ),
        };

      case 'extract_text_blocks':
        return {
          ok: true,
          blocks: webExtractTextBlocks(String(args[0]), Number(args[1]), Number(args[2] ?? 0)),
        };

      case 'save_edited_pdf':
        return {
          ok: true,
          ...(await webSaveEditedPdf(
            String(args[0]),
            String(args[1]),
            args[2] as Parameters<typeof webSaveEditedPdf>[2]
          )),
        };

      case 'merge_pdfs':
        return { ok: true, ...webMergePdfs(args[0] as Parameters<typeof webMergePdfs>[0]) };

      case 'split_pdf':
        return { ok: true, ...(await webSplitPdf(args[0] as Parameters<typeof webSplitPdf>[0])) };

      case 'preview_watermark':
        return {
          ok: true,
          ...(await webPreviewWatermark(
            String(args[0]),
            Number(args[1]),
            args[2] as WatermarkConfig,
            Number(args[3] ?? 900)
          )),
        };

      case 'apply_watermark':
        return {
          ok: true,
          ...(await webApplyWatermark(String(args[0]), String(args[1]), args[2] as WatermarkConfig)),
        };

      case 'apply_signatures':
        return {
          ok: true,
          ...(await webApplySignatures(String(args[0]), String(args[1]), args[2] as SignaturePlacement[])),
        };

      case 'export_pages_png':
        return {
          ok: true,
          ...(await webExportPagesPng(
            String(args[0]),
            (args[2] as number[] | null | undefined) ?? null,
            Number(args[3] ?? 300)
          )),
        };

      case 'analyze_compression':
        return { ok: true, ...webAnalyzeCompression(String(args[0])) };

      case 'preview_compression':
        return {
          ok: true,
          ...(await webCompressPdf(String(args[0]), null, args[1] as CompressionOptions, Number(args[2] ?? 0))),
        };

      case 'compress_pdf':
        return {
          ok: true,
          ...(await webCompressPdf(String(args[0]), String(args[1]), args[2] as CompressionOptions)),
        };

      case 'inspect_security':
        return { ok: true, ...webInspectSecurity(String(args[0]), String(args[1] ?? '')) };

      case 'protect_pdf':
        return { ok: true, ...webProtectPdf(args[0] as Parameters<typeof webProtectPdf>[0]) };

      case 'unlock_pdf':
        return { ok: true, ...webUnlockPdf(String(args[0]), String(args[1]), String(args[2] ?? '')) };

      case 'list_signatures':
        return { ok: true, signatures: listBrowserSignatures() };

      case 'save_signature': {
        const sig = await saveBrowserSignature(
          String(args[0]),
          String(args[1] ?? 'My Signature'),
          (args[2] as 'drawn' | 'typed' | 'uploaded') || 'drawn'
        );
        return { ok: true, signature: sig };
      }

      case 'delete_signature':
        return { ok: true, deleted: deleteBrowserSignature(String(args[0])) };

      case 'clean_signature_image': {
        const imgPath = args[0] as string | null;
        let dataUrl = args[1] as string | null;
        if (!dataUrl && imgPath && virtualFiles.has(imgPath)) {
          const vf = virtualFiles.get(imgPath)!;
          dataUrl = uint8ToDataUrl(vf.bytes, vf.mime);
        }
        if (!dataUrl) throw new Error('Select a signature image first.');
        const res = await cleanSignatureDataUrl(
          dataUrl,
          Boolean(args[2] ?? true),
          Number(args[3] ?? 225),
          String(args[4] ?? 'original')
        );
        return { ok: true, ...res };
      }

      default:
        return { ok: false, error: `Unknown web API method: ${method}` };
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
