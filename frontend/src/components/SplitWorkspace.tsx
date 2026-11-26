import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  FolderOpen,
  Layers,
  Loader2,
  Scissors,
  Sparkles,
  Split,
} from 'lucide-react';
import type { PageThumbnail, PdfDocumentInfo, RecentFile, ToastNotice } from '../types';
import { bridge } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';

interface SplitWorkspaceProps {
  doc: PdfDocumentInfo | null;
  recentFiles: RecentFile[];
  onOpenPdf: (path: string) => void;
  onPickPdf: () => void;
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

type SplitUiMode = 'extract' | 'ranges' | 'every_n' | 'cut_points';

const GROUP_COLORS = [
  { ring: 'ring-indigo-500', badge: 'bg-indigo-600 text-white' },
  { ring: 'ring-rose-500', badge: 'bg-rose-600 text-white' },
  { ring: 'ring-emerald-500', badge: 'bg-emerald-600 text-white' },
  { ring: 'ring-amber-500', badge: 'bg-amber-600 text-white' },
  { ring: 'ring-sky-500', badge: 'bg-sky-600 text-white' },
  { ring: 'ring-violet-500', badge: 'bg-violet-600 text-white' },
];

export const SplitWorkspace: React.FC<SplitWorkspaceProps> = ({
  doc,
  recentFiles,
  onOpenPdf,
  onPickPdf,
  onNotify,
}) => {
  const [thumbnails, setThumbnails] = useState<PageThumbnail[]>([]);
  const [loadingThumbs, setLoadingThumbs] = useState(false);

  const [mode, setMode] = useState<SplitUiMode>('extract');
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [lastClicked, setLastClicked] = useState<number | null>(null);
  const [extractSeparate, setExtractSeparate] = useState(false);

  const [rangesSpec, setRangesSpec] = useState('1-2, 3-4');
  const [everyN, setEveryN] = useState(1);
  const [cutAfterPages, setCutAfterPages] = useState<number[]>([]);
  const [prefix, setPrefix] = useState('');
  const [splitting, setSplitting] = useState(false);

  useEffect(() => {
    setThumbnails([]);
    setSelectedPages([]);
    setCutAfterPages([]);
    setLastClicked(null);
    if (!doc) return;

    setPrefix(doc.stem);
    if (doc.pageCount >= 2) {
      const mid = Math.ceil(doc.pageCount / 2);
      setRangesSpec(`1-${mid}, ${mid + 1}-${doc.pageCount}`);
    } else {
      setRangesSpec('1');
    }

    let cancelled = false;
    setLoadingThumbs(true);
    bridge.renderThumbnails(doc.path, 220).then((res) => {
      if (cancelled) return;
      setLoadingThumbs(false);
      if (res.ok && res.thumbnails) {
        setThumbnails(res.thumbnails);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc?.path]);

  // Compute group index per page for visual color-coding in ranges / every_n / cut_points modes
  const pageGroupMap = useMemo(() => {
    const map = new Map<number, number>();
    if (!doc) return map;
    const total = doc.pageCount;

    if (mode === 'every_n') {
      const n = Math.max(1, everyN);
      for (let i = 0; i < total; i++) map.set(i, Math.floor(i / n));
    } else if (mode === 'cut_points') {
      const sortedCuts = [...cutAfterPages].sort((a, b) => a - b);
      let group = 0;
      for (let i = 0; i < total; i++) {
        map.set(i, group);
        if (sortedCuts.includes(i)) group++;
      }
    } else if (mode === 'ranges') {
      const parts = rangesSpec
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      parts.forEach((token, gIdx) => {
        if (token.includes('-')) {
          const [a, b] = token.split('-').map((x) => parseInt(x.trim(), 10));
          if (!Number.isNaN(a) && !Number.isNaN(b)) {
            const lo = Math.max(1, Math.min(a, b));
            const hi = Math.min(total, Math.max(a, b));
            for (let p = lo; p <= hi; p++) map.set(p - 1, gIdx);
          }
        } else {
          const n = parseInt(token, 10);
          if (!Number.isNaN(n) && n >= 1 && n <= total) map.set(n - 1, gIdx);
        }
      });
    }
    return map;
  }, [doc, mode, everyN, cutAfterPages, rangesSpec]);

  if (!doc) {
    return (
      <DropPrompt
        title="Split & Extract PDF Pages Visually"
        subtitle="Pick exact pages to extract, slice by custom page ranges, split every N pages, or click scissors between pages — 100% lossless with original fonts and resolution."
        buttonLabel="Choose PDF to Split"
        onPick={onPickPdf}
        recentFiles={recentFiles}
        onOpenRecent={onOpenPdf}
        accentIcon={<Scissors className="h-7 w-7" />}
      />
    );
  }

  const toggleSelectPage = (idx: number, shiftKey: boolean) => {
    if (shiftKey && lastClicked !== null) {
      const lo = Math.min(lastClicked, idx);
      const hi = Math.max(lastClicked, idx);
      setSelectedPages((prev) => {
        const next = new Set(prev);
        for (let i = lo; i <= hi; i++) next.add(i);
        return Array.from(next).sort((a, b) => a - b);
      });
    } else {
      setSelectedPages((prev) =>
        prev.includes(idx) ? prev.filter((p) => p !== idx) : [...prev, idx].sort((a, b) => a - b)
      );
    }
    setLastClicked(idx);
  };

  const toggleCutAfter = (idx: number) => {
    setCutAfterPages((prev) =>
      prev.includes(idx) ? prev.filter((c) => c !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  };

  const estimatedOutputCount = (() => {
    if (mode === 'extract') {
      if (selectedPages.length === 0) return 0;
      return extractSeparate ? selectedPages.length : 1;
    }
    if (mode === 'every_n') return Math.ceil(doc.pageCount / Math.max(1, everyN));
    if (mode === 'cut_points') return cutAfterPages.length + 1;
    return rangesSpec
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean).length;
  })();

  const handleRunSplit = async () => {
    if (mode === 'extract' && selectedPages.length === 0) {
      onNotify({ kind: 'error', title: 'Select at least one page to extract.' });
      return;
    }

    let outputDir = doc.folder;
    let combinedOutputPath: string | undefined;

    if (mode === 'extract' && !extractSeparate) {
      const saveDlg = await bridge.pickSavePdfPath(doc.folder, `${prefix || doc.stem}_extracted.pdf`);
      if (!saveDlg.ok || saveDlg.cancelled || !saveDlg.path) return;
      combinedOutputPath = saveDlg.path;
      outputDir = saveDlg.path.replace(/[\\/][^\\/]+$/, '');
    } else {
      const folderDlg = await bridge.pickOutputFolder(doc.folder);
      if (!folderDlg.ok || folderDlg.cancelled || !folderDlg.path) return;
      outputDir = folderDlg.path;
    }

    setSplitting(true);
    const engineMode =
      mode === 'extract'
        ? extractSeparate
          ? 'extract_separate'
          : 'extract_combined'
        : mode;

    const res = await bridge.splitPdf({
      sourcePath: doc.path,
      outputDir,
      mode: engineMode,
      selectedPages,
      rangesSpec,
      everyN,
      cutAfterPages,
      prefix: prefix.trim() || doc.stem,
      combinedOutputPath,
    });
    setSplitting(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Split failed', subtitle: res.error });
      return;
    }

    const firstFile = res.files?.[0]?.path;
    onNotify({
      kind: 'success',
      title: `Created ${res.fileCount} lossless PDF ${res.fileCount === 1 ? 'file' : 'files'}!`,
      subtitle:
        res.fileCount === 1 && res.files?.[0]
          ? `${res.files[0].name} (${res.files[0].pageCount} pages)`
          : `Saved to ${res.outputDir}`,
      outputPath: res.fileCount === 1 ? firstFile : res.outputDir,
      canOpenInEditor: res.fileCount === 1 && Boolean(firstFile),
    });
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Visual Thumbnail Grid */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/75 backdrop-blur px-5 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100 max-w-xs">
              {doc.name}
            </span>
            <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-500">
              {doc.pageCount} pages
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

          {mode === 'extract' && (
            <div className="flex items-center gap-1.5 text-[11px]">
              {[
                { label: 'All', fn: () => setSelectedPages(doc.pages.map((_, i) => i)) },
                { label: 'None', fn: () => setSelectedPages([]) },
                { label: 'Odd', fn: () => setSelectedPages(doc.pages.map((_, i) => i).filter((i) => i % 2 === 0)) },
                { label: 'Even', fn: () => setSelectedPages(doc.pages.map((_, i) => i).filter((i) => i % 2 === 1)) },
                {
                  label: 'Invert',
                  fn: () =>
                    setSelectedPages((prev) =>
                      doc.pages.map((_, i) => i).filter((i) => !prev.includes(i))
                    ),
                },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onClick={btn.fn}
                  className="rounded-lg bg-slate-100 dark:bg-slate-800 px-2.5 py-1 font-medium text-slate-600 dark:text-slate-300 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 hover:text-indigo-600 transition-colors cursor-pointer"
                >
                  {btn.label}
                </button>
              ))}
            </div>
          )}
          {mode === 'cut_points' && (
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Click the <strong className="text-indigo-600 dark:text-indigo-400">scissors</strong> button between pages to slice
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {loadingThumbs ? (
            <div className="flex h-64 items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
              Loading page previews...
            </div>
          ) : (
            <div className="flex flex-wrap gap-y-5 gap-x-2">
              {doc.pages.map((_, idx) => {
                const thumb = thumbnails.find((t) => t.index === idx);
                const isSelected = selectedPages.includes(idx);
                const groupIdx = pageGroupMap.get(idx);
                const groupStyle =
                  groupIdx !== undefined ? GROUP_COLORS[groupIdx % GROUP_COLORS.length] : null;
                const isCutAfter = cutAfterPages.includes(idx);

                return (
                  <React.Fragment key={idx}>
                    <div
                      onClick={(e) => {
                        if (mode === 'extract') toggleSelectPage(idx, e.shiftKey);
                      }}
                      className={`group relative flex w-36 flex-col rounded-2xl border bg-white dark:bg-slate-900 p-2 transition-all ${
                        mode === 'extract' ? 'cursor-pointer' : ''
                      } ${
                        mode === 'extract' && isSelected
                          ? 'border-indigo-500 ring-2 ring-indigo-500/40 shadow-md'
                          : groupStyle
                          ? `border-transparent ring-2 ${groupStyle.ring} shadow-sm`
                          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
                        {thumb ? (
                          <img
                            src={thumb.dataUrl}
                            alt={`Page ${idx + 1}`}
                            className="h-full w-full object-contain pointer-events-none"
                          />
                        ) : (
                          <span className="text-xs text-slate-400">{idx + 1}</span>
                        )}

                        {mode === 'extract' && isSelected && (
                          <span className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-white shadow">
                            <CheckSquare className="h-3.5 w-3.5" />
                          </span>
                        )}

                        {mode !== 'extract' && groupStyle && groupIdx !== undefined && (
                          <span
                            className={`absolute top-1.5 left-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-bold shadow ${groupStyle.badge}`}
                          >
                            Part {groupIdx + 1}
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 text-center text-xs font-medium text-slate-600 dark:text-slate-300">
                        Page {idx + 1}
                      </div>
                    </div>

                    {/* Visual Cut-Point Scissors Divider */}
                    {mode === 'cut_points' && idx < doc.pageCount - 1 && (
                      <div className="flex items-center justify-center px-0.5">
                        <button
                          type="button"
                          title={isCutAfter ? 'Remove cut' : `Split after page ${idx + 1}`}
                          onClick={() => toggleCutAfter(idx)}
                          className={`flex h-24 w-7 flex-col items-center justify-center rounded-xl border-2 border-dashed transition-all cursor-pointer ${
                            isCutAfter
                              ? 'border-rose-500 bg-rose-50 dark:bg-rose-500/20 text-rose-600 dark:text-rose-400 scale-105'
                              : 'border-slate-300/80 dark:border-slate-700 text-slate-400 hover:border-indigo-400 hover:text-indigo-500'
                          }`}
                        >
                          <Scissors className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Split Controls */}
      <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div className="flex-1 space-y-5 overflow-y-auto">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">
              Split Method
            </h3>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { id: 'extract' as const, label: 'Extract Pages', icon: CheckSquare },
                { id: 'ranges' as const, label: 'By Ranges', icon: Split },
                { id: 'every_n' as const, label: 'Every N Pages', icon: Layers },
                { id: 'cut_points' as const, label: 'Visual Cuts', icon: Scissors },
              ].map((m) => {
                const Icon = m.icon;
                const active = mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-all cursor-pointer ${
                      active
                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {mode === 'extract' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500 dark:text-slate-400">Selected Pages</span>
                <span className="font-bold text-indigo-600 dark:text-indigo-400">
                  {selectedPages.length} / {doc.pageCount}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Click thumbnails on the left (Shift+Click for ranges) to pick pages.
              </p>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={extractSeparate}
                  onChange={(e) => setExtractSeparate(e.target.checked)}
                  className="rounded accent-indigo-600"
                />
                Save each page as a separate PDF
              </label>
            </div>
          )}

          {mode === 'ranges' && (
            <div className="space-y-2 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                Page Ranges (one PDF per comma group)
              </label>
              <input
                type="text"
                value={rangesSpec}
                onChange={(e) => setRangesSpec(e.target.value)}
                placeholder="e.g. 1-3, 4-6, 7-10"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Each comma-separated range becomes its own lossless PDF file.
              </p>
            </div>
          )}

          {mode === 'every_n' && (
            <div className="space-y-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Pages per file</span>
                <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">{everyN}</span>
              </div>
              <input
                type="range"
                min={1}
                max={Math.max(1, doc.pageCount)}
                value={everyN}
                onChange={(e) => setEveryN(Number(e.target.value))}
                className="w-full studio-slider"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Set to 1 to burst every page into its own single-page PDF.
              </p>
            </div>
          )}

          {mode === 'cut_points' && (
            <div className="space-y-2 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500 dark:text-slate-400">Cut Points Placed</span>
                <span className="font-bold text-rose-600 dark:text-rose-400">{cutAfterPages.length}</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Click any scissors divider between page cards to slice the PDF into color-coded sections.
              </p>
              {cutAfterPages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCutAfterPages([])}
                  className="text-[11px] font-medium text-rose-500 hover:underline cursor-pointer"
                >
                  Clear all cuts
                </button>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
              Output Filename Prefix
            </label>
            <input
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Will produce</span>
            <span className="font-bold text-slate-900 dark:text-slate-100">
              {estimatedOutputCount} PDF {estimatedOutputCount === 1 ? 'file' : 'files'}
            </span>
          </div>
        </div>

        <div className="space-y-2.5 pt-4 border-t border-slate-200/80 dark:border-slate-800">
          <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" />
            Zero quality loss — native PDF pages
          </div>
          <button
            type="button"
            disabled={splitting || estimatedOutputCount === 0}
            onClick={handleRunSplit}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-50 transition-all cursor-pointer"
          >
            {splitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
            {mode === 'extract' && !extractSeparate ? 'Extract & Save PDF' : 'Split & Save PDFs'}
          </button>
        </div>
      </aside>
    </div>
  );
};
