import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  File,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  Trash2,
} from 'lucide-react';
import type { FileCategory, SyncItemAction } from '../types';

export function FileGlyph({
  category,
  size = 18,
  className = '',
}: {
  category: FileCategory;
  size?: number;
  className?: string;
}) {
  switch (category) {
    case 'folder':
      return <Folder size={size} className={`text-blue-600 dark:text-blue-400 shrink-0 ${className}`} strokeWidth={1.85} />;
    case 'code':
      return <FileCode2 size={size} className={`text-slate-600 dark:text-slate-300 shrink-0 ${className}`} strokeWidth={1.75} />;
    case 'document':
      return <FileText size={size} className={`text-slate-600 dark:text-slate-300 shrink-0 ${className}`} strokeWidth={1.75} />;
    case 'media':
      return <FileImage size={size} className={`text-sky-600 dark:text-sky-400 shrink-0 ${className}`} strokeWidth={1.75} />;
    case 'archive':
      return <Archive size={size} className={`text-amber-600 dark:text-amber-400 shrink-0 ${className}`} strokeWidth={1.75} />;
    default:
      return <File size={size} className={`text-slate-500 dark:text-slate-400 shrink-0 ${className}`} strokeWidth={1.75} />;
  }
}

export function SyncStateLabel({ action }: { action?: SyncItemAction }) {
  if (!action) {
    return <span className="text-xs text-slate-400 dark:text-slate-500">—</span>;
  }

  switch (action) {
    case 'synced':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
          <Check size={13} strokeWidth={2.2} />
          Synced
        </span>
      );
    case 'push':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400 whitespace-nowrap">
          <ArrowUpFromLine size={13} strokeWidth={2} />
          Pending push
        </span>
      );
    case 'pull':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-blue-700 dark:text-blue-400 whitespace-nowrap">
          <ArrowDownToLine size={13} strokeWidth={2} />
          Cloud update
        </span>
      );
    case 'delete-remote':
    case 'delete-local':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
          <Trash2 size={13} strokeWidth={2} />
          Pending prune
        </span>
      );
    case 'conflict':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400 font-medium whitespace-nowrap">
          <AlertTriangle size={13} strokeWidth={2} />
          Conflict
        </span>
      );
    default:
      return null;
  }
}
