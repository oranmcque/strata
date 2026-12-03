import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Cloud,
  Copy,
  Download,
  FilePlus2,
  FolderInput,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  List,
  Lock,
  Menu,
  RefreshCw,
  Scissors,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ActionSheet } from './components/ActionSheet';
import { CloudSyncHub } from './components/CloudSyncHub';
import { FileBrowser } from './components/FileBrowser';
import { FilePreviewEditor } from './components/FilePreviewEditor';
import { MoveCopyModal } from './components/MoveCopyModal';
import { PromptModal } from './components/PromptModal';
import { Sidebar } from './components/Sidebar';
import { TrashView } from './components/TrashView';
import { api, setAccessToken } from './lib/api';
import { getParentPath, splitBreadcrumbs } from './lib/format';
import type {
  ActiveSection,
  ClipboardState,
  FileCategory,
  FileEntry,
  FolderTreeNode,
  PrimarySyncMap,
  SortField,
  SortOrder,
  SystemStats,
  ToastNotice,
  TrashItem,
  ViewMode,
} from './types';

type PromptState =
  | { kind: 'new-folder' }
  | { kind: 'new-file' }
  | { kind: 'rename'; entry: FileEntry }
  | { kind: 'compress'; paths: string[] };

export default function App() {
  // Theme state synced cleanly with <html class="dark">
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Optional VPS access token gate (only active when STRATA_ACCESS_TOKEN is set on server)
  const [authLocked, setAuthLocked] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Navigation & view state
  const [activeSection, setActiveSection] = useState<ActiveSection>('files');
  const [currentPath, setCurrentPath] = useState<string>('');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FileCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Data state
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
  const [folderTree, setFolderTree] = useState<FolderTreeNode | null>(null);
  const [syncMap, setSyncMap] = useState<PrimarySyncMap | null>(null);
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [loading, setLoading] = useState(true);

  // Selection, clipboard, drag-upload
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [lastSelectedPath, setLastSelectedPath] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [dragUploadActive, setDragUploadActive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [breadcrumbDropTarget, setBreadcrumbDropTarget] = useState<string | null>(null);
  const [quickSyncing, setQuickSyncing] = useState(false);

  // Modals & sheets
  const [actionSheetEntry, setActionSheetEntry] = useState<FileEntry | null>(null);
  const [previewState, setPreviewState] = useState<{ entry: FileEntry; tab: 'editor' | 'details' } | null>(null);
  const [moveCopyState, setMoveCopyState] = useState<{ mode: 'move' | 'copy'; paths: string[] } | null>(null);
  const [promptState, setPromptState] = useState<PromptState | null>(null);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const notify = useCallback(
    (
      message: string,
      tone: 'neutral' | 'success' | 'error' = 'neutral',
      undo?: { label: string; action: () => Promise<void> }
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [
        ...prev.slice(-2),
        { id, message, tone, undoAction: undo?.action, undoLabel: undo?.label },
      ]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, undo ? 6500 : 3600);
    },
    []
  );

  const refreshMetadata = useCallback(async () => {
    try {
      const [treeRes, statsRes] = await Promise.all([api.getFolderTree(), api.getSystemStats()]);
      setFolderTree(treeRes.tree);
      setStats(statsRes);
    } catch (err) {
      if ((err as { status?: number })?.status === 401 || (err as { status?: number })?.status === 403) {
        setAuthLocked(true);
      }
    }
  }, []);

  const loadCurrentView = useCallback(async () => {
    setLoading(true);
    try {
      if (activeSection === 'trash') {
        const res = await api.listTrash();
        setTrashItems(res.items);
      } else if (activeSection === 'sync') {
        // CloudSyncHub manages its own detailed state; refresh stats/tree in background
      } else if (searchQuery.trim()) {
        const res = await api.searchFiles(searchQuery.trim(), categoryFilter);
        setEntries(res.entries);
      } else if (activeSection === 'starred') {
        const res = await api.listStarred();
        setEntries(res.entries);
        setSyncMap(res.syncMap);
      } else if (activeSection === 'recent') {
        const res = await api.listRecent();
        setEntries(res.entries);
        setSyncMap(res.syncMap);
      } else {
        const res = await api.listFiles(currentPath);
        setEntries(res.entries);
        setSyncMap(res.syncMap);
      }
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        setAuthLocked(true);
      } else {
        notify(err instanceof Error ? err.message : 'Failed to load files', 'error');
      }
    } finally {
      setLoading(false);
    }
  }, [activeSection, currentPath, searchQuery, categoryFilter, notify]);

  // Initial check for optional VPS access token lock
  useEffect(() => {
    api
      .getAuthStatus()
      .then((res) => {
        if (res.authRequired) {
          setAuthLocked(true);
        } else {
          refreshMetadata();
        }
      })
      .catch(() => {
        refreshMetadata();
      });
  }, [refreshMetadata]);

  useEffect(() => {
    if (!authLocked) {
      loadCurrentView();
    }
  }, [authLocked, loadCurrentView]);

  // Clear selection when changing directory or section
  useEffect(() => {
    setSelectedPaths(new Set());
    setLastSelectedPath(null);
  }, [activeSection, currentPath]);

  const sortedEntries = useMemo(() => {
    let list = entries;
    if (!searchQuery.trim() && categoryFilter !== 'all') {
      list = list.filter((e) => e.category === categoryFilter);
    }

    const sorted = [...list].sort((a, b) => {
      if (activeSection === 'files' && !searchQuery.trim() && a.isDirectory !== b.isDirectory) {
        return a.isDirectory ? -1 : 1;
      }
      let cmp = 0;
      if (sortField === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      } else if (sortField === 'size') {
        cmp = a.size - b.size;
      } else {
        cmp = a.mtimeMs - b.mtimeMs;
      }
      return sortOrder === 'asc' ? cmp : -cmp;
    });

    return sorted;
  }, [entries, categoryFilter, searchQuery, sortField, sortOrder, activeSection]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder(field === 'mtimeMs' ? 'desc' : 'asc');
    }
  };

  const handleToggleSelect = (path: string, multiRange = false) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (multiRange && lastSelectedPath) {
        const idxA = sortedEntries.findIndex((e) => e.path === lastSelectedPath);
        const idxB = sortedEntries.findIndex((e) => e.path === path);
        if (idxA !== -1 && idxB !== -1) {
          const [start, end] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
          for (let i = start; i <= end; i++) {
            next.add(sortedEntries[i].path);
          }
          return next;
        }
      }
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    setLastSelectedPath(path);
  };

  const handleSelectAll = () => {
    if (sortedEntries.length > 0 && sortedEntries.every((e) => selectedPaths.has(e.path))) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(sortedEntries.map((e) => e.path)));
    }
  };

  const handleOpenEntry = (entry: FileEntry) => {
    if (entry.isDirectory) {
      setActiveSection('files');
      setSearchQuery('');
      setCategoryFilter('all');
      setCurrentPath(entry.path);
    } else {
      setPreviewState({
        entry,
        tab: entry.isTextEditable || entry.isPreviewImage ? 'editor' : 'details',
      });
    }
  };

  const handleMoveEntries = useCallback(
    async (paths: string[], destination: string) => {
      const res = await api.moveEntries(paths, destination);
      setSelectedPaths(new Set());
      setClipboard((prev) => (prev?.mode === 'cut' ? null : prev));
      await Promise.all([loadCurrentView(), refreshMetadata()]);
      if (res.moved.length > 0) {
        notify(
          `Moved ${res.moved.length} ${res.moved.length === 1 ? 'item' : 'items'} to /${destination || ''}`,
          'success'
        );
      }
    },
    [loadCurrentView, refreshMetadata, notify]
  );

  const handleCopyEntries = useCallback(
    async (paths: string[], destination: string) => {
      const res = await api.copyEntries(paths, destination);
      setSelectedPaths(new Set());
      await Promise.all([loadCurrentView(), refreshMetadata()]);
      if (res.copied.length > 0) {
        notify(
          `Copied ${res.copied.length} ${res.copied.length === 1 ? 'item' : 'items'} to /${destination || ''}`,
          'success'
        );
      }
    },
    [loadCurrentView, refreshMetadata, notify]
  );

  const handleDeleteEntries = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      try {
        const res = await api.deleteEntries(paths);
        const ids = res.trashed.map((t) => t.id);
        setSelectedPaths(new Set());
        await Promise.all([loadCurrentView(), refreshMetadata()]);
        notify(
          `Moved ${ids.length} ${ids.length === 1 ? 'item' : 'items'} to Trash`,
          'neutral',
          {
            label: 'Undo',
            action: async () => {
              await api.restoreTrash(ids);
              await Promise.all([loadCurrentView(), refreshMetadata()]);
              notify('Restored from Trash', 'success');
            },
          }
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Delete failed', 'error');
      }
    },
    [loadCurrentView, refreshMetadata, notify]
  );

  const handlePasteHere = useCallback(async () => {
    if (!clipboard || activeSection !== 'files') return;
    try {
      if (clipboard.mode === 'cut') {
        await handleMoveEntries(clipboard.paths, currentPath);
      } else {
        await handleCopyEntries(clipboard.paths, currentPath);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Paste failed', 'error');
    }
  }, [clipboard, activeSection, currentPath, handleMoveEntries, handleCopyEntries, notify]);

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const targetDir = activeSection === 'files' ? currentPath : '';
      setUploadProgress(5);
      try {
        const res = await api.uploadFiles(targetDir, files, (pct) => setUploadProgress(pct));
        notify(`Uploaded ${res.uploaded.length} ${res.uploaded.length === 1 ? 'file' : 'files'}`, 'success');
        await Promise.all([loadCurrentView(), refreshMetadata()]);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Upload failed', 'error');
      } finally {
        setTimeout(() => setUploadProgress(null), 400);
      }
    },
    [activeSection, currentPath, loadCurrentView, refreshMetadata, notify]
  );

  const handleQuickCloudSync = async () => {
    if (!syncMap?.remoteId || quickSyncing) return;
    setQuickSyncing(true);
    try {
      const res = await api.runSync(syncMap.remoteId);
      notify(res.historyEntry.message, 'success');
      await Promise.all([loadCurrentView(), refreshMetadata()]);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cloud sync failed', 'error');
    } finally {
      setQuickSyncing(false);
    }
  };

  // Keyboard shortcuts for desktop power-user speed
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (previewState || promptState || moveCopyState || actionSheetEntry) return;
      if (activeSection === 'sync' || activeSection === 'trash') return;

      const mod = e.metaKey || e.ctrlKey;
      const selArr = Array.from(selectedPaths);

      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedPaths(new Set(sortedEntries.map((x) => x.path)));
      } else if (mod && e.key.toLowerCase() === 'x' && selArr.length > 0) {
        e.preventDefault();
        setClipboard({ mode: 'cut', paths: selArr });
        notify(`Cut ${selArr.length} ${selArr.length === 1 ? 'item' : 'items'} — navigate and press Paste`, 'neutral');
      } else if (mod && e.key.toLowerCase() === 'c' && selArr.length > 0) {
        e.preventDefault();
        setClipboard({ mode: 'copy', paths: selArr });
        notify(`Copied ${selArr.length} ${selArr.length === 1 ? 'item' : 'items'} to clipboard`, 'neutral');
      } else if (mod && e.key.toLowerCase() === 'v' && clipboard && activeSection === 'files') {
        e.preventDefault();
        handlePasteHere();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selArr.length > 0) {
        e.preventDefault();
        handleDeleteEntries(selArr);
      } else if (e.key === 'F2' && selArr.length === 1) {
        const match = sortedEntries.find((x) => x.path === selArr[0]);
        if (match) {
          e.preventDefault();
          setPromptState({ kind: 'rename', entry: match });
        }
      } else if (e.key === 'Escape') {
        setSelectedPaths(new Set());
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedPaths,
    sortedEntries,
    clipboard,
    activeSection,
    previewState,
    promptState,
    moveCopyState,
    actionSheetEntry,
    handleDeleteEntries,
    handlePasteHere,
    notify,
  ]);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAccessToken(tokenInput);
    try {
      await api.getSystemStats();
      setAuthLocked(false);
      setTokenInput('');
      await Promise.all([loadCurrentView(), refreshMetadata()]);
    } catch {
      setAccessToken(null);
      setAuthError('Invalid access token.');
    }
  };

  if (authLocked) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50 dark:bg-slate-950">
        <form
          onSubmit={handleUnlockSubmit}
          className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Lock size={18} />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 dark:text-slate-100">Strata VPS Access</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">Enter your server access token</p>
            </div>
          </div>
          <input
            type="password"
            autoFocus
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="STRATA_ACCESS_TOKEN"
            className="w-full h-11 px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          {authError && <p className="text-xs text-red-600 dark:text-red-400">{authError}</p>}
          <button
            type="submit"
            className="w-full h-11 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
          >
            Unlock workspace
          </button>
        </form>
      </div>
    );
  }

  const breadcrumbs = splitBreadcrumbs(currentPath);
  const selectedArr = Array.from(selectedPaths);
  const cutSet = new Set(clipboard?.mode === 'cut' ? clipboard.paths : []);

  const sectionTitle =
    activeSection === 'files'
      ? breadcrumbs[breadcrumbs.length - 1]?.label || 'VPS Root'
      : activeSection === 'recent'
        ? 'Recent Files'
        : activeSection === 'starred'
          ? 'Starred'
          : activeSection === 'sync'
            ? 'Cloud Sync'
            : 'Trash';

  return (
    <div
      className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current++;
          setDragUploadActive(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDragLeave={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current--;
          if (dragDepthRef.current <= 0) {
            dragDepthRef.current = 0;
            setDragUploadActive(false);
          }
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          dragDepthRef.current = 0;
          setDragUploadActive(false);
          const dropped = Array.from(e.dataTransfer.files);
          if (dropped.length > 0) handleUploadFiles(dropped);
        }
      }}
    >
      {/* Hidden multi-file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length > 0) handleUploadFiles(files);
          e.target.value = '';
        }}
      />

      {/* Sidebar (desktop fixed + mobile drawer) */}
      <Sidebar
        activeSection={activeSection}
        currentPath={currentPath}
        folderTree={folderTree}
        stats={stats}
        pendingSyncCount={syncMap?.pendingCount ?? 0}
        darkMode={darkMode}
        onToggleDark={() => setDarkMode((d) => !d)}
        onNavigateSection={(sec) => {
          setActiveSection(sec);
          setSearchQuery('');
        }}
        onNavigateFolder={(path) => {
          setActiveSection('files');
          setCurrentPath(path);
          setSearchQuery('');
        }}
        onDropPathsToFolder={(paths, dest) => handleMoveEntries(paths, dest)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-6">
        {/* Sticky Top Header (52px on mobile, 56px on desktop — respects 15% mobile sticky cap) */}
        <header className="sticky top-0 z-30 h-[52px] lg:h-14 px-3 lg:px-6 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          {/* Left Zone: Mobile menu/back + Desktop Breadcrumbs */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {activeSection === 'files' && currentPath ? (
              <button
                type="button"
                aria-label="Go up one folder"
                onClick={() => setCurrentPath(getParentPath(currentPath))}
                className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <ArrowLeft size={18} />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Open menu"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <Menu size={19} />
              </button>
            )}

            {/* Mobile concise title */}
            <h1 className="lg:hidden text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {sectionTitle}
            </h1>

            {/* Desktop interactive breadcrumbs (supports drag-and-drop onto any ancestor!) */}
            <nav aria-label="Breadcrumb" className="hidden lg:flex items-center gap-1 min-w-0 overflow-x-auto">
              {activeSection === 'files' ? (
                breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  const isDrop = breadcrumbDropTarget === crumb.path;
                  return (
                    <div key={crumb.path || '__root__'} className="flex items-center gap-1 shrink-0">
                      {idx > 0 && <ChevronRight size={14} className="text-slate-400" />}
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentPath(crumb.path);
                          setSearchQuery('');
                        }}
                        onDragOver={(e) => {
                          if (!e.dataTransfer.types.includes('application/x-strata-paths')) return;
                          e.preventDefault();
                          setBreadcrumbDropTarget(crumb.path);
                        }}
                        onDragLeave={() => setBreadcrumbDropTarget(null)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setBreadcrumbDropTarget(null);
                          const raw = e.dataTransfer.getData('application/x-strata-paths');
                          if (!raw) return;
                          try {
                            const paths = JSON.parse(raw) as string[];
                            if (paths.length > 0) handleMoveEntries(paths, crumb.path);
                          } catch {
                            // ignore
                          }
                        }}
                        className={`px-2 py-1 rounded-md text-sm whitespace-nowrap transition-colors ${
                          isDrop
                            ? 'bg-blue-100 text-blue-800 ring-1 ring-blue-500 dark:bg-blue-500/25 dark:text-blue-200'
                            : isLast
                              ? 'font-semibold text-slate-900 dark:text-slate-100'
                              : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {crumb.label}
                      </button>
                    </div>
                  );
                })
              ) : (
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {sectionTitle}
                </span>
              )}
            </nav>
          </div>

          {/* Right Zone: Search (desktop) + Primary Action */}
          <div className="flex items-center gap-2.5 shrink-0">
            {activeSection !== 'sync' && activeSection !== 'trash' && (
              <div className="hidden md:flex items-center relative w-60 lg:w-72">
                <Search size={15} className="absolute left-3 text-slate-400 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search VPS files..."
                  className="w-full h-9 pl-9 pr-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white dark:focus:bg-slate-900 transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            )}

            {activeSection === 'sync' ? null : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[38px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shrink-0"
              >
                <Upload size={14} />
                <span>Upload</span>
              </button>
            )}
          </div>
        </header>

        {/* Upload progress bar */}
        {uploadProgress !== null && (
          <div className="h-1 bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-150"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        )}

        {/* Main Workspace Canvas */}
        <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto space-y-4">
          {/* Persistent Clipboard Paste Banner */}
          {clipboard && activeSection === 'files' && (
            <div className="px-4 py-2.5 rounded-xl bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-medium text-blue-900 dark:text-blue-200">
                {clipboard.mode === 'cut' ? <Scissors size={14} /> : <Copy size={14} />}
                <span>
                  {clipboard.paths.length} {clipboard.paths.length === 1 ? 'item' : 'items'}{' '}
                  {clipboard.mode === 'cut' ? 'ready to move' : 'copied'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePasteHere}
                  className="min-h-[34px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ClipboardPaste size={13} />
                  {clipboard.mode === 'cut' ? 'Move here' : 'Paste here'}
                </button>
                <button
                  type="button"
                  onClick={() => setClipboard(null)}
                  className="min-h-[34px] px-2.5 rounded-lg text-xs text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/20 whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {activeSection === 'sync' ? (
            <CloudSyncHub
              onSyncCompleted={() => {
                refreshMetadata();
                loadCurrentView();
              }}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : activeSection === 'trash' ? (
            <TrashView
              items={trashItems}
              loading={loading}
              onRestore={async (ids) => {
                await api.restoreTrash(ids);
                await Promise.all([loadCurrentView(), refreshMetadata()]);
                notify('Restored from Trash', 'success');
              }}
              onDeletePermanent={async (ids) => {
                await api.deleteTrashPermanently(ids);
                await Promise.all([loadCurrentView(), refreshMetadata()]);
                notify('Permanently deleted', 'neutral');
              }}
              onEmptyTrash={async () => {
                await api.emptyTrash();
                await Promise.all([loadCurrentView(), refreshMetadata()]);
                notify('Trash emptied', 'neutral');
              }}
            />
          ) : (
            <>
              {/* Workspace Action Toolbar */}
              <div className="flex flex-col gap-3">
                {/* Mobile search input */}
                <div className="md:hidden relative">
                  <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search VPS files..."
                    className="w-full h-10 pl-10 pr-9 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>

                {/* Desktop & Mobile secondary toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {activeSection === 'files' && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPromptState({ kind: 'new-folder' })}
                          className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          <FolderPlus size={14} />
                          New folder
                        </button>
                        <button
                          type="button"
                          onClick={() => setPromptState({ kind: 'new-file' })}
                          className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          <FilePlus2 size={14} />
                          New file
                        </button>
                      </>
                    )}

                    {/* Category segmented filter */}
                    <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800/80 overflow-x-auto max-w-full">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'folder', label: 'Folders' },
                          { id: 'code', label: 'Code' },
                          { id: 'document', label: 'Docs' },
                          { id: 'media', label: 'Media' },
                          { id: 'archive', label: 'Archives' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCategoryFilter(cat.id)}
                          className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                            categoryFilter === cat.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Right utility controls: Quick Sync trigger + View Mode */}
                  <div className="flex items-center gap-2">
                    {syncMap?.remoteId && (
                      <button
                        type="button"
                        disabled={quickSyncing}
                        onClick={handleQuickCloudSync}
                        title={`Sync with ${syncMap.remoteName}`}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <RefreshCw size={13} className={quickSyncing ? 'animate-spin' : ''} />
                        <span>
                          {quickSyncing
                            ? 'Syncing...'
                            : syncMap.pendingCount > 0
                              ? `Sync (${syncMap.pendingCount})`
                              : 'Synced'}
                        </span>
                      </button>
                    )}

                    <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
                      <button
                        type="button"
                        aria-label="List view"
                        onClick={() => setViewMode('list')}
                        className={`min-h-[34px] min-w-[34px] rounded-md flex items-center justify-center transition-colors ${
                          viewMode === 'list'
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        <List size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label="Grid view"
                        onClick={() => setViewMode('grid')}
                        className={`min-h-[34px] min-w-[34px] rounded-md flex items-center justify-center transition-colors ${
                          viewMode === 'grid'
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        <LayoutGrid size={15} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Contextual Multi-Select Action Bar (effortless batch move, copy, zip, delete) */}
              {selectedArr.length > 0 && (
                <div className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-xs font-medium tabular-nums">
                    <span>
                      {selectedArr.length} {selectedArr.length === 1 ? 'item' : 'items'} selected
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedPaths(new Set())}
                      className="text-slate-300 hover:text-white underline underline-offset-2"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMoveCopyState({ mode: 'move', paths: selectedArr })}
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <FolderInput size={14} />
                      Move
                    </button>
                    <button
                      type="button"
                      onClick={() => setMoveCopyState({ mode: 'copy', paths: selectedArr })}
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Copy size={14} />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setClipboard({ mode: 'cut', paths: selectedArr });
                        setSelectedPaths(new Set());
                        notify(`Cut ${selectedArr.length} items — open target folder and tap Move here`, 'neutral');
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Scissors size={14} />
                      Cut
                    </button>
                    <button
                      type="button"
                      onClick={() => setPromptState({ kind: 'compress', paths: selectedArr })}
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Archive size={14} />
                      Zip
                    </button>
                    <button
                      type="button"
                      onClick={() => api.downloadBatch(selectedArr).catch((err) => notify(err.message, 'error'))}
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download size={14} />
                      Download
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteEntries(selectedArr)}
                      className="min-h-[36px] px-3 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Trash2 size={14} />
                      Delete
                    </button>
                  </div>
                </div>
              )}

              {/* Primary File Browser */}
              <FileBrowser
                entries={sortedEntries}
                loading={loading}
                viewMode={viewMode}
                sortField={sortField}
                sortOrder={sortOrder}
                selectedPaths={selectedPaths}
                cutPaths={cutSet}
                syncMap={syncMap}
                showParentPath={Boolean(searchQuery.trim()) || activeSection !== 'files'}
                isSearchMode={Boolean(searchQuery.trim())}
                onSort={handleSort}
                onToggleSelect={handleToggleSelect}
                onSelectAll={handleSelectAll}
                onOpenEntry={handleOpenEntry}
                onQuickMove={(entry) => setMoveCopyState({ mode: 'move', paths: [entry.path] })}
                onQuickDelete={(entry) => handleDeleteEntries([entry.path])}
                onToggleStar={async (entry) => {
                  try {
                    const res = await api.toggleStar(entry.path);
                    setEntries((prev) =>
                      prev.map((e) => (e.path === entry.path ? { ...e, starred: res.starred } : e))
                    );
                    if (activeSection === 'starred' && !res.starred) {
                      setEntries((prev) => prev.filter((e) => e.path !== entry.path));
                    }
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Failed to star', 'error');
                  }
                }}
                onOpenActionSheet={(entry) => setActionSheetEntry(entry)}
                onDropMove={(paths, dest) => handleMoveEntries(paths, dest)}
                onCreateFolderClick={() => setPromptState({ kind: 'new-folder' })}
                onUploadClick={() => fileInputRef.current?.click()}
              />
            </>
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (56px height — total mobile chrome <= 13% viewport) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
      >
        <div className="grid grid-cols-4 h-14 items-center">
          {(
            [
              { id: 'files', label: 'Files', icon: HardDrive },
              { id: 'sync', label: 'Sync', icon: Cloud, badge: syncMap?.pendingCount },
              { id: 'recent', label: 'Recent', icon: Clock },
              { id: 'trash', label: 'Trash', icon: Trash2, badge: stats?.storage.trashCount },
            ] as Array<{
              id: ActiveSection;
              label: string;
              icon: typeof HardDrive;
              badge?: number;
            }>
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeSection === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveSection(tab.id);
                  setSearchQuery('');
                }}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <div className="relative">
                  <Icon size={20} strokeWidth={active ? 2.2 : 1.75} />
                  {tab.badge !== undefined && tab.badge > 0 && (
                    <span className="absolute -top-1 -right-2.5 text-[9px] font-mono font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                      {tab.badge}
                    </span>
                  )}
                </div>
                <span className="text-[10px] font-medium tracking-tight">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* External File Drag-and-Drop Overlay */}
      {dragUploadActive && (
        <div className="fixed inset-0 z-50 bg-blue-600/15 backdrop-blur-xs flex items-center justify-center p-6 pointer-events-none">
          <div className="bg-white dark:bg-slate-900 border-2 border-dashed border-blue-600 rounded-2xl px-10 py-8 text-center shadow-xl">
            <Upload size={28} className="mx-auto text-blue-600 dark:text-blue-400 mb-2" />
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Drop files to upload to /{currentPath || 'VPS Root'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Up to 20 files at once · 25 MB per file
            </p>
          </div>
        </div>
      )}

      {/* Action Sheet (Mobile Bottom Sheet / Desktop Action Dialog) */}
      <ActionSheet
        entry={actionSheetEntry}
        onClose={() => setActionSheetEntry(null)}
        onOpen={handleOpenEntry}
        onMove={(entry) => setMoveCopyState({ mode: 'move', paths: [entry.path] })}
        onCopy={(entry) => setMoveCopyState({ mode: 'copy', paths: [entry.path] })}
        onCut={(entry) => {
          setClipboard({ mode: 'cut', paths: [entry.path] });
          notify(`Cut "${entry.name}" — open destination folder and tap Move here`, 'neutral');
        }}
        onRename={(entry) => setPromptState({ kind: 'rename', entry })}
        onToggleStar={async (entry) => {
          const res = await api.toggleStar(entry.path);
          setEntries((prev) => prev.map((e) => (e.path === entry.path ? { ...e, starred: res.starred } : e)));
          notify(res.starred ? 'Added to Starred' : 'Removed from Starred', 'neutral');
        }}
        onCompress={(entry) => setPromptState({ kind: 'compress', paths: [entry.path] })}
        onExtract={async (entry) => {
          try {
            const res = await api.extractArchive(entry.path);
            await Promise.all([loadCurrentView(), refreshMetadata()]);
            notify(`Extracted ${res.fileCount} files to /${res.extractedTo}`, 'success');
          } catch (err) {
            notify(err instanceof Error ? err.message : 'Extract failed', 'error');
          }
        }}
        onInspect={(entry) => setPreviewState({ entry, tab: 'details' })}
        onDelete={(entry) => handleDeleteEntries([entry.path])}
      />

      {/* Move / Copy Folder Picker Modal */}
      {moveCopyState && (
        <MoveCopyModal
          mode={moveCopyState.mode}
          sourcePaths={moveCopyState.paths}
          onClose={() => setMoveCopyState(null)}
          onConfirm={async (dest) => {
            if (moveCopyState.mode === 'move') {
              await handleMoveEntries(moveCopyState.paths, dest);
            } else {
              await handleCopyEntries(moveCopyState.paths, dest);
            }
          }}
        />
      )}

      {/* Lightweight Editor / Preview / Inspector Drawer */}
      {previewState && (
        <FilePreviewEditor
          entry={previewState.entry}
          initialTab={previewState.tab}
          onClose={() => setPreviewState(null)}
          onSaved={() => {
            loadCurrentView();
            refreshMetadata();
          }}
        />
      )}

      {/* Prompt Modals (New Folder, New File, Rename, Compress) */}
      {promptState?.kind === 'new-folder' && (
        <PromptModal
          title="New folder"
          description={`Create inside /${currentPath || 'VPS Root'}`}
          label="Folder name"
          placeholder="e.g. staging-configs"
          confirmLabel="Create folder"
          onClose={() => setPromptState(null)}
          onSubmit={async (name) => {
            await api.createFolder(currentPath, name);
            await Promise.all([loadCurrentView(), refreshMetadata()]);
            notify(`Created folder "${name}"`, 'success');
          }}
        />
      )}

      {promptState?.kind === 'new-file' && (
        <PromptModal
          title="New file"
          description={`Create inside /${currentPath || 'VPS Root'}`}
          label="File name"
          placeholder="e.g. Caddyfile or notes.md"
          confirmLabel="Create & edit"
          onClose={() => setPromptState(null)}
          onSubmit={async (name) => {
            const res = await api.createFile(currentPath, name, '');
            await Promise.all([loadCurrentView(), refreshMetadata()]);
            setPreviewState({ entry: res.entry, tab: 'editor' });
          }}
        />
      )}

      {promptState?.kind === 'rename' && (
        <PromptModal
          title="Rename item"
          label="New name"
          initialValue={promptState.entry.name}
          confirmLabel="Rename"
          onClose={() => setPromptState(null)}
          onSubmit={async (newName) => {
            await api.renameEntry(promptState.entry.path, newName);
            await Promise.all([loadCurrentView(), refreshMetadata()]);
            notify(`Renamed to "${newName}"`, 'success');
          }}
        />
      )}

      {promptState?.kind === 'compress' && (
        <PromptModal
          title="Compress to ZIP"
          description={`Archive ${promptState.paths.length} selected ${promptState.paths.length === 1 ? 'item' : 'items'}`}
          label="Archive file name"
          initialValue="backup-archive.zip"
          confirmLabel="Create ZIP"
          onClose={() => setPromptState(null)}
          onSubmit={async (archiveName) => {
            const dest = activeSection === 'files' ? currentPath : '';
            await api.compressEntries(promptState.paths, dest, archiveName);
            setSelectedPaths(new Set());
            await Promise.all([loadCurrentView(), refreshMetadata()]);
            notify(`Created archive "${archiveName}"`, 'success');
          }}
        />
      )}

      {/* Toast Stack with Undo support */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-18 lg:bottom-5 right-3 left-3 sm:left-auto sm:right-5 z-50 flex flex-col gap-2 sm:w-96 pointer-events-none"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`pointer-events-auto px-4 py-3 rounded-xl shadow-lg border flex items-center justify-between gap-3 text-xs font-medium ${
                toast.tone === 'error'
                  ? 'bg-red-600 text-white border-red-500'
                  : 'bg-slate-900 dark:bg-slate-800 text-white border-slate-800 dark:border-slate-700'
              }`}
            >
              <span className="truncate">{toast.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                {toast.undoAction && (
                  <button
                    type="button"
                    onClick={async () => {
                      setToasts((prev) => prev.filter((t) => t.id !== toast.id));
                      await toast.undoAction?.();
                    }}
                    className="px-2.5 py-1 rounded-md bg-white/15 hover:bg-white/25 text-white font-semibold whitespace-nowrap"
                  >
                    {toast.undoLabel || 'Undo'}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                  className="text-white/70 hover:text-white"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
