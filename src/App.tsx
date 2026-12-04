import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  Archive,
  ArrowLeft,
  ChevronRight,
  ClipboardPaste,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  FolderInput,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  Menu,
  RefreshCw,
  Scissors,
  Search,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ActionSheet } from './components/ActionSheet';
import { CloudSyncHub } from './components/CloudSyncHub';
import { CodeEditorWorkspace, type EditorTab } from './components/CodeEditorWorkspace';
import { FileBrowser } from './components/FileBrowser';
import { FilePreviewEditor } from './components/FilePreviewEditor';
import { MoveCopyModal } from './components/MoveCopyModal';
import { PromptModal } from './components/PromptModal';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { TrashView } from './components/TrashView';
import { api, setAccessToken } from './lib/api';
import { getParentPath, splitBreadcrumbs } from './lib/format';
import { detectLanguage } from './lib/syntaxHighlight';
import type {
  ActiveSection,
  ClipboardState,
  ConflictBehavior,
  FileCategory,
  FileEntry,
  FolderTreeNode,
  MountHealth,
  PrimarySyncMap,
  SortField,
  SortOrder,
  StrataConfig,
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

type ConflictPrompt = {
  message: string;
  onResolve: (choice: 'overwrite' | 'auto-rename') => Promise<void>;
};

const FOLDER_VIEW_STORAGE_KEY = 'strata_folder_view_memory_v1';

function readFolderViewMemory(): Record<string, ViewMode> {
  try {
    const raw = localStorage.getItem(FOLDER_VIEW_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, ViewMode>) : {};
  } catch {
    return {};
  }
}

function saveFolderViewMemory(key: string, mode: ViewMode): void {
  try {
    const current = readFolderViewMemory();
    current[key] = mode;
    localStorage.setItem(FOLDER_VIEW_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage quota errors
  }
}

export default function App() {
  // Persistent server-backed config & live mount health
  const [config, setConfig] = useState<StrataConfig | null>(null);
  const [mounts, setMounts] = useState<MountHealth[]>([]);

  // Theme & Accent synced from strata.config.json (plus instant sidebar toggle)
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [accentColor, setAccentColor] = useState<string>('#2563eb');

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.style.setProperty('--strata-accent', accentColor);
  }, [accentColor]);

  // Auth gate state (env-token or scrypt Password/PIN lock)
  const [authLocked, setAuthLocked] = useState(false);
  const [authMode, setAuthMode] = useState<'env-token' | 'password' | 'none'>('none');
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Navigation & browsing state
  const [activeSection, setActiveSection] = useState<ActiveSection>('files');
  const [activeLocationId, setActiveLocationId] = useState<string>('');
  const [currentPath, setCurrentPath] = useState<string>('');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc');
  const [showHiddenOverride, setShowHiddenOverride] = useState<boolean | null>(null);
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
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());

  // Modals & sheets
  const [actionSheetEntry, setActionSheetEntry] = useState<FileEntry | null>(null);
  const [previewState, setPreviewState] = useState<{ entry: FileEntry; tab: 'editor' | 'details' } | null>(null);
  const [moveCopyState, setMoveCopyState] = useState<{
    mode: 'move' | 'copy';
    sourceLocationId: string;
    paths: string[];
  } | null>(null);
  const [promptState, setPromptState] = useState<PromptState | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  // Multi-file IDE tabs state (preserved while browsing folders)
  const [editorTabs, setEditorTabs] = useState<EditorTab[]>([]);
  const [activeEditorTabKey, setActiveEditorTabKey] = useState<string | null>(null);
  const editorTabsRef = useRef<EditorTab[]>([]);
  editorTabsRef.current = editorTabs;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const locations = config?.locations ?? [];
  const activeLocation = useMemo(
    () => locations.find((l) => l.id === activeLocationId) ?? locations[0] ?? null,
    [locations, activeLocationId]
  );

  const effectiveShowHidden = showHiddenOverride ?? config?.interface.showHiddenFiles ?? false;
  const humanReadableSizes = config?.interface.humanReadableSizes ?? true;
  const timeFormat = config?.interface.timeFormat ?? '24h';
  const timestampStyle = config?.interface.timestampStyle ?? 'relative';
  const foldersFirst = config?.interface.foldersFirst ?? true;
  const isReadOnlyLocation = activeSection === 'files' && Boolean(activeLocation?.readOnly);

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

  const applyConfigToUi = useCallback((nextCfg: StrataConfig, isInitial: boolean = false) => {
    setConfig(nextCfg);
    setDarkMode(nextCfg.interface.theme === 'dark');
    setAccentColor(nextCfg.interface.accentColor || '#2563eb');
    setShowHiddenOverride(null);

    if (isInitial) {
      setViewMode(nextCfg.interface.defaultViewMode);
      setSortField(nextCfg.interface.defaultSortField);
      setSortOrder(nextCfg.interface.defaultSortOrder);
    }

    setActiveLocationId((prev) => {
      if (prev && nextCfg.locations.some((l) => l.id === prev)) return prev;
      return nextCfg.locations[0]?.id ?? '';
    });
  }, []);

  const loadSettingsAndStats = useCallback(
    async (isInitial: boolean = false) => {
      try {
        const [settingsRes, statsRes] = await Promise.all([api.getSettings(), api.getSystemStats()]);
        applyConfigToUi(settingsRes.config, isInitial);
        setMounts(settingsRes.mounts);
        setStats(statsRes);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 401 || status === 403) {
          setAuthLocked(true);
        }
      }
    },
    [applyConfigToUi]
  );

  const refreshTreeAndStats = useCallback(
    async (locId?: string) => {
      const targetLoc = locId || activeLocation?.id;
      try {
        const [treeRes, statsRes] = await Promise.all([
          targetLoc ? api.getFolderTree(targetLoc) : Promise.resolve({ tree: null }),
          api.getSystemStats(),
        ]);
        if (treeRes.tree) setFolderTree(treeRes.tree);
        setStats(statsRes);
        setMounts(statsRes.mounts);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 401 || status === 403) setAuthLocked(true);
      }
    },
    [activeLocation?.id]
  );

  // Sync per-folder view memory when navigating folders
  useEffect(() => {
    if (!config || activeSection !== 'files' || !activeLocation) return;
    if (config.interface.rememberFolderView) {
      const mem = readFolderViewMemory();
      const key = `${activeLocation.id}::${currentPath}`;
      setViewMode(mem[key] ?? config.interface.defaultViewMode);
    }
  }, [config, activeSection, activeLocation, currentPath]);

  const handleSetViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    if (config?.interface.rememberFolderView && activeLocation && activeSection === 'files') {
      saveFolderViewMemory(`${activeLocation.id}::${currentPath}`, mode);
    }
  };

  const loadCurrentView = useCallback(async () => {
    if (activeSection === 'settings' || activeSection === 'sync' || activeSection === 'editor') {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (activeSection === 'trash') {
        const res = await api.listTrash();
        setTrashItems(res.items);
      } else if (searchQuery.trim()) {
        const res = await api.searchFiles(searchQuery.trim(), categoryFilter, activeLocation?.id);
        setEntries(res.entries);
      } else if (activeSection === 'starred') {
        const res = await api.listStarred();
        setEntries(res.entries);
        setSyncMap(res.syncMap);
      } else if (activeSection === 'recent') {
        const res = await api.listRecent();
        setEntries(res.entries);
        setSyncMap(res.syncMap);
      } else if (activeLocation) {
        const res = await api.listFiles(currentPath, activeLocation.id, effectiveShowHidden);
        setEntries(res.entries);
        setSyncMap(res.syncMap);
      }
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        setAuthLocked(true);
      } else {
        setEntries([]);
        notify(err instanceof Error ? err.message : 'Failed to load files', 'error');
      }
    } finally {
      setLoading(false);
    }
  }, [activeSection, activeLocation, currentPath, searchQuery, categoryFilter, effectiveShowHidden, notify]);

  // Startup auth & settings check
  useEffect(() => {
    api
      .getAuthStatus()
      .then((res) => {
        setAuthMode(res.authMode);
        setDarkMode(res.theme === 'dark');
        if (res.accentColor) setAccentColor(res.accentColor);
        if (res.authRequired) {
          setAuthLocked(true);
        } else {
          loadSettingsAndStats(true);
        }
      })
      .catch(() => {
        loadSettingsAndStats(true);
      });
  }, [loadSettingsAndStats]);

  useEffect(() => {
    if (!authLocked && config) {
      loadCurrentView();
    }
  }, [authLocked, config, loadCurrentView]);

  useEffect(() => {
    if (!authLocked && activeLocation?.id) {
      refreshTreeAndStats(activeLocation.id);
    }
  }, [authLocked, activeLocation?.id, refreshTreeAndStats]);

  useEffect(() => {
    setSelectedPaths(new Set());
    setLastSelectedPath(null);
  }, [activeSection, activeLocationId, currentPath]);

  const sortedEntries = useMemo(() => {
    let list = entries;
    if (!searchQuery.trim() && categoryFilter !== 'all') {
      list = list.filter((e) => e.category === categoryFilter);
    }

    const sorted = [...list].sort((a, b) => {
      if (foldersFirst && activeSection === 'files' && !searchQuery.trim() && a.isDirectory !== b.isDirectory) {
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
  }, [entries, categoryFilter, searchQuery, sortField, sortOrder, activeSection, foldersFirst]);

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

  // Keep open editor tabs in sync with live location Read-Only locks & labels
  useEffect(() => {
    if (locations.length === 0) return;
    setEditorTabs((prev) =>
      prev.map((tab) => {
        const loc = locations.find((l) => l.id === tab.entry.locationId);
        if (!loc) return tab;
        if (tab.readOnly === loc.readOnly && tab.locationLabel === loc.label) return tab;
        return { ...tab, readOnly: loc.readOnly, locationLabel: loc.label };
      })
    );
  }, [locations]);

  const openInEditor = useCallback(
    async (entry: FileEntry) => {
      const key = `${entry.locationId}:${entry.path}`;
      const existing = editorTabsRef.current.find((t) => t.key === key);
      if (existing) {
        setActiveEditorTabKey(key);
        setActiveSection('editor');
        return;
      }

      const loc = locations.find((l) => l.id === entry.locationId);
      const newTab: EditorTab = {
        key,
        entry,
        readOnly: Boolean(loc?.readOnly),
        locationLabel: loc?.label || activeLocation?.label || 'Location',
        content: '',
        originalContent: '',
        sha256: null,
        language: detectLanguage(entry.name),
        loading: true,
        saving: false,
        error: null,
        savedFlash: false,
        history: [{ content: '', selStart: 0, selEnd: 0 }],
        historyIndex: 0,
        selStart: 0,
        selEnd: 0,
        scrollTop: 0,
        scrollLeft: 0,
      };

      setEditorTabs((prev) => [...prev, newTab]);
      setActiveEditorTabKey(key);
      setActiveSection('editor');

      try {
        const res = await api.readFileContent(entry.path, entry.locationId);
        setEditorTabs((prev) =>
          prev.map((t) =>
            t.key === key
              ? {
                  ...t,
                  entry: res.entry,
                  content: res.content,
                  originalContent: res.content,
                  sha256: res.sha256,
                  loading: false,
                  error: null,
                  history: [{ content: res.content, selStart: 0, selEnd: 0 }],
                  historyIndex: 0,
                }
              : t
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to read file';
        setEditorTabs((prev) =>
          prev.map((t) => (t.key === key ? { ...t, loading: false, error: msg } : t))
        );
      }
    },
    [locations, activeLocation?.label]
  );

  const handleUpdateEditorTab = useCallback((key: string, updater: (tab: EditorTab) => EditorTab) => {
    setEditorTabs((prev) => prev.map((t) => (t.key === key ? updater(t) : t)));
  }, []);

  const handleCloseEditorTab = useCallback((key: string) => {
    setEditorTabs((prev) => {
      const idx = prev.findIndex((t) => t.key === key);
      if (idx === -1) return prev;
      const next = prev.filter((t) => t.key !== key);
      setActiveEditorTabKey((curr) => {
        if (curr !== key) return curr;
        if (next.length === 0) return null;
        return next[Math.min(idx, next.length - 1)].key;
      });
      return next;
    });
  }, []);

  const handleSaveEditorTab = useCallback(
    async (key: string): Promise<boolean> => {
      const tab = editorTabsRef.current.find((t) => t.key === key);
      if (!tab || tab.loading || tab.saving) return false;
      if (tab.readOnly) {
        notify(`"${tab.locationLabel}" is locked in Read-Only mode.`, 'error');
        return false;
      }
      if (tab.content === tab.originalContent) return true;

      setEditorTabs((prev) => prev.map((t) => (t.key === key ? { ...t, saving: true, error: null } : t)));
      try {
        const res = await api.saveFileContent(tab.entry.path, tab.content, tab.entry.locationId);
        setEditorTabs((prev) =>
          prev.map((t) =>
            t.key === key
              ? {
                  ...t,
                  entry: res.entry,
                  originalContent: tab.content,
                  sha256: res.sha256,
                  saving: false,
                  savedFlash: true,
                  error: null,
                }
              : t
          )
        );
        setTimeout(() => {
          setEditorTabs((prev) => prev.map((t) => (t.key === key ? { ...t, savedFlash: false } : t)));
        }, 2000);
        refreshTreeAndStats();
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed';
        setEditorTabs((prev) => prev.map((t) => (t.key === key ? { ...t, saving: false, error: msg } : t)));
        notify(msg, 'error');
        return false;
      }
    },
    [notify, refreshTreeAndStats]
  );

  const handleSaveAllEditorTabs = useCallback(async () => {
    const dirty = editorTabsRef.current.filter((t) => !t.readOnly && t.content !== t.originalContent);
    if (dirty.length === 0) return;
    let saved = 0;
    for (const tab of dirty) {
      const ok = await handleSaveEditorTab(tab.key);
      if (ok) saved++;
    }
    if (saved > 0) {
      notify(`Saved ${saved} ${saved === 1 ? 'file' : 'files'}`, 'success');
    }
  }, [handleSaveEditorTab, notify]);

  const handleOpenEntry = (entry: FileEntry) => {
    if (entry.isDirectory) {
      setActiveSection('files');
      setActiveLocationId(entry.locationId);
      setSearchQuery('');
      setCategoryFilter('all');
      setCurrentPath(entry.path);
    } else if (entry.isTextEditable) {
      openInEditor(entry);
    } else {
      setPreviewState({
        entry,
        tab: entry.isPreviewImage ? 'editor' : 'details',
      });
    }
  };

  const handleMoveEntries = useCallback(
    async (
      paths: string[],
      destLocationId: string,
      destination: string,
      sourceLocationId?: string,
      conflictOverride?: ConflictBehavior
    ) => {
      const srcLocId = sourceLocationId ?? activeLocation?.id ?? '';
      try {
        const res = await api.moveEntries(paths, destination, {
          sourceLocationId: srcLocId,
          destLocationId,
          conflictBehavior: conflictOverride,
        });
        setSelectedPaths(new Set());
        setClipboard((prev) => (prev?.mode === 'cut' ? null : prev));
        await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
        if (res.moved.length > 0) {
          const destLabel = locations.find((l) => l.id === destLocationId)?.label || 'folder';
          notify(
            `Moved ${res.moved.length} ${res.moved.length === 1 ? 'item' : 'items'} to ${destLabel}: /${destination || ''}`,
            'success'
          );
        }
      } catch (err) {
        if ((err as { conflict?: boolean })?.conflict) {
          setConflictPrompt({
            message: err instanceof Error ? err.message : 'Item already exists at destination.',
            onResolve: async (choice) => {
              await handleMoveEntries(paths, destLocationId, destination, srcLocId, choice);
            },
          });
          return;
        }
        throw err;
      }
    },
    [activeLocation?.id, locations, loadCurrentView, refreshTreeAndStats, notify]
  );

  const handleCopyEntries = useCallback(
    async (
      paths: string[],
      destLocationId: string,
      destination: string,
      sourceLocationId?: string,
      conflictOverride?: ConflictBehavior
    ) => {
      const srcLocId = sourceLocationId ?? activeLocation?.id ?? '';
      try {
        const res = await api.copyEntries(paths, destination, {
          sourceLocationId: srcLocId,
          destLocationId,
          conflictBehavior: conflictOverride,
        });
        setSelectedPaths(new Set());
        await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
        if (res.copied.length > 0) {
          const destLabel = locations.find((l) => l.id === destLocationId)?.label || 'folder';
          notify(
            `Copied ${res.copied.length} ${res.copied.length === 1 ? 'item' : 'items'} to ${destLabel}: /${destination || ''}`,
            'success'
          );
        }
      } catch (err) {
        if ((err as { conflict?: boolean })?.conflict) {
          setConflictPrompt({
            message: err instanceof Error ? err.message : 'Item already exists at destination.',
            onResolve: async (choice) => {
              await handleCopyEntries(paths, destLocationId, destination, srcLocId, choice);
            },
          });
          return;
        }
        throw err;
      }
    },
    [activeLocation?.id, locations, loadCurrentView, refreshTreeAndStats, notify]
  );

  const handleDeleteEntries = useCallback(
    async (paths: string[], locationIdOverride?: string) => {
      if (paths.length === 0) return;

      // Group paths by their owning locationId so deletes from Recent/Starred or mixed views always target the right mount
      const grouped = new Map<string, string[]>();
      if (locationIdOverride) {
        grouped.set(locationIdOverride, paths);
      } else {
        for (const p of paths) {
          const match = entries.find((e) => e.path === p);
          const locId = match?.locationId ?? activeLocation?.id ?? '';
          if (!locId) continue;
          const bucket = grouped.get(locId) ?? [];
          bucket.push(p);
          grouped.set(locId, bucket);
        }
      }

      if (grouped.size === 0) return;

      const keysToMark: string[] = [];
      for (const [locId, locPaths] of grouped.entries()) {
        for (const p of locPaths) keysToMark.push(`${locId}:${p}`);
      }

      setDeletingKeys((prev) => {
        const next = new Set(prev);
        for (const k of keysToMark) next.add(k);
        return next;
      });

      try {
        const allTrashedIds: string[] = [];
        const allDirectDeleted: string[] = [];

        for (const [locId, locPaths] of grouped.entries()) {
          const res = await api.deleteEntries(locPaths, locId);
          for (const item of res.trashed) allTrashedIds.push(item.id);
          for (const rel of res.deletedDirectly) allDirectDeleted.push(rel);
        }

        setSelectedPaths(new Set());
        setPreviewState((prev) => {
          if (!prev) return null;
          const prevKey = `${prev.entry.locationId}:${prev.entry.path}`;
          return keysToMark.includes(prevKey) ? null : prev;
        });
        setEditorTabs((prev) => prev.filter((t) => !keysToMark.includes(t.key)));

        await Promise.all([loadCurrentView(), refreshTreeAndStats()]);

        if (allTrashedIds.length > 0) {
          notify(
            `Moved ${allTrashedIds.length} ${allTrashedIds.length === 1 ? 'item' : 'items'} to Trash`,
            'neutral',
            {
              label: 'Undo',
              action: async () => {
                await api.restoreTrash(allTrashedIds);
                await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
                notify('Restored from Trash', 'success');
              },
            }
          );
        } else if (allDirectDeleted.length > 0) {
          notify(
            `Deleted ${allDirectDeleted.length} ${allDirectDeleted.length === 1 ? 'item' : 'items'} directly (Trash disabled for this mount)`,
            'neutral'
          );
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Delete failed', 'error');
      } finally {
        setDeletingKeys((prev) => {
          const next = new Set(prev);
          for (const k of keysToMark) next.delete(k);
          return next;
        });
      }
    },
    [entries, activeLocation?.id, loadCurrentView, refreshTreeAndStats, notify]
  );

  const handlePasteHere = useCallback(async () => {
    if (!clipboard || activeSection !== 'files' || !activeLocation) return;
    if (activeLocation.readOnly) {
      notify(`"${activeLocation.label}" is Read-Only.`, 'error');
      return;
    }
    try {
      if (clipboard.mode === 'cut') {
        await handleMoveEntries(clipboard.paths, activeLocation.id, currentPath, clipboard.sourceLocationId);
      } else {
        await handleCopyEntries(clipboard.paths, activeLocation.id, currentPath, clipboard.sourceLocationId);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Paste failed', 'error');
    }
  }, [clipboard, activeSection, activeLocation, currentPath, handleMoveEntries, handleCopyEntries, notify]);

  const handleUploadFiles = useCallback(
    async (files: File[], conflictOverride?: ConflictBehavior) => {
      if (files.length === 0 || !activeLocation) return;
      if (activeLocation.readOnly) {
        notify(`Uploads are disabled on Read-Only location "${activeLocation.label}".`, 'error');
        return;
      }
      const targetDir = activeSection === 'files' ? currentPath : '';
      setUploadProgress(5);
      try {
        const res = await api.uploadFiles(targetDir, files, {
          locationId: activeLocation.id,
          chunkSizeMb: config?.transfers.chunkSizeMb ?? 10,
          conflictBehavior: conflictOverride,
          onProgress: (pct) => setUploadProgress(pct),
        });
        notify(`Uploaded ${res.uploaded.length} ${res.uploaded.length === 1 ? 'file' : 'files'}`, 'success');
        await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
      } catch (err) {
        if ((err as { conflict?: boolean })?.conflict) {
          setConflictPrompt({
            message: err instanceof Error ? err.message : 'A file with that name already exists.',
            onResolve: async (choice) => {
              await handleUploadFiles(files, choice);
            },
          });
        } else {
          notify(err instanceof Error ? err.message : 'Upload failed', 'error');
        }
      } finally {
        setTimeout(() => setUploadProgress(null), 400);
      }
    },
    [activeSection, activeLocation, currentPath, config?.transfers.chunkSizeMb, loadCurrentView, refreshTreeAndStats, notify]
  );

  const handleQuickCloudSync = async () => {
    if (!syncMap?.remoteId || quickSyncing) return;
    setQuickSyncing(true);
    try {
      const res = await api.runSync(syncMap.remoteId);
      notify(res.historyEntry.message, 'success');
      await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cloud sync failed', 'error');
    } finally {
      setQuickSyncing(false);
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (previewState || promptState || moveCopyState || actionSheetEntry || conflictPrompt) return;
      if (
        activeSection === 'editor' ||
        activeSection === 'sync' ||
        activeSection === 'trash' ||
        activeSection === 'settings'
      ) {
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      const selArr = Array.from(selectedPaths);
      const srcLocId = activeLocation?.id || '';

      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedPaths(new Set(sortedEntries.map((x) => x.path)));
      } else if (mod && e.key.toLowerCase() === 'x' && selArr.length > 0 && !isReadOnlyLocation) {
        e.preventDefault();
        setClipboard({ mode: 'cut', sourceLocationId: srcLocId, paths: selArr });
        notify(`Cut ${selArr.length} ${selArr.length === 1 ? 'item' : 'items'} — navigate and press Paste`, 'neutral');
      } else if (mod && e.key.toLowerCase() === 'c' && selArr.length > 0) {
        e.preventDefault();
        setClipboard({ mode: 'copy', sourceLocationId: srcLocId, paths: selArr });
        notify(`Copied ${selArr.length} ${selArr.length === 1 ? 'item' : 'items'} to clipboard`, 'neutral');
      } else if (mod && e.key.toLowerCase() === 'v' && clipboard && activeSection === 'files' && !isReadOnlyLocation) {
        e.preventDefault();
        handlePasteHere();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selArr.length > 0 && !isReadOnlyLocation) {
        e.preventDefault();
        handleDeleteEntries(selArr);
      } else if (e.key === 'F2' && selArr.length === 1 && !isReadOnlyLocation) {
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
    activeLocation?.id,
    isReadOnlyLocation,
    previewState,
    promptState,
    moveCopyState,
    actionSheetEntry,
    conflictPrompt,
    handleDeleteEntries,
    handlePasteHere,
    notify,
  ]);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const res = await api.login(passwordInput);
      if (res.token) setAccessToken(res.token);
      setAuthLocked(false);
      setPasswordInput('');
      await loadSettingsAndStats(true);
    } catch (err) {
      setAccessToken(null);
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    }
  };

  const handleLockWorkspace = async () => {
    await api.logout().catch(() => {});
    setAccessToken(null);
    setAuthLocked(true);
  };

  if (authLocked) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50 dark:bg-slate-950">
        <form
          onSubmit={handleUnlockSubmit}
          className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg accent-soft accent-text flex items-center justify-center">
              <Lock size={18} />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 dark:text-slate-100">Strata VPS Access</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {authMode === 'env-token'
                  ? 'Enter your server access token'
                  : 'Enter your Strata Password or PIN'}
              </p>
            </div>
          </div>
          <input
            type="password"
            autoFocus
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder={authMode === 'env-token' ? 'STRATA_ACCESS_TOKEN' : 'Password or PIN'}
            className="w-full h-11 px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          {authError && <p className="text-xs text-red-600 dark:text-red-400">{authError}</p>}
          <button
            type="submit"
            className="w-full h-11 rounded-lg accent-bg text-white text-sm font-medium transition-colors"
          >
            Unlock workspace
          </button>
        </form>
      </div>
    );
  }

  const breadcrumbs = splitBreadcrumbs(currentPath, activeLocation?.label || 'Location');
  const selectedArr = Array.from(selectedPaths);
  const cutSet = new Set(
    clipboard?.mode === 'cut' && clipboard.sourceLocationId === activeLocation?.id ? clipboard.paths : []
  );

  const sectionTitle =
    activeSection === 'files'
      ? breadcrumbs[breadcrumbs.length - 1]?.label || activeLocation?.label || 'Files'
      : activeSection === 'editor'
        ? 'Editor'
        : activeSection === 'recent'
          ? 'Recent Files'
          : activeSection === 'starred'
            ? 'Starred'
            : activeSection === 'sync'
              ? 'Cloud Sync'
              : activeSection === 'settings'
                ? 'Settings'
                : 'Trash';

  return (
    <div
      className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
      onDragEnter={(e) => {
        if (!isReadOnlyLocation && activeSection === 'files' && e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current++;
          setDragUploadActive(true);
        }
      }}
      onDragOver={(e) => {
        if (!isReadOnlyLocation && activeSection === 'files' && e.dataTransfer.types.includes('Files')) {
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
          if (isReadOnlyLocation || activeSection !== 'files') return;
          const dropped = Array.from(e.dataTransfer.files);
          if (dropped.length > 0) handleUploadFiles(dropped);
        }
      }}
    >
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

      <Sidebar
        activeSection={activeSection}
        activeLocationId={activeLocation?.id || ''}
        currentPath={currentPath}
        locations={locations}
        folderTree={folderTree}
        mounts={mounts}
        stats={stats}
        pendingSyncCount={syncMap?.pendingCount ?? 0}
        openEditorTabsCount={editorTabs.length}
        darkMode={darkMode}
        humanReadableSizes={humanReadableSizes}
        onToggleDark={() => setDarkMode((d) => !d)}
        onNavigateSection={(sec) => {
          setActiveSection(sec);
          setSearchQuery('');
        }}
        onSelectLocation={(locId, path = '') => {
          setActiveSection('files');
          setActiveLocationId(locId);
          setCurrentPath(path);
          setSearchQuery('');
        }}
        onDropPathsToLocation={(paths, destLocId, destFolder) =>
          handleMoveEntries(paths, destLocId, destFolder, activeLocation?.id)
        }
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-6">
        {/* Sticky Top Bar (52px mobile / 56px desktop) */}
        <header className="sticky top-0 z-30 h-[52px] lg:h-14 px-3 lg:px-6 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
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

            <h1 className="lg:hidden text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {sectionTitle}
            </h1>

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
                          if (isReadOnlyLocation || !e.dataTransfer.types.includes('application/x-strata-paths')) return;
                          e.preventDefault();
                          setBreadcrumbDropTarget(crumb.path);
                        }}
                        onDragLeave={() => setBreadcrumbDropTarget(null)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setBreadcrumbDropTarget(null);
                          if (isReadOnlyLocation || !activeLocation) return;
                          const raw = e.dataTransfer.getData('application/x-strata-paths');
                          if (!raw) return;
                          try {
                            const paths = JSON.parse(raw) as string[];
                            if (paths.length > 0) handleMoveEntries(paths, activeLocation.id, crumb.path, activeLocation.id);
                          } catch {
                            // ignore
                          }
                        }}
                        className={`px-2 py-1 rounded-md text-sm whitespace-nowrap transition-colors ${
                          isDrop
                            ? 'accent-soft accent-text ring-1 accent-border'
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
              {activeSection === 'files' && activeLocation && (
                <span className="ml-2 font-mono text-xs text-slate-400 dark:text-slate-500 truncate hidden xl:inline">
                  {activeLocation.path}
                </span>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeSection !== 'editor' &&
              activeSection !== 'sync' &&
              activeSection !== 'trash' &&
              activeSection !== 'settings' && (
              <div className="hidden md:flex items-center relative w-56 lg:w-64">
                <Search size={15} className="absolute left-3 text-slate-400 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Search ${activeLocation?.label || 'files'}...`}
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

            {config?.security.passwordEnabled && !config.security.envTokenActive && (
              <button
                type="button"
                onClick={handleLockWorkspace}
                title="Lock Strata session"
                aria-label="Lock workspace"
                className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <LogOut size={15} />
              </button>
            )}

            {activeSection !== 'editor' &&
              activeSection !== 'sync' &&
              activeSection !== 'settings' &&
              !isReadOnlyLocation && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[38px] px-3.5 rounded-lg accent-bg text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shrink-0"
              >
                <Upload size={14} />
                <span>Upload</span>
              </button>
            )}
          </div>
        </header>

        {uploadProgress !== null && (
          <div className="h-1 bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div className="h-full accent-bg transition-all duration-150" style={{ width: `${uploadProgress}%` }} />
          </div>
        )}

        <main
          className={
            activeSection === 'editor'
              ? 'flex-1 p-2 sm:p-4 max-w-[1600px] w-full mx-auto'
              : 'flex-1 p-3 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto space-y-4'
          }
        >
          {/* Read-Only Location Notice */}
          {isReadOnlyLocation && activeLocation && (
            <div className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-2 font-medium">
                <Lock size={14} className="text-slate-400" />
                <span>
                  <strong>{activeLocation.label}</strong> is locked in Read-Only mode. Uploading, editing, moving, and deleting are disabled.
                </span>
              </span>
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className="text-xs font-medium accent-text hover:underline whitespace-nowrap shrink-0"
              >
                Mount settings
              </button>
            </div>
          )}

          {/* Persistent Clipboard Paste Banner */}
          {clipboard && activeSection === 'files' && !isReadOnlyLocation && (
            <div className="px-4 py-2.5 rounded-xl accent-soft border accent-border flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-medium accent-text">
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
                  className="min-h-[34px] px-3 rounded-lg accent-bg text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ClipboardPaste size={13} />
                  {clipboard.mode === 'cut' ? 'Move here' : 'Paste here'}
                </button>
                <button
                  type="button"
                  onClick={() => setClipboard(null)}
                  className="min-h-[34px] px-2.5 rounded-lg text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {activeSection === 'editor' ? (
            <CodeEditorWorkspace
              tabs={editorTabs}
              activeTabKey={activeEditorTabKey}
              activeLocationId={activeLocation?.id || ''}
              activeLocationLabel={activeLocation?.label || 'VPS Workspace'}
              humanReadableSizes={humanReadableSizes}
              onSelectTab={(key) => setActiveEditorTabKey(key)}
              onCloseTab={handleCloseEditorTab}
              onUpdateTab={handleUpdateEditorTab}
              onSaveTab={handleSaveEditorTab}
              onSaveAll={handleSaveAllEditorTabs}
              onOpenEntryInTab={openInEditor}
              onInspectEntry={(entry) => setPreviewState({ entry, tab: 'details' })}
              onBackToFiles={() => setActiveSection('files')}
              onNewFileClick={() => setPromptState({ kind: 'new-file' })}
            />
          ) : activeSection === 'settings' && config ? (
            <SettingsView
              config={config}
              mounts={mounts}
              onSaved={(nextCfg, nextMounts) => {
                applyConfigToUi(nextCfg, false);
                setMounts(nextMounts);
                setSortField(nextCfg.interface.defaultSortField);
                setSortOrder(nextCfg.interface.defaultSortOrder);
                setViewMode(nextCfg.interface.defaultViewMode);
                refreshTreeAndStats(nextCfg.locations[0]?.id);
              }}
              onRefreshMounts={async () => {
                const res = await api.getSettings();
                setMounts(res.mounts);
              }}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : activeSection === 'sync' ? (
            <CloudSyncHub
              onSyncCompleted={() => {
                refreshTreeAndStats();
                loadCurrentView();
              }}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : activeSection === 'trash' ? (
            <TrashView
              items={trashItems}
              loading={loading}
              humanReadableSizes={humanReadableSizes}
              onRestore={async (ids) => {
                try {
                  await api.restoreTrash(ids);
                  await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
                  notify('Restored from Trash', 'success');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Restore failed', 'error');
                }
              }}
              onDeletePermanent={async (ids) => {
                try {
                  await api.deleteTrashPermanently(ids);
                  await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
                  notify('Permanently deleted', 'neutral');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Permanent delete failed', 'error');
                }
              }}
              onEmptyTrash={async () => {
                try {
                  await api.emptyTrash();
                  await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
                  notify('Trash emptied', 'neutral');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Failed to empty Trash', 'error');
                }
              }}
            />
          ) : (
            <>
              {/* Workspace Action Toolbar */}
              <div className="flex flex-col gap-3">
                <div className="md:hidden relative">
                  <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={`Search ${activeLocation?.label || 'files'}...`}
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

                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {activeSection === 'files' && !isReadOnlyLocation && (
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

                  <div className="flex items-center gap-2">
                    {activeSection === 'files' && (
                      <button
                        type="button"
                        onClick={() => setShowHiddenOverride((v) => !(v ?? config?.interface.showHiddenFiles ?? false))}
                        title={effectiveShowHidden ? 'Hide dotfiles' : 'Show hidden dotfiles'}
                        className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                          effectiveShowHidden
                            ? 'accent-border accent-soft accent-text'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {effectiveShowHidden ? <Eye size={14} /> : <EyeOff size={14} />}
                        <span className="hidden sm:inline">Dotfiles</span>
                      </button>
                    )}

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

                    {/* View mode: Standard List / Compact Table / Grid */}
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
                      <button
                        type="button"
                        aria-label="List view"
                        title="Standard list"
                        onClick={() => handleSetViewMode('list')}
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
                        aria-label="Compact table view"
                        title="Compact table"
                        onClick={() => handleSetViewMode('compact')}
                        className={`min-h-[34px] min-w-[34px] rounded-md flex items-center justify-center transition-colors ${
                          viewMode === 'compact'
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        <AlignJustify size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label="Grid view"
                        title="Grid view"
                        onClick={() => handleSetViewMode('grid')}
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

              {/* Contextual Multi-Select Action Bar */}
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
                    {!isReadOnlyLocation && (
                      <button
                        type="button"
                        onClick={() =>
                          setMoveCopyState({
                            mode: 'move',
                            sourceLocationId: activeLocation?.id || '',
                            paths: selectedArr,
                          })
                        }
                        className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <FolderInput size={14} />
                        Move
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setMoveCopyState({
                          mode: 'copy',
                          sourceLocationId: activeLocation?.id || '',
                          paths: selectedArr,
                        })
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Copy size={14} />
                      Copy
                    </button>
                    {!isReadOnlyLocation && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setClipboard({
                              mode: 'cut',
                              sourceLocationId: activeLocation?.id || '',
                              paths: selectedArr,
                            });
                            setSelectedPaths(new Set());
                            notify(`Cut ${selectedArr.length} items — open destination and click Move here`, 'neutral');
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
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        api.downloadBatch(selectedArr, activeLocation?.id).catch((err) => notify(err.message, 'error'))
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download size={14} />
                      Download
                    </button>
                    {!isReadOnlyLocation && (
                      <button
                        type="button"
                        onClick={() => handleDeleteEntries(selectedArr)}
                        className="min-h-[36px] px-3 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Trash2 size={14} />
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              )}

              <FileBrowser
                entries={sortedEntries}
                loading={loading}
                viewMode={viewMode}
                sortField={sortField}
                sortOrder={sortOrder}
                selectedPaths={selectedPaths}
                cutPaths={cutSet}
                deletingKeys={deletingKeys}
                syncMap={syncMap}
                readOnly={isReadOnlyLocation}
                humanReadableSizes={humanReadableSizes}
                timeFormat={timeFormat}
                timestampStyle={timestampStyle}
                showParentPath={Boolean(searchQuery.trim()) || activeSection !== 'files'}
                isSearchMode={Boolean(searchQuery.trim())}
                onSort={handleSort}
                onToggleSelect={handleToggleSelect}
                onSelectAll={handleSelectAll}
                onOpenEntry={handleOpenEntry}
                onQuickMove={(entry) =>
                  setMoveCopyState({ mode: 'move', sourceLocationId: entry.locationId, paths: [entry.path] })
                }
                onQuickDelete={(entry) => handleDeleteEntries([entry.path], entry.locationId)}
                onToggleStar={async (entry) => {
                  try {
                    const res = await api.toggleStar(entry.path, entry.locationId);
                    setEntries((prev) =>
                      prev.map((e) =>
                        e.path === entry.path && e.locationId === entry.locationId
                          ? { ...e, starred: res.starred }
                          : e
                      )
                    );
                    if (activeSection === 'starred' && !res.starred) {
                      setEntries((prev) => prev.filter((e) => e.path !== entry.path));
                    }
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Failed to star', 'error');
                  }
                }}
                onOpenActionSheet={(entry) => setActionSheetEntry(entry)}
                onDropMove={(paths, dest) => {
                  if (activeLocation) handleMoveEntries(paths, activeLocation.id, dest, activeLocation.id);
                }}
                onCreateFolderClick={() => setPromptState({ kind: 'new-folder' })}
                onUploadClick={() => fileInputRef.current?.click()}
              />
            </>
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (56px height) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
      >
        <div className="grid grid-cols-5 h-14 items-center">
          {(
            [
              { id: 'files', label: 'Files', icon: HardDrive },
              { id: 'editor', label: 'Editor', icon: FileCode2, badge: editorTabs.length },
              { id: 'sync', label: 'Sync', icon: Cloud, badge: syncMap?.pendingCount },
              { id: 'trash', label: 'Trash', icon: Trash2, badge: stats?.trash.trashCount },
              { id: 'settings', label: 'Settings', icon: Settings },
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
                  active ? 'accent-text' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <div className="relative">
                  <Icon size={20} strokeWidth={active ? 2.2 : 1.75} />
                  {tab.badge !== undefined && tab.badge > 0 && (
                    <span className="absolute -top-1 -right-2.5 text-[9px] font-mono font-semibold accent-text tabular-nums">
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
          <div className="bg-white dark:bg-slate-900 border-2 border-dashed accent-border rounded-2xl px-10 py-8 text-center shadow-xl">
            <Upload size={28} className="mx-auto accent-text mb-2" />
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Drop files to upload to {activeLocation?.label}: /{currentPath || ''}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Chunk size {config?.transfers.chunkSizeMb ?? 10} MB · Max{' '}
              {config?.transfers.maxFileSizeMb ? `${config.transfers.maxFileSizeMb} MB` : 'Unlimited'}
            </p>
          </div>
        </div>
      )}

      {/* Action Sheet */}
      <ActionSheet
        entry={actionSheetEntry}
        readOnly={
          actionSheetEntry
            ? Boolean(locations.find((l) => l.id === actionSheetEntry.locationId)?.readOnly)
            : isReadOnlyLocation
        }
        trashEnabled={
          actionSheetEntry
            ? locations.find((l) => l.id === actionSheetEntry.locationId)?.trashEnabled !== false
            : true
        }
        humanReadableSizes={humanReadableSizes}
        onClose={() => setActionSheetEntry(null)}
        onOpen={handleOpenEntry}
        onMove={(entry) =>
          setMoveCopyState({ mode: 'move', sourceLocationId: entry.locationId, paths: [entry.path] })
        }
        onCopy={(entry) =>
          setMoveCopyState({ mode: 'copy', sourceLocationId: entry.locationId, paths: [entry.path] })
        }
        onCut={(entry) => {
          setClipboard({ mode: 'cut', sourceLocationId: entry.locationId, paths: [entry.path] });
          notify(`Cut "${entry.name}" — open destination folder and click Move here`, 'neutral');
        }}
        onRename={(entry) => setPromptState({ kind: 'rename', entry })}
        onToggleStar={async (entry) => {
          const res = await api.toggleStar(entry.path, entry.locationId);
          setEntries((prev) =>
            prev.map((e) =>
              e.path === entry.path && e.locationId === entry.locationId ? { ...e, starred: res.starred } : e
            )
          );
          notify(res.starred ? 'Added to Starred' : 'Removed from Starred', 'neutral');
        }}
        onCompress={(entry) => setPromptState({ kind: 'compress', paths: [entry.path] })}
        onExtract={async (entry) => {
          try {
            const res = await api.extractArchive(entry.path, undefined, entry.locationId);
            await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
            notify(`Extracted ${res.fileCount} files to /${res.extractedTo}`, 'success');
          } catch (err) {
            notify(err instanceof Error ? err.message : 'Extract failed', 'error');
          }
        }}
        onInspect={(entry) => setPreviewState({ entry, tab: 'details' })}
        onDelete={(entry) => handleDeleteEntries([entry.path], entry.locationId)}
      />

      {/* Move / Copy Cross-Location Folder Picker */}
      {moveCopyState && (
        <MoveCopyModal
          mode={moveCopyState.mode}
          sourceLocationId={moveCopyState.sourceLocationId}
          sourcePaths={moveCopyState.paths}
          locations={locations}
          onClose={() => setMoveCopyState(null)}
          onConfirm={async (destLocId, destPath) => {
            if (moveCopyState.mode === 'move') {
              await handleMoveEntries(moveCopyState.paths, destLocId, destPath, moveCopyState.sourceLocationId);
            } else {
              await handleCopyEntries(moveCopyState.paths, destLocId, destPath, moveCopyState.sourceLocationId);
            }
          }}
        />
      )}

      {/* Duplicate Filename Conflict Dialog (when Conflict Handling is set to "Ask") */}
      {conflictPrompt && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
          <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => setConflictPrompt(null)} />
          <div className="relative z-10 w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl p-5 space-y-4 pb-safe">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">Duplicate filename</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{conflictPrompt.message}</p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConflictPrompt(null)}
                className="min-h-[40px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = conflictPrompt.onResolve;
                  setConflictPrompt(null);
                  await fn('auto-rename');
                }}
                className="min-h-[40px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                Auto-rename
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = conflictPrompt.onResolve;
                  setConflictPrompt(null);
                  await fn('overwrite');
                }}
                className="min-h-[40px] px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
              >
                Overwrite
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightweight Editor / Preview / Inspector Drawer */}
      {previewState && (
        <FilePreviewEditor
          entry={previewState.entry}
          initialTab={previewState.tab}
          readOnly={Boolean(locations.find((l) => l.id === previewState.entry.locationId)?.readOnly)}
          humanReadableSizes={humanReadableSizes}
          timeFormat={timeFormat}
          onClose={() => setPreviewState(null)}
          onSaved={() => {
            loadCurrentView();
            refreshTreeAndStats();
          }}
        />
      )}

      {/* Prompt Modals */}
      {promptState?.kind === 'new-folder' && (
        <PromptModal
          title="New folder"
          description={`Create inside ${activeLocation?.label}: /${currentPath || ''}`}
          label="Folder name"
          placeholder="e.g. staging-configs"
          confirmLabel="Create folder"
          onClose={() => setPromptState(null)}
          onSubmit={async (name) => {
            await api.createFolder(currentPath, name, activeLocation?.id);
            await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
            notify(`Created folder "${name}"`, 'success');
          }}
        />
      )}

      {promptState?.kind === 'new-file' && (
        <PromptModal
          title="New file"
          description={`Create inside ${activeLocation?.label}: /${currentPath || ''}`}
          label="File name"
          placeholder="e.g. Caddyfile or notes.md"
          confirmLabel="Create & edit"
          onClose={() => setPromptState(null)}
          onSubmit={async (name) => {
            const res = await api.createFile(currentPath, name, '', activeLocation?.id);
            await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
            openInEditor(res.entry);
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
            await api.renameEntry(promptState.entry.path, newName, promptState.entry.locationId);
            await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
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
            await api.compressEntries(promptState.paths, dest, archiveName, activeLocation?.id);
            setSelectedPaths(new Set());
            await Promise.all([loadCurrentView(), refreshTreeAndStats()]);
            notify(`Created archive "${archiveName}"`, 'success');
          }}
        />
      )}

      {/* Toast Stack */}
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
