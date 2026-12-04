import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  Info,
  Lock,
  Save,
  Shield,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, formatExactTimestamp } from '../lib/format';
import type { FileEntry } from '../types';
import { FileGlyph } from './FileGlyph';

interface FilePreviewEditorProps {
  entry: FileEntry;
  initialTab?: 'editor' | 'details';
  readOnly?: boolean;
  humanReadableSizes?: boolean;
  timeFormat?: '12h' | '24h';
  onClose: () => void;
  onSaved: (updated: FileEntry) => void;
}

export function FilePreviewEditor({
  entry,
  initialTab = 'editor',
  readOnly = false,
  humanReadableSizes = true,
  timeFormat = '24h',
  onClose,
  onSaved,
}: FilePreviewEditorProps) {
  const canEdit = !entry.isDirectory && entry.isTextEditable;
  const canPreviewImage = !entry.isDirectory && entry.isPreviewImage;

  const [tab, setTab] = useState<'editor' | 'details'>(
    initialTab === 'details' || (!canEdit && !canPreviewImage) ? 'details' : 'editor'
  );
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [sha256, setSha256] = useState<string | null>(null);
  const [liveEntry, setLiveEntry] = useState<FileEntry>(entry);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [copiedHash, setCopiedHash] = useState(false);
  const [modeOctal, setModeOctal] = useState(entry.modeOctal);
  const [savingMode, setSavingMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const isDirty = canEdit && !readOnly && content !== originalContent;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    async function load() {
      try {
        if (canEdit) {
          const res = await api.readFileContent(entry.path, entry.locationId);
          if (!active) return;
          setContent(res.content);
          setOriginalContent(res.content);
          setSha256(res.sha256);
          setLiveEntry(res.entry);
          setModeOctal(res.entry.modeOctal);
        } else {
          const res = await api.getFileDetails(entry.path, entry.locationId);
          if (!active) return;
          setLiveEntry(res.entry);
          setSha256(res.sha256);
          setModeOctal(res.entry.modeOctal);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load file');
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [entry.path, entry.locationId, canEdit]);

  const handleSave = async () => {
    if (!canEdit || readOnly || saving) return;
    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await api.saveFileContent(liveEntry.path, content, liveEntry.locationId);
      setOriginalContent(content);
      setSha256(res.sha256);
      setLiveEntry(res.entry);
      onSaved(res.entry);
      setStatusMessage('Saved to disk');
      setTimeout(() => setStatusMessage(null), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && canEdit && !readOnly && tab === 'editor') {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleApplyChmod = async () => {
    if (readOnly) return;
    setSavingMode(true);
    setError(null);
    try {
      const res = await api.chmodEntry(liveEntry.path, modeOctal, liveEntry.locationId);
      setLiveEntry(res.entry);
      setModeOctal(res.entry.modeOctal);
      onSaved(res.entry);
      setStatusMessage(`Permissions updated to ${res.entry.modeOctal}`);
      setTimeout(() => setStatusMessage(null), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change permissions');
    } finally {
      setSavingMode(false);
    }
  };

  const toggleBit = (digitIdx: 0 | 1 | 2, bitVal: 4 | 2 | 1) => {
    if (readOnly) return;
    const digits = modeOctal.padStart(3, '0').split('').map(Number);
    digits[digitIdx] = digits[digitIdx] ^ bitVal;
    setModeOctal(digits.join(''));
  };

  const lineCount = content ? content.split('\n').length : 1;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={liveEntry.name}
        className="relative z-10 w-full max-w-3xl h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col"
      >
        <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileGlyph category={liveEntry.category} size={18} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {liveEntry.name}
                </h3>
                {readOnly && (
                  <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <Lock size={11} />
                    Read-only
                  </span>
                )}
                {isDirty && (
                  <span className="text-xs text-amber-600 dark:text-amber-400 font-medium whitespace-nowrap">
                    Unsaved
                  </span>
                )}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                /{liveEntry.path}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {canEdit && tab === 'editor' && (
              <>
                <button
                  type="button"
                  onClick={() => setWordWrap((w) => !w)}
                  title="Toggle word wrap"
                  className={`min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center transition-colors ${
                    wordWrap
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                      : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <WrapText size={16} />
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    disabled={!isDirty || saving}
                    onClick={handleSave}
                    className="min-h-[36px] px-3.5 rounded-lg accent-bg disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <Save size={14} />
                    {saving ? 'Saving...' : 'Save'}
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              aria-label="Download file"
              onClick={() => api.downloadFileAuthenticated(liveEntry.path, liveEntry.name, liveEntry.locationId)}
              className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Download size={16} />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close panel"
              className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 bg-slate-50/70 dark:bg-slate-900/50 shrink-0">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
            {(canEdit || canPreviewImage) && (
              <button
                type="button"
                onClick={() => setTab('editor')}
                className={`px-3 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  tab === 'editor'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <FileCode2 size={13} />
                {canEdit ? (readOnly ? 'Viewer' : 'Editor') : 'Preview'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setTab('details')}
              className={`px-3 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                tab === 'details'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Info size={13} />
              Inspector & chmod
            </button>
          </div>

          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
            {statusMessage ? (
              <span className="text-emerald-600 dark:text-emerald-400 font-sans font-medium">{statusMessage}</span>
            ) : canEdit ? (
              `${lineCount} lines · ${formatBytes(liveEntry.size, humanReadableSizes)}`
            ) : (
              formatBytes(liveEntry.size, humanReadableSizes)
            )}
          </div>
        </div>

        {error && (
          <div className="px-4 py-2.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 border-b border-red-100 dark:border-red-900/40 shrink-0">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-auto">
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading file contents...</div>
          ) : tab === 'editor' && canEdit ? (
            <div className="h-full flex bg-slate-50 dark:bg-slate-950">
              <div
                aria-hidden="true"
                className="hidden sm:block py-4 px-3 text-right font-mono text-xs leading-6 text-slate-400 dark:text-slate-600 select-none border-r border-slate-200 dark:border-slate-800/80 bg-slate-100/60 dark:bg-slate-900/40 tabular-nums"
              >
                {Array.from({ length: Math.min(lineCount, 2000) }).map((_, i) => (
                  <div key={i}>{i + 1}</div>
                ))}
              </div>
              <textarea
                value={content}
                readOnly={readOnly}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                className={`flex-1 w-full h-full min-h-[420px] p-4 bg-transparent font-mono text-[13px] leading-6 text-slate-900 dark:text-slate-100 focus:outline-none resize-none ${
                  wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre overflow-x-auto'
                }`}
              />
            </div>
          ) : tab === 'editor' && canPreviewImage ? (
            <div className="p-6 flex items-center justify-center min-h-[360px] bg-slate-50 dark:bg-slate-950">
              <img
                src={api.getPreviewUrl(liveEntry.path, liveEntry.locationId)}
                alt={liveEntry.name}
                referrerPolicy="no-referrer"
                className="max-h-[70vh] max-w-full rounded-lg border border-slate-200 dark:border-slate-800 object-contain"
              />
            </div>
          ) : (
            <div className="p-5 space-y-6">
              <div>
                <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2.5">
                  File Properties
                </h4>
                <dl className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-slate-50/50 dark:bg-slate-950/40 text-sm">
                  <div className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400">Path</dt>
                    <dd className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">/{liveEntry.path}</dd>
                  </div>
                  <div className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400">Type</dt>
                    <dd className="text-slate-900 dark:text-slate-100 capitalize">{liveEntry.category}</dd>
                  </div>
                  <div className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400">Size</dt>
                    <dd className="font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">
                      {liveEntry.isDirectory
                        ? `${liveEntry.itemCount ?? 0} entries`
                        : `${formatBytes(liveEntry.size, humanReadableSizes)} (${liveEntry.size.toLocaleString()} B)`}
                    </dd>
                  </div>
                  <div className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400">Modified</dt>
                    <dd className="font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">
                      {formatExactTimestamp(liveEntry.mtimeMs, timeFormat)}
                    </dd>
                  </div>
                  {sha256 && (
                    <div className="px-4 py-2.5 flex items-center justify-between gap-4">
                      <dt className="text-slate-500 dark:text-slate-400 shrink-0">SHA-256</dt>
                      <dd className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs text-slate-700 dark:text-slate-300 truncate">
                          {sha256}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(sha256);
                            setCopiedHash(true);
                            setTimeout(() => setCopiedHash(false), 1800);
                          }}
                          className="min-h-[30px] min-w-[30px] rounded flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 shrink-0"
                          title="Copy SHA-256 checksum"
                        >
                          {copiedHash ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                        </button>
                      </dd>
                    </div>
                  )}
                </dl>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2.5">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5">
                    <Shield size={14} />
                    Unix Permissions (chmod)
                  </h4>
                  <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                    {liveEntry.modeSymbolic} ({liveEntry.modeOctal})
                  </span>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
                  <div className="grid grid-cols-4 gap-2 text-xs text-slate-600 dark:text-slate-300 items-center">
                    <div className="font-medium text-slate-500">Scope</div>
                    <div className="text-center font-medium">Read</div>
                    <div className="text-center font-medium">Write</div>
                    <div className="text-center font-medium">Execute</div>

                    {(['Owner', 'Group', 'Public'] as const).map((label, idx) => {
                      const digit = Number(modeOctal.padStart(3, '0')[idx] || 0);
                      const dIdx = idx as 0 | 1 | 2;
                      return (
                        <div key={label} className="contents">
                          <div className="font-medium text-slate-800 dark:text-slate-200">{label}</div>
                          {([4, 2, 1] as const).map((bit) => (
                            <div key={bit} className="flex justify-center">
                              <button
                                type="button"
                                disabled={readOnly}
                                onClick={() => toggleBit(dIdx, bit)}
                                className={`w-9 h-9 rounded-lg border flex items-center justify-center transition-colors disabled:opacity-45 ${
                                  (digit & bit) !== 0
                                    ? 'accent-bg accent-border text-white'
                                    : 'border-slate-300 dark:border-slate-700 text-transparent hover:border-slate-400'
                                }`}
                              >
                                <Check size={14} strokeWidth={2.5} />
                              </button>
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>

                  {!readOnly && (
                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <label htmlFor="chmod-octal" className="text-xs text-slate-500 dark:text-slate-400">
                          Octal
                        </label>
                        <input
                          id="chmod-octal"
                          type="text"
                          maxLength={3}
                          value={modeOctal}
                          onChange={(e) => setModeOctal(e.target.value.replace(/[^0-7]/g, '').slice(0, 3))}
                          className="w-16 h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-center text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={savingMode || !/^[0-7]{3}$/.test(modeOctal)}
                        onClick={handleApplyChmod}
                        className="min-h-[38px] px-4 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium disabled:opacity-45 whitespace-nowrap"
                      >
                        {savingMode ? 'Applying...' : 'Apply permissions'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
