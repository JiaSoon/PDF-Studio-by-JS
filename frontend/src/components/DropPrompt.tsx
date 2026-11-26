import React from 'react';
import { Clock, FileText, FolderOpen, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import type { RecentFile } from '../types';
import { formatBytes } from '../lib/bridge';

interface DropPromptProps {
  title: string;
  subtitle: string;
  buttonLabel?: string;
  multi?: boolean;
  onPick: () => void;
  recentFiles: RecentFile[];
  onOpenRecent: (path: string) => void;
  accentIcon?: React.ReactNode;
}

export const DropPrompt: React.FC<DropPromptProps> = ({
  title,
  subtitle,
  buttonLabel = 'Open PDF File',
  onPick,
  recentFiles,
  onOpenRecent,
  accentIcon,
}) => {
  return (
    <div className="flex h-full w-full items-center justify-center p-8 overflow-y-auto">
      <div className="w-full max-w-xl animate-fade-up">
        <div
          onClick={onPick}
          className="group relative cursor-pointer rounded-3xl border-2 border-dashed border-slate-300/90 dark:border-slate-700/90 bg-white/90 dark:bg-slate-900/75 p-10 text-center shadow-sm hover:border-indigo-500/80 dark:hover:border-indigo-400/80 hover:shadow-xl hover:shadow-indigo-500/5 transition-all duration-200"
        >
          <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 to-indigo-600 text-white shadow-lg shadow-indigo-500/25 group-hover:scale-105 transition-transform">
            {accentIcon ?? <Upload className="h-7 w-7" />}
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {title}
          </h2>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            {subtitle}
          </p>

          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPick();
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white shadow-md shadow-indigo-600/20 hover:bg-indigo-500 active:scale-[0.99] transition-all cursor-pointer"
            >
              <FolderOpen className="h-4 w-4" />
              {buttonLabel}
            </button>
          </div>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-slate-400 dark:text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
              100% Original Quality Preserved
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-indigo-500" />
              Offline &amp; Private — Zero Uploads
            </span>
          </div>
        </div>

        {recentFiles.length > 0 && (
          <div className="mt-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 p-4">
            <div className="mb-2.5 flex items-center gap-2 px-1 text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              <Clock className="h-3.5 w-3.5" />
              Recent PDFs
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {recentFiles.slice(0, 6).map((rf) => (
                <button
                  key={rf.path}
                  type="button"
                  onClick={() => onOpenRecent(rf.path)}
                  className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors cursor-pointer group"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400">
                    <FileText className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-700 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400">
                      {rf.name}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500">
                      {formatBytes(rf.sizeBytes)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
