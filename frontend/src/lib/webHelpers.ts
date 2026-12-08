/**
 * Browser-side utilities for PDF Studio by JS Web App:
 * - Page range & scope parsing (exact parity with Python utils.py)
 * - Base64 / Uint8Array / DataURL conversions
 * - HTML5 Canvas signature paper-background removal, auto-trim, opacity & rotation
 * - LocalStorage private Signature Vault & preferences
 * - Native browser file pickers and downloads
 */

import type { SavedSignature } from '../types';

export function hexToRgbFloat(
  hexColor: string | undefined | null,
  fallback: [number, number, number] = [0, 0, 0]
): [number, number, number] {
  if (!hexColor || typeof hexColor !== 'string') return fallback;
  let raw = hexColor.trim().replace(/^#/, '');
  if (raw.length === 3) {
    raw = raw
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (raw.length !== 6) return fallback;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  if ([r, g, b].some((v) => Number.isNaN(v))) return fallback;
  return [r / 255, g / 255, b / 255];
}

export function rgbFloatToHex(rgb: number[] | undefined | null): string {
  if (!rgb || rgb.length === 0) return '#111827';
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round((v <= 1 ? v * 255 : v))));
  if (rgb.length === 1) {
    const g = toByte(rgb[0]).toString(16).padStart(2, '0');
    return `#${g}${g}${g}`;
  }
  const r = toByte(rgb[0]).toString(16).padStart(2, '0');
  const g = toByte(rgb[1]).toString(16).padStart(2, '0');
  const b = toByte(rgb[2]).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

export function parsePageRangeIndices(spec: string, totalPages: number): number[] {
  if (totalPages <= 0) return [];
  const cleaned = (spec || '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const tokens = cleaned
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new Error('Page range cannot be empty.');

  const indices: number[] = [];
  for (const token of tokens) {
    if (token.includes('-')) {
      const parts = token.split('-');
      if (parts.length !== 2) {
        throw new Error(`Invalid page range '${token}'. Use formats like '1-3, 5'.`);
      }
      const start = parts[0].trim() ? parseInt(parts[0].trim(), 10) : 1;
      const end = parts[1].trim() ? parseInt(parts[1].trim(), 10) : totalPages;
      if (Number.isNaN(start) || Number.isNaN(end) || start < 1 || end < 1 || start > totalPages || end > totalPages) {
        throw new Error(`Range '${token}' is outside 1–${totalPages}.`);
      }
      if (start <= end) {
        for (let i = start - 1; i < end; i++) indices.push(i);
      } else {
        for (let i = start - 1; i >= end - 1; i--) indices.push(i);
      }
    } else {
      const num = parseInt(token, 10);
      if (Number.isNaN(num) || num < 1 || num > totalPages) {
        throw new Error(`Page ${token} is outside 1–${totalPages}.`);
      }
      indices.push(num - 1);
    }
  }
  return indices;
}

export function parseRangeGroups(spec: string, totalPages: number): Array<[string, number[]]> {
  const cleaned = (spec || '').trim();
  if (!cleaned) throw new Error('Please enter at least one page range (e.g. 1-3, 4-6).');
  const tokens = cleaned
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const groups: Array<[string, number[]]> = [];
  for (const token of tokens) {
    const pages = parsePageRangeIndices(token, totalPages);
    const label = token.replace(/[^0-9-]+/g, '_').replace(/^_+|_+$/g, '') || 'pages';
    groups.push([label, pages]);
  }
  if (groups.length === 0) throw new Error('No valid page ranges found.');
  return groups;
}

export function resolvePageScope(scope: string, customRange: string, totalPages: number): Set<number> {
  if (totalPages <= 0) return new Set();
  const s = (scope || 'all').toLowerCase();
  if (s === 'all') return new Set(Array.from({ length: totalPages }, (_, i) => i));
  if (s === 'first') return new Set([0]);
  if (s === 'last') return new Set([totalPages - 1]);
  if (s === 'odd') return new Set(Array.from({ length: totalPages }, (_, i) => i).filter((i) => i % 2 === 0));
  if (s === 'even') return new Set(Array.from({ length: totalPages }, (_, i) => i).filter((i) => i % 2 === 1));
  if (s === 'custom') return new Set(parsePageRangeIndices(customRange, totalPages));
  return new Set(Array.from({ length: totalPages }, (_, i) => i));
}

export function sanitizeFilename(name: string, fallback = 'document'): string {
  const cleaned = (name || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  return cleaned || fallback;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, i + CHUNK);
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

export function uint8ToDataUrl(bytes: Uint8Array, mime = 'image/png'): string {
  return `data:${mime};base64,${uint8ToBase64(bytes)}`;
}

export function dataUrlToUint8(dataUrl: string): Uint8Array {
  const payload = dataUrl.includes(',') ? dataUrl.split(',', 2)[1] : dataUrl;
  const binary = atob(payload);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function getStem(filename: string): string {
  return filename.replace(/\.pdf$/i, '') || 'document';
}

// ---------------------------------------------------------------------------
// Canvas Image Helpers (Browser Only)
// ---------------------------------------------------------------------------

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image.'));
    img.src = src;
  });
}

function trimTransparentCanvas(canvas: HTMLCanvasElement, pad = 8): HTMLCanvasElement {
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3];
      if (a > 6) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return canvas;

  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const cw = Math.min(width - x0, maxX - minX + 1 + pad * 2);
  const ch = Math.min(height - y0, maxY - minY + 1 + pad * 2);

  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  const octx = out.getContext('2d');
  octx?.drawImage(canvas, x0, y0, cw, ch, 0, 0, cw, ch);
  return out;
}

export async function cleanSignatureDataUrl(
  dataUrl: string,
  removeBg = true,
  threshold = 225,
  inkColor = 'original'
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (typeof document === 'undefined') {
    return { dataUrl, width: 400, height: 150 };
  }
  const img = await loadHtmlImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width || 400;
  canvas.height = img.naturalHeight || img.height || 150;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl, width: canvas.width, height: canvas.height };
  ctx.drawImage(img, 0, 0);

  if (removeBg) {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    const thresh = Math.max(120, Math.min(252, Math.round(threshold)));
    const feather = Math.max(25, 255 - thresh + 30);

    let recolor: [number, number, number] | null = null;
    if (inkColor && inkColor.toLowerCase() !== 'original') {
      const [rf, gf, bf] = hexToRgbFloat(inkColor, [0.07, 0.09, 0.15]);
      recolor = [Math.round(rf * 255), Math.round(gf * 255), Math.round(bf * 255)];
    }

    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a === 0) continue;
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum >= thresh) {
        d[i + 3] = 0;
      } else {
        const strength = Math.min(1, (thresh - lum) / feather);
        d[i + 3] = Math.round(a * strength);
        if (recolor) {
          d[i] = recolor[0];
          d[i + 1] = recolor[1];
          d[i + 2] = recolor[2];
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const trimmed = trimTransparentCanvas(canvas, 10);
  return {
    dataUrl: trimmed.toDataURL('image/png'),
    width: trimmed.width,
    height: trimmed.height,
  };
}

export async function prepareImageBytesWithOpacityAndRotation(
  rawBytes: Uint8Array,
  opacity = 1.0,
  rotationDeg = 0,
  removeWhiteBg = false
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const op = Math.max(0, Math.min(1, opacity));
  const ang = ((rotationDeg || 0) % 360 + 360) % 360;
  if (typeof document === 'undefined') {
    return { bytes: rawBytes, width: 200, height: 100 };
  }

  let dataUrl = uint8ToDataUrl(rawBytes, 'image/png');
  if (removeWhiteBg) {
    const cleaned = await cleanSignatureDataUrl(dataUrl, true, 230, 'original');
    dataUrl = cleaned.dataUrl;
  }

  const img = await loadHtmlImage(dataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  if (!removeWhiteBg && op >= 0.999 && Math.abs(ang) < 0.05) {
    return { bytes: rawBytes, width: w, height: h };
  }

  const rad = (ang * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const outW = Math.max(1, Math.ceil(w * cos + h * sin));
  const outH = Math.max(1, Math.ceil(w * sin + h * cos));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { bytes: rawBytes, width: w, height: h };

  ctx.save();
  ctx.globalAlpha = op;
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate(rad);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.restore();

  const outDataUrl = canvas.toDataURL('image/png');
  return { bytes: dataUrlToUint8(outDataUrl), width: outW, height: outH };
}

export async function reencodeRgbaToJpeg(
  rgbaPixels: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  quality: number,
  grayscale: boolean
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const sctx = srcCanvas.getContext('2d');
  if (!sctx) return null;
  const imgData = sctx.createImageData(srcW, srcH);
  imgData.data.set(rgbaPixels);
  sctx.putImageData(imgData, 0, 0);

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = targetW;
  dstCanvas.height = targetH;
  const dctx = dstCanvas.getContext('2d');
  if (!dctx) return null;
  dctx.imageSmoothingEnabled = true;
  dctx.imageSmoothingQuality = 'high';
  if (grayscale) {
    dctx.filter = 'grayscale(100%)';
  }
  dctx.drawImage(srcCanvas, 0, 0, srcW, srcH, 0, 0, targetW, targetH);

  const blob = await new Promise<Blob | null>((resolve) =>
    dstCanvas.toBlob(resolve, 'image/jpeg', Math.max(0.35, Math.min(0.96, quality / 100)))
  );
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

// ---------------------------------------------------------------------------
// Browser File Pickers & Native Downloads
// ---------------------------------------------------------------------------

export function openBrowserFilePicker(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      if (input.parentNode) input.parentNode.removeChild(input);
      resolve(files);
    };

    const onFocus = () => {
      // Wait briefly so `change` fires first when user picked files
      window.setTimeout(() => {
        if (!settled) finish([]);
      }, 350);
    };

    input.addEventListener('change', () => {
      finish(input.files ? Array.from(input.files) : []);
    });
    input.addEventListener('cancel', () => finish([]));
    window.addEventListener('focus', onFocus);
    input.click();
  });
}

export function triggerBrowserDownload(bytes: Uint8Array, filename: string, mime = 'application/pdf'): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    if (a.parentNode) a.parentNode.removeChild(a);
  }, 1500);
}

// ---------------------------------------------------------------------------
// Browser LocalStorage Private Signature Vault & Theme
// ---------------------------------------------------------------------------

const SIG_STORAGE_KEY = 'pdf_studio_by_js_signatures_v1';
const THEME_STORAGE_KEY = 'pdf_studio_by_js_theme_v1';

export function loadBrowserTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function saveBrowserTheme(theme: 'light' | 'dark'): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function listBrowserSignatures(): SavedSignature[] {
  try {
    const raw = window.localStorage.getItem(SIG_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveBrowserSignature(
  dataUrl: string,
  name: string,
  kind: 'drawn' | 'typed' | 'uploaded'
): Promise<SavedSignature> {
  const trimmed = await cleanSignatureDataUrl(dataUrl, false, 225, 'original');
  const sig: SavedSignature = {
    id: `sig_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`,
    name: (name || 'My Signature').trim().slice(0, 60),
    kind,
    width: trimmed.width,
    height: trimmed.height,
    createdAt: Date.now(),
    dataUrl: trimmed.dataUrl,
  };
  const existing = listBrowserSignatures();
  existing.unshift(sig);
  try {
    window.localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(existing.slice(0, 24)));
  } catch {
    // If localStorage is full, still return the signature for the active session
  }
  return sig;
}

export function deleteBrowserSignature(sigId: string): boolean {
  const existing = listBrowserSignatures();
  const next = existing.filter((s) => s.id !== sigId);
  try {
    window.localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next.length !== existing.length;
}
