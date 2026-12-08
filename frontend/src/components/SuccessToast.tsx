import React from 'react';
import { AlertCircle, CheckCircle2, Download, ExternalLink, FolderOpen, Info, X } from 'lucide-react';
import type { ToastNotice } from '../types';

interface SuccessToastProps {
  toast: ToastNotice | null;
  isWeb?: boolean;
  onDismiss: () => void;
  onReveal: (path: string) => void;
  onOpenInEditor: (path: string) => void;
}

export const SuccessToast: React.FC<SuccessToastProps> = ({
  toast,
  isWeb = false,
  onDismiss,
  onReveal,
  onOpenInEditor,
}) => {
  if (!toast) return null;

  const isSuccess = toast.kind === 'success';
  const isError = toast.kind === 'error';

  return (
    <div className="fixed bottom-5 right-5 z-50 max-w-md animate-fade-up">
      <div
        className={`flex items-start gap-3 rounded-2xl border p-4 shadow-2xl backdrop-blur-md ${
          isError
            ? 'border-rose-200 bg-white/95 dark:border-rose-500/30 dark:bg-slate-900/95'
            : isSuccess
            ? 'border-emerald-200 bg-white/95 dark:border-emerald-500/30 dark:bg-slate-900/95'
            : 'border-slate-200 bg-white/95 dark:border-slate-700 dark:bg-slate-900/95'
        }`}
      >
        <div
          className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
            isError
              ? 'bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400'
              : isSuccess
              ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
              : 'bg-indigo-100 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400'
          }`}
        >
          {isError ? (
            <AlertCircle className="h-4.5 w-4.5" />
          ) : isSuccess ? (
            <CheckCircle2 className="h-4.5 w-4.5" />
          ) : (
            <Info className="h-4.5 w-4.5" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {toast.title}
          </div>
          {toast.subtitle && (
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 break-words">
              {toast.subtitle}
            </div>
          )}
          {toast.outputPath && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onReveal(toast.outputPath!)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                {isWeb ? <Download className="h-3.5 w-3.5" /> : <FolderOpen className="h-3.5 w-3.5" />}
                {isWeb ? 'Download Again' : 'Show in Folder'}
              </button>
              {toast.canOpenInEditor && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenInEditor(toast.outputPath!);
                    onDismiss();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors cursor-pointer"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open in Editor
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200 transition-colors cursor-pointer"
          aria-label="Dismiss notification"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
