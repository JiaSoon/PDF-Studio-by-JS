import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Combine,
  Droplets,
  FileArchive,
  FileText,
  FolderOpen,
  Moon,
  PenTool,
  Scissors,
  Shield,
  ShieldCheck,
  Sun,
  TextCursorInput,
  Upload,
} from 'lucide-react';
import type { PdfDocumentInfo, RecentFile, ToastNotice, WorkspaceTab } from './types';
import { bridge, isWebRuntime, registerDroppedWebFiles, uid } from './lib/bridge';
import { EditWorkspace } from './components/EditWorkspace';
import { MergeWorkspace } from './components/MergeWorkspace';
import { SplitWorkspace } from './components/SplitWorkspace';
import { WatermarkWorkspace } from './components/WatermarkWorkspace';
import { SignWorkspace } from './components/SignWorkspace';
import { CompressWorkspace } from './components/CompressWorkspace';
import { ProtectWorkspace } from './components/ProtectWorkspace';
import { SuccessToast } from './components/SuccessToast';

const NAV_TABS: Array<{ id: WorkspaceTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'edit', label: 'Edit', icon: TextCursorInput },
  { id: 'merge', label: 'Merge', icon: Combine },
  { id: 'split', label: 'Split', icon: Scissors },
  { id: 'watermark', label: 'Watermark', icon: Droplets },
  { id: 'sign', label: 'Sign', icon: PenTool },
  { id: 'compress', label: 'Compress', icon: FileArchive },
  { id: 'protect', label: 'Protect', icon: Shield },
];

export default function App() {
  const [tab, setTab] = useState<WorkspaceTab>('edit');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [activeDoc, setActiveDoc] = useState<PdfDocumentInfo | null>(null);
  const [protectPath, setProtectPath] = useState<string | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const [mergeIncoming, setMergeIncoming] = useState<string[]>([]);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [platformMode, setPlatformMode] = useState<'desktop' | 'web'>('desktop');

  const tabRef = useRef<WorkspaceTab>(tab);
  tabRef.current = tab;
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((notice: Omit<ToastNotice, 'id'>) => {
    const id = uid('toast');
    setToast({ ...notice, id });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 8000);
  }, []);

  const refreshAppInfo = useCallback(async () => {
    const info = await bridge.getAppInfo();
    if (!info.ok) return info;
    if (info.recentFiles) setRecentFiles(info.recentFiles);
    return info;
  }, []);

  const openSinglePdf = useCallback(
    async (path: string, switchToEdit = false) => {
      const res = await bridge.inspectPdf(path);
      if (!res.ok || !res.document) {
        notify({ kind: 'error', title: 'Could not open PDF', subtitle: res.error });
        return;
      }
      setProtectPath(res.document.path);
      if (res.document.locked) {
        setTab('protect');
        notify({
          kind: 'info',
          title: 'Password-protected PDF detected',
          subtitle: 'Enter the password in Protect → Unlock to decrypt and open it.',
        });
        return;
      }
      setActiveDoc(res.document);
      if (switchToEdit) setTab('edit');
      refreshAppInfo();
    },
    [notify, refreshAppInfo]
  );

  // Sync dark mode class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // Initial load & CLI/Finder opened files
  useEffect(() => {
    refreshAppInfo().then((info) => {
      if (!info || !info.ok) return;
      if (info.platform === 'web') setPlatformMode('web');
      if (info.theme === 'dark' || info.theme === 'light') {
        setTheme(info.theme);
      }
      const initPaths = info.initialPaths ?? [];
      if (initPaths.length === 1) {
        openSinglePdf(initPaths[0]);
      } else if (initPaths.length > 1) {
        setTab('merge');
        setMergeIncoming(initPaths);
      }
    });
  }, [refreshAppInfo, openSinglePdf]);

  // Native pywebview drag-and-drop bridge
  useEffect(() => {
    window.__pdfStudioOnDrop = (paths: string[]) => {
      setIsDraggingOver(false);
      if (!paths || paths.length === 0) return;
      if (tabRef.current === 'merge' || paths.length > 1) {
        setTab('merge');
        setMergeIncoming((prev) => [...prev, ...paths]);
      } else {
        openSinglePdf(paths[0]);
      }
    };

    let dragCounter = 0;
    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        dragCounter++;
        setIsDraggingOver(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) setIsDraggingOver(false);
    };
    const onDrop = async (e: DragEvent) => {
      dragCounter = 0;
      setIsDraggingOver(false);
      // In browser web app mode, handle dropped File objects directly in-memory
      if (isWebRuntime()) {
        e.preventDefault();
        const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        if (dropped.length === 0) return;
        const paths = await registerDroppedWebFiles(dropped);
        if (paths.length === 0) {
          notify({ kind: 'info', title: 'Drop PDF files only', subtitle: 'Please drop one or more .pdf files.' });
          return;
        }
        if (tabRef.current === 'merge' || paths.length > 1) {
          setTab('merge');
          setMergeIncoming((prev) => [...prev, ...paths]);
        } else {
          openSinglePdf(paths[0]);
        }
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      delete window.__pdfStudioOnDrop;
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [openSinglePdf]);

  const handleToggleTheme = async () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    await bridge.setTheme(next);
  };

  const handlePickPdf = async () => {
    const dlg = await bridge.pickPdfFile();
    if (!dlg.ok || dlg.cancelled || !dlg.path) return;
    await openSinglePdf(dlg.path);
  };

  return (
    <div className="flex h-screen w-screen flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* Studio Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200/90 dark:border-slate-800/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-4 z-30">
        {/* Brand Emblem */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 via-rose-600 to-indigo-600 text-white shadow-md shadow-rose-500/20">
            <FileText className="h-4.5 w-4.5" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">
              PDF Studio <span className="font-medium text-indigo-600 dark:text-indigo-400">by JS</span>
            </div>
            <div className="flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="h-3 w-3" />
              {platformMode === 'web' ? '100% In-Browser • Private' : 'Lossless & Offline'}
            </div>
          </div>
        </div>

        {/* Center Segmented Workspace Switcher */}
        <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-2xl bg-slate-100/90 dark:bg-slate-800/90 p-1">
          {NAV_TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 xl:px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Right Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handlePickPdf}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Open PDF</span>
          </button>

          <button
            type="button"
            title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
            onClick={handleToggleTheme}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Active Workspace View */}
      <main className="relative flex-1 overflow-hidden">
        {tab === 'edit' && (
          <EditWorkspace
            doc={activeDoc}
            recentFiles={recentFiles}
            onOpenPdf={(p) => openSinglePdf(p)}
            onPickPdf={handlePickPdf}
            onReloadDoc={(p) => openSinglePdf(p)}
            onNotify={notify}
          />
        )}
        {tab === 'merge' && (
          <MergeWorkspace
            incomingPaths={mergeIncoming}
            onConsumeIncoming={() => setMergeIncoming([])}
            recentFiles={recentFiles}
            onNotify={notify}
          />
        )}
        {tab === 'split' && (
          <SplitWorkspace
            doc={activeDoc}
            recentFiles={recentFiles}
            onOpenPdf={(p) => openSinglePdf(p)}
            onPickPdf={handlePickPdf}
            onNotify={notify}
          />
        )}
        {tab === 'watermark' && (
          <WatermarkWorkspace
            doc={activeDoc}
            recentFiles={recentFiles}
            onOpenPdf={(p) => openSinglePdf(p)}
            onPickPdf={handlePickPdf}
            onNotify={notify}
          />
        )}
        {tab === 'sign' && (
          <SignWorkspace
            doc={activeDoc}
            recentFiles={recentFiles}
            onOpenPdf={(p) => openSinglePdf(p)}
            onPickPdf={handlePickPdf}
            onNotify={notify}
          />
        )}
        {tab === 'compress' && (
          <CompressWorkspace
            doc={activeDoc}
            recentFiles={recentFiles}
            onOpenPdf={(p) => openSinglePdf(p)}
            onPickPdf={handlePickPdf}
            onReloadDoc={(p) => openSinglePdf(p)}
            onNotify={notify}
          />
        )}
        {tab === 'protect' && (
          <ProtectWorkspace
            filePath={protectPath ?? activeDoc?.path ?? null}
            recentFiles={recentFiles}
            onPickPdf={handlePickPdf}
            onSelectPath={(p) => openSinglePdf(p)}
            onNotify={notify}
          />
        )}

        {/* Full-Window Frosted Drag & Drop Overlay */}
        {isDraggingOver && (
          <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-indigo-950/35 backdrop-blur-sm">
            <div className="flex flex-col items-center rounded-3xl border-2 border-dashed border-indigo-400 bg-white/95 dark:bg-slate-900/95 px-12 py-10 shadow-2xl animate-fade-up">
              <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-lg">
                <Upload className="h-7 w-7" />
              </div>
              <div className="text-lg font-bold text-slate-900 dark:text-white">
                Drop PDF file(s) to open
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Drop one PDF to open in {tab}, or drop multiple PDFs to merge them together
              </p>
            </div>
          </div>
        )}
      </main>

      <SuccessToast
        toast={toast}
        isWeb={platformMode === 'web'}
        onDismiss={() => setToast(null)}
        onReveal={(p) => bridge.revealPath(p)}
        onOpenInEditor={(p) => openSinglePdf(p, true)}
      />
    </div>
  );
}
