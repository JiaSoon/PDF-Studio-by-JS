import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  ImagePlus,
  Loader2,
  PenTool,
  RotateCcw,
  Sparkles,
  Type,
  X,
} from 'lucide-react';
import type { SavedSignature } from '../types';
import {
  TYPED_SIGNATURE_STYLES,
  bridge,
  renderTypedSignatureToDataUrl,
} from '../lib/bridge';

interface SignatureModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (sig: SavedSignature) => void;
}

const INK_SWATCHES = [
  { label: 'Obsidian Black', value: '#111827' },
  { label: 'Executive Navy', value: '#1e3a8a' },
  { label: 'Royal Blue', value: '#1d4ed8' },
  { label: 'Crimson Ink', value: '#b91c1c' },
];

type Stroke = {
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
};

export const SignatureModal: React.FC<SignatureModalProps> = ({ open, onClose, onCreated }) => {
  const [mode, setMode] = useState<'draw' | 'type' | 'upload'>('draw');
  const [sigName, setSigName] = useState('My Signature');
  const [inkColor, setInkColor] = useState('#111827');
  const [penWidth, setPenWidth] = useState(3.2);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Draw tab state
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const drawingRef = useRef(false);

  // Type tab state
  const [typedText, setTypedText] = useState('');
  const [selectedStyleId, setSelectedStyleId] = useState(TYPED_SIGNATURE_STYLES[0].id);

  // Upload tab state
  const [uploadedRawPath, setUploadedRawPath] = useState<string | null>(null);
  const [uploadedRawUrl, setUploadedRawUrl] = useState<string | null>(null);
  const [cleanedPreviewUrl, setCleanedPreviewUrl] = useState<string | null>(null);
  const [removeBg, setRemoveBg] = useState(true);
  const [cleanThreshold, setCleanThreshold] = useState(222);
  const [uploadInk, setUploadInk] = useState('original');
  const [cleaning, setCleaning] = useState(false);

  // Redraw smooth quadratic Bezier curves on HTML5 canvas
  const redrawCanvas = (list: Stroke[], current?: Stroke | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 2, 3);
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const all = current ? [...list, current] : list;
    for (const s of all) {
      if (s.points.length === 0) continue;
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (s.points.length === 1) {
        ctx.beginPath();
        ctx.arc(s.points[0].x, s.points[0].y, s.width / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length - 1; i++) {
        const midX = (s.points[i].x + s.points[i + 1].x) / 2;
        const midY = (s.points[i].y + s.points[i + 1].y) / 2;
        ctx.quadraticCurveTo(s.points[i].x, s.points[i].y, midX, midY);
      }
      const last = s.points[s.points.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  };

  useEffect(() => {
    if (open && mode === 'draw') {
      const id = window.requestAnimationFrame(() => redrawCanvas(strokes));
      return () => window.cancelAnimationFrame(id);
    }
  }, [open, mode, strokes]);

  // Re-clean uploaded signature when sliders change
  useEffect(() => {
    if (!open || mode !== 'upload' || (!uploadedRawPath && !uploadedRawUrl)) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setCleaning(true);
      const res = await bridge.cleanSignatureImage(
        uploadedRawPath,
        uploadedRawUrl,
        removeBg,
        cleanThreshold,
        uploadInk
      );
      if (!cancelled) {
        setCleaning(false);
        if (res.ok && res.dataUrl) {
          setCleanedPreviewUrl(res.dataUrl);
          setError(null);
        } else if (res.error) {
          setError(res.error);
        }
      }
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, mode, uploadedRawPath, uploadedRawUrl, removeBg, cleanThreshold, uploadInk]);

  if (!open) return null;

  const getPointerPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getPointerPos(e);
    activeStrokeRef.current = { color: inkColor, width: penWidth, points: [pt] };
    redrawCanvas(strokes, activeStrokeRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !activeStrokeRef.current) return;
    const pt = getPointerPos(e);
    const pts = activeStrokeRef.current.points;
    const prev = pts[pts.length - 1];
    if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1.5) return;
    pts.push(pt);
    redrawCanvas(strokes, activeStrokeRef.current);
  };

  const handlePointerUp = () => {
    if (!drawingRef.current || !activeStrokeRef.current) return;
    drawingRef.current = false;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setStrokes((prev) => [...prev, finished]);
  };

  const handlePickUpload = async () => {
    const res = await bridge.pickImageFile();
    if (!res.ok || res.cancelled || !res.path) return;
    setUploadedRawPath(res.path);
    setUploadedRawUrl(res.dataUrl ?? null);
    setError(null);
  };

  const handleSave = async () => {
    setError(null);
    let dataUrl = '';
    let kind: 'drawn' | 'typed' | 'uploaded' = 'drawn';

    if (mode === 'draw') {
      if (strokes.length === 0 || !canvasRef.current) {
        setError('Draw your signature on the pad first.');
        return;
      }
      dataUrl = canvasRef.current.toDataURL('image/png');
      kind = 'drawn';
    } else if (mode === 'type') {
      if (!typedText.trim()) {
        setError('Type your name first.');
        return;
      }
      const style = TYPED_SIGNATURE_STYLES.find((s) => s.id === selectedStyleId) ?? TYPED_SIGNATURE_STYLES[0];
      dataUrl = renderTypedSignatureToDataUrl(typedText, style, inkColor);
      kind = 'typed';
    } else {
      if (!cleanedPreviewUrl) {
        setError('Choose a signature image first.');
        return;
      }
      dataUrl = cleanedPreviewUrl;
      kind = 'uploaded';
    }

    setSaving(true);
    const label =
      sigName.trim() || (mode === 'type' && typedText.trim() ? typedText.trim() : 'My Signature');
    const res = await bridge.saveSignature(dataUrl, label, kind);
    setSaving(false);

    if (!res.ok || !res.signature) {
      setError(res.error ?? 'Failed to save signature.');
      return;
    }

    onCreated(res.signature);
    setStrokes([]);
    setTypedText('');
    setUploadedRawPath(null);
    setUploadedRawUrl(null);
    setCleanedPreviewUrl(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden animate-fade-up">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
              <PenTool className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Create Signature
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Saved locally in your Signature Vault for instant 1-click reuse
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-6 pt-4">
          <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 p-1">
            {[
              { id: 'draw' as const, label: 'Draw', icon: PenTool },
              { id: 'type' as const, label: 'Type', icon: Type },
              { id: 'upload' as const, label: 'Upload Photo', icon: ImagePlus },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id);
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-2 rounded-xl py-2 text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {mode === 'draw' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Ink:</span>
                  {INK_SWATCHES.map((sw) => (
                    <button
                      key={sw.value}
                      type="button"
                      title={sw.label}
                      onClick={() => setInkColor(sw.value)}
                      className={`h-6 w-6 rounded-full border-2 transition-transform cursor-pointer ${
                        inkColor === sw.value
                          ? 'scale-110 border-indigo-500 ring-2 ring-indigo-500/30'
                          : 'border-slate-300 dark:border-slate-600'
                      }`}
                      style={{ backgroundColor: sw.value }}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Pen:</span>
                  {[
                    { label: 'Fine', w: 2.0 },
                    { label: 'Medium', w: 3.4 },
                    { label: 'Bold', w: 5.2 },
                  ].map((pw) => (
                    <button
                      key={pw.label}
                      type="button"
                      onClick={() => setPenWidth(pw.w)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        penWidth === pw.w
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {pw.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={strokes.length === 0}
                    onClick={() => setStrokes((s) => s.slice(0, -1))}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Undo
                  </button>
                  <button
                    type="button"
                    disabled={strokes.length === 0}
                    onClick={() => setStrokes([])}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    Clear
                  </button>
                </div>
              </div>

              <div className="relative h-52 w-full rounded-2xl border border-slate-200 dark:border-slate-700 checkerboard-bg overflow-hidden">
                {/* Signature guide line */}
                <div className="pointer-events-none absolute inset-x-10 bottom-10 border-b border-dashed border-slate-300 dark:border-slate-600" />
                {strokes.length === 0 && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400 dark:text-slate-500">
                    Sign smoothly here using mouse or trackpad
                  </div>
                )}
                <canvas
                  ref={canvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className="h-full w-full touch-none cursor-crosshair"
                />
              </div>
            </>
          )}

          {mode === 'type' && (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  value={typedText}
                  onChange={(e) => setTypedText(e.target.value)}
                  placeholder="Type your full name..."
                  autoFocus
                  className="flex-1 min-w-[200px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                <div className="flex items-center gap-2">
                  {INK_SWATCHES.map((sw) => (
                    <button
                      key={sw.value}
                      type="button"
                      title={sw.label}
                      onClick={() => setInkColor(sw.value)}
                      className={`h-6 w-6 rounded-full border-2 transition-transform cursor-pointer ${
                        inkColor === sw.value
                          ? 'scale-110 border-indigo-500 ring-2 ring-indigo-500/30'
                          : 'border-slate-300 dark:border-slate-600'
                      }`}
                      style={{ backgroundColor: sw.value }}
                    />
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {TYPED_SIGNATURE_STYLES.map((st) => {
                  const previewUrl = renderTypedSignatureToDataUrl(typedText || 'Alex Tan', st, inkColor);
                  const selected = selectedStyleId === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setSelectedStyleId(st.id)}
                      className={`group relative flex flex-col items-center justify-center rounded-2xl border p-3 transition-all cursor-pointer checkerboard-bg ${
                        selected
                          ? 'border-indigo-500 ring-2 ring-indigo-500/25'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <img
                        src={previewUrl}
                        alt={st.label}
                        className="h-16 w-full object-contain pointer-events-none"
                      />
                      <span className="mt-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {st.label}
                      </span>
                      {selected && (
                        <span className="absolute top-2 right-2 flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-white">
                          <Check className="h-3 w-3" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {mode === 'upload' && (
            <>
              {!uploadedRawPath ? (
                <button
                  type="button"
                  onClick={handlePickUpload}
                  className="flex h-48 w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 hover:border-indigo-500 transition-colors cursor-pointer"
                >
                  <ImagePlus className="h-8 w-8 text-indigo-500 mb-2" />
                  <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    Choose signature photo or transparent PNG
                  </span>
                  <span className="mt-1 text-xs text-slate-400">
                    Tip: Photo on white paper works great — auto-background removal makes it transparent!
                  </span>
                </button>
              ) : (
                <div className="space-y-3">
                  <div className="relative flex h-44 w-full items-center justify-center rounded-2xl border border-slate-200 dark:border-slate-700 checkerboard-bg p-4">
                    {cleaning && (
                      <div className="absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-full bg-slate-900/75 px-2.5 py-1 text-[11px] text-white">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Cleaning...
                      </div>
                    )}
                    {cleanedPreviewUrl && (
                      <img
                        src={cleanedPreviewUrl}
                        alt="Cleaned signature preview"
                        className="max-h-36 max-w-full object-contain"
                      />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3.5">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={removeBg}
                        onChange={(e) => setRemoveBg(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                      Remove White Paper Background
                    </label>

                    <button
                      type="button"
                      onClick={handlePickUpload}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      Choose another image
                    </button>
                  </div>

                  {removeBg && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3.5">
                      <div>
                        <div className="flex items-center justify-between text-xs mb-1.5">
                          <span className="font-medium text-slate-600 dark:text-slate-300">
                            Paper Cleanup Strength
                          </span>
                          <span className="font-mono text-slate-500">{cleanThreshold}</span>
                        </div>
                        <input
                          type="range"
                          min={140}
                          max={248}
                          value={cleanThreshold}
                          onChange={(e) => setCleanThreshold(Number(e.target.value))}
                          className="w-full studio-slider"
                        />
                      </div>

                      <div>
                        <div className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                          Ink Color
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setUploadInk('original')}
                            className={`rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer ${
                              uploadInk === 'original'
                                ? 'bg-indigo-600 text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Original
                          </button>
                          {INK_SWATCHES.map((sw) => (
                            <button
                              key={sw.value}
                              type="button"
                              title={sw.label}
                              onClick={() => setUploadInk(sw.value)}
                              className={`h-5 w-5 rounded-full border-2 cursor-pointer ${
                                uploadInk === sw.value
                                  ? 'border-indigo-500 scale-110'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                              style={{ backgroundColor: sw.value }}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Label & Error */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Label:
            </label>
            <input
              type="text"
              value={sigName}
              onChange={(e) => setSigName(e.target.value)}
              placeholder="e.g. Formal Signature, Initials..."
              className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 px-3.5 py-2 text-xs text-rose-600 dark:text-rose-400">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white shadow-md shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-60 transition-all cursor-pointer"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            Save &amp; Place Signature
          </button>
        </div>
      </div>
    </div>
  );
};
