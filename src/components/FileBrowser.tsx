import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  FolderInput,
  FolderPlus,
  MoreHorizontal,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, formatConfiguredTimestamp } from '../lib/format';
import type { FileEntry, PrimarySyncMap, SortField, SortOrder, ViewMode } from '../types';
import { FileGlyph, SyncStateLabel } from './FileGlyph';

interface FileBrowserProps {
  entries: FileEntry[];
  loading: boolean;
  viewMode: ViewMode;
  sortField: SortField;
  sortOrder: SortOrder;
  selectedPaths: Set<string>;
  cutPaths: Set<string>;
  deletingKeys?: Set<string>;
  syncMap: PrimarySyncMap | null;
  readOnly?: boolean;
  humanReadableSizes?: boolean;
  timeFormat?: '12h' | '24h';
  timestampStyle?: 'relative' | 'absolute';
  showParentPath?: boolean;
  isSearchMode?: boolean;
  onSort: (field: SortField) => void;
  onToggleSelect: (path: string, multiRange?: boolean) => void;
  onSelectAll: () => void;
  onOpenEntry: (entry: FileEntry) => void;
  onQuickMove: (entry: FileEntry) => void;
  onQuickDelete: (entry: FileEntry) => void;
  onToggleStar: (entry: FileEntry) => void;
  onOpenActionSheet: (entry: FileEntry) => void;
  onDropMove: (sourcePaths: string[], destFolderPath: string) => void;
  onCreateFolderClick: () => void;
  onUploadClick: () => void;
}

export function FileBrowser({
  entries,
  loading,
  viewMode,
  sortField,
  sortOrder,
  selectedPaths,
  cutPaths,
  deletingKeys,
  syncMap,
  readOnly = false,
  humanReadableSizes = true,
  timeFormat = '24h',
  timestampStyle = 'relative',
  showParentPath = false,
  isSearchMode = false,
  onSort,
  onToggleSelect,
  onSelectAll,
  onOpenEntry,
  onQuickMove,
  onQuickDelete,
  onOpenActionSheet,
  onDropMove,
  onCreateFolderClick,
  onUploadClick,
}: FileBrowserProps) {
  const [dropHoverFolder, setDropHoverFolder] = useState<string | null>(null);

  const allSelected = entries.length > 0 && entries.every((e) => selectedPaths.has(e.path));
  const isCompact = viewMode === 'compact';

  const handleDragStart = (e: React.DragEvent, entry: FileEntry) => {
    const target = e.target as HTMLElement | null;
    if (readOnly || target?.closest('button, [data-no-drag="true"]')) {
      e.preventDefault();
      return;
    }
    const dragPaths = selectedPaths.has(entry.path) ? Array.from(selectedPaths) : [entry.path];
    e.dataTransfer.setData('application/x-strata-paths', JSON.stringify(dragPaths));
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleFolderDragOver = (e: React.DragEvent, folderPath: string) => {
    if (readOnly || !e.dataTransfer.types.includes('application/x-strata-paths')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropHoverFolder(folderPath);
  };

  const handleFolderDrop = (e: React.DragEvent, folderPath: string) => {
    e.preventDefault();
    setDropHoverFolder(null);
    if (readOnly) return;
    const raw = e.dataTransfer.getData('application/x-strata-paths');
    if (!raw) return;
    try {
      const paths = JSON.parse(raw) as string[];
      const valid = paths.filter((p) => p !== folderPath && !folderPath.startsWith(p + '/'));
      if (valid.length > 0) {
        onDropMove(valid, folderPath);
      }
    } catch {
      // ignore invalid payload
    }
  };

  if (loading) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="h-11 px-4 flex items-center gap-4 border-b last:border-b-0 border-slate-100 dark:border-slate-800/80 animate-pulse"
          >
            <div className="w-4 h-4 rounded bg-slate-200 dark:bg-slate-800" />
            <div className="w-5 h-5 rounded bg-slate-200 dark:bg-slate-800" />
            <div className="h-3.5 w-48 rounded bg-slate-200 dark:bg-slate-800" />
            <div className="ml-auto h-3 w-16 rounded bg-slate-100 dark:bg-slate-800/70" />
          </div>
        ))}
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-16 px-6 text-center">
        <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
          {isSearchMode ? 'No matching files found' : 'This folder is empty'}
        </p>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
          {isSearchMode
            ? 'Try a shorter filename query or clear your category filter.'
            : readOnly
              ? 'This location is locked in Read-Only mode.'
              : 'Drop files anywhere onto this window, upload from your device, or create a new folder.'}
        </p>
        {!isSearchMode && !readOnly && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onUploadClick}
              className="min-h-[42px] px-4 py-2 rounded-lg accent-bg text-white text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Upload size={16} />
              Upload files
            </button>
            <button
              type="button"
              onClick={onCreateFolderClick}
              className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <FolderPlus size={16} />
              New folder
            </button>
          </div>
        )}
      </div>
    );
  }

  if (viewMode === 'grid') {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
        {entries.map((entry) => {
          const entryKey = `${entry.locationId}:${entry.path}`;
          const isSelected = selectedPaths.has(entry.path);
          const isCut = cutPaths.has(entry.path);
          const isDeleting = Boolean(deletingKeys?.has(entryKey));
          const isDropTarget = !readOnly && entry.isDirectory && dropHoverFolder === entry.path;
          const syncAction = entry.isDirectory ? undefined : syncMap?.statuses[entry.path];

          return (
            <div
              key={entryKey}
              draggable={!readOnly && !isDeleting}
              onDragStart={(e) => handleDragStart(e, entry)}
              onDragOver={entry.isDirectory ? (e) => handleFolderDragOver(e, entry.path) : undefined}
              onDragLeave={entry.isDirectory ? () => setDropHoverFolder(null) : undefined}
              onDrop={entry.isDirectory ? (e) => handleFolderDrop(e, entry.path) : undefined}
              className={`group relative flex flex-col rounded-xl border transition-all cursor-pointer overflow-hidden ${
                isDropTarget
                  ? 'accent-border accent-soft ring-2'
                  : isSelected
                    ? 'accent-border accent-soft'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
              } ${isCut || isDeleting ? 'opacity-50' : ''}`}
              onClick={() => onOpenEntry(entry)}
            >
              <div
                data-no-drag="true"
                onMouseDown={(e) => e.stopPropagation()}
                onDragStart={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                className="flex items-center justify-between px-2.5 pt-2"
              >
                <button
                  type="button"
                  draggable={false}
                  aria-label={`Select ${entry.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSelect(entry.path, e.shiftKey);
                  }}
                  className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors ${
                    isSelected
                      ? 'accent-bg text-white'
                      : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                  }`}
                >
                  <Check size={14} strokeWidth={2.5} className={isSelected ? 'opacity-100' : 'opacity-40'} />
                </button>
                <div className="flex items-center gap-0.5">
                  {!readOnly && (
                    <button
                      type="button"
                      draggable={false}
                      disabled={isDeleting}
                      title="Delete"
                      aria-label={`Delete ${entry.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuickDelete(entry);
                      }}
                      className="w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-500/10 transition-colors disabled:opacity-40"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    draggable={false}
                    aria-label={`Actions for ${entry.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenActionSheet(entry);
                    }}
                    className="w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                </div>
              </div>

              <div className="h-24 px-4 flex items-center justify-center">
                {entry.isPreviewImage ? (
                  <img
                    src={api.getPreviewUrl(entry.path, entry.locationId)}
                    alt={entry.name}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    className="max-h-20 max-w-full rounded-md object-cover border border-slate-200 dark:border-slate-800"
                  />
                ) : (
                  <FileGlyph category={entry.category} size={36} />
                )}
              </div>

              <div className="px-3 pb-3 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate" title={entry.name}>
                  {entry.name}
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  <span className="truncate font-mono">
                    {entry.isDirectory ? `${entry.itemCount ?? 0} items` : formatBytes(entry.size, humanReadableSizes)}
                  </span>
                  {syncAction && <SyncStateLabel action={syncAction} />}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const SortIndicator = ({ field }: { field: SortField }) => {
    if (sortField !== field) return null;
    return sortOrder === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />;
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      {/* Desktop Table (Standard List or Compact Table) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className={`w-11 pl-4 pr-2 ${isCompact ? 'py-2' : 'py-2.5'}`}>
                <button
                  type="button"
                  onClick={onSelectAll}
                  aria-label={allSelected ? 'Deselect all items' : 'Select all items'}
                  className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                    allSelected
                      ? 'accent-bg accent-border text-white'
                      : 'border-slate-300 dark:border-slate-600 hover:border-slate-400'
                  }`}
                >
                  {allSelected && <Check size={12} strokeWidth={2.75} />}
                </button>
              </th>
              <th className={`pr-4 ${isCompact ? 'py-2' : 'py-2.5'}`}>
                <button
                  type="button"
                  onClick={() => onSort('name')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                >
                  Name <SortIndicator field="name" />
                </button>
              </th>
              <th className={`px-3 w-32 ${isCompact ? 'py-2' : 'py-2.5'}`}>Cloud Sync</th>
              <th className={`px-3 w-28 text-right ${isCompact ? 'py-2' : 'py-2.5'}`}>
                <button
                  type="button"
                  onClick={() => onSort('size')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 transition-colors ml-auto"
                >
                  Size <SortIndicator field="size" />
                </button>
              </th>
              <th className={`px-3 w-40 text-right ${isCompact ? 'py-2' : 'py-2.5'}`}>
                <button
                  type="button"
                  onClick={() => onSort('mtimeMs')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 transition-colors ml-auto"
                >
                  Modified <SortIndicator field="mtimeMs" />
                </button>
              </th>
              <th className={`px-3 w-24 hidden xl:table-cell text-right ${isCompact ? 'py-2' : 'py-2.5'}`}>Mode</th>
              <th className={`pl-2 pr-4 w-36 text-right ${isCompact ? 'py-2' : 'py-2.5'}`}>Actions</th>
            </tr>
          </thead>
          <tbody className={`divide-y divide-slate-100 dark:divide-slate-800/80 ${isCompact ? 'text-xs' : 'text-sm'}`}>
            {entries.map((entry) => {
              const entryKey = `${entry.locationId}:${entry.path}`;
              const isSelected = selectedPaths.has(entry.path);
              const isCut = cutPaths.has(entry.path);
              const isDeleting = Boolean(deletingKeys?.has(entryKey));
              const isDropTarget = !readOnly && entry.isDirectory && dropHoverFolder === entry.path;
              const syncAction = entry.isDirectory ? undefined : syncMap?.statuses[entry.path];

              return (
                <tr
                  key={entryKey}
                  draggable={!readOnly && !isDeleting}
                  onDragStart={(e) => handleDragStart(e, entry)}
                  onDragOver={entry.isDirectory ? (e) => handleFolderDragOver(e, entry.path) : undefined}
                  onDragLeave={entry.isDirectory ? () => setDropHoverFolder(null) : undefined}
                  onDrop={entry.isDirectory ? (e) => handleFolderDrop(e, entry.path) : undefined}
                  onClick={() => onOpenEntry(entry)}
                  className={`group ${isCompact ? 'h-9' : 'h-11'} cursor-pointer transition-colors ${
                    isDropTarget
                      ? 'accent-soft outline outline-1 accent-border'
                      : isSelected
                        ? 'accent-soft'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  } ${isCut || isDeleting ? 'opacity-50' : ''}`}
                >
                  <td
                    data-no-drag="true"
                    className={`pl-4 pr-2 ${isCompact ? 'py-1' : 'py-2'}`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onDragStart={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect(entry.path, e.shiftKey);
                    }}
                  >
                    <button
                      type="button"
                      draggable={false}
                      aria-label={`Select ${entry.name}`}
                      className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                        isSelected
                          ? 'accent-bg accent-border text-white'
                          : 'border-slate-300 dark:border-slate-600 group-hover:border-slate-400'
                      }`}
                    >
                      {isSelected && <Check size={12} strokeWidth={2.75} />}
                    </button>
                  </td>

                  <td className={`pr-4 max-w-[360px] ${isCompact ? 'py-1' : 'py-2'}`}>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileGlyph category={entry.category} size={isCompact ? 15 : 18} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`font-medium truncate ${
                              entry.isHidden
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            {entry.name}
                          </span>
                          {entry.isSymlink && (
                            <span className="font-mono text-[10px] text-slate-400 shrink-0">symlink</span>
                          )}
                          {entry.starred && (
                            <Star
                              size={12}
                              className="text-amber-500 fill-amber-500 shrink-0"
                              aria-label="Starred"
                            />
                          )}
                        </div>
                        {showParentPath && entry.parentPath && (
                          <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono truncate">
                            /{entry.parentPath}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>

                  <td className={`px-3 ${isCompact ? 'py-1' : 'py-2'}`}>
                    {entry.isDirectory ? (
                      <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                        {entry.itemCount ?? 0} {entry.itemCount === 1 ? 'item' : 'items'}
                      </span>
                    ) : (
                      <SyncStateLabel action={syncAction} />
                    )}
                  </td>

                  <td className={`px-3 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap ${isCompact ? 'py-1' : 'py-2'}`}>
                    {entry.isDirectory ? '—' : formatBytes(entry.size, humanReadableSizes)}
                  </td>

                  <td className={`px-3 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap ${isCompact ? 'py-1' : 'py-2'}`}>
                    {formatConfiguredTimestamp(entry.mtimeMs, { timeFormat, timestampStyle })}
                  </td>

                  <td className={`px-3 text-right font-mono text-xs tabular-nums text-slate-400 dark:text-slate-500 hidden xl:table-cell whitespace-nowrap ${isCompact ? 'py-1' : 'py-2'}`}>
                    {entry.modeSymbolic}
                  </td>

                  <td
                    data-no-drag="true"
                    className={`pl-2 pr-3 text-right ${isCompact ? 'py-0.5' : 'py-1.5'}`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onDragStart={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center justify-end gap-0.5 opacity-85 group-hover:opacity-100 transition-opacity">
                      {!readOnly && (
                        <button
                          type="button"
                          draggable={false}
                          title="Move to folder"
                          aria-label={`Move ${entry.name}`}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onQuickMove(entry);
                          }}
                          className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-blue-500/10 transition-colors cursor-pointer"
                        >
                          <FolderInput size={15} />
                        </button>
                      )}
                      <button
                        type="button"
                        draggable={false}
                        title="Download"
                        aria-label={`Download ${entry.name}`}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          api.downloadFileAuthenticated(entry.path, entry.name, entry.locationId);
                        }}
                        className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <Download size={15} />
                      </button>
                      {!readOnly && (
                        <button
                          type="button"
                          draggable={false}
                          disabled={isDeleting}
                          title="Delete"
                          aria-label={`Delete ${entry.name}`}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onQuickDelete(entry);
                          }}
                          className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                      <button
                        type="button"
                        draggable={false}
                        title="More actions"
                        aria-label={`More actions for ${entry.name}`}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenActionSheet(entry);
                        }}
                        className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <MoreHorizontal size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile Touch-First List Rows */}
      <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
        {entries.map((entry) => {
          const entryKey = `${entry.locationId}:${entry.path}`;
          const isSelected = selectedPaths.has(entry.path);
          const isCut = cutPaths.has(entry.path);
          const isDeleting = Boolean(deletingKeys?.has(entryKey));
          const syncAction = entry.isDirectory ? undefined : syncMap?.statuses[entry.path];

          return (
            <div
              key={entryKey}
              className={`min-h-[62px] px-2 flex items-center gap-0.5 transition-colors ${
                isSelected ? 'accent-soft' : 'active:bg-slate-50 dark:active:bg-slate-800/50'
              } ${isCut || isDeleting ? 'opacity-50' : ''}`}
            >
              <button
                type="button"
                aria-label={`Select ${entry.name}`}
                onClick={() => onToggleSelect(entry.path)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
              >
                <span
                  className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
                    isSelected
                      ? 'accent-bg accent-border text-white'
                      : 'border-slate-300 dark:border-slate-600'
                  }`}
                >
                  {isSelected && <Check size={13} strokeWidth={2.75} />}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onOpenEntry(entry)}
                className="flex-1 min-w-0 py-2.5 flex items-center gap-3 text-left"
              >
                <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                  <FileGlyph category={entry.category} size={19} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {entry.name}
                    </span>
                    {entry.starred && <Star size={12} className="text-amber-500 fill-amber-500 shrink-0" />}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                    <span>
                      {entry.isDirectory ? `${entry.itemCount ?? 0} items` : formatBytes(entry.size, humanReadableSizes)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatConfiguredTimestamp(entry.mtimeMs, { timeFormat, timestampStyle })}</span>
                    {syncAction && syncAction !== 'synced' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <SyncStateLabel action={syncAction} />
                      </>
                    )}
                  </div>
                </div>
              </button>

              {!readOnly && (
                <button
                  type="button"
                  disabled={isDeleting}
                  aria-label={`Delete ${entry.name}`}
                  onClick={() => onQuickDelete(entry)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-red-600 dark:hover:text-red-400 active:bg-red-50 dark:active:bg-red-500/10 rounded-lg shrink-0 disabled:opacity-40"
                >
                  <Trash2 size={17} />
                </button>
              )}

              <button
                type="button"
                aria-label={`Actions for ${entry.name}`}
                onClick={() => onOpenActionSheet(entry)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 dark:text-slate-400 active:bg-slate-100 dark:active:bg-slate-800 rounded-lg shrink-0"
              >
                <MoreHorizontal size={19} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
