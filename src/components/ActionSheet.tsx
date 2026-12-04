import {
  Archive,
  Copy,
  Download,
  FilePenLine,
  FolderInput,
  FolderOpen,
  FolderOutput,
  Info,
  Pencil,
  Scissors,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';
import type { FileEntry } from '../types';
import { FileGlyph } from './FileGlyph';

interface ActionSheetProps {
  entry: FileEntry | null;
  readOnly?: boolean;
  trashEnabled?: boolean;
  humanReadableSizes?: boolean;
  onClose: () => void;
  onOpen: (entry: FileEntry) => void;
  onMove: (entry: FileEntry) => void;
  onCopy: (entry: FileEntry) => void;
  onCut: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  onToggleStar: (entry: FileEntry) => void;
  onCompress: (entry: FileEntry) => void;
  onExtract: (entry: FileEntry) => void;
  onInspect: (entry: FileEntry) => void;
  onDelete: (entry: FileEntry) => void;
}

export function ActionSheet({
  entry,
  readOnly = false,
  trashEnabled = true,
  humanReadableSizes = true,
  onClose,
  onOpen,
  onMove,
  onCopy,
  onCut,
  onRename,
  onToggleStar,
  onCompress,
  onExtract,
  onInspect,
  onDelete,
}: ActionSheetProps) {
  if (!entry) return null;

  const isZip = !entry.isDirectory && entry.extension === '.zip';

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Actions for ${entry.name}`}
        className="relative z-10 w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden pb-safe"
      >
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        <div className="px-5 py-3.5 flex items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <FileGlyph category={entry.category} size={20} />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {entry.name}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                {entry.isDirectory ? `${entry.itemCount ?? 0} items` : formatBytes(entry.size, humanReadableSizes)} ·{' '}
                {formatRelativeTime(entry.mtimeMs)}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-2 max-h-[70vh] overflow-y-auto">
          <button
            type="button"
            onClick={() => run(() => onOpen(entry))}
            className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {entry.isDirectory ? <FolderOpen size={17} /> : <FilePenLine size={17} />}
            {entry.isDirectory
              ? 'Open folder'
              : entry.isTextEditable
                ? readOnly
                  ? 'View file (Read-Only)'
                  : 'Open in editor'
                : 'Preview & details'}
          </button>

          {!readOnly && (
            <button
              type="button"
              onClick={() => run(() => onMove(entry))}
              className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <FolderInput size={17} />
              Move to folder…
            </button>
          )}

          <button
            type="button"
            onClick={() => run(() => onCopy(entry))}
            className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Copy size={17} />
            Copy to folder…
          </button>

          {!readOnly && (
            <>
              <button
                type="button"
                onClick={() => run(() => onCut(entry))}
                className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Scissors size={17} />
                Cut to clipboard
              </button>

              <button
                type="button"
                onClick={() => run(() => onRename(entry))}
                className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Pencil size={17} />
                Rename
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => run(() => onToggleStar(entry))}
            className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Star size={17} className={entry.starred ? 'text-amber-500 fill-amber-500' : ''} />
            {entry.starred ? 'Remove from Starred' : 'Add to Starred'}
          </button>

          {!readOnly && (
            isZip ? (
              <button
                type="button"
                onClick={() => run(() => onExtract(entry))}
                className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <FolderOutput size={17} />
                Extract ZIP here
              </button>
            ) : (
              <button
                type="button"
                onClick={() => run(() => onCompress(entry))}
                className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Archive size={17} />
                Compress to ZIP
              </button>
            )
          )}

          <button
            type="button"
            onClick={() =>
              run(() => api.downloadFileAuthenticated(entry.path, entry.name, entry.locationId))
            }
            className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Download size={17} />
            {entry.isDirectory ? 'Download as ZIP' : 'Download'}
          </button>

          <button
            type="button"
            onClick={() => run(() => onInspect(entry))}
            className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Info size={17} />
            Details & permissions
          </button>

          {!readOnly && (
            <>
              <div className="my-1.5 border-t border-slate-100 dark:border-slate-800" />
              <button
                type="button"
                onClick={() => run(() => onDelete(entry))}
                className="w-full min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
              >
                <Trash2 size={17} />
                {trashEnabled ? 'Move to Trash' : 'Delete directly'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
