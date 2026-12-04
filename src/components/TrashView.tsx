import { useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { formatBytes, formatRelativeTime } from '../lib/format';
import type { TrashItem } from '../types';
import { FileGlyph } from './FileGlyph';

interface TrashViewProps {
  items: TrashItem[];
  loading: boolean;
  humanReadableSizes?: boolean;
  onRestore: (ids: string[]) => Promise<void>;
  onDeletePermanent: (ids: string[]) => Promise<void>;
  onEmptyTrash: () => Promise<void>;
}

export function TrashView({
  items,
  loading,
  humanReadableSizes = true,
  onRestore,
  onDeletePermanent,
  onEmptyTrash,
}: TrashViewProps) {
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const totalBytes = items.reduce((acc, item) => acc + item.size, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3.5">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Trash</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {items.length} {items.length === 1 ? 'item' : 'items'} · {formatBytes(totalBytes, humanReadableSizes)} recoverable
          </p>
        </div>

        {items.length > 0 && (
          <div className="flex items-center gap-2">
            {confirmEmpty ? (
              <>
                <span className="text-xs text-red-600 dark:text-red-400 font-medium">Delete all permanently?</span>
                <button
                  type="button"
                  onClick={async () => {
                    setConfirmEmpty(false);
                    await onEmptyTrash();
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap transition-colors"
                >
                  Confirm empty
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEmpty(false)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEmpty(true)}
                className="min-h-[40px] px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Trash2 size={14} />
                Empty trash
              </button>
            )}
          </div>
        )}
      </div>

      {loading ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-sm text-slate-500">
          Loading trash items...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-16 px-6 text-center">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">Trash is empty</p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Deleted files from locations with Trash enabled land here so you can restore them anytime.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800/80 overflow-hidden">
          {items.map((item) => (
            <div
              key={item.id}
              className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <FileGlyph category={item.isDirectory ? 'folder' : 'other'} size={18} />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {item.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                    {item.locationLabel ? `${item.locationLabel}: ` : ''}/{item.originalPath} ·{' '}
                    {formatBytes(item.size, humanReadableSizes)} · Deleted {formatRelativeTime(item.deletedAt)}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={async () => {
                    setBusyId(item.id);
                    try {
                      await onRestore([item.id]);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <RotateCcw size={13} />
                  Restore
                </button>
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={async () => {
                    setBusyId(item.id);
                    try {
                      await onDeletePermanent([item.id]);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Trash2 size={13} />
                  Delete forever
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
