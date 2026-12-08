import type {
  CompressionAnalysis,
  CompressionOptions,
  CompressionPreviewResult,
  ExtractedTextBlock,
  PageThumbnail,
  PdfDocumentInfo,
  PdfPermissions,
  PdfSecurityInfo,
  RecentFile,
  SavedSignature,
  SignaturePlacement,
  WatermarkConfig,
} from '../types';

declare global {
  interface Window {
    pywebview?: {
      api: Record<string, (...args: unknown[]) => Promise<Record<string, unknown>>>;
    };
    __pdfStudioOnDrop?: (paths: string[]) => void;
  }
}

export interface ApiResponse<T = Record<string, unknown>> {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
  data?: T;
}

let readyPromise: Promise<void> | null = null;
let webEnginePromise: Promise<typeof import('./webEngine')> | null = null;

function getWebEngine() {
  if (!__WEB_ENGINE_ENABLED__) {
    return null;
  }
  if (!webEnginePromise) {
    webEnginePromise = import('./webEngine');
  }
  return webEnginePromise;
}

export function isWebRuntime(): boolean {
  return !window.pywebview?.api && __WEB_ENGINE_ENABLED__;
}

export async function registerDroppedWebFiles(files: File[]): Promise<string[]> {
  const engineLoader = getWebEngine();
  if (!engineLoader) return [];
  const mod = await engineLoader;
  return mod.registerDroppedBrowserFiles(files);
}

export function waitForPyWebView(): Promise<void> {
  if (window.pywebview?.api) {
    return Promise.resolve();
  }
  if (!readyPromise) {
    readyPromise = new Promise<void>((resolve) => {
      // In standalone web builds (or normal browser tabs), don't block 4 seconds waiting for pywebview
      const timeoutMs = __WEB_ENGINE_ENABLED__ ? 140 : 4000;
      const done = () => {
        window.clearInterval(timer);
        window.clearTimeout(timeout);
        resolve();
      };
      window.addEventListener('pywebviewready', done, { once: true });
      const timer = window.setInterval(() => {
        if (window.pywebview?.api) done();
      }, 25);
      const timeout = window.setTimeout(done, timeoutMs);
    });
  }
  return readyPromise;
}

async function callApi<T extends object = Record<string, unknown>>(
  method: string,
  ...args: unknown[]
): Promise<T & { ok: boolean; error?: string }> {
  await waitForPyWebView();
  const api = window.pywebview?.api;
  if (api && typeof api[method] === 'function') {
    const res = await api[method](...args);
    return res as T & { ok: boolean; error?: string };
  }

  if (__WEB_ENGINE_ENABLED__) {
    const loader = getWebEngine();
    if (loader) {
      const mod = await loader;
      const res = await mod.handleWebApiCall(method, args);
      return res as T & { ok: boolean; error?: string };
    }
  }

  return {
    ok: false,
    error: `Desktop bridge unavailable for '${method}'. Launch via PDF Studio by JS desktop app.`,
  } as T & { ok: boolean; error?: string };
}

export const bridge = {
  getAppInfo: () =>
    callApi<{
      appName: string;
      version: string;
      platform: string;
      engineVersion: string;
      theme: 'light' | 'dark';
      recentFiles: RecentFile[];
      initialPaths: string[];
    }>('get_app_info'),

  setTheme: (theme: 'light' | 'dark') => callApi<{ theme: 'light' | 'dark' }>('set_theme', theme),

  clearRecentFiles: () => callApi('clear_recent_files'),

  pickPdfFile: () => callApi<{ cancelled: boolean; path: string | null }>('pick_pdf_file'),

  pickPdfFiles: () => callApi<{ cancelled: boolean; paths: string[] }>('pick_pdf_files'),

  pickImageFile: () =>
    callApi<{ cancelled: boolean; path: string | null; name?: string; dataUrl?: string }>('pick_image_file'),

  pickSavePdfPath: (defaultDir = '', defaultName = 'output.pdf') =>
    callApi<{ cancelled: boolean; path: string | null }>('pick_save_pdf_path', defaultDir, defaultName),

  pickOutputFolder: (defaultDir = '') =>
    callApi<{ cancelled: boolean; path: string | null }>('pick_output_folder', defaultDir),

  revealPath: (targetPath: string) => callApi<{ revealed: boolean }>('reveal_path', targetPath),

  inspectPdf: (path: string) => callApi<{ document: PdfDocumentInfo }>('inspect_pdf', path),

  renderPage: (path: string, pageIndex: number, maxWidth = 1280, rotationDelta = 0) =>
    callApi<{ pageIndex: number; widthPt: number; heightPt: number; dataUrl: string }>(
      'render_page',
      path,
      pageIndex,
      maxWidth,
      rotationDelta
    ),

  renderThumbnails: (path: string, maxDim = 220, pageIndices?: number[]) =>
    callApi<{ thumbnails: PageThumbnail[] }>('render_thumbnails', path, maxDim, pageIndices ?? null),

  extractTextBlocks: (path: string, pageIndex: number, rotationDelta = 0) =>
    callApi<{ blocks: ExtractedTextBlock[] }>('extract_text_blocks', path, pageIndex, rotationDelta),

  saveEditedPdf: (sourcePath: string, outputPath: string, pagePlan: unknown[]) =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      originalSizeBytes: number;
      newSizeBytes: number;
    }>('save_edited_pdf', sourcePath, outputPath, pagePlan),

  mergePdfs: (payload: {
    outputPath: string;
    files?: Array<{ path: string; pageRange: string }>;
    pageItems?: Array<{ path: string; pageIndex: number; rotationDelta: number }>;
    addBookmarks: boolean;
  }) =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      inputSizeBytes: number;
      newSizeBytes: number;
    }>('merge_pdfs', payload),

  splitPdf: (payload: {
    sourcePath: string;
    outputDir: string;
    mode: 'extract_combined' | 'extract_separate' | 'ranges' | 'every_n' | 'cut_points';
    selectedPages?: number[];
    rangesSpec?: string;
    everyN?: number;
    cutAfterPages?: number[];
    prefix?: string;
    combinedOutputPath?: string;
  }) =>
    callApi<{
      outputDir: string;
      fileCount: number;
      files: Array<{ path: string; name: string; pageCount: number; sizeBytes: number }>;
    }>('split_pdf', payload),

  previewWatermark: (sourcePath: string, pageIndex: number, config: WatermarkConfig, maxWidth = 920) =>
    callApi<{
      pageIndex: number;
      appliedOnPage: boolean;
      widthPt: number;
      heightPt: number;
      dataUrl: string;
    }>('preview_watermark', sourcePath, pageIndex, config, maxWidth),

  applyWatermark: (sourcePath: string, outputPath: string, config: WatermarkConfig) =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      watermarkedPages: number;
      originalSizeBytes: number;
      newSizeBytes: number;
    }>('apply_watermark', sourcePath, outputPath, config),

  applySignatures: (sourcePath: string, outputPath: string, placements: SignaturePlacement[]) =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      signedPages: number;
      placementCount: number;
      originalSizeBytes: number;
      newSizeBytes: number;
    }>('apply_signatures', sourcePath, outputPath, placements),

  exportPagesPng: (sourcePath: string, outputDir: string, pageIndices?: number[], dpi = 300) =>
    callApi<{ outputDir: string; files: string[]; count: number; dpi: number }>(
      'export_pages_png',
      sourcePath,
      outputDir,
      pageIndices ?? null,
      dpi
    ),

  analyzeCompression: (sourcePath: string) =>
    callApi<CompressionAnalysis>('analyze_compression', sourcePath),

  previewCompression: (sourcePath: string, options: CompressionOptions, pageIndex = 0) =>
    callApi<CompressionPreviewResult>('preview_compression', sourcePath, options, pageIndex),

  compressPdf: (sourcePath: string, outputPath: string, options: CompressionOptions) =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      originalSizeBytes: number;
      newSizeBytes: number;
      savedBytes: number;
      savedPercent: number;
      imagesInspected: number;
      imagesOptimized: number;
      lossless: boolean;
    }>('compress_pdf', sourcePath, outputPath, options),

  inspectSecurity: (sourcePath: string, password = '') =>
    callApi<PdfSecurityInfo>('inspect_security', sourcePath, password),

  protectPdf: (payload: {
    sourcePath: string;
    outputPath: string;
    userPassword: string;
    ownerPassword: string;
    encryption: 'aes256' | 'aes128';
    permissions: PdfPermissions;
    currentPassword?: string;
  }) =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      encryption: string;
      hasOpenPassword: boolean;
      originalSizeBytes: number;
      newSizeBytes: number;
    }>('protect_pdf', payload),

  unlockPdf: (sourcePath: string, outputPath: string, password = '') =>
    callApi<{
      outputPath: string;
      fileName: string;
      pageCount: number;
      originalSizeBytes: number;
      newSizeBytes: number;
    }>('unlock_pdf', sourcePath, outputPath, password),

  listSignatures: () => callApi<{ signatures: SavedSignature[] }>('list_signatures'),

  saveSignature: (dataUrl: string, name: string, kind: 'drawn' | 'typed' | 'uploaded') =>
    callApi<{ signature: SavedSignature }>('save_signature', dataUrl, name, kind),

  deleteSignature: (sigId: string) => callApi<{ deleted: boolean }>('delete_signature', sigId),

  cleanSignatureImage: (
    imagePath: string | null,
    dataUrl: string | null,
    removeBg: boolean,
    threshold: number,
    inkColor: string
  ) =>
    callApi<{ dataUrl: string; width: number; height: number }>(
      'clean_signature_image',
      imagePath,
      dataUrl,
      removeBg,
      threshold,
      inkColor
    ),
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatPtDimensions(wPt: number, hPt: number): string {
  const wMm = Math.round((wPt / 72) * 25.4);
  const hMm = Math.round((hPt / 72) * 25.4);
  if (Math.abs(wMm - 210) <= 3 && Math.abs(hMm - 297) <= 3) return 'A4 Portrait';
  if (Math.abs(wMm - 297) <= 3 && Math.abs(hMm - 210) <= 3) return 'A4 Landscape';
  if (Math.abs(wMm - 216) <= 3 && Math.abs(hMm - 279) <= 3) return 'US Letter';
  if (Math.abs(wMm - 279) <= 3 && Math.abs(hMm - 216) <= 3) return 'Letter Landscape';
  return `${wMm} × ${hMm} mm`;
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

export interface TypedSignatureStyle {
  id: string;
  label: string;
  fontCss: string;
  slant: number;
  flourish: boolean;
  weight: string;
  letterSpacing: number;
}

export const TYPED_SIGNATURE_STYLES: TypedSignatureStyle[] = [
  {
    id: 'executive',
    label: 'Executive Script',
    fontCss: '"Snell Roundhand", "Brush Script MT", "Segoe Script", "Apple Chancery", cursive',
    slant: -0.14,
    flourish: true,
    weight: '400',
    letterSpacing: 1,
  },
  {
    id: 'elegant',
    label: 'Calligraphy',
    fontCss: '"Apple Chancery", "Lucida Handwriting", "Segoe Script", "URW Chancery L", cursive',
    slant: -0.08,
    flourish: true,
    weight: '400',
    letterSpacing: 0.5,
  },
  {
    id: 'fountain',
    label: 'Editorial Italic',
    fontCss: '"Palatino Linotype", "Book Antiqua", Georgia, "Times New Roman", serif',
    slant: -0.22,
    flourish: false,
    weight: 'italic 600',
    letterSpacing: 0.8,
  },
  {
    id: 'modern',
    label: 'Clean Pen',
    fontCss: '"Bradley Hand", "Segoe Print", "Chalkboard SE", "Comic Sans MS", cursive',
    slant: -0.06,
    flourish: false,
    weight: '500',
    letterSpacing: 0.5,
  },
];

/** Render a crisp high-DPI transparent PNG data URL for a typed signature. */
export function renderTypedSignatureToDataUrl(
  name: string,
  style: TypedSignatureStyle,
  inkColor: string
): string {
  const cleanName = name.trim() || 'Your Name';
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 300;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Adaptive font sizing so long names still look balanced
  let fontSize = 112;
  const buildFont = (sz: number) =>
    style.weight.includes('italic')
      ? `${style.weight} ${sz}px ${style.fontCss}`
      : `${style.weight} ${sz}px ${style.fontCss}`;

  ctx.font = buildFont(fontSize);
  while (ctx.measureText(cleanName).width > 820 && fontSize > 44) {
    fontSize -= 4;
    ctx.font = buildFont(fontSize);
  }

  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2 + fontSize * 0.22);
  ctx.transform(1, 0, style.slant, 1, 0, 0);
  ctx.fillStyle = inkColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(cleanName, 0, 0);

  if (style.flourish) {
    const w = Math.min(760, Math.max(200, ctx.measureText(cleanName).width * 0.92));
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = Math.max(2.5, fontSize * 0.032);
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.72;
    ctx.beginPath();
    ctx.moveTo(-w * 0.44, fontSize * 0.22);
    ctx.bezierCurveTo(
      -w * 0.12,
      fontSize * 0.08,
      w * 0.22,
      fontSize * 0.34,
      w * 0.48,
      fontSize * 0.12
    );
    ctx.stroke();
  }
  ctx.restore();

  return canvas.toDataURL('image/png');
}
