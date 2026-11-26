import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileArchive,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Save,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type {
  CompressionAnalysis,
  CompressionOptions,
  CompressionPreviewResult,
  PdfDocumentInfo,
  RecentFile,
  ToastNotice,
} from '../types';
import { bridge, formatBytes } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';

interface CompressWorkspaceProps {
  doc: PdfDocumentInfo | null;
  recentFiles: RecentFile[];
  onOpenPdf: (path: string) => void;
  onPickPdf: () => void;
  onReloadDoc: (path: string) => void;
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

const PRESETS: Array<{
  id: CompressionOptions['preset'];
  title: string;
  badge: string;
  desc: string;
  values: Omit<CompressionOptions, 'preset'>;
}> = [
  {
    id: 'lossless',
    title: 'Lossless Cleanup',
    badge: '100% Original',
    desc: 'Zero image re-encoding. Deduplicates streams, subsets fonts & optimizes PDF structure.',
    values: {
      optimizeImages: false,
      targetDpi: 300,
      jpegQuality: 95,
      grayscaleImages: false,
      subsetFonts: true,
      stripMetadata: false,
      useObjectStreams: true,
    },
  },
  {
    id: 'high',
    title: 'High Quality',
    badge: 'Recommended',
    desc: 'Vector text stays 100% crisp. Smartly optimizes only oversized photos (200 DPI / 86%).',
    values: {
      optimizeImages: true,
      targetDpi: 200,
      jpegQuality: 86,
      grayscaleImages: false,
      subsetFonts: true,
      stripMetadata: false,
      useObjectStreams: true,
    },
  },
  {
    id: 'balanced',
    title: 'Balanced (Email / Web)',
    badge: 'Great Savings',
    desc: 'Crisp readable text with 150 DPI / 75% photo optimization and metadata cleanup.',
    values: {
      optimizeImages: true,
      targetDpi: 150,
      jpegQuality: 75,
      grayscaleImages: false,
      subsetFonts: true,
      stripMetadata: true,
      useObjectStreams: true,
    },
  },
  {
    id: 'maximum',
    title: 'Maximum Compression',
    badge: 'Smallest Size',
    desc: 'Compact 105 DPI / 60% photo optimization for strict upload limits while keeping text sharp.',
    values: {
      optimizeImages: true,
      targetDpi: 105,
      jpegQuality: 60,
      grayscaleImages: false,
      subsetFonts: true,
      stripMetadata: true,
      useObjectStreams: true,
    },
  },
];

export const CompressWorkspace: React.FC<CompressWorkspaceProps> = ({
  doc,
  recentFiles,
  onOpenPdf,
  onPickPdf,
  onReloadDoc,
  onNotify,
}) => {
  const [options, setOptions] = useState<CompressionOptions>({
    preset: 'high',
    ...PRESETS[1].values,
  });
  const [analysis, setAnalysis] = useState<CompressionAnalysis | null>(null);
  const [preview, setPreview] = useState<CompressionPreviewResult | null>(null);
  const [originalPageUrl, setOriginalPageUrl] = useState<string | null>(null);
  const [compareView, setCompareView] = useState<'compressed' | 'original'>('compressed');
  const [pageIdx, setPageIdx] = useState(0);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Analyze document structure when a PDF opens
  useEffect(() => {
    setPageIdx(0);
    setPreview(null);
    setOriginalPageUrl(null);
    setAnalysis(null);
    if (!doc) return;

    let cancelled = false;
    bridge.analyzeCompression(doc.path).then((res) => {
      if (cancelled || !res.ok) return;
      setAnalysis({
        sizeBytes: res.sizeBytes,
        pageCount: res.pageCount,
        imageCount: res.imageCount,
        largeImageCount: res.largeImageCount,
        totalImageBytes: res.totalImageBytes,
        fontCount: res.fontCount,
        hasMetadata: res.hasMetadata,
        suggestedPreset: res.suggestedPreset,
      });
      // Automatically pick suggested preset (lossless for pure-vector PDFs, high for photo PDFs)
      const chosen = PRESETS.find((p) => p.id === res.suggestedPreset) ?? PRESETS[1];
      setOptions({ preset: chosen.id, ...chosen.values });
    });
    return () => {
      cancelled = true;
    };
  }, [doc?.path, doc?.sizeBytes]);

  // Render original page for side-by-side comparison toggle
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    bridge.renderPage(doc.path, pageIdx, 860, 0).then((res) => {
      if (!cancelled && res.ok && res.dataUrl) {
        setOriginalPageUrl(res.dataUrl);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc?.path, pageIdx]);

  // Compute real compression preview (debounced)
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      const res = await bridge.previewCompression(doc.path, options, pageIdx);
      if (!cancelled) {
        setLoadingPreview(false);
        if (res.ok) {
          setPreview({
            originalSizeBytes: res.originalSizeBytes,
            newSizeBytes: res.newSizeBytes,
            savedBytes: res.savedBytes,
            savedPercent: res.savedPercent,
            imagesInspected: res.imagesInspected,
            imagesOptimized: res.imagesOptimized,
            pageCount: res.pageCount,
            lossless: res.lossless,
            previewDataUrl: res.previewDataUrl,
          });
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc?.path, doc?.sizeBytes, options, pageIdx]);

  if (!doc) {
    return (
      <DropPrompt
        title="Compress & Optimize PDFs Intelligently"
        subtitle="Shrink oversized PDFs for email or sharing while keeping vector text razor sharp — with real-time before/after file size estimates and visual quality comparison."
        buttonLabel="Choose PDF to Compress"
        onPick={onPickPdf}
        recentFiles={recentFiles}
        onOpenRecent={onOpenPdf}
        accentIcon={<FileArchive className="h-7 w-7" />}
      />
    );
  }

  const selectPreset = (presetId: CompressionOptions['preset']) => {
    const found = PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setOptions({ preset: found.id, ...found.values });
  };

  const updateOpt = <K extends keyof CompressionOptions>(key: K, val: CompressionOptions[K]) => {
    setOptions((prev) => ({
      ...prev,
      preset: 'custom',
      [key]: val,
    }));
  };

  const handleCompressSave = async (overwrite: boolean) => {
    let targetPath = doc.path;
    if (!overwrite) {
      const dlg = await bridge.pickSavePdfPath(doc.folder, `${doc.stem}_compressed.pdf`);
      if (!dlg.ok || dlg.cancelled || !dlg.path) return;
      targetPath = dlg.path;
    }

    setSaving(true);
    const res = await bridge.compressPdf(doc.path, targetPath, options);
    setSaving(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Compression failed', subtitle: res.error });
      return;
    }

    const savedText =
      res.savedBytes > 0
        ? `Saved ${formatBytes(res.savedBytes)} (${res.savedPercent}% smaller)`
        : 'Already optimally compressed';

    onNotify({
      kind: 'success',
      title: overwrite ? 'Compressed PDF saved in place!' : 'Compressed PDF saved!',
      subtitle: `${res.fileName} • ${formatBytes(res.originalSizeBytes)} → ${formatBytes(res.newSizeBytes)} • ${savedText}`,
      outputPath: res.outputPath,
      canOpenInEditor: !overwrite,
    });

    if (overwrite) {
      onReloadDoc(res.outputPath);
    }
  };

  const imgSharePct = analysis
    ? Math.min(100, Math.round((analysis.totalImageBytes / Math.max(analysis.sizeBytes, 1)) * 100))
    : 0;

  const activePreviewImg = compareView === 'original' ? originalPageUrl : preview?.previewDataUrl ?? originalPageUrl;

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left/Center Live Comparison & Size Stage */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/75 backdrop-blur px-4 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100 max-w-xs">
              {doc.name}
            </span>
            <button
              type="button"
              onClick={onPickPdf}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <FolderOpen className="h-3 w-3" />
              Change
            </button>
          </div>

          {/* Compare Toggle & Page Nav */}
          <div className="flex items-center gap-2.5">
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setCompareView('compressed')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold transition-all cursor-pointer ${
                  compareView === 'compressed'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-500'
                }`}
              >
                <Eye className="h-3 w-3" />
                Compressed
              </button>
              <button
                type="button"
                onClick={() => setCompareView('original')}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-all cursor-pointer ${
                  compareView === 'original'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-500'
                }`}
              >
                Original
              </button>
            </div>

            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
              <button
                type="button"
                disabled={pageIdx <= 0}
                onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
                className="rounded-lg p-1 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-2 text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">
                {pageIdx + 1} / {doc.pageCount}
              </span>
              <button
                type="button"
                disabled={pageIdx >= doc.pageCount - 1}
                onClick={() => setPageIdx((p) => Math.min(doc.pageCount - 1, p + 1))}
                className="rounded-lg p-1 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Live Size Savings Banner */}
        <div className="px-6 pt-4">
          <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white/95 dark:bg-slate-900/90 p-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div>
                  <div className="text-[11px] font-medium text-slate-400">Original</div>
                  <div className="text-base font-bold text-slate-700 dark:text-slate-200">
                    {formatBytes(doc.sizeBytes)}
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-slate-400" />
                <div>
                  <div className="text-[11px] font-medium text-slate-400">Estimated Output</div>
                  <div className="text-base font-bold text-indigo-600 dark:text-indigo-400 flex items-center gap-2">
                    {loadingPreview ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Calculating...
                      </span>
                    ) : preview ? (
                      formatBytes(preview.newSizeBytes)
                    ) : (
                      '—'
                    )}
                  </div>
                </div>
              </div>

              {preview && !loadingPreview && (
                <div className="flex items-center gap-2">
                  {preview.savedBytes > 0 ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-500/15 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                      <Sparkles className="h-3.5 w-3.5" />
                      -{preview.savedPercent}% ({formatBytes(preview.savedBytes)} saved)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                      Already tightly optimized
                    </span>
                  )}
                </div>
              )}
            </div>

            {analysis && (
              <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1">
                    <ImageIcon className="h-3.5 w-3.5 text-indigo-500" />
                    {analysis.imageCount} embedded image{analysis.imageCount === 1 ? '' : 's'} ({formatBytes(analysis.totalImageBytes)} • ~{imgSharePct}%)
                  </span>
                  <span>{analysis.fontCount} fonts</span>
                </div>
                {preview && !loadingPreview && preview.imagesOptimized > 0 && (
                  <span className="font-medium text-indigo-600 dark:text-indigo-400">
                    {preview.imagesOptimized} oversized image{preview.imagesOptimized === 1 ? '' : 's'} optimized
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Visual Quality Preview Canvas */}
        <div className="relative flex flex-1 items-center justify-center overflow-auto p-6">
          {activePreviewImg ? (
            <div className="relative inline-block">
              <img
                src={activePreviewImg}
                alt="Compression preview"
                className="max-h-[calc(100vh-295px)] max-w-full rounded-sm bg-white pdf-paper-shadow object-contain transition-opacity duration-150"
                style={{ opacity: loadingPreview ? 0.78 : 1 }}
              />
              <span className="absolute top-2.5 left-2.5 rounded-full bg-slate-900/80 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white backdrop-blur">
                {compareView === 'original' ? 'Original Quality' : 'Compressed Preview'}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Generating quality preview...
            </div>
          )}
        </div>
      </div>

      {/* Right Compression Controls */}
      <aside className="flex w-84 xl:w-96 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">
              Compression Preset
            </h3>
            <div className="space-y-2">
              {PRESETS.map((p) => {
                const active = options.preset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectPreset(p.id)}
                    className={`w-full rounded-2xl border p-3 text-left transition-all cursor-pointer ${
                      active
                        ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-500/15 ring-1 ring-indigo-500/40'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                        {p.title}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          p.id === 'lossless'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : active
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {p.badge}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      {p.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fine-Tune Section */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvanced((s) => !s)}
              className="flex w-full items-center justify-between bg-slate-50/80 dark:bg-slate-800/50 px-3.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5 text-indigo-500" />
                Fine-Tune Quality &amp; Options
              </span>
              <span className="text-[11px] text-slate-400">{showAdvanced ? 'Hide' : 'Show'}</span>
            </button>

            {showAdvanced && (
              <div className="p-3.5 space-y-3.5 text-xs">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Optimize Oversized Photos
                  </span>
                  <input
                    type="checkbox"
                    checked={options.optimizeImages}
                    onChange={(e) => updateOpt('optimizeImages', e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                </label>

                {options.optimizeImages && (
                  <div className="space-y-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-600 dark:text-slate-300">Max Image Resolution</span>
                        <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                          {options.targetDpi} DPI
                        </span>
                      </div>
                      <input
                        type="range"
                        min={72}
                        max={300}
                        step={6}
                        value={options.targetDpi}
                        onChange={(e) => updateOpt('targetDpi', Number(e.target.value))}
                        className="w-full studio-slider"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-600 dark:text-slate-300">Photo Quality</span>
                        <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                          {options.jpegQuality}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={45}
                        max={95}
                        value={options.jpegQuality}
                        onChange={(e) => updateOpt('jpegQuality', Number(e.target.value))}
                        className="w-full studio-slider"
                      />
                    </div>

                    <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={options.grayscaleImages}
                        onChange={(e) => updateOpt('grayscaleImages', e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      Convert embedded photos to Grayscale (great for scans)
                    </label>
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.subsetFonts}
                      onChange={(e) => updateOpt('subsetFonts', e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    Subset embedded fonts (lossless)
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.useObjectStreams}
                      onChange={(e) => updateOpt('useObjectStreams', e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    Compress PDF object streams (lossless)
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.stripMetadata}
                      onChange={(e) => updateOpt('stripMetadata', e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    Strip hidden metadata (author, creator, XMP)
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="border-t border-slate-200/80 dark:border-slate-800 p-4 space-y-2 bg-slate-50/70 dark:bg-slate-900">
          <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" />
            {options.optimizeImages
              ? 'Vector text & transparent logos stay 100% crisp'
              : '100% Pixel-Lossless Structure Optimization'}
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleCompressSave(false)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-60 transition-all cursor-pointer"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Compress &amp; Save Copy...
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleCompressSave(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Overwrite Original File
          </button>
        </div>
      </aside>
    </div>
  );
};
