import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  FolderOpen,
  Loader2,
  PenTool,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  PageThumbnail,
  PdfDocumentInfo,
  RecentFile,
  SavedSignature,
  SignaturePlacement,
  ToastNotice,
} from '../types';
import { bridge, formatBytes, uid } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';
import { SignatureModal } from './SignatureModal';

interface SignWorkspaceProps {
  doc: PdfDocumentInfo | null;
  recentFiles: RecentFile[];
  onOpenPdf: (path: string) => void;
  onPickPdf: () => void;
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

export const SignWorkspace: React.FC<SignWorkspaceProps> = ({
  doc,
  recentFiles,
  onOpenPdf,
  onPickPdf,
  onNotify,
}) => {
  const [signatures, setSignatures] = useState<SavedSignature[]>([]);
  const [modalOpen, setModalOpen] = useState(false);

  const [thumbnails, setThumbnails] = useState<PageThumbnail[]>([]);
  const [currentPage, setCurrentPage] = useState(0);
  const [pageImage, setPageImage] = useState<{ dataUrl: string; widthPt: number; heightPt: number } | null>(null);
  const [zoom, setZoom] = useState(1.0);
  const [loadingPage, setLoadingPage] = useState(false);

  const [placements, setPlacements] = useState<SignaturePlacement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    id: string;
    mode: 'move' | 'resize';
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    aspect: number;
  } | null>(null);

  // Load saved signature vault
  useEffect(() => {
    bridge.listSignatures().then((res) => {
      if (res.ok && res.signatures) {
        setSignatures(res.signatures);
      }
    });
  }, []);

  // Reset on document change
  useEffect(() => {
    setCurrentPage(0);
    setPlacements([]);
    setSelectedId(null);
    setThumbnails([]);
    setPageImage(null);
    if (!doc) return;
    bridge.renderThumbnails(doc.path, 160).then((res) => {
      if (res.ok && res.thumbnails) setThumbnails(res.thumbnails);
    });
  }, [doc?.path]);

  // Render active page at HiDPI
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    setLoadingPage(true);
    bridge.renderPage(doc.path, currentPage, 1300, 0).then((res) => {
      if (cancelled) return;
      setLoadingPage(false);
      if (res.ok && res.dataUrl) {
        setPageImage({ dataUrl: res.dataUrl, widthPt: res.widthPt, heightPt: res.heightPt });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc, currentPage]);

  // Keyboard delete shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selectedId) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        setPlacements((prev) => prev.filter((p) => p.id !== selectedId));
        setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);

  if (!doc) {
    return (
      <>
        <DropPrompt
          title="Sign PDFs Cleanly & Privately"
          subtitle="Draw, type, or clean up a photo of your handwritten signature. Save signatures locally for 1-click reuse and place them precisely on contracts without losing quality."
          buttonLabel="Choose PDF to Sign"
          onPick={onPickPdf}
          recentFiles={recentFiles}
          onOpenRecent={onOpenPdf}
          accentIcon={<PenTool className="h-7 w-7" />}
        />
        <SignatureModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          onCreated={(sig) => setSignatures((prev) => [sig, ...prev])}
        />
      </>
    );
  }

  const pagePlacements = placements.filter((p) => p.pageIndex === currentPage);
  const selected = placements.find((p) => p.id === selectedId) ?? null;

  const placeSignature = (sig: SavedSignature) => {
    const pageInfo = doc.pages[currentPage];
    const pageAspect = pageInfo ? pageInfo.widthPt / Math.max(pageInfo.heightPt, 1) : 0.707;
    const sigAspect = sig.width / Math.max(sig.height, 1);
    const normW = 0.24;
    const normH = Math.max(0.035, Math.min(0.24, (normW * pageAspect) / Math.max(sigAspect, 0.2)));
    const item: SignaturePlacement = {
      id: uid('sig'),
      pageIndex: currentPage,
      kind: 'signature',
      x: 0.5 - normW / 2,
      y: 0.68,
      width: normW,
      height: normH,
      rotation: 0,
      opacity: 1,
      dataUrl: sig.dataUrl,
      label: sig.name,
    };
    setPlacements((prev) => [...prev, item]);
    setSelectedId(item.id);
  };

  const placeQuickField = (kind: 'date' | 'text' | 'checkmark', defaultText?: string) => {
    const today = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    });
    const isCheck = kind === 'checkmark';
    const item: SignaturePlacement = {
      id: uid(kind),
      pageIndex: currentPage,
      kind,
      x: 0.38,
      y: 0.72,
      width: isCheck ? 0.045 : 0.22,
      height: isCheck ? 0.035 : 0.04,
      rotation: 0,
      opacity: 1,
      text: kind === 'date' ? today : defaultText ?? 'Full Name',
      fontFamily: 'helvetica',
      fontSizePt: 12,
      bold: false,
      color: '#111827',
    };
    setPlacements((prev) => [...prev, item]);
    setSelectedId(item.id);
  };

  const updateSelected = (patch: Partial<SignaturePlacement>) => {
    if (!selectedId) return;
    setPlacements((prev) => prev.map((p) => (p.id === selectedId ? { ...p, ...patch } : p)));
  };

  const duplicateToAllPages = (item: SignaturePlacement) => {
    const extras: SignaturePlacement[] = [];
    for (let idx = 0; idx < doc.pageCount; idx++) {
      if (idx === item.pageIndex) continue;
      extras.push({ ...item, id: uid('dup'), pageIndex: idx });
    }
    if (extras.length === 0) return;
    setPlacements((prev) => [...prev, ...extras]);
    onNotify({
      kind: 'info',
      title: `Placed across all ${doc.pageCount} pages`,
      subtitle: 'Same position and size applied to every page.',
    });
  };

  const handleDeleteSavedSig = async (sigId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await bridge.deleteSignature(sigId);
    if (res.ok) {
      setSignatures((prev) => prev.filter((s) => s.id !== sigId));
    }
  };

  const startDrag = (e: React.PointerEvent, item: SignaturePlacement, mode: 'move' | 'resize') => {
    e.stopPropagation();
    setSelectedId(item.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      id: item.id,
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: item.x,
      origY: item.y,
      origW: item.width,
      origH: item.height,
      aspect: item.width / Math.max(item.height, 0.001),
    };
  };

  const onStagePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (e.clientX - drag.startClientX) / rect.width;
    const dy = (e.clientY - drag.startClientY) / rect.height;

    setPlacements((prev) =>
      prev.map((item) => {
        if (item.id !== drag.id) return item;
        if (drag.mode === 'move') {
          return {
            ...item,
            x: Math.max(0, Math.min(1 - item.width, drag.origX + dx)),
            y: Math.max(0, Math.min(1 - item.height, drag.origY + dy)),
          };
        }
        // Resize (preserve natural aspect ratio for signatures & checkmarks)
        const nextW = Math.max(0.03, Math.min(1 - drag.origX, drag.origW + dx));
        const nextH =
          item.kind === 'signature' || item.kind === 'checkmark'
            ? Math.max(0.02, Math.min(1 - drag.origY, nextW / drag.aspect))
            : Math.max(0.025, Math.min(1 - drag.origY, drag.origH + dy));
        return { ...item, width: nextW, height: nextH };
      })
    );
  };

  const onStagePointerUp = () => {
    dragRef.current = null;
  };

  const handleSaveSigned = async () => {
    if (placements.length === 0) {
      onNotify({ kind: 'error', title: 'Place a signature or field on the page first.' });
      return;
    }
    const saveDlg = await bridge.pickSavePdfPath(doc.folder, `${doc.stem}_signed.pdf`);
    if (!saveDlg.ok || saveDlg.cancelled || !saveDlg.path) return;

    setSaving(true);
    const res = await bridge.applySignatures(doc.path, saveDlg.path, placements);
    setSaving(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Signing failed', subtitle: res.error });
      return;
    }

    onNotify({
      kind: 'success',
      title: 'Signed PDF saved!',
      subtitle: `${res.fileName} • ${res.placementCount} items across ${res.signedPages} page(s) • ${formatBytes(res.newSizeBytes)}`,
      outputPath: res.outputPath,
      canOpenInEditor: true,
    });
  };

  const displayWidthPx = pageImage ? Math.round(Math.min(720, Math.max(460, pageImage.widthPt * 1.12)) * zoom) : 640;

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left Thumbnail Strip */}
      <aside className="flex w-40 shrink-0 flex-col border-r border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="border-b border-slate-200/80 dark:border-slate-800 px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Pages ({doc.pageCount})
        </div>
        <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
          {doc.pages.map((pg, idx) => {
            const thumb = thumbnails.find((t) => t.index === idx);
            const countOnPage = placements.filter((p) => p.pageIndex === idx).length;
            const active = idx === currentPage;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setCurrentPage(idx);
                  setSelectedId(null);
                }}
                className={`group relative flex w-full flex-col items-center rounded-xl p-1.5 transition-all cursor-pointer ${
                  active
                    ? 'bg-indigo-50 dark:bg-indigo-500/15 ring-2 ring-indigo-500'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="relative w-full overflow-hidden rounded-md bg-white shadow-xs border border-slate-200/70 dark:border-slate-700 aspect-[3/4] flex items-center justify-center">
                  {thumb ? (
                    <img src={thumb.dataUrl} alt={`Page ${idx + 1}`} className="h-full w-full object-contain" />
                  ) : (
                    <span className="text-[11px] text-slate-400">{idx + 1}</span>
                  )}
                  {countOnPage > 0 && (
                    <span className="absolute top-1 right-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-white shadow">
                      {countOnPage}
                    </span>
                  )}
                </div>
                <span className="mt-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  Page {idx + 1}
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Center Signing Desk */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white/85 dark:bg-slate-900/75 backdrop-blur px-4 py-2">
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

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.15).toFixed(2)))}
              className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <span className="w-12 text-center text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.0, +(z + 0.15).toFixed(2)))}
              className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div
          className="flex-1 overflow-auto p-8 flex items-start justify-center"
          onClick={() => setSelectedId(null)}
        >
          {pageImage ? (
            <div
              ref={stageRef}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: `${displayWidthPx}px`,
                aspectRatio: `${pageImage.widthPt} / ${pageImage.heightPt}`,
              }}
              className="relative bg-white pdf-paper-shadow rounded-[2px] shrink-0 select-none"
            >
              <img
                src={pageImage.dataUrl}
                alt={`Page ${currentPage + 1}`}
                draggable={false}
                className="h-full w-full block pointer-events-none select-none"
              />

              {loadingPage && (
                <div className="absolute inset-0 flex items-center justify-center bg-white/40 backdrop-blur-[1px]">
                  <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
                </div>
              )}

              {/* Interactive Placements */}
              {pagePlacements.map((item) => {
                const isSel = item.id === selectedId;
                const scaleFactor = displayWidthPx / Math.max(pageImage.widthPt, 1);
                return (
                  <div
                    key={item.id}
                    onPointerDown={(e) => startDrag(e, item, 'move')}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedId(item.id);
                    }}
                    style={{
                      left: `${item.x * 100}%`,
                      top: `${item.y * 100}%`,
                      width: `${item.width * 100}%`,
                      height: `${item.height * 100}%`,
                      opacity: item.opacity,
                      transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
                    }}
                    className={`absolute cursor-move transition-shadow ${
                      isSel
                        ? 'ring-2 ring-indigo-500 bg-indigo-500/5'
                        : 'hover:ring-1 hover:ring-indigo-400/70'
                    }`}
                  >
                    {item.kind === 'signature' && item.dataUrl && (
                      <img
                        src={item.dataUrl}
                        alt="Signature"
                        draggable={false}
                        className="h-full w-full object-contain pointer-events-none"
                      />
                    )}
                    {item.kind === 'checkmark' && (
                      <svg viewBox="0 0 24 24" className="h-full w-full pointer-events-none">
                        <path
                          d="M4 13 L10 19 L21 5"
                          fill="none"
                          stroke={item.color || '#111827'}
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                    {(item.kind === 'date' || item.kind === 'text') && (
                      <div
                        className="h-full w-full flex items-center px-1 whitespace-pre-wrap leading-tight overflow-hidden"
                        style={{
                          fontSize: `${(item.fontSizePt ?? 12) * scaleFactor}px`,
                          color: item.color ?? '#111827',
                          fontWeight: item.bold ? 700 : 400,
                          fontFamily:
                            item.fontFamily === 'times'
                              ? 'Georgia, serif'
                              : item.fontFamily === 'courier'
                              ? 'monospace'
                              : 'Helvetica, Arial, sans-serif',
                        }}
                      >
                        {item.text}
                      </div>
                    )}

                    {/* Floating action toolbar & corner resize handle */}
                    {isSel && (
                      <>
                        <div
                          onPointerDown={(e) => e.stopPropagation()}
                          className="absolute -top-9 left-0 flex items-center gap-1 rounded-xl bg-slate-900 text-white px-1.5 py-1 shadow-lg whitespace-nowrap z-20"
                        >
                          {doc.pageCount > 1 && (
                            <button
                              type="button"
                              title="Duplicate to all pages"
                              onClick={() => duplicateToAllPages(item)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium hover:bg-slate-700 cursor-pointer"
                            >
                              <Copy className="h-3 w-3" />
                              All Pages
                            </button>
                          )}
                          <button
                            type="button"
                            title="Delete"
                            onClick={() => {
                              setPlacements((prev) => prev.filter((p) => p.id !== item.id));
                              setSelectedId(null);
                            }}
                            className="rounded-lg p-1 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div
                          onPointerDown={(e) => startDrag(e, item, 'resize')}
                          className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 rounded-full border-2 border-indigo-600 bg-white shadow cursor-nwse-resize"
                        />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-400 mt-20">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading document...
            </div>
          )}
        </div>
      </div>

      {/* Right Signing Panel */}
      <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Saved Signatures Vault */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                My Signatures
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 transition-colors cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                New
              </button>
            </div>

            {signatures.length === 0 ? (
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-700 py-7 text-center hover:border-indigo-400 transition-colors cursor-pointer"
              >
                <PenTool className="h-6 w-6 text-indigo-500 mb-2" />
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Create Your First Signature
                </span>
                <span className="mt-0.5 text-[11px] text-slate-400">
                  Draw, type, or upload a photo
                </span>
              </button>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {signatures.map((sig) => (
                  <div
                    key={sig.id}
                    onClick={() => placeSignature(sig)}
                    className="group relative flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 p-2.5 checkerboard-bg hover:border-indigo-500 hover:shadow-md transition-all cursor-pointer"
                  >
                    <img
                      src={sig.dataUrl}
                      alt={sig.name}
                      className="h-14 w-full object-contain pointer-events-none"
                    />
                    <div className="mt-1.5 flex items-center justify-between">
                      <span className="truncate text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-white/85 dark:bg-slate-900/85 px-1.5 py-0.5 rounded">
                        {sig.name}
                      </span>
                      <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 opacity-0 group-hover:opacity-100 transition-opacity bg-white/90 dark:bg-slate-900/90 px-1.5 py-0.5 rounded">
                        + Click to place
                      </span>
                    </div>
                    <button
                      type="button"
                      title="Delete saved signature"
                      onClick={(e) => handleDeleteSavedSig(sig.id, e)}
                      className="absolute top-2 right-2 rounded-lg p-1 text-slate-400 opacity-0 group-hover:opacity-100 hover:bg-rose-50 dark:hover:bg-rose-500/20 hover:text-rose-500 transition-all cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          {/* Quick Signing Fields */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">
              Quick Fields
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => placeQuickField('date')}
                className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
              >
                <Calendar className="h-3.5 w-3.5 text-indigo-500" />
                Today&apos;s Date
              </button>
              <button
                type="button"
                onClick={() => placeQuickField('text', 'Full Name')}
                className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
              >
                <Type className="h-3.5 w-3.5 text-indigo-500" />
                Name / Text
              </button>
              <button
                type="button"
                onClick={() => placeQuickField('text', 'J.S.')}
                className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
              >
                <PenTool className="h-3.5 w-3.5 text-indigo-500" />
                Initials
              </button>
              <button
                type="button"
                onClick={() => placeQuickField('checkmark')}
                className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
              >
                <Check className="h-3.5 w-3.5 text-emerald-500" />
                Checkmark
              </button>
            </div>
          </div>

          {/* Selected Field Inspector */}
          {selected && (
            <>
              <hr className="border-slate-200/80 dark:border-slate-800" />
              <div className="space-y-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 capitalize">
                    Selected {selected.kind}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPlacements((prev) => prev.filter((p) => p.id !== selected.id));
                      setSelectedId(null);
                    }}
                    className="text-[11px] font-medium text-rose-500 hover:underline cursor-pointer"
                  >
                    Remove
                  </button>
                </div>

                {(selected.kind === 'date' || selected.kind === 'text') && (
                  <>
                    <input
                      type="text"
                      value={selected.text ?? ''}
                      onChange={(e) => updateSelected({ text: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-500">Size</span>
                      <input
                        type="range"
                        min={8}
                        max={28}
                        value={selected.fontSizePt ?? 12}
                        onChange={(e) => updateSelected({ fontSizePt: Number(e.target.value) })}
                        className="flex-1 studio-slider"
                      />
                      <span className="text-[11px] font-mono text-slate-500">
                        {selected.fontSizePt ?? 12}pt
                      </span>
                    </div>
                  </>
                )}

                <div>
                  <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                    <span>Opacity</span>
                    <span>{Math.round(selected.opacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={100}
                    value={Math.round(selected.opacity * 100)}
                    onChange={(e) => updateSelected({ opacity: Number(e.target.value) / 100 })}
                    className="w-full studio-slider"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="border-t border-slate-200/80 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/60 dark:bg-slate-900">
          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>{placements.length} item(s) placed</span>
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
              <Sparkles className="h-3 w-3" />
              Lossless Embed
            </span>
          </div>
          <button
            type="button"
            disabled={saving || placements.length === 0}
            onClick={handleSaveSigned}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-50 transition-all cursor-pointer"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save Signed PDF
          </button>
        </div>
      </aside>

      <SignatureModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(sig) => {
          setSignatures((prev) => [sig, ...prev]);
          placeSignature(sig);
        }}
      />
    </div>
  );
};
