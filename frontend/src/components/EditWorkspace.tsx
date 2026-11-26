import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUpRight,
  Bold,
  Circle,
  Copy,
  CopyPlus,
  Download,
  Eraser,
  FilePlus,
  FolderOpen,
  Highlighter,
  ImagePlus,
  Italic,
  Loader2,
  Minus,
  MousePointer2,
  PenLine,
  Redo2,
  RotateCw,
  Save,
  ShieldAlert,
  Sparkles,
  Square,
  Stamp,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  EditorAnnotation,
  EditorPageState,
  ExtractedTextBlock,
  PageThumbnail,
  PdfDocumentInfo,
  RecentFile,
  ToastNotice,
} from '../types';
import { bridge, formatBytes, formatPtDimensions, uid } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';

interface EditWorkspaceProps {
  doc: PdfDocumentInfo | null;
  recentFiles: RecentFile[];
  onOpenPdf: (path: string) => void;
  onPickPdf: () => void;
  onReloadDoc: (path: string) => void;
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

type EditorTool =
  | 'select'
  | 'edit_text'
  | 'text'
  | 'highlight'
  | 'ink'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'redact';

const HIGHLIGHT_SWATCHES = ['#fde047', '#86efac', '#f9a8d4', '#93c5fd', '#fdba74'];
const STROKE_SWATCHES = ['#111827', '#dc2626', '#2563eb', '#059669', '#d97706', '#7c3aed', '#ffffff'];
const STAMP_PRESETS = [
  { text: 'APPROVED', color: '#059669' },
  { text: 'CONFIDENTIAL', color: '#dc2626' },
  { text: 'DRAFT', color: '#475569' },
  { text: 'FINAL', color: '#2563eb' },
  { text: 'PAID', color: '#16a34a' },
  { text: 'REVIEWED', color: '#7c3aed' },
];

export const EditWorkspace: React.FC<EditWorkspaceProps> = ({
  doc,
  recentFiles,
  onOpenPdf,
  onPickPdf,
  onReloadDoc,
  onNotify,
}) => {
  const [pages, setPages] = useState<EditorPageState[]>([]);
  const [past, setPast] = useState<EditorPageState[][]>([]);
  const [future, setFuture] = useState<EditorPageState[][]>([]);
  const [activeIdx, setActiveIdx] = useState(0);

  const [thumbnails, setThumbnails] = useState<Map<number, string>>(new Map());
  const [pageImage, setPageImage] = useState<{ dataUrl: string; widthPt: number; heightPt: number } | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);

  const [tool, setTool] = useState<EditorTool>('select');
  const [stampMenuOpen, setStampMenuOpen] = useState(false);
  const [zoom, setZoom] = useState(1.0);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [extractedBlocks, setExtractedBlocks] = useState<ExtractedTextBlock[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);

  // Tool default styling
  const [activeColor, setActiveColor] = useState('#1d4ed8');
  const [highlightColor, setHighlightColor] = useState('#fde047');
  const [strokeWidth, setStrokeWidth] = useState(2.5);

  const [saving, setSaving] = useState(false);
  const [dragPageIdx, setDragPageIdx] = useState<number | null>(null);

  // Live drawing state
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [draftAnn, setDraftAnn] = useState<EditorAnnotation | null>(null);
  const drawOriginRef = useRef<{ x: number; y: number } | null>(null);
  const moveRef = useRef<{
    annId: string;
    mode: 'move' | 'resize';
    startClientX: number;
    startClientY: number;
    orig: EditorAnnotation;
    didMove: boolean;
  } | null>(null);

  // Initialize pages when document opens
  useEffect(() => {
    setPast([]);
    setFuture([]);
    setActiveIdx(0);
    setSelectedAnnId(null);
    setEditingTextId(null);
    setExtractedBlocks([]);
    setPageImage(null);
    setThumbnails(new Map());

    if (!doc) {
      setPages([]);
      return;
    }

    const initial: EditorPageState[] = doc.pages.map((pg) => ({
      uid: uid('pg'),
      sourceIndex: pg.index,
      rotationDelta: 0,
      widthPt: pg.widthPt,
      heightPt: pg.heightPt,
      annotations: [],
    }));
    setPages(initial);

    let cancelled = false;
    bridge.renderThumbnails(doc.path, 180).then((res) => {
      if (cancelled || !res.ok || !res.thumbnails) return;
      const m = new Map<number, string>();
      for (const t of res.thumbnails as PageThumbnail[]) {
        m.set(t.index, t.dataUrl);
      }
      setThumbnails(m);
    });
    return () => {
      cancelled = true;
    };
  }, [doc?.path, doc?.sizeBytes]);

  const currentPage = pages[activeIdx] ?? null;

  // Render active page image
  useEffect(() => {
    if (!doc || !currentPage) {
      setPageImage(null);
      return;
    }
    if (currentPage.sourceIndex === null) {
      // Blank inserted page
      setPageImage({
        dataUrl: '',
        widthPt: currentPage.widthPt,
        heightPt: currentPage.heightPt,
      });
      return;
    }

    let cancelled = false;
    setLoadingPage(true);
    bridge.renderPage(doc.path, currentPage.sourceIndex, 1360, currentPage.rotationDelta).then((res) => {
      if (cancelled) return;
      setLoadingPage(false);
      if (res.ok && res.dataUrl) {
        setPageImage({
          dataUrl: res.dataUrl,
          widthPt: res.widthPt,
          heightPt: res.heightPt,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc?.path, currentPage?.uid, currentPage?.sourceIndex, currentPage?.rotationDelta]);

  // Extract native PDF text blocks whenever "Edit Existing Text" tool is active
  useEffect(() => {
    if (!doc || !currentPage || tool !== 'edit_text' || currentPage.sourceIndex === null) {
      setExtractedBlocks([]);
      return;
    }
    let cancelled = false;
    setLoadingBlocks(true);
    bridge
      .extractTextBlocks(doc.path, currentPage.sourceIndex, currentPage.rotationDelta)
      .then((res) => {
        if (cancelled) return;
        setLoadingBlocks(false);
        if (res.ok && res.blocks) {
          setExtractedBlocks(res.blocks);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [doc?.path, tool, currentPage?.uid, currentPage?.sourceIndex, currentPage?.rotationDelta]);

  const commitPages = useCallback(
    (updater: (prev: EditorPageState[]) => EditorPageState[]) => {
      setPages((prev) => {
        const next = updater(prev);
        setPast((p) => [...p.slice(-39), prev]);
        setFuture([]);
        return next;
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p;
      const previous = p[p.length - 1];
      setPages((curr) => {
        setFuture((f) => [curr, ...f.slice(0, 39)]);
        return previous;
      });
      setSelectedAnnId(null);
      setEditingTextId(null);
      return p.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setPages((curr) => {
        setPast((p) => [...p.slice(-39), curr]);
        return next;
      });
      setSelectedAnnId(null);
      setEditingTextId(null);
      return f.slice(1);
    });
  }, []);

  const updateCurrentPageAnns = useCallback(
    (updater: (anns: EditorAnnotation[]) => EditorAnnotation[], recordHistory = true) => {
      const fn = (prev: EditorPageState[]) =>
        prev.map((pg, idx) => (idx === activeIdx ? { ...pg, annotations: updater(pg.annotations) } : pg));
      if (recordHistory) {
        commitPages(fn);
      } else {
        setPages(fn);
      }
    },
    [activeIdx, commitPages]
  );

  // Keyboard shortcuts (Undo, Redo, Delete, Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !isInput) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !isInput) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key === 'Escape') {
        setEditingTextId(null);
        setSelectedAnnId(null);
        setStampMenuOpen(false);
        setTool('select');
        return;
      }
      if (!isInput && selectedAnnId && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        updateCurrentPageAnns((anns) => anns.filter((a) => a.id !== selectedAnnId));
        setSelectedAnnId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedAnnId, handleUndo, handleRedo, updateCurrentPageAnns]);

  if (!doc || !currentPage) {
    return (
      <DropPrompt
        title="Edit Any PDF Without Losing Quality"
        subtitle="Edit existing text, add notes, highlight, draw, redact sensitive details, insert images, stamp approvals, or reorder and rotate pages — 100% lossless vector output."
        buttonLabel="Open PDF to Edit"
        onPick={onPickPdf}
        recentFiles={recentFiles}
        onOpenRecent={onOpenPdf}
        accentIcon={<TextCursorInput className="h-7 w-7" />}
      />
    );
  }

  const selectedAnn = currentPage.annotations.find((a) => a.id === selectedAnnId) ?? null;

  const getNormPoint = (clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return { x: 0.5, y: 0.5 };
    const r = stage.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (clientX - r.left) / Math.max(r.width, 1))),
      y: Math.max(0, Math.min(1, (clientY - r.top) / Math.max(r.height, 1))),
    };
  };

  // --- Page Operations ---
  const rotatePage = (idx: number) => {
    commitPages((prev) =>
      prev.map((pg, i) =>
        i === idx
          ? {
              ...pg,
              rotationDelta: (pg.rotationDelta + 90) % 360,
              widthPt: pg.heightPt,
              heightPt: pg.widthPt,
            }
          : pg
      )
    );
  };

  const duplicatePage = (idx: number) => {
    commitPages((prev) => {
      const target = prev[idx];
      const copy: EditorPageState = {
        ...target,
        uid: uid('pg'),
        annotations: target.annotations.map((a) => ({ ...a, id: uid('ann') })),
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    setActiveIdx(idx + 1);
  };

  const insertBlankPageAfter = (idx: number) => {
    const ref = pages[idx];
    commitPages((prev) => {
      const blank: EditorPageState = {
        uid: uid('blank'),
        sourceIndex: null,
        rotationDelta: 0,
        widthPt: ref?.widthPt || 595.28,
        heightPt: ref?.heightPt || 841.89,
        annotations: [],
      };
      const next = [...prev];
      next.splice(idx + 1, 0, blank);
      return next;
    });
    setActiveIdx(idx + 1);
  };

  const deletePage = (idx: number) => {
    if (pages.length <= 1) {
      onNotify({ kind: 'info', title: 'A PDF must keep at least one page.' });
      return;
    }
    commitPages((prev) => prev.filter((_, i) => i !== idx));
    setActiveIdx((curr) => Math.max(0, Math.min(pages.length - 2, curr >= idx ? curr - 1 : curr)));
    setSelectedAnnId(null);
  };

  const handleDropReorderPage = (targetIdx: number) => {
    if (dragPageIdx === null || dragPageIdx === targetIdx) return;
    const movingUid = pages[dragPageIdx]?.uid;
    commitPages((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(dragPageIdx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
    if (movingUid) setActiveIdx(targetIdx);
    setDragPageIdx(null);
  };

  // --- Insert Image & Stamp helpers ---
  const handleInsertImage = async () => {
    const res = await bridge.pickImageFile();
    if (!res.ok || res.cancelled || !res.dataUrl) return;
    const ann: EditorAnnotation = {
      id: uid('img'),
      type: 'image',
      x: 0.28,
      y: 0.28,
      width: 0.34,
      height: 0.24,
      dataUrl: res.dataUrl,
      imageName: res.name,
      keepProportion: true,
      opacity: 1,
      rotation: 0,
    };
    updateCurrentPageAnns((anns) => [...anns, ann]);
    setSelectedAnnId(ann.id);
    setTool('select');
  };

  const handleInsertStamp = (label: string, color: string) => {
    const ann: EditorAnnotation = {
      id: uid('stamp'),
      type: 'stamp',
      x: 0.32,
      y: 0.16,
      width: 0.32,
      height: 0.085,
      text: label,
      color,
      opacity: 0.88,
      rotation: -12,
    };
    updateCurrentPageAnns((anns) => [...anns, ann]);
    setSelectedAnnId(ann.id);
    setStampMenuOpen(false);
    setTool('select');
  };

  // --- Click existing PDF text block to replace ---
  const handleClickExtractedBlock = (blk: ExtractedTextBlock) => {
    const padY = Math.max(0.004, blk.height * 0.15);
    const ann: EditorAnnotation = {
      id: uid('rep'),
      type: 'replace_text',
      x: Math.max(0, blk.x - 0.003),
      y: Math.max(0, blk.y - padY * 0.5),
      width: Math.min(1 - blk.x, Math.max(blk.width + 0.04, 0.12)),
      height: Math.max(blk.height + padY, 0.025),
      text: blk.text,
      fontFamily: blk.fontFamily,
      fontSizePt: blk.fontSizePt,
      bold: blk.bold,
      italic: blk.italic,
      align: 'left',
      color: blk.color,
      bgColor: '#ffffff',
      trueRedact: true,
      opacity: 1,
      rotation: 0,
    };
    updateCurrentPageAnns((anns) => [...anns, ann]);
    setSelectedAnnId(ann.id);
    setEditingTextId(ann.id);
    setTool('select');
  };

  // --- Stage Pointer Handlers (Create / Draw / Move / Resize) ---
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    setStampMenuOpen(false);

    if (tool === 'select' || tool === 'edit_text') {
      setSelectedAnnId(null);
      setEditingTextId(null);
      return;
    }

    const pt = getNormPoint(e.clientX, e.clientY);

    if (tool === 'text') {
      const ann: EditorAnnotation = {
        id: uid('txt'),
        type: 'text',
        x: Math.min(0.75, pt.x),
        y: Math.min(0.92, pt.y),
        width: 0.28,
        height: 0.06,
        text: 'Type text here...',
        fontFamily: 'helvetica',
        fontSizePt: 14,
        bold: false,
        italic: false,
        align: 'left',
        color: activeColor === '#ffffff' ? '#111827' : activeColor,
        bgColor: 'transparent',
        bgOpacity: 1,
        opacity: 1,
        rotation: 0,
      };
      updateCurrentPageAnns((anns) => [...anns, ann]);
      setSelectedAnnId(ann.id);
      setEditingTextId(ann.id);
      setTool('select');
      return;
    }

    // Drag-to-draw tools: highlight, ink, rect, ellipse, line, arrow, redact
    e.currentTarget.setPointerCapture(e.pointerId);
    drawOriginRef.current = pt;

    if (tool === 'ink') {
      setDraftAnn({
        id: uid('ink'),
        type: 'ink',
        x: pt.x,
        y: pt.y,
        width: 0.001,
        height: 0.001,
        points: [pt],
        strokeColor: activeColor,
        strokeWidthPt: strokeWidth,
        opacity: 1,
        rotation: 0,
      });
    } else if (tool === 'line' || tool === 'arrow') {
      setDraftAnn({
        id: uid(tool),
        type: tool,
        x: pt.x,
        y: pt.y,
        width: 0.001,
        height: 0.001,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        strokeColor: activeColor,
        strokeWidthPt: strokeWidth,
        opacity: 1,
        rotation: 0,
      });
    } else if (tool === 'highlight') {
      setDraftAnn({
        id: uid('hl'),
        type: 'highlight',
        x: pt.x,
        y: pt.y,
        width: 0.005,
        height: 0.015,
        color: highlightColor,
        opacity: 0.42,
        rotation: 0,
      });
    } else if (tool === 'redact') {
      setDraftAnn({
        id: uid('red'),
        type: 'redact',
        x: pt.x,
        y: pt.y,
        width: 0.005,
        height: 0.015,
        fillColor: '#ffffff',
        trueRedact: true,
        opacity: 1,
        rotation: 0,
      });
    } else {
      // rect / ellipse
      setDraftAnn({
        id: uid(tool),
        type: tool,
        x: pt.x,
        y: pt.y,
        width: 0.005,
        height: 0.005,
        strokeColor: activeColor,
        fillColor: 'transparent',
        fillOpacity: 0.18,
        strokeWidthPt: strokeWidth,
        opacity: 1,
        rotation: 0,
      });
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // Moving / resizing an existing annotation
    const mv = moveRef.current;
    if (mv && stageRef.current) {
      const r = stageRef.current.getBoundingClientRect();
      const dx = (e.clientX - mv.startClientX) / Math.max(r.width, 1);
      const dy = (e.clientY - mv.startClientY) / Math.max(r.height, 1);
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) mv.didMove = true;

      updateCurrentPageAnns(
        (anns) =>
          anns.map((a) => {
            if (a.id !== mv.annId) return a;
            if (mv.mode === 'move') {
              if (a.type === 'line' || a.type === 'arrow') {
                return {
                  ...a,
                  x1: Math.max(0, Math.min(1, (mv.orig.x1 ?? 0) + dx)),
                  y1: Math.max(0, Math.min(1, (mv.orig.y1 ?? 0) + dy)),
                  x2: Math.max(0, Math.min(1, (mv.orig.x2 ?? 0) + dx)),
                  y2: Math.max(0, Math.min(1, (mv.orig.y2 ?? 0) + dy)),
                  x: Math.max(0, Math.min(1 - a.width, mv.orig.x + dx)),
                  y: Math.max(0, Math.min(1 - a.height, mv.orig.y + dy)),
                };
              }
              if (a.type === 'ink' && mv.orig.points) {
                return {
                  ...a,
                  points: mv.orig.points.map((pt) => ({
                    x: Math.max(0, Math.min(1, pt.x + dx)),
                    y: Math.max(0, Math.min(1, pt.y + dy)),
                  })),
                  x: Math.max(0, Math.min(1 - a.width, mv.orig.x + dx)),
                  y: Math.max(0, Math.min(1 - a.height, mv.orig.y + dy)),
                };
              }
              return {
                ...a,
                x: Math.max(0, Math.min(1 - a.width, mv.orig.x + dx)),
                y: Math.max(0, Math.min(1 - a.height, mv.orig.y + dy)),
              };
            }
            // Resize
            const nextW = Math.max(0.02, Math.min(1 - mv.orig.x, mv.orig.width + dx));
            const nextH = Math.max(0.015, Math.min(1 - mv.orig.y, mv.orig.height + dy));
            return { ...a, width: nextW, height: nextH };
          }),
        false
      );
      return;
    }

    // Active drag-draw
    if (!draftAnn || !drawOriginRef.current) return;
    const pt = getNormPoint(e.clientX, e.clientY);
    const orig = drawOriginRef.current;

    if (draftAnn.type === 'ink') {
      setDraftAnn((prev) => {
        if (!prev || !prev.points) return prev;
        const last = prev.points[prev.points.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) < 0.002) return prev;
        const pts = [...prev.points, pt];
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const minX = Math.min(...xs);
        const minY = Math.min(...ys);
        return {
          ...prev,
          points: pts,
          x: minX,
          y: minY,
          width: Math.max(0.01, Math.max(...xs) - minX),
          height: Math.max(0.01, Math.max(...ys) - minY),
        };
      });
    } else if (draftAnn.type === 'line' || draftAnn.type === 'arrow') {
      const minX = Math.min(orig.x, pt.x);
      const minY = Math.min(orig.y, pt.y);
      setDraftAnn((prev) =>
        prev
          ? {
              ...prev,
              x1: orig.x,
              y1: orig.y,
              x2: pt.x,
              y2: pt.y,
              x: minX,
              y: minY,
              width: Math.max(0.01, Math.abs(pt.x - orig.x)),
              height: Math.max(0.01, Math.abs(pt.y - orig.y)),
            }
          : null
      );
    } else {
      const minX = Math.min(orig.x, pt.x);
      const minY = Math.min(orig.y, pt.y);
      setDraftAnn((prev) =>
        prev
          ? {
              ...prev,
              x: minX,
              y: minY,
              width: Math.max(0.01, Math.abs(pt.x - orig.x)),
              height: Math.max(0.01, Math.abs(pt.y - orig.y)),
            }
          : null
      );
    }
  };

  const handleStagePointerUp = () => {
    if (moveRef.current) {
      moveRef.current = null;
      return;
    }
    if (!draftAnn) return;
    const finished = draftAnn;
    setDraftAnn(null);
    drawOriginRef.current = null;

    // Ignore accidental tiny zero-size clicks
    const tooSmall =
      finished.type === 'ink'
        ? (finished.points?.length ?? 0) < 2
        : finished.width < 0.012 && finished.height < 0.012;
    if (tooSmall) return;

    updateCurrentPageAnns((anns) => [...anns, finished]);
    if (finished.type !== 'ink' && finished.type !== 'highlight') {
      setSelectedAnnId(finished.id);
      setTool('select');
    }
  };

  const startMoveOrResize = (e: React.PointerEvent, ann: EditorAnnotation, mode: 'move' | 'resize') => {
    if (tool !== 'select') return;
    e.stopPropagation();
    setSelectedAnnId(ann.id);
    if (editingTextId && editingTextId !== ann.id) setEditingTextId(null);
    // Snapshot history before drag
    setPast((p) => [...p.slice(-39), pages]);
    setFuture([]);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    moveRef.current = {
      annId: ann.id,
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      orig: { ...ann, points: ann.points ? [...ann.points] : undefined },
      didMove: false,
    };
  };

  const updateSelectedAnn = (patch: Partial<EditorAnnotation>) => {
    if (!selectedAnnId) return;
    updateCurrentPageAnns((anns) =>
      anns.map((a) => (a.id === selectedAnnId ? { ...a, ...patch } : a))
    );
  };

  const duplicateSelectedAnn = () => {
    if (!selectedAnn) return;
    const copy: EditorAnnotation = {
      ...selectedAnn,
      id: uid('ann'),
      x: Math.min(0.9, selectedAnn.x + 0.025),
      y: Math.min(0.9, selectedAnn.y + 0.025),
      x1: selectedAnn.x1 !== undefined ? Math.min(0.95, selectedAnn.x1 + 0.025) : undefined,
      y1: selectedAnn.y1 !== undefined ? Math.min(0.95, selectedAnn.y1 + 0.025) : undefined,
      x2: selectedAnn.x2 !== undefined ? Math.min(0.95, selectedAnn.x2 + 0.025) : undefined,
      y2: selectedAnn.y2 !== undefined ? Math.min(0.95, selectedAnn.y2 + 0.025) : undefined,
      points: selectedAnn.points?.map((p) => ({
        x: Math.min(0.98, p.x + 0.025),
        y: Math.min(0.98, p.y + 0.025),
      })),
    };
    updateCurrentPageAnns((anns) => [...anns, copy]);
    setSelectedAnnId(copy.id);
  };

  // --- Save & Export ---
  const handleSave = async (overwrite: boolean) => {
    let targetPath = doc.path;
    if (!overwrite) {
      const dlg = await bridge.pickSavePdfPath(doc.folder, `${doc.stem}_edited.pdf`);
      if (!dlg.ok || dlg.cancelled || !dlg.path) return;
      targetPath = dlg.path;
    }

    setSaving(true);
    const plan = pages.map((pg) => ({
      sourceIndex: pg.sourceIndex,
      rotationDelta: pg.rotationDelta,
      blankWidthPt: pg.widthPt,
      blankHeightPt: pg.heightPt,
      annotations: pg.annotations,
    }));

    const res = await bridge.saveEditedPdf(doc.path, targetPath, plan);
    setSaving(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Save failed', subtitle: res.error });
      return;
    }

    onNotify({
      kind: 'success',
      title: overwrite ? 'PDF saved in place!' : 'Edited PDF saved!',
      subtitle: `${res.fileName} • ${res.pageCount} pages • ${formatBytes(res.newSizeBytes)} (100% lossless)`,
      outputPath: res.outputPath,
      canOpenInEditor: !overwrite,
    });

    if (overwrite) {
      onReloadDoc(res.outputPath);
    }
  };

  const handleExportCurrentPng = async () => {
    if (currentPage.sourceIndex === null) {
      onNotify({ kind: 'info', title: 'Save the PDF first to export inserted blank pages as PNG.' });
      return;
    }
    const dlg = await bridge.pickOutputFolder(doc.folder);
    if (!dlg.ok || dlg.cancelled || !dlg.path) return;
    const res = await bridge.exportPagesPng(doc.path, dlg.path, [currentPage.sourceIndex], 300);
    if (!res.ok) {
      onNotify({ kind: 'error', title: 'PNG export failed', subtitle: res.error });
      return;
    }
    onNotify({
      kind: 'success',
      title: 'Exported 300 DPI PNG!',
      subtitle: res.files?.[0]?.split(/[\\/]/).pop() ?? res.outputDir,
      outputPath: res.files?.[0] ?? res.outputDir,
    });
  };

  const totalEditCount =
    pages.reduce((acc, pg) => acc + pg.annotations.length + (pg.rotationDelta ? 1 : 0) + (pg.sourceIndex === null ? 1 : 0), 0);

  const stageW = pageImage ? Math.round(Math.min(760, Math.max(480, pageImage.widthPt * 1.15)) * zoom) : 660;
  const scaleFactor = pageImage ? stageW / Math.max(pageImage.widthPt, 1) : 1;

  const allRenderAnns = draftAnn ? [...currentPage.annotations, draftAnn] : currentPage.annotations;

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left Page Organizer Sidebar */}
      <aside className="flex w-44 shrink-0 flex-col border-r border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 px-3 py-2.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Pages ({pages.length})
          </span>
          <button
            type="button"
            title="Insert blank page at end"
            onClick={() => insertBlankPageAfter(pages.length - 1)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-indigo-500 transition-colors cursor-pointer"
          >
            <FilePlus className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
          {pages.map((pg, idx) => {
            const thumb = pg.sourceIndex !== null ? thumbnails.get(pg.sourceIndex) : undefined;
            const active = idx === activeIdx;
            const hasEdits = pg.annotations.length > 0 || pg.rotationDelta !== 0 || pg.sourceIndex === null;
            return (
              <div
                key={pg.uid}
                draggable
                onDragStart={() => setDragPageIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleDropReorderPage(idx)}
                onClick={() => {
                  setActiveIdx(idx);
                  setSelectedAnnId(null);
                  setEditingTextId(null);
                }}
                className={`group relative flex flex-col items-center rounded-xl p-1.5 transition-all cursor-pointer ${
                  active
                    ? 'bg-indigo-50 dark:bg-indigo-500/15 ring-2 ring-indigo-500'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="relative w-full overflow-hidden rounded-lg bg-white border border-slate-200/80 dark:border-slate-700 aspect-[3/4] flex items-center justify-center">
                  {pg.sourceIndex === null ? (
                    <span className="text-[10px] font-medium text-slate-400">Blank Page</span>
                  ) : thumb ? (
                    <img
                      src={thumb}
                      alt={`Page ${idx + 1}`}
                      style={{ transform: `rotate(${pg.rotationDelta}deg)` }}
                      className="max-h-full max-w-full object-contain transition-transform duration-150 pointer-events-none"
                    />
                  ) : (
                    <span className="text-xs text-slate-400">{idx + 1}</span>
                  )}

                  {hasEdits && (
                    <span
                      title={`${pg.annotations.length} edit(s)`}
                      className="absolute top-1 left-1 h-2.5 w-2.5 rounded-full bg-indigo-500 ring-2 ring-white"
                    />
                  )}

                  {/* Quick Hover Actions */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute inset-x-1 bottom-1 flex items-center justify-center gap-0.5 rounded-lg bg-slate-900/85 p-0.5 opacity-0 group-hover:opacity-100 transition-opacity backdrop-blur-xs"
                  >
                    <button
                      type="button"
                      title="Rotate 90°"
                      onClick={() => rotatePage(idx)}
                      className="rounded p-1 text-white/85 hover:bg-white/20 cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Duplicate page"
                      onClick={() => duplicatePage(idx)}
                      className="rounded p-1 text-white/85 hover:bg-white/20 cursor-pointer"
                    >
                      <CopyPlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Insert blank after"
                      onClick={() => insertBlankPageAfter(idx)}
                      className="rounded p-1 text-white/85 hover:bg-white/20 cursor-pointer"
                    >
                      <FilePlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Delete page"
                      onClick={() => deletePage(idx)}
                      className="rounded p-1 text-rose-300 hover:bg-rose-500/30 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <span className="mt-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  Page {idx + 1}
                </span>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Center Editor Stage */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        {/* Studio Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/85 backdrop-blur px-3 py-2 z-20">
          {/* Drawing / Editing Tools */}
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'select', label: 'Select', icon: MousePointer2 },
                { id: 'edit_text', label: 'Edit Text', icon: TextCursorInput },
                { id: 'text', label: 'Add Text', icon: Type },
                { id: 'highlight', label: 'Highlight', icon: Highlighter },
                { id: 'ink', label: 'Draw', icon: PenLine },
                { id: 'rect', label: 'Rect', icon: Square },
                { id: 'ellipse', label: 'Oval', icon: Circle },
                { id: 'line', label: 'Line', icon: Minus },
                { id: 'arrow', label: 'Arrow', icon: ArrowUpRight },
                { id: 'redact', label: 'Redact', icon: Eraser },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = tool === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  title={t.label}
                  onClick={() => {
                    setTool(t.id);
                    setStampMenuOpen(false);
                    if (t.id !== 'select') setEditingTextId(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                    active
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">{t.label}</span>
                </button>
              );
            })}

            <div className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />

            <button
              type="button"
              title="Insert Image"
              onClick={handleInsertImage}
              className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Image</span>
            </button>

            <div className="relative">
              <button
                type="button"
                title="Insert Rubber Stamp"
                onClick={() => setStampMenuOpen((o) => !o)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  stampMenuOpen
                    ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Stamp className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Stamp</span>
              </button>
              {stampMenuOpen && (
                <div className="absolute left-0 top-10 z-40 w-48 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 shadow-xl animate-fade-up">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Vector Stamps
                  </div>
                  {STAMP_PRESETS.map((sp) => (
                    <button
                      key={sp.text}
                      type="button"
                      onClick={() => handleInsertStamp(sp.text, sp.color)}
                      className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-xs font-bold tracking-wide hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      style={{ color: sp.color }}
                    >
                      <span>{sp.text}</span>
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: sp.color }}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right Toolbar: Undo/Redo + Zoom */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Undo (Ctrl+Z)"
              disabled={past.length === 0}
              onClick={handleUndo}
              className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Redo (Ctrl+Y)"
              disabled={future.length === 0}
              onClick={handleRedo}
              className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
            >
              <Redo2 className="h-4 w-4" />
            </button>

            <div className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />

            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.55, +(z - 0.15).toFixed(2)))}
              className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1.0)}
              className="w-12 rounded-lg py-1 text-center text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}
              className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Helpful contextual tip strip */}
        {tool === 'edit_text' && (
          <div className="flex items-center justify-center gap-2 bg-indigo-50 dark:bg-indigo-500/10 border-b border-indigo-200/70 dark:border-indigo-500/20 px-4 py-1.5 text-xs text-indigo-700 dark:text-indigo-300">
            {loadingBlocks ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Scanning existing PDF text lines...
              </>
            ) : extractedBlocks.length > 0 ? (
              <>
                Click any highlighted text box on the page to edit or replace it cleanly ({extractedBlocks.length} lines detected).
              </>
            ) : (
              <>
                No selectable vector text found on this page (it may be a scanned image). Use <strong>Redact</strong> + <strong>Add Text</strong> instead.
              </>
            )}
          </div>
        )}

        {/* Interactive Canvas Desk */}
        <div
          className="flex-1 overflow-auto p-8 flex items-start justify-center"
          onClick={() => {
            if (tool === 'select') {
              setSelectedAnnId(null);
              setEditingTextId(null);
            }
          }}
        >
          {pageImage ? (
            <div
              ref={stageRef}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: `${stageW}px`,
                aspectRatio: `${pageImage.widthPt} / ${pageImage.heightPt}`,
              }}
              className={`relative bg-white pdf-paper-shadow rounded-[2px] shrink-0 select-none ${
                tool === 'select'
                  ? 'cursor-default'
                  : tool === 'edit_text'
                  ? 'cursor-text'
                  : 'cursor-crosshair'
              }`}
            >
              {pageImage.dataUrl ? (
                <img
                  src={pageImage.dataUrl}
                  alt={`Page ${activeIdx + 1}`}
                  draggable={false}
                  className="h-full w-full block pointer-events-none select-none"
                />
              ) : (
                <div className="h-full w-full bg-white" />
              )}

              {loadingPage && (
                <div className="absolute inset-0 flex items-center justify-center bg-white/40 backdrop-blur-[1px]">
                  <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
                </div>
              )}

              {/* Clickable Native Text Blocks when Edit Text tool is active */}
              {tool === 'edit_text' &&
                extractedBlocks.map((blk) => (
                  <button
                    key={blk.id}
                    type="button"
                    title={`Click to edit: "${blk.text}"`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClickExtractedBlock(blk);
                    }}
                    style={{
                      left: `${blk.x * 100}%`,
                      top: `${blk.y * 100}%`,
                      width: `${blk.width * 100}%`,
                      height: `${blk.height * 100}%`,
                    }}
                    className="absolute border border-dashed border-indigo-400/80 bg-indigo-500/8 hover:bg-indigo-500/20 hover:border-indigo-600 transition-colors cursor-text rounded-[2px]"
                  />
                ))}

              {/* SVG Vector Layer for Ink, Lines, Arrows, Rects, Ellipses */}
              <svg
                viewBox="0 0 1000 1000"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              >
                {allRenderAnns.map((ann) => {
                  if (ann.type === 'ink' && ann.points && ann.points.length > 1) {
                    const d = ann.points
                      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x * 1000} ${p.y * 1000}`)
                      .join(' ');
                    return (
                      <path
                        key={ann.id}
                        d={d}
                        fill="none"
                        stroke={ann.strokeColor || '#1d4ed8'}
                        strokeWidth={(ann.strokeWidthPt || 2.5) * 1.6}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeOpacity={ann.opacity}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  }
                  if ((ann.type === 'line' || ann.type === 'arrow') && ann.x1 !== undefined && ann.x2 !== undefined) {
                    const x1 = ann.x1 * 1000;
                    const y1 = (ann.y1 ?? 0) * 1000;
                    const x2 = ann.x2 * 1000;
                    const y2 = (ann.y2 ?? 0) * 1000;
                    const angle = Math.atan2(y2 - y1, x2 - x1);
                    const head = 20;
                    const ax1 = x2 - head * Math.cos(angle - Math.PI / 6);
                    const ay1 = y2 - head * Math.sin(angle - Math.PI / 6);
                    const ax2 = x2 - head * Math.cos(angle + Math.PI / 6);
                    const ay2 = y2 - head * Math.sin(angle + Math.PI / 6);
                    return (
                      <g key={ann.id} opacity={ann.opacity}>
                        <line
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          stroke={ann.strokeColor || '#ef4444'}
                          strokeWidth={(ann.strokeWidthPt || 2.5) * 1.4}
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                        {ann.type === 'arrow' && (
                          <polygon
                            points={`${x2},${y2} ${ax1},${ay1} ${ax2},${ay2}`}
                            fill={ann.strokeColor || '#ef4444'}
                          />
                        )}
                      </g>
                    );
                  }
                  return null;
                })}
              </svg>

              {/* Interactive Annotation Boxes */}
              {allRenderAnns.map((ann) => {
                const isSel = ann.id === selectedAnnId;
                const isEditing = ann.id === editingTextId;
                const isVectorOnly = ann.type === 'ink' || ann.type === 'line' || ann.type === 'arrow';

                return (
                  <div
                    key={ann.id}
                    onPointerDown={(e) => startMoveOrResize(e, ann, 'move')}
                    onClick={(e) => {
                      if (tool !== 'select') return;
                      e.stopPropagation();
                      setSelectedAnnId(ann.id);
                    }}
                    onDoubleClick={(e) => {
                      if (ann.type === 'text' || ann.type === 'replace_text') {
                        e.stopPropagation();
                        setSelectedAnnId(ann.id);
                        setEditingTextId(ann.id);
                      }
                    }}
                    style={{
                      left: `${ann.x * 100}%`,
                      top: `${ann.y * 100}%`,
                      width: `${ann.width * 100}%`,
                      height: `${ann.height * 100}%`,
                      transform: ann.rotation ? `rotate(${ann.rotation}deg)` : undefined,
                      pointerEvents: tool === 'select' ? 'auto' : 'none',
                    }}
                    className={`absolute ${
                      tool === 'select' ? 'cursor-move' : ''
                    } ${
                      isSel
                        ? 'ring-2 ring-indigo-500 z-10'
                        : tool === 'select'
                        ? 'hover:ring-1 hover:ring-indigo-400/70'
                        : ''
                    }`}
                  >
                    {/* Text & Replace Text */}
                    {(ann.type === 'text' || ann.type === 'replace_text') && (
                      <div
                        className="h-full w-full overflow-hidden"
                        style={{
                          backgroundColor:
                            ann.bgColor && ann.bgColor !== 'transparent' ? ann.bgColor : 'transparent',
                          opacity: ann.opacity,
                        }}
                      >
                        {isEditing ? (
                          <textarea
                            autoFocus
                            value={ann.text ?? ''}
                            onPointerDown={(e) => e.stopPropagation()}
                            onChange={(e) => updateSelectedAnn({ text: e.target.value })}
                            onBlur={() => setEditingTextId(null)}
                            style={{
                              fontSize: `${(ann.fontSizePt ?? 14) * scaleFactor}px`,
                              color: ann.color ?? '#111827',
                              fontWeight: ann.bold ? 700 : 400,
                              fontStyle: ann.italic ? 'italic' : 'normal',
                              textAlign: ann.align ?? 'left',
                              fontFamily:
                                ann.fontFamily === 'times'
                                  ? 'Georgia, Times, serif'
                                  : ann.fontFamily === 'courier'
                                  ? 'Courier New, monospace'
                                  : 'Helvetica, Arial, sans-serif',
                            }}
                            className="h-full w-full resize-none bg-white/90 outline-none p-0.5 leading-tight"
                          />
                        ) : (
                          <div
                            className="h-full w-full whitespace-pre-wrap break-words leading-tight p-0.5"
                            style={{
                              fontSize: `${(ann.fontSizePt ?? 14) * scaleFactor}px`,
                              color: ann.color ?? '#111827',
                              fontWeight: ann.bold ? 700 : 400,
                              fontStyle: ann.italic ? 'italic' : 'normal',
                              textAlign: ann.align ?? 'left',
                              fontFamily:
                                ann.fontFamily === 'times'
                                  ? 'Georgia, Times, serif'
                                  : ann.fontFamily === 'courier'
                                  ? 'Courier New, monospace'
                                  : 'Helvetica, Arial, sans-serif',
                            }}
                          >
                            {ann.text}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Highlight */}
                    {ann.type === 'highlight' && (
                      <div
                        className="h-full w-full rounded-[2px] mix-blend-multiply"
                        style={{
                          backgroundColor: ann.color || '#fde047',
                          opacity: Math.min(ann.opacity, 0.65),
                        }}
                      />
                    )}

                    {/* Redact / Whiteout */}
                    {ann.type === 'redact' && (
                      <div
                        className="h-full w-full flex items-center justify-center border border-dashed border-rose-400/70"
                        style={{
                          backgroundColor: ann.fillColor || '#ffffff',
                          opacity: ann.opacity,
                        }}
                      >
                        {ann.trueRedact && (
                          <span className="text-[9px] font-bold uppercase tracking-wider text-rose-500/80 select-none">
                            Redact
                          </span>
                        )}
                      </div>
                    )}

                    {/* Rect / Ellipse */}
                    {(ann.type === 'rect' || ann.type === 'ellipse') && (
                      <div
                        className="h-full w-full"
                        style={{
                          borderRadius: ann.type === 'ellipse' ? '9999px' : '2px',
                          border:
                            ann.strokeColor && ann.strokeColor !== 'transparent'
                              ? `${Math.max(1, (ann.strokeWidthPt ?? 2) * scaleFactor)}px solid ${ann.strokeColor}`
                              : 'none',
                          backgroundColor:
                            ann.fillColor && ann.fillColor !== 'transparent' ? ann.fillColor : 'transparent',
                          opacity: ann.opacity,
                        }}
                      />
                    )}

                    {/* Image */}
                    {ann.type === 'image' && ann.dataUrl && (
                      <img
                        src={ann.dataUrl}
                        alt={ann.imageName || 'Inserted'}
                        draggable={false}
                        style={{ opacity: ann.opacity }}
                        className="h-full w-full object-contain pointer-events-none"
                      />
                    )}

                    {/* Vector Stamp */}
                    {ann.type === 'stamp' && (
                      <div
                        className="h-full w-full flex items-center justify-center rounded-sm border-2 font-black uppercase tracking-widest select-none"
                        style={{
                          borderColor: ann.color || '#dc2626',
                          color: ann.color || '#dc2626',
                          backgroundColor: `${ann.color || '#dc2626'}14`,
                          opacity: ann.opacity,
                          fontSize: `${Math.max(10, Math.min(28, ann.height * stageW * 0.52))}px`,
                        }}
                      >
                        {ann.text}
                      </div>
                    )}

                    {/* Resize handle for non-vector boxes */}
                    {isSel && !isVectorOnly && !isEditing && (
                      <div
                        onPointerDown={(e) => startMoveOrResize(e, ann, 'resize')}
                        className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 rounded-full border-2 border-indigo-600 bg-white shadow cursor-nwse-resize"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-400 mt-20">
              <Loader2 className="h-4 w-4 animate-spin" />
              Rendering crisp page...
            </div>
          )}
        </div>
      </div>

      {/* Right Context Inspector & Save Panel */}
      <aside className="flex w-76 xl:w-80 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {selectedAnn ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  {selectedAnn.type.replace('_', ' ')} Properties
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="Duplicate"
                    onClick={duplicateSelectedAnn}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete"
                    onClick={() => {
                      updateCurrentPageAnns((anns) => anns.filter((a) => a.id !== selectedAnn.id));
                      setSelectedAnnId(null);
                    }}
                    className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Text & Stamp content */}
              {(selectedAnn.type === 'text' ||
                selectedAnn.type === 'replace_text' ||
                selectedAnn.type === 'stamp') && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">Text</label>
                  <textarea
                    rows={selectedAnn.type === 'stamp' ? 1 : 3}
                    value={selectedAnn.text ?? ''}
                    onChange={(e) => updateSelectedAnn({ text: e.target.value })}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              )}

              {/* Typography controls */}
              {(selectedAnn.type === 'text' || selectedAnn.type === 'replace_text') && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={selectedAnn.fontFamily ?? 'helvetica'}
                      onChange={(e) =>
                        updateSelectedAnn({
                          fontFamily: e.target.value as 'helvetica' | 'times' | 'courier',
                        })
                      }
                      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                    >
                      <option value="helvetica">Helvetica</option>
                      <option value="times">Times</option>
                      <option value="courier">Courier</option>
                    </select>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => updateSelectedAnn({ bold: !selectedAnn.bold })}
                        className={`flex-1 flex items-center justify-center rounded-xl py-1.5 border cursor-pointer ${
                          selectedAnn.bold
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        <Bold className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => updateSelectedAnn({ italic: !selectedAnn.italic })}
                        className={`flex-1 flex items-center justify-center rounded-xl py-1.5 border cursor-pointer ${
                          selectedAnn.italic
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        <Italic className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                      <span>Font Size</span>
                      <span className="font-mono">{selectedAnn.fontSizePt ?? 14} pt</span>
                    </div>
                    <input
                      type="range"
                      min={7}
                      max={64}
                      value={selectedAnn.fontSizePt ?? 14}
                      onChange={(e) => updateSelectedAnn({ fontSizePt: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>

                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'left', icon: AlignLeft },
                        { id: 'center', icon: AlignCenter },
                        { id: 'right', icon: AlignRight },
                      ] as const
                    ).map((al) => {
                      const Icon = al.icon;
                      return (
                        <button
                          key={al.id}
                          type="button"
                          onClick={() => updateSelectedAnn({ align: al.id })}
                          className={`flex-1 flex items-center justify-center rounded-lg py-1.5 border cursor-pointer ${
                            (selectedAnn.align ?? 'left') === al.id
                              ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                      Text Color
                    </label>
                    <div className="flex items-center gap-1.5">
                      {STROKE_SWATCHES.slice(0, 6).map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => updateSelectedAnn({ color: c })}
                          className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                            selectedAnn.color === c ? 'border-indigo-500 scale-110' : 'border-slate-300'
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                      <input
                        type="color"
                        value={selectedAnn.color ?? '#111827'}
                        onChange={(e) => updateSelectedAnn({ color: e.target.value })}
                        className="h-6 w-7 cursor-pointer bg-transparent"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                      Background Cover
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateSelectedAnn({ bgColor: 'transparent' })}
                        className={`rounded-lg px-2 py-1 text-[11px] font-medium border cursor-pointer ${
                          selectedAnn.bgColor === 'transparent' || !selectedAnn.bgColor
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-600'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        None
                      </button>
                      {['#ffffff', '#fef9c3', '#e0e7ff', '#0f172a'].map((bg) => (
                        <button
                          key={bg}
                          type="button"
                          onClick={() => updateSelectedAnn({ bgColor: bg })}
                          className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                            selectedAnn.bgColor === bg ? 'border-indigo-500 scale-110' : 'border-slate-300'
                          }`}
                          style={{ backgroundColor: bg }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Permanent Redaction Toggle */}
              {(selectedAnn.type === 'redact' || selectedAnn.type === 'replace_text') && (
                <label className="flex items-start gap-2.5 rounded-xl border border-amber-200/80 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-500/10 p-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedAnn.trueRedact)}
                    onChange={(e) => updateSelectedAnn({ trueRedact: e.target.checked })}
                    className="mt-0.5 rounded accent-indigo-600"
                  />
                  <div>
                    <div className="flex items-center gap-1 text-xs font-semibold text-amber-900 dark:text-amber-300">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Permanent Redact
                    </div>
                    <p className="mt-0.5 text-[11px] text-amber-800/80 dark:text-amber-200/75">
                      Removes underlying original PDF text completely (cannot be copy-pasted underneath).
                    </p>
                  </div>
                </label>
              )}

              {/* Redact Cover Color */}
              {selectedAnn.type === 'redact' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                    Cover Fill Color
                  </label>
                  <div className="flex items-center gap-2">
                    {[
                      { label: 'Whiteout', val: '#ffffff' },
                      { label: 'Blackout', val: '#0f172a' },
                      { label: 'Slate', val: '#e2e8f0' },
                    ].map((opt) => (
                      <button
                        key={opt.val}
                        type="button"
                        onClick={() => updateSelectedAnn({ fillColor: opt.val })}
                        className={`flex-1 rounded-lg py-1.5 text-[11px] font-medium border cursor-pointer ${
                          selectedAnn.fillColor === opt.val
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Highlight color */}
              {selectedAnn.type === 'highlight' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                    Highlighter Color
                  </label>
                  <div className="flex items-center gap-2">
                    {HIGHLIGHT_SWATCHES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => updateSelectedAnn({ color: c })}
                        className={`h-7 w-7 rounded-full border-2 cursor-pointer ${
                          selectedAnn.color === c ? 'border-indigo-500 scale-110' : 'border-slate-300'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Stroke & Fill for shapes / lines / ink */}
              {(selectedAnn.type === 'rect' ||
                selectedAnn.type === 'ellipse' ||
                selectedAnn.type === 'line' ||
                selectedAnn.type === 'arrow' ||
                selectedAnn.type === 'ink' ||
                selectedAnn.type === 'stamp') && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                      {selectedAnn.type === 'stamp' ? 'Stamp Color' : 'Stroke Color'}
                    </label>
                    <div className="flex items-center gap-1.5">
                      {STROKE_SWATCHES.slice(0, 6).map((c) => {
                        const activeC =
                          selectedAnn.type === 'stamp' ? selectedAnn.color : selectedAnn.strokeColor;
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() =>
                              selectedAnn.type === 'stamp'
                                ? updateSelectedAnn({ color: c })
                                : updateSelectedAnn({ strokeColor: c })
                            }
                            className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                              activeC === c ? 'border-indigo-500 scale-110' : 'border-slate-300'
                            }`}
                            style={{ backgroundColor: c }}
                          />
                        );
                      })}
                    </div>
                  </div>

                  {selectedAnn.type !== 'stamp' && (
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                        <span>Stroke Thickness</span>
                        <span className="font-mono">{selectedAnn.strokeWidthPt ?? 2.5} pt</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={12}
                        step={0.5}
                        value={selectedAnn.strokeWidthPt ?? 2.5}
                        onChange={(e) => updateSelectedAnn({ strokeWidthPt: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </div>
                  )}

                  {(selectedAnn.type === 'rect' || selectedAnn.type === 'ellipse') && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                        Fill
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateSelectedAnn({ fillColor: 'transparent' })}
                          className={`rounded-lg px-2 py-1 text-[11px] font-medium border cursor-pointer ${
                            !selectedAnn.fillColor || selectedAnn.fillColor === 'transparent'
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          None
                        </button>
                        {['#fee2e2', '#dbeafe', '#dcfce7', '#fef9c3', '#ffffff'].map((fc) => (
                          <button
                            key={fc}
                            type="button"
                            onClick={() => updateSelectedAnn({ fillColor: fc })}
                            className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                              selectedAnn.fillColor === fc ? 'border-indigo-500 scale-110' : 'border-slate-300'
                            }`}
                            style={{ backgroundColor: fc }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Common Opacity & Rotation */}
              <div className="space-y-3 pt-1">
                <div>
                  <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                    <span>Opacity</span>
                    <span className="font-mono">{Math.round(selectedAnn.opacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={Math.round(selectedAnn.opacity * 100)}
                    onChange={(e) => updateSelectedAnn({ opacity: Number(e.target.value) / 100 })}
                    className="w-full studio-slider"
                  />
                </div>

                {selectedAnn.type !== 'ink' &&
                  selectedAnn.type !== 'line' &&
                  selectedAnn.type !== 'arrow' &&
                  selectedAnn.type !== 'redact' && (
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                        <span>Rotation</span>
                        <span className="font-mono">{selectedAnn.rotation}°</span>
                      </div>
                      <input
                        type="range"
                        min={-45}
                        max={45}
                        value={selectedAnn.rotation}
                        onChange={(e) => updateSelectedAnn({ rotation: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </div>
                  )}
              </div>
            </>
          ) : (
            /* Document Info & Tool Defaults when nothing selected */
            <div className="space-y-4">
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                    {doc.name}
                  </span>
                  <button
                    type="button"
                    onClick={onPickPdf}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:border-indigo-400 cursor-pointer"
                  >
                    <FolderOpen className="h-3 w-3" />
                    Open
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <div>Pages: <strong className="text-slate-700 dark:text-slate-200">{pages.length}</strong></div>
                  <div>Size: <strong className="text-slate-700 dark:text-slate-200">{formatBytes(doc.sizeBytes)}</strong></div>
                  <div className="col-span-2">
                    Current Page:{' '}
                    <strong className="text-slate-700 dark:text-slate-200">
                      {formatPtDimensions(currentPage.widthPt, currentPage.heightPt)}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Quick Tool Ink / Highlight Palette */}
              <div className="space-y-3">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Active Tool Style
                </h4>
                <div>
                  <span className="block text-[11px] text-slate-500 mb-1.5">Pen / Text / Shape Color</span>
                  <div className="flex items-center gap-1.5">
                    {STROKE_SWATCHES.slice(0, 6).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setActiveColor(c)}
                        className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                          activeColor === c ? 'border-indigo-500 scale-110' : 'border-slate-300'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-[11px] text-slate-500 mb-1.5">Highlighter Tint</span>
                  <div className="flex items-center gap-1.5">
                    {HIGHLIGHT_SWATCHES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setHighlightColor(c)}
                        className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                          highlightColor === c ? 'border-indigo-500 scale-110' : 'border-slate-300'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                    <span>Stroke Width</span>
                    <span className="font-mono">{strokeWidth} pt</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={0.5}
                    value={strokeWidth}
                    onChange={(e) => setStrokeWidth(Number(e.target.value))}
                    className="w-full studio-slider"
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 p-3.5 text-[11px] text-slate-500 dark:text-slate-400 space-y-1.5">
                <div className="font-semibold text-slate-700 dark:text-slate-200">Quick Tips</div>
                <p>• Use <strong>Edit Text</strong> to click and modify existing PDF text directly.</p>
                <p>• Double-click any text box on the page to edit inline.</p>
                <p>• Drag page thumbnails on the left to reorder pages.</p>
                <p>• Press <kbd className="rounded bg-slate-100 dark:bg-slate-800 px-1 py-0.5 font-mono text-[10px]">Ctrl+Z</kbd> to undo anytime.</p>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Save Footer */}
        <div className="border-t border-slate-200/80 dark:border-slate-800 p-4 space-y-2 bg-slate-50/70 dark:bg-slate-900">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">{totalEditCount} pending edit(s)</span>
            <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
              <Sparkles className="h-3 w-3" />
              Lossless Vector
            </span>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(false)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-60 transition-all cursor-pointer"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save Copy As...
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave(true)}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
            >
              Overwrite
            </button>
            <button
              type="button"
              onClick={handleExportCurrentPng}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Page PNG
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
