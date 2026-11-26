import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Droplets,
  FolderOpen,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Loader2,
  Save,
  Sparkles,
  Type,
} from 'lucide-react';
import type { PdfDocumentInfo, RecentFile, ToastNotice, WatermarkConfig } from '../types';
import { bridge, formatBytes } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';

interface WatermarkWorkspaceProps {
  doc: PdfDocumentInfo | null;
  recentFiles: RecentFile[];
  onOpenPdf: (path: string) => void;
  onPickPdf: () => void;
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

const DEFAULT_CONFIG: WatermarkConfig = {
  type: 'text',
  text: 'CONFIDENTIAL',
  fontFamily: 'helvetica',
  bold: true,
  italic: false,
  fontSizePt: 58,
  color: '#64748b',
  imageDataUrl: '',
  imageName: '',
  imageScalePct: 32,
  removeWhiteBg: false,
  opacity: 0.24,
  rotation: -35,
  layer: 'over',
  tiled: false,
  position: 'center',
  offsetX: 0,
  offsetY: 0,
  tileGapX: 160,
  tileGapY: 140,
  pageScope: 'all',
  customRange: '1-3',
};

const TEXT_PRESETS = ['CONFIDENTIAL', 'DRAFT', 'DO NOT COPY', 'SAMPLE', 'INTERNAL USE', 'APPROVED'];

const COLOR_SWATCHES = ['#64748b', '#0f172a', '#dc2626', '#2563eb', '#059669', '#7c3aed', '#d97706'];

const POSITIONS: Array<{ id: WatermarkConfig['position']; label: string }> = [
  { id: 'top-left', label: 'TL' },
  { id: 'top-center', label: 'TC' },
  { id: 'top-right', label: 'TR' },
  { id: 'center-left', label: 'CL' },
  { id: 'center', label: 'C' },
  { id: 'center-right', label: 'CR' },
  { id: 'bottom-left', label: 'BL' },
  { id: 'bottom-center', label: 'BC' },
  { id: 'bottom-right', label: 'BR' },
];

export const WatermarkWorkspace: React.FC<WatermarkWorkspaceProps> = ({
  doc,
  recentFiles,
  onOpenPdf,
  onPickPdf,
  onNotify,
}) => {
  const [config, setConfig] = useState<WatermarkConfig>(DEFAULT_CONFIG);
  const [previewPage, setPreviewPage] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [appliedOnPage, setAppliedOnPage] = useState(true);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPreviewPage(0);
    setPreviewUrl(null);
  }, [doc?.path]);

  // Live PyMuPDF WYSIWYG watermark preview (debounced for silky smooth slider drags)
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      const res = await bridge.previewWatermark(doc.path, previewPage, config, 900);
      if (!cancelled) {
        setLoadingPreview(false);
        if (res.ok && res.dataUrl) {
          setPreviewUrl(res.dataUrl);
          setAppliedOnPage(Boolean(res.appliedOnPage));
        }
      }
    }, 110);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, previewPage, config]);

  if (!doc) {
    return (
      <DropPrompt
        title="Add Crisp Vector Watermarks"
        subtitle="Stamp custom text or transparent logo watermarks diagonally, tiled, or behind page content with a real-time PDF preview — keeping 100% original quality."
        buttonLabel="Choose PDF to Watermark"
        onPick={onPickPdf}
        recentFiles={recentFiles}
        onOpenRecent={onOpenPdf}
        accentIcon={<Droplets className="h-7 w-7" />}
      />
    );
  }

  const update = <K extends keyof WatermarkConfig>(key: K, value: WatermarkConfig[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  const handlePickLogo = async () => {
    const res = await bridge.pickImageFile();
    if (!res.ok || res.cancelled || !res.dataUrl) return;
    setConfig((prev) => ({
      ...prev,
      type: 'image',
      imageDataUrl: res.dataUrl!,
      imageName: res.name || 'logo.png',
    }));
  };

  const handleApplyAndSave = async () => {
    if (config.type === 'text' && !config.text.trim()) {
      onNotify({ kind: 'error', title: 'Enter watermark text first.' });
      return;
    }
    if (config.type === 'image' && !config.imageDataUrl) {
      onNotify({ kind: 'error', title: 'Choose a logo/image for the watermark first.' });
      return;
    }

    const saveDlg = await bridge.pickSavePdfPath(doc.folder, `${doc.stem}_watermarked.pdf`);
    if (!saveDlg.ok || saveDlg.cancelled || !saveDlg.path) return;

    setSaving(true);
    const res = await bridge.applyWatermark(doc.path, saveDlg.path, config);
    setSaving(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Watermark failed', subtitle: res.error });
      return;
    }

    onNotify({
      kind: 'success',
      title: 'Watermarked PDF saved!',
      subtitle: `${res.fileName} • ${res.watermarkedPages}/${res.pageCount} pages • ${formatBytes(res.newSizeBytes)} (lossless)`,
      outputPath: res.outputPath,
      canOpenInEditor: true,
    });
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Live Preview Desk */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        {/* Top info bar */}
        <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 backdrop-blur px-4 py-2.5">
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

          <div className="flex items-center gap-2">
            {!appliedOnPage && (
              <span className="rounded-full bg-amber-100 dark:bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                Skipped by page scope
              </span>
            )}
            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
              <button
                type="button"
                disabled={previewPage <= 0}
                onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
                className="rounded-lg p-1 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-2.5 text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">
                Page {previewPage + 1} / {doc.pageCount}
              </span>
              <button
                type="button"
                disabled={previewPage >= doc.pageCount - 1}
                onClick={() => setPreviewPage((p) => Math.min(doc.pageCount - 1, p + 1))}
                className="rounded-lg p-1 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Rendered Preview Canvas */}
        <div className="relative flex flex-1 items-center justify-center overflow-auto p-8">
          {previewUrl ? (
            <div className="relative inline-block">
              <img
                src={previewUrl}
                alt="Live watermark preview"
                className="max-h-[calc(100vh-185px)] max-w-full rounded-sm bg-white pdf-paper-shadow object-contain transition-opacity duration-150"
                style={{ opacity: loadingPreview ? 0.84 : 1 }}
              />
              {loadingPreview && (
                <div className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Updating preview
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Rendering crisp PDF preview...
            </div>
          )}
        </div>
      </div>

      {/* Right Studio Inspector */}
      <aside className="flex w-80 xl:w-96 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Type Switch */}
          <div>
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
              <button
                type="button"
                onClick={() => update('type', 'text')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer ${
                  config.type === 'text'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Type className="h-3.5 w-3.5" />
                Text Watermark
              </button>
              <button
                type="button"
                onClick={() => update('type', 'image')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer ${
                  config.type === 'image'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                Image / Logo
              </button>
            </div>
          </div>

          {config.type === 'text' ? (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
                  Watermark Text
                </label>
                <textarea
                  rows={2}
                  value={config.text}
                  onChange={(e) => update('text', e.target.value)}
                  placeholder="CONFIDENTIAL"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none resize-none"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {TEXT_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => update('text', preset)}
                      className={`rounded-lg px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                        config.text === preset
                          ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Font
                  </label>
                  <select
                    value={config.fontFamily}
                    onChange={(e) =>
                      update('fontFamily', e.target.value as WatermarkConfig['fontFamily'])
                    }
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                  >
                    <option value="helvetica">Helvetica Sans</option>
                    <option value="times">Times Serif</option>
                    <option value="courier">Courier Mono</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Style
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => update('bold', !config.bold)}
                      className={`rounded-xl py-1.5 text-xs font-bold border transition-colors cursor-pointer ${
                        config.bold
                          ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      B
                    </button>
                    <button
                      type="button"
                      onClick={() => update('italic', !config.italic)}
                      className={`rounded-xl py-1.5 text-xs italic font-serif border transition-colors cursor-pointer ${
                        config.italic
                          ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      I
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-medium text-slate-600 dark:text-slate-300">Font Size</span>
                  <span className="font-mono text-slate-500">{config.fontSizePt} pt</span>
                </div>
                <input
                  type="range"
                  min={14}
                  max={140}
                  value={config.fontSizePt}
                  onChange={(e) => update('fontSizePt', Number(e.target.value))}
                  className="w-full studio-slider"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  Color
                </label>
                <div className="flex items-center gap-2">
                  {COLOR_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => update('color', c)}
                      className={`h-6 w-6 rounded-full border-2 transition-transform cursor-pointer ${
                        config.color.toLowerCase() === c
                          ? 'scale-110 border-indigo-500 ring-2 ring-indigo-500/30'
                          : 'border-slate-300 dark:border-slate-600'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                  <input
                    type="color"
                    value={config.color}
                    onChange={(e) => update('color', e.target.value)}
                    className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                onClick={handlePickLogo}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 py-4 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-500 transition-colors cursor-pointer"
              >
                <ImageIcon className="h-4 w-4 text-indigo-500" />
                {config.imageName ? `Change: ${config.imageName}` : 'Choose Logo / PNG Image'}
              </button>

              {config.imageDataUrl && (
                <>
                  <div className="flex h-24 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 checkerboard-bg p-2">
                    <img
                      src={config.imageDataUrl}
                      alt="Logo preview"
                      className="max-h-20 max-w-full object-contain"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.removeWhiteBg}
                      onChange={(e) => update('removeWhiteBg', e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    Remove white background automatically
                  </label>
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-600 dark:text-slate-300">Logo Scale</span>
                      <span className="font-mono text-slate-500">{config.imageScalePct}%</span>
                    </div>
                    <input
                      type="range"
                      min={8}
                      max={85}
                      value={config.imageScalePct}
                      onChange={(e) => update('imageScalePct', Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </div>
                </>
              )}
            </div>
          )}

          <hr className="border-slate-200/80 dark:border-slate-800" />

          {/* Opacity & Rotation */}
          <div className="space-y-3.5">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Opacity</span>
                <span className="font-mono text-slate-500">{Math.round(config.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                value={Math.round(config.opacity * 100)}
                onChange={(e) => update('opacity', Number(e.target.value) / 100)}
                className="w-full studio-slider"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Rotation</span>
                <span className="font-mono text-slate-500">{config.rotation}°</span>
              </div>
              <input
                type="range"
                min={-90}
                max={90}
                value={config.rotation}
                onChange={(e) => update('rotation', Number(e.target.value))}
                className="w-full studio-slider"
              />
              <div className="mt-1.5 flex gap-1.5">
                {[-45, -35, 0, 35, 45].map((ang) => (
                  <button
                    key={ang}
                    type="button"
                    onClick={() => update('rotation', ang)}
                    className={`flex-1 rounded-lg py-1 text-[11px] font-medium cursor-pointer ${
                      config.rotation === ang
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {ang}°
                  </button>
                ))}
              </div>
            </div>
          </div>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          {/* Placement: Single 9-Point vs Tiled */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Placement
              </span>
              <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => update('tiled', false)}
                  className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    !config.tiled
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  Single
                </button>
                <button
                  type="button"
                  onClick={() => update('tiled', true)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    config.tiled
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  <Grid3X3 className="h-3 w-3" />
                  Tiled
                </button>
              </div>
            </div>

            {!config.tiled ? (
              <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
                {POSITIONS.map((pos) => {
                  const active = config.position === pos.id;
                  return (
                    <button
                      key={pos.id}
                      type="button"
                      onClick={() => update('position', pos.id)}
                      className={`h-8 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                        active
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500 hover:border-indigo-400'
                      }`}
                    >
                      {pos.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                    <span>H-Gap</span>
                    <span>{config.tileGapX}</span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={340}
                    value={config.tileGapX}
                    onChange={(e) => update('tileGapX', Number(e.target.value))}
                    className="w-full studio-slider"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                    <span>V-Gap</span>
                    <span>{config.tileGapY}</span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={340}
                    value={config.tileGapY}
                    onChange={(e) => update('tileGapY', Number(e.target.value))}
                    className="w-full studio-slider"
                  />
                </div>
              </div>
            )}

            {/* Layer */}
            <div className="flex items-center justify-between pt-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <Layers className="h-3.5 w-3.5" />
                Layer Order
              </span>
              <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => update('layer', 'over')}
                  className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    config.layer === 'over'
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  Over Content
                </button>
                <button
                  type="button"
                  onClick={() => update('layer', 'behind')}
                  className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    config.layer === 'behind'
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  Behind
                </button>
              </div>
            </div>
          </div>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          {/* Page Scope */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
              Apply To Pages
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: 'all' as const, label: 'All Pages' },
                { id: 'first' as const, label: 'First Only' },
                { id: 'last' as const, label: 'Last Only' },
                { id: 'odd' as const, label: 'Odd' },
                { id: 'even' as const, label: 'Even' },
                { id: 'custom' as const, label: 'Custom' },
              ].map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => update('pageScope', sc.id)}
                  className={`rounded-lg py-1.5 text-[11px] font-medium border transition-colors cursor-pointer ${
                    config.pageScope === sc.id
                      ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                  }`}
                >
                  {sc.label}
                </button>
              ))}
            </div>
            {config.pageScope === 'custom' && (
              <input
                type="text"
                value={config.customRange}
                onChange={(e) => update('customRange', e.target.value)}
                placeholder={`e.g. 1-3, 5 (max ${doc.pageCount})`}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-800 dark:text-slate-100"
              />
            )}
          </div>
        </div>

        {/* Sticky Footer Action */}
        <div className="border-t border-slate-200/80 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/60 dark:bg-slate-900">
          <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" />
            Pure vector watermark — original pages untouched
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={handleApplyAndSave}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-60 transition-all cursor-pointer"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Apply Watermark &amp; Save PDF
          </button>
        </div>
      </aside>
    </div>
  );
};
