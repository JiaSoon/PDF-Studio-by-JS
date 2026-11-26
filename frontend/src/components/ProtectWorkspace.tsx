import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { PdfPermissions, PdfSecurityInfo, RecentFile, ToastNotice } from '../types';
import { bridge, formatBytes } from '../lib/bridge';
import { DropPrompt } from './DropPrompt';

interface ProtectWorkspaceProps {
  filePath: string | null;
  recentFiles: RecentFile[];
  onPickPdf: () => void;
  onSelectPath: (path: string) => void;
  onNotify: (toast: Omit<ToastNotice, 'id'>) => void;
}

const DEFAULT_PERMS: PdfPermissions = {
  printMode: 'high',
  allowCopy: true,
  allowModify: false,
  allowAnnotate: true,
};

function getPasswordStrength(pw: string): { label: string; pct: number; color: string } {
  if (!pw) return { label: '', pct: 0, color: 'bg-slate-200' };
  let score = 0;
  if (pw.length >= 6) score++;
  if (pw.length >= 10) score++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (score <= 1) return { label: 'Weak', pct: 25, color: 'bg-rose-500' };
  if (score === 2) return { label: 'Fair', pct: 50, color: 'bg-amber-500' };
  if (score === 3 || score === 4) return { label: 'Good', pct: 78, color: 'bg-indigo-500' };
  return { label: 'Strong', pct: 100, color: 'bg-emerald-500' };
}

export const ProtectWorkspace: React.FC<ProtectWorkspaceProps> = ({
  filePath,
  recentFiles,
  onPickPdf,
  onSelectPath,
  onNotify,
}) => {
  const [secInfo, setSecInfo] = useState<PdfSecurityInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [mode, setMode] = useState<'protect' | 'unlock'>('protect');

  // Protect form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [showOwnerField, setShowOwnerField] = useState(false);
  const [encryption, setEncryption] = useState<'aes256' | 'aes128'>('aes256');
  const [permissions, setPermissions] = useState<PdfPermissions>(DEFAULT_PERMS);
  const [showPasswords, setShowPasswords] = useState(false);

  // Unlock form state
  const [unlockPassword, setUnlockPassword] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [busy, setBusy] = useState(false);

  // Inspect security whenever file changes
  useEffect(() => {
    setSecInfo(null);
    setCurrentPassword('');
    setUserPassword('');
    setConfirmPassword('');
    setOwnerPassword('');
    setUnlockPassword('');
    setVerifyMsg(null);
    if (!filePath) return;

    let cancelled = false;
    setLoadingInfo(true);
    bridge.inspectSecurity(filePath, '').then((res) => {
      if (cancelled) return;
      setLoadingInfo(false);
      if (res.ok) {
        const info: PdfSecurityInfo = {
          path: res.path,
          name: res.name,
          stem: res.stem,
          folder: res.folder,
          sizeBytes: res.sizeBytes,
          isEncrypted: res.isEncrypted,
          needsPassword: res.needsPassword,
          authenticated: res.authenticated,
          authLevel: res.authLevel,
          pageCount: res.pageCount,
          permissions: res.permissions,
          previewDataUrl: res.previewDataUrl,
        };
        setSecInfo(info);
        // Smart default: switch straight to Unlock when user opens an encrypted PDF!
        setMode(info.isEncrypted ? 'unlock' : 'protect');
        if (info.permissions) setPermissions(info.permissions);
      } else {
        onNotify({ kind: 'error', title: 'Could not inspect PDF', subtitle: res.error });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [filePath]);

  if (!filePath || (!secInfo && !loadingInfo)) {
    return (
      <DropPrompt
        title="Password Protect or Unlock Any PDF"
        subtitle="Encrypt sensitive PDFs with strong AES-256 passwords and print/copy permissions, or remove password protection from encrypted PDFs — 100% offline and lossless."
        buttonLabel="Choose PDF to Protect or Unlock"
        onPick={onPickPdf}
        recentFiles={recentFiles}
        onOpenRecent={onSelectPath}
        accentIcon={<Shield className="h-7 w-7" />}
      />
    );
  }

  const handleVerifyUnlockPassword = async () => {
    if (!secInfo) return;
    setVerifying(true);
    setVerifyMsg(null);
    const res = await bridge.inspectSecurity(secInfo.path, unlockPassword);
    setVerifying(false);
    if (!res.ok) {
      setVerifyMsg({ ok: false, text: res.error || 'Verification failed.' });
      return;
    }
    setSecInfo({
      path: res.path,
      name: res.name,
      stem: res.stem,
      folder: res.folder,
      sizeBytes: res.sizeBytes,
      isEncrypted: res.isEncrypted,
      needsPassword: res.needsPassword,
      authenticated: res.authenticated,
      authLevel: res.authLevel,
      pageCount: res.pageCount,
      permissions: res.permissions,
      previewDataUrl: res.previewDataUrl,
    });
    if (res.authenticated) {
      setCurrentPassword(unlockPassword);
      setVerifyMsg({
        ok: true,
        text: `Password verified! Document has ${res.pageCount} page${res.pageCount === 1 ? '' : 's'}.`,
      });
    } else {
      setVerifyMsg({ ok: false, text: 'Incorrect password. Please try again.' });
    }
  };

  const handleProtectSave = async () => {
    if (!secInfo) return;
    if (!userPassword && !ownerPassword) {
      onNotify({
        kind: 'error',
        title: 'Password required',
        subtitle: 'Enter an Open Password or enable a separate Permissions Password.',
      });
      return;
    }
    if (userPassword && userPassword !== confirmPassword) {
      onNotify({ kind: 'error', title: 'Passwords do not match.' });
      return;
    }
    if (secInfo.needsPassword && !currentPassword) {
      onNotify({
        kind: 'error',
        title: 'Current password needed',
        subtitle: 'Enter the current password of this encrypted PDF before re-encrypting it.',
      });
      return;
    }

    const dlg = await bridge.pickSavePdfPath(secInfo.folder, `${secInfo.stem}_protected.pdf`);
    if (!dlg.ok || dlg.cancelled || !dlg.path) return;

    setBusy(true);
    const res = await bridge.protectPdf({
      sourcePath: secInfo.path,
      outputPath: dlg.path,
      userPassword,
      ownerPassword,
      encryption,
      permissions,
      currentPassword,
    });
    setBusy(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Encryption failed', subtitle: res.error });
      return;
    }

    onNotify({
      kind: 'success',
      title: `Protected with ${res.encryption}!`,
      subtitle: `${res.fileName} • ${res.pageCount} pages • ${formatBytes(res.newSizeBytes)} (100% lossless)`,
      outputPath: res.outputPath,
      canOpenInEditor: false,
    });
  };

  const handleUnlockSave = async () => {
    if (!secInfo) return;
    if (secInfo.needsPassword && !unlockPassword) {
      onNotify({ kind: 'error', title: 'Enter the PDF password to unlock this file.' });
      return;
    }

    const dlg = await bridge.pickSavePdfPath(secInfo.folder, `${secInfo.stem}_unlocked.pdf`);
    if (!dlg.ok || dlg.cancelled || !dlg.path) return;

    setBusy(true);
    const res = await bridge.unlockPdf(secInfo.path, dlg.path, unlockPassword);
    setBusy(false);

    if (!res.ok) {
      onNotify({ kind: 'error', title: 'Unlock failed', subtitle: res.error });
      setVerifyMsg({ ok: false, text: res.error || 'Incorrect password.' });
      return;
    }

    onNotify({
      kind: 'success',
      title: 'PDF unlocked & saved!',
      subtitle: `${res.fileName} • ${res.pageCount} pages • Password & locks removed (100% lossless)`,
      outputPath: res.outputPath,
      canOpenInEditor: true,
    });
  };

  const strength = getPasswordStrength(userPassword);

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left Document Preview & Security Status */}
      <div className="flex flex-1 flex-col bg-[#edf1f7] dark:bg-[#0d111a] overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/75 backdrop-blur px-5 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100 max-w-sm">
              {secInfo?.name ?? 'Loading...'}
            </span>
            {secInfo && (
              <span className="text-xs text-slate-400">{formatBytes(secInfo.sizeBytes)}</span>
            )}
            <button
              type="button"
              onClick={onPickPdf}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <FolderOpen className="h-3 w-3" />
              Change
            </button>
          </div>

          {secInfo && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold ${
                secInfo.needsPassword && !secInfo.authenticated
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                  : secInfo.isEncrypted
                  ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
              }`}
            >
              {secInfo.needsPassword && !secInfo.authenticated ? (
                <>
                  <Lock className="h-3 w-3" />
                  Password Locked
                </>
              ) : secInfo.isEncrypted ? (
                <>
                  <ShieldCheck className="h-3 w-3" />
                  Encrypted ({secInfo.pageCount} pages)
                </>
              ) : (
                <>
                  <LockOpen className="h-3 w-3" />
                  Unprotected ({secInfo.pageCount} pages)
                </>
              )}
            </span>
          )}
        </div>

        <div className="flex flex-1 flex-col items-center justify-center p-8 overflow-y-auto">
          {loadingInfo ? (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
              Inspecting PDF security...
            </div>
          ) : secInfo?.previewDataUrl ? (
            <div className="flex flex-col items-center max-w-md w-full animate-fade-up">
              <img
                src={secInfo.previewDataUrl}
                alt="First page preview"
                className="max-h-[420px] rounded-sm bg-white pdf-paper-shadow object-contain"
              />
              {secInfo.permissions && (
                <div className="mt-5 w-full rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/85 p-3.5 text-xs">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                    Current Document Permissions
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5">
                      <span className="text-slate-500">Printing</span>
                      <span className="font-semibold capitalize text-slate-800 dark:text-slate-100">
                        {secInfo.permissions.printMode}
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5">
                      <span className="text-slate-500">Copy Text</span>
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {secInfo.permissions.allowCopy ? 'Allowed' : 'Blocked'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5">
                      <span className="text-slate-500">Edit Pages</span>
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {secInfo.permissions.allowModify ? 'Allowed' : 'Blocked'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5">
                      <span className="text-slate-500">Comments</span>
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {secInfo.permissions.allowAnnotate ? 'Allowed' : 'Blocked'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center text-center max-w-sm rounded-3xl border border-amber-200/80 dark:border-amber-500/30 bg-white/90 dark:bg-slate-900/85 p-8 shadow-lg animate-fade-up">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-100 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400">
                <Lock className="h-8 w-8" />
              </div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Encrypted PDF Locked
              </h3>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                This file requires a password to view or edit. Enter the password in the panel on the right to preview and save an unlocked copy.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Right Security Controls */}
      <aside className="flex w-88 xl:w-96 shrink-0 flex-col border-l border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
        {/* Mode Switcher */}
        <div className="p-4 border-b border-slate-200/80 dark:border-slate-800">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
            <button
              type="button"
              onClick={() => setMode('protect')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer ${
                mode === 'protect'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              Protect PDF
            </button>
            <button
              type="button"
              onClick={() => setMode('unlock')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer ${
                mode === 'unlock'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <LockOpen className="h-3.5 w-3.5" />
              Unlock PDF
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {mode === 'protect' ? (
            <>
              {secInfo?.needsPassword && (
                <div className="rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-500/10 p-3 space-y-1.5">
                  <label className="block text-xs font-semibold text-amber-900 dark:text-amber-300">
                    Current PDF Password
                  </label>
                  <input
                    type={showPasswords ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Required to re-encrypt locked PDF"
                    className="w-full rounded-xl border border-amber-300/80 dark:border-amber-500/40 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              )}

              {/* Open Password */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Open Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((s) => !s)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-indigo-500 cursor-pointer"
                  >
                    {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {showPasswords ? 'Hide' : 'Show'}
                  </button>
                </div>
                <input
                  type={showPasswords ? 'text' : 'password'}
                  value={userPassword}
                  onChange={(e) => setUserPassword(e.target.value)}
                  placeholder="Password required to open PDF"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                {userPassword && (
                  <div className="space-y-1">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${strength.color}`}
                        style={{ width: `${strength.pct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span>Password strength</span>
                      <span className="font-semibold text-slate-600 dark:text-slate-300">
                        {strength.label}
                      </span>
                    </div>
                  </div>
                )}

                <input
                  type={showPasswords ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm Open Password"
                  className={`w-full rounded-xl border bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none ${
                    confirmPassword && confirmPassword !== userPassword
                      ? 'border-rose-400 focus:border-rose-500'
                      : 'border-slate-200 dark:border-slate-700 focus:border-indigo-500'
                  }`}
                />
              </div>

              {/* Optional Separate Owner Password */}
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showOwnerField}
                    onChange={(e) => {
                      setShowOwnerField(e.target.checked);
                      if (!e.target.checked) setOwnerPassword('');
                    }}
                    className="rounded accent-indigo-600"
                  />
                  Set separate Permissions (Owner) Password
                </label>
                {showOwnerField && (
                  <div className="space-y-1">
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      value={ownerPassword}
                      onChange={(e) => setOwnerPassword(e.target.value)}
                      placeholder="Owner password for editing permissions"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-400">
                      Tip: Leave Open Password blank and set only an Owner Password to allow viewing freely while restricting printing/copying.
                    </p>
                  </div>
                )}
              </div>

              <hr className="border-slate-200/80 dark:border-slate-800" />

              {/* Encryption Algorithm */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
                  Encryption Standard
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEncryption('aes256')}
                    className={`rounded-xl border py-2 text-xs font-semibold transition-all cursor-pointer ${
                      encryption === 'aes256'
                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    AES-256 (Strongest)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEncryption('aes128')}
                    className={`rounded-xl border py-2 text-xs font-semibold transition-all cursor-pointer ${
                      encryption === 'aes128'
                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    AES-128 (Legacy)
                  </button>
                </div>
              </div>

              {/* Permissions */}
              <div className="space-y-2.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Permissions
                </label>
                <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2.5 text-xs">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500 mb-1">Printing</div>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'high', label: 'High-Res' },
                          { id: 'low', label: 'Low-Res' },
                          { id: 'none', label: 'Block' },
                        ] as const
                      ).map((pm) => (
                        <button
                          key={pm.id}
                          type="button"
                          onClick={() => setPermissions((p) => ({ ...p, printMode: pm.id }))}
                          className={`rounded-lg py-1 text-[11px] font-semibold cursor-pointer ${
                            permissions.printMode === pm.id
                              ? 'bg-indigo-600 text-white'
                              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {pm.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center justify-between cursor-pointer pt-1">
                    <span className="text-slate-700 dark:text-slate-200">Allow Copying Text &amp; Images</span>
                    <input
                      type="checkbox"
                      checked={permissions.allowCopy}
                      onChange={(e) => setPermissions((p) => ({ ...p, allowCopy: e.target.checked }))}
                      className="rounded accent-indigo-600"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-200">Allow Comments &amp; Form Filling</span>
                    <input
                      type="checkbox"
                      checked={permissions.allowAnnotate}
                      onChange={(e) => setPermissions((p) => ({ ...p, allowAnnotate: e.target.checked }))}
                      className="rounded accent-indigo-600"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-200">Allow Editing &amp; Page Changes</span>
                    <input
                      type="checkbox"
                      checked={permissions.allowModify}
                      onChange={(e) => setPermissions((p) => ({ ...p, allowModify: e.target.checked }))}
                      className="rounded accent-indigo-600"
                    />
                  </label>
                </div>
              </div>
            </>
          ) : (
            /* Unlock / Remove Password Mode */
            <div className="space-y-4">
              {secInfo && !secInfo.isEncrypted ? (
                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-500/10 p-4 text-xs text-emerald-800 dark:text-emerald-300 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="h-4 w-4" />
                    This PDF is already unlocked!
                  </div>
                  <p className="text-[11px] opacity-90">
                    No password or permission restrictions are set. Switch to <strong>Protect PDF</strong> above if you want to encrypt it.
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                        PDF Password
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowPasswords((s) => !s)}
                        className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-indigo-500 cursor-pointer"
                      >
                        {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        {showPasswords ? 'Hide' : 'Show'}
                      </button>
                    </div>
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      value={unlockPassword}
                      onChange={(e) => setUnlockPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleVerifyUnlockPassword();
                      }}
                      placeholder={
                        secInfo?.needsPassword
                          ? 'Enter password to unlock...'
                          : 'Optional (owner-restricted PDF)'
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={verifying}
                      onClick={handleVerifyUnlockPassword}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors cursor-pointer"
                    >
                      {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5 text-indigo-500" />}
                      Verify Password &amp; Preview
                    </button>
                  </div>

                  {verifyMsg && (
                    <div
                      className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                        verifyMsg.ok
                          ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {verifyMsg.ok ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                      )}
                      <span>{verifyMsg.text}</span>
                    </div>
                  )}

                  <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Removing the password creates a clean, decrypted PDF copy so you can freely edit, merge, split, or sign it in PDF Studio by JS — without losing any original quality.
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer CTA */}
        <div className="border-t border-slate-200/80 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/70 dark:bg-slate-900">
          <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" />
            100% Lossless — Runs Completely Offline
          </div>

          {mode === 'protect' ? (
            <button
              type="button"
              disabled={busy || (!userPassword && !ownerPassword)}
              onClick={handleProtectSave}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 hover:bg-indigo-500 disabled:opacity-50 transition-all cursor-pointer"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
              Encrypt &amp; Save PDF
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !secInfo?.isEncrypted}
              onClick={handleUnlockSave}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-600/20 hover:bg-emerald-500 disabled:opacity-50 transition-all cursor-pointer"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockOpen className="h-4 w-4" />}
              Save Unlocked PDF
            </button>
          )}
        </div>
      </aside>
    </div>
  );
};
