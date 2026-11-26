import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  Combine,
  FilePlus2,
  GripVertical,
  LayoutGrid,
  List,
  Loader2,
  RotateCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { PdfDocumentInfo, RecentFile, ToastNotice } from '../types';
import { bridge, formatBytes, uid } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';

interface MergeFileItem {
  id: string;
  doc: PdfDocumentInfo;
  thumbUrl: string;
  pageRange: string;
  colorClass: string;
}

interface MergePageCard {
  uid: string;
  fileId: string;
  filePath: string;
  fileName: string;
  pageIndex: number;
  rotationDelta: number;
  thumbUrl: string;
  colorClass: string;
}

interface MergeWorkspaceProps {
  incomingPaths: string[];
  onConsumeIncoming: () => void;
  recentFiles: RecentFile[];
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

const FILE_BADGE_COLORS = [
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300',
  'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
];

export const MergeWorkspace: React.FC<MergeWorkspaceProps> = ({
  incomingPaths,
  onConsumeIncoming,
  recentFiles,
  onNotify,
}) => {
  const [files, setFiles] = useState<MergeFileItem[]>([]);
  const [viewMode, setViewMode] = useState<'files' | 'pages'>('files');
  const [pageCards, setPageCards] = useState<MergePageCard[]>([]);
  const [loadingPages, setLoadingPages] = useState(false);
  const [addBookmarks, setAddBookmarks] = useState(true);
  const [merging, setMerging] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const addPdfPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    const added: MergeFileItem[] = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const infoRes = await bridge.inspectPdf(p);
      if (!infoRes.ok || !infoRes.document) {
        onNotify({
          kind: 'error',
          title: `Could not open ${p.split(/[\\/]/).pop()}`,
          subtitle: infoRes.error,
        });
        continue;
      }
      const thumbRes = await bridge.renderThumbnails(p, 180, [0]);
      const thumbUrl = thumbRes.ok && thumbRes.thumbnails?.[0] ? thumbRes.thumbnails[0].dataUrl : '';
      const colorClass = FILE_BADGE_COLORS[(files.length + added.length) % FILE_BADGE_COLORS.length];
      added.push({
        id: uid('mfile'),
        doc: infoRes.document,
        thumbUrl,
        pageRange: 'all',
        colorClass,
      });
    }
    if (added.length > 0) {
      setFiles((prev) => [...prev, ...added]);
      // Reset visual cards so switching to Visual Pages regenerates cleanly
      setPageCards([]);
      if (viewMode === 'pages') {
        setViewMode('files');
      }
    }
  };

  useEffect(() => {
    if (incomingPaths.length > 0) {
      addPdfPaths(incomingPaths);
      onConsumeIncoming();
    }
  }, [incomingPaths]);

  const handlePickMultiple = async () => {
    const res = await bridge.pickPdfFiles();
    if (!res.ok || res.cancelled || !res.paths?.length) return;
    await addPdfPaths(res.paths);
  };

  const handleSwitchToPages = async () => {
    if (viewMode === 'pages') return;
    setViewMode('pages');
    if (pageCards.length > 0) return;

    setLoadingPages(true);
    const cards: MergePageCard[] = [];
    for (const f of files) {
      const thumbRes = await bridge.renderThumbnails(f.doc.path, 200);
      const map = new Map<number, string>();
      if (thumbRes.ok && thumbRes.thumbnails) {
        for (const t of thumbRes.thumbnails) map.set(t.index, t.dataUrl);
      }
      for (let idx = 0; idx < f.doc.pageCount; idx++) {
        cards.push({
          uid: uid('mpage'),
          fileId: f.id,
          filePath: f.doc.path,
          fileName: f.doc.name,
          pageIndex: idx,
          rotationDelta: 0,
          thumbUrl: map.get(idx) ?? '',
          colorClass: f.colorClass,
        });
      }
    }
    setPageCards(cards);
    setLoadingPages(false);
  };

  const moveFile = (index: number, delta: number) => {
    const next = index + delta;
    if (next < 0 || next >= files.length) return;
    setFiles((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(next, 0, item);
      return copy;
    });
    setPageCards([]);
  };

  const handleDropReorderFile = (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx) return;
    setFiles((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(dragIdx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
    setDragIdx(null);
    setPageCards([]);
  };

  const handleDropReorderCard = (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx) return;
    setPageCards((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(dragIdx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
    setDragIdx(null);
  };

  const handleMerge = async () => {
    if (files.length === 0) return;
    const defaultDir = files[0].doc.folder;
    const defaultName = `${files[0].doc.stem}_merged.pdf`;
    const saveDlg = await bridge.pickSavePdfPath(defaultDir, defaultName);
    if (!saveDlg.ok || saveDlg.cancelled || !saveDlg.path) return;

    setMerging(true);
    const payload =
      viewMode === 'pages' && pageCards.length > 0
        ? {
            outputPath: saveDlg.path,
            pageItems: pageCards.map((c) => ({
              path: c.filePath,
              pageIndex: c.pageIndex,
              rotationDelta: c.rotationDelta,
            })),
            addBookmarks,
          }
        : {
            outputPath: saveDlg.path,
            files: files.map((f) => ({
              path: f.doc.path,
              pageRange: f.pageRange.trim() || 'all',
            })),
            addBookmarks,
          };

    const res = await bridge.mergePdfs(payload);
    setMerging(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Merge failed', subtitle: res.error });
      return;
    }

    onNotify({
      kind: 'success',
      title: 'PDFs merged losslessly!',
      subtitle: `${res.fileName} • ${res.pageCount} pages • ${formatBytes(res.newSizeBytes)}`,
      outputPath: res.outputPath,
      canOpenInEditor: true,
    });
  };

  if (files.length === 0) {
    return (
      <DropPrompt
        title="Merge Multiple PDFs Losslessly"
        subtitle="Combine contracts, receipts, slides, or chapters in seconds. Reorder files, choose custom page ranges, or interleave individual pages visually — with zero quality loss."
        buttonLabel="Select PDF Files to Merge"
        multi
        onPick={handlePickMultiple}
        recentFiles={recentFiles}
        onOpenRecent={(p) => addPdfPaths([p])}
        accentIcon={<Combine className="h-7 w-7" />}
      />
    );
  }

  const totalPagesEstimate =
    viewMode === 'pages' && pageCards.length > 0
      ? pageCards.length
      : files.reduce((acc, f) => acc + f.doc.pageCount, 0);
  const totalBytes = files.reduce((acc, f) => acc + f.doc.sizeBytes, 0);

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Main Arrangement Area */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/75 backdrop-blur px-5 py-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePickMultiple}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 transition-colors cursor-pointer"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              Add More PDFs
            </button>
            <button
              type="button"
              onClick={() => {
                setFiles([]);
                setPageCards([]);
                setViewMode('files');
              }}
              className="rounded-xl px-3 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-rose-500 transition-colors cursor-pointer"
            >
              Clear All
            </button>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('files')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition-all cursor-pointer ${
                viewMode === 'files'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              Files Order ({files.length})
            </button>
            <button
              type="button"
              onClick={handleSwitchToPages}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition-all cursor-pointer ${
                viewMode === 'pages'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Mix Individual Pages
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {viewMode === 'files' ? (
            <div className="mx-auto max-w-3xl space-y-2.5">
              {files.map((item, idx) => (
                <div
                  key={item.id}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => handleDropReorderFile(idx)}
                  className="group flex items-center gap-4 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-500/40 transition-all"
                >
                  <div className="cursor-grab text-slate-300 dark:text-slate-600 hover:text-slate-500">
                    <GripVertical className="h-5 w-5" />
                  </div>

                  <div className="flex h-16 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50">
                    {item.thumbUrl ? (
                      <img src={item.thumbUrl} alt={item.doc.name} className="h-full w-full object-contain" />
                    ) : (
                      <span className="text-[10px] text-slate-400">PDF</span>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${item.colorClass}`}>
                        #{idx + 1}
                      </span>
                      <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                        {item.doc.name}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-400 dark:text-slate-500">
                      <span>{item.doc.pageCount} page{item.doc.pageCount === 1 ? '' : 's'}</span>
                      <span>•</span>
                      <span>{formatBytes(item.doc.sizeBytes)}</span>
                    </div>
                  </div>

                  {/* Page range filter per file */}
                  <div className="w-36 shrink-0">
                    <label className="block text-[10px] font-medium uppercase tracking-wider text-slate-400 mb-0.5">
                      Pages
                    </label>
                    <input
                      type="text"
                      value={item.pageRange}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFiles((prev) =>
                          prev.map((f) => (f.id === item.id ? { ...f, pageRange: val } : f))
                        );
                        setPageCards([]);
                      }}
                      placeholder="all or 1-3, 5"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-xs text-slate-700 dark:text-slate-200 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveFile(idx, -1)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === files.length - 1}
                      onClick={() => moveFile(idx, 1)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFiles((prev) => prev.filter((f) => f.id !== item.id));
                        setPageCards([]);
                      }}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}

              <p className="pt-2 text-center text-xs text-slate-400 dark:text-slate-500">
                Tip: Drag cards to reorder files, drop more PDFs onto this window anytime, or switch to{' '}
                <strong className="text-slate-600 dark:text-slate-300">Mix Individual Pages</strong> to interleave pages across documents.
              </p>
            </div>
          ) : loadingPages ? (
            <div className="flex h-64 items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
              Preparing visual page grid...
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
              {pageCards.map((card, idx) => (
                <div
                  key={card.uid}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => handleDropReorderCard(idx)}
                  className="group relative flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 shadow-xs hover:shadow-md hover:border-indigo-400 transition-all cursor-grab active:cursor-grabbing"
                >
                  <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl bg-slate-50 dark:bg-slate-800 flex items-center justify-center p-1">
                    {card.thumbUrl && (
                      <img
                        src={card.thumbUrl}
                        alt={`${card.fileName} p.${card.pageIndex + 1}`}
                        style={{ transform: `rotate(${card.rotationDelta}deg)` }}
                        className="max-h-full max-w-full object-contain transition-transform duration-150 pointer-events-none"
                      />
                    )}
                    <span className="absolute top-1.5 left-1.5 rounded-md bg-slate-900/75 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {idx + 1}
                    </span>

                    <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        title="Rotate 90°"
                        onClick={() =>
                          setPageCards((prev) =>
                            prev.map((c) =>
                              c.uid === card.uid
                                ? { ...c, rotationDelta: (c.rotationDelta + 90) % 360 }
                                : c
                            )
                          )
                        }
                        className="rounded-lg bg-white/95 dark:bg-slate-800 p-1 text-slate-700 dark:text-slate-200 shadow hover:text-indigo-600 cursor-pointer"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Remove page"
                        onClick={() => setPageCards((prev) => prev.filter((c) => c.uid !== card.uid))}
                        className="rounded-lg bg-white/95 dark:bg-slate-800 p-1 text-slate-700 dark:text-slate-200 shadow hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-1.5 px-0.5">
                    <span className={`truncate rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${card.colorClass}`}>
                      {card.fileName}
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-400">p.{card.pageIndex + 1}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Summary Sidebar */}
      <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div className="flex-1 space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Merge Summary
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Combines PDF object streams directly without re-compressing images or fonts.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3">
              <div className="text-[11px] text-slate-400">Source Files</div>
              <div className="mt-0.5 text-xl font-bold text-slate-900 dark:text-slate-100">
                {files.length}
              </div>
            </div>
            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3">
              <div className="text-[11px] text-slate-400">Output Pages</div>
              <div className="mt-0.5 text-xl font-bold text-indigo-600 dark:text-indigo-400">
                {totalPagesEstimate}
              </div>
            </div>
          </div>

          <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3.5 flex items-center justify-between">
            <span className="text-xs text-slate-500 dark:text-slate-400">Total Input Size</span>
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              {formatBytes(totalBytes)}
            </span>
          </div>

          <label className="flex items-start gap-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
            <input
              type="checkbox"
              checked={addBookmarks}
              onChange={(e) => setAddBookmarks(e.target.checked)}
              className="mt-0.5 rounded accent-indigo-600"
            />
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                <BookMarked className="h-3.5 w-3.5 text-indigo-500" />
                Create File Bookmarks
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Adds clean Table of Contents bookmarks for jumping to each merged document.
              </p>
            </div>
          </label>
        </div>

        <div className="space-y-2.5 pt-4 border-t border-slate-200/80 dark:border-slate-800">
          <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" />
            100% Lossless Object-Level Merge
          </div>
          <button
            type="button"
            disabled={merging || files.length === 0}
            onClick={handleMerge}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-50 transition-all cursor-pointer"
          >
            {merging ? <Loader2 className="h-4 w-4 animate-spin" /> : <Combine className="h-4 w-4" />}
            Merge &amp; Save PDF
          </button>
        </div>
      </aside>
    </div>
  );
};
