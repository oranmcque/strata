import { useEffect, useState } from 'react';
import { ChevronRight, Folder, FolderPlus, Lock, X } from 'lucide-react';
import { api } from '../lib/api';
import type { FolderTreeNode, LocationConfig } from '../types';
import { LocationIconGlyph } from './SettingsView';

interface MoveCopyModalProps {
  mode: 'move' | 'copy';
  sourceLocationId: string;
  sourcePaths: string[];
  locations: LocationConfig[];
  onClose: () => void;
  onConfirm: (destLocationId: string, destinationPath: string) => Promise<void>;
}

export function MoveCopyModal({
  mode,
  sourceLocationId,
  sourcePaths,
  locations,
  onClose,
  onConfirm,
}: MoveCopyModalProps) {
  const writableLocations = locations.filter((l) => !l.readOnly);
  const initialDestLoc =
    writableLocations.find((l) => l.id === sourceLocationId)?.id ?? writableLocations[0]?.id ?? sourceLocationId;

  const [destLocationId, setDestLocationId] = useState<string>(initialDestLoc);
  const [tree, setTree] = useState<FolderTreeNode | null>(null);
  const [selectedDest, setSelectedDest] = useState<string>('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [creatingSub, setCreatingSub] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTree = async (locId: string) => {
    setTree(null);
    setError(null);
    try {
      const res = await api.getFolderTree(locId);
      setTree(res.tree);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load folders');
    }
  };

  useEffect(() => {
    loadTree(destLocationId);
    setSelectedDest('');
    setExpanded(new Set(['']));
  }, [destLocationId]);

  const activeDestLocation = locations.find((l) => l.id === destLocationId);

  const isDisabledTarget = (candidatePath: string) => {
    if (activeDestLocation?.readOnly) return true;
    if (destLocationId !== sourceLocationId) return false;
    return sourcePaths.some((src) => candidatePath === src || candidatePath.startsWith(src + '/'));
  };

  const handleCreateSubfolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    setError(null);
    try {
      const res = await api.createFolder(selectedDest, newFolderName.trim(), destLocationId);
      setNewFolderName('');
      setCreatingSub(false);
      await loadTree(destLocationId);
      setExpanded((prev) => new Set([...prev, selectedDest, res.entry.path]));
      setSelectedDest(res.entry.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create folder');
    }
  };

  const handleConfirm = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(destLocationId, selectedDest);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${mode}`);
      setSubmitting(false);
    }
  };

  const renderNode = (node: FolderTreeNode, depth: number) => {
    const isExpanded = expanded.has(node.path);
    const hasChildren = node.children.length > 0;
    const isSelected = selectedDest === node.path;
    const disabled = isDisabledTarget(node.path);

    return (
      <div key={node.path || '__root__'}>
        <div
          className={`min-h-[42px] flex items-center gap-1 pr-3 rounded-lg transition-colors ${
            disabled
              ? 'opacity-40 cursor-not-allowed'
              : isSelected
                ? 'accent-soft accent-text font-medium'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 cursor-pointer'
          }`}
          style={{ paddingLeft: `${depth * 18 + 8}px` }}
          onClick={() => {
            if (!disabled) setSelectedDest(node.path);
          }}
        >
          <button
            type="button"
            aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
            onClick={(e) => {
              e.stopPropagation();
              if (!hasChildren) return;
              setExpanded((prev) => {
                const next = new Set(prev);
                if (next.has(node.path)) next.delete(node.path);
                else next.add(node.path);
                return next;
              });
            }}
            className={`w-7 h-7 flex items-center justify-center rounded shrink-0 ${
              hasChildren ? 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200' : 'opacity-0 pointer-events-none'
            }`}
          >
            <ChevronRight size={14} className={`transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
          </button>
          <Folder size={16} className="accent-text shrink-0 mr-1.5" />
          <span className="text-sm truncate">{node.name}</span>
        </div>

        {isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'move' ? 'Move items' : 'Copy items'}
        className="relative z-10 w-full sm:max-w-lg bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl flex flex-col max-h-[85vh] overflow-hidden pb-safe"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {mode === 'move' ? 'Move' : 'Copy'} {sourcePaths.length}{' '}
              {sourcePaths.length === 1 ? 'item' : 'items'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5 truncate">
              {activeDestLocation?.label}: /{selectedDest || ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X size={18} />
          </button>
        </div>

        {/* Location switcher (supports cross-location move/copy!) */}
        {locations.length > 1 && (
          <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto bg-slate-50/70 dark:bg-slate-950/40">
            {locations.map((loc) => {
              const active = loc.id === destLocationId;
              return (
                <button
                  key={loc.id}
                  type="button"
                  disabled={loc.readOnly}
                  onClick={() => setDestLocationId(loc.id)}
                  className={`min-h-[34px] px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shrink-0 disabled:opacity-45 ${
                    active
                      ? 'accent-border accent-soft accent-text'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900'
                  }`}
                >
                  <LocationIconGlyph icon={loc.icon} size={13} />
                  <span>{loc.label}</span>
                  {loc.readOnly && <Lock size={11} />}
                </button>
              );
            })}
          </div>
        )}

        <div className="p-3 flex-1 overflow-y-auto min-h-[220px]">
          {tree ? (
            renderNode(tree, 0)
          ) : (
            <div className="py-10 text-center text-sm text-slate-500">Loading directory tree...</div>
          )}
        </div>

        {creatingSub && !activeDestLocation?.readOnly && (
          <form
            onSubmit={handleCreateSubfolder}
            className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 bg-slate-50 dark:bg-slate-900/60"
          >
            <input
              type="text"
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="New subfolder name"
              className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="submit"
              className="min-h-[40px] px-3.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium whitespace-nowrap"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setCreatingSub(false)}
              className="min-h-[40px] px-2.5 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Cancel
            </button>
          </form>
        )}

        {error && (
          <div className="px-5 py-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 border-t border-red-100 dark:border-red-900/40">
            {error}
          </div>
        )}

        <div className="px-4 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={activeDestLocation?.readOnly}
            onClick={() => setCreatingSub((v) => !v)}
            className="min-h-[42px] px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FolderPlus size={15} />
            New folder
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting || isDisabledTarget(selectedDest)}
              onClick={handleConfirm}
              className="min-h-[42px] px-5 rounded-lg accent-bg disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap transition-colors"
            >
              {submitting ? 'Working...' : mode === 'move' ? 'Move here' : 'Copy here'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
