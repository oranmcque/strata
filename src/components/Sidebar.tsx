import { useState } from 'react';
import {
  Clock,
  Cloud,
  Folder,
  HardDrive,
  Moon,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { ActiveSection, FolderTreeNode, SystemStats } from '../types';

interface SidebarProps {
  activeSection: ActiveSection;
  currentPath: string;
  folderTree: FolderTreeNode | null;
  stats: SystemStats | null;
  pendingSyncCount: number;
  darkMode: boolean;
  onToggleDark: () => void;
  onNavigateSection: (section: ActiveSection) => void;
  onNavigateFolder: (path: string) => void;
  onDropPathsToFolder: (paths: string[], destFolder: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  currentPath,
  folderTree,
  stats,
  pendingSyncCount,
  darkMode,
  onToggleDark,
  onNavigateSection,
  onNavigateFolder,
  onDropPathsToFolder,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [dragTarget, setDragTarget] = useState<string | null>(null);

  const handleDragOver = (e: React.DragEvent, targetPath: string) => {
    if (!e.dataTransfer.types.includes('application/x-strata-paths')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragTarget(targetPath);
  };

  const handleDrop = (e: React.DragEvent, targetPath: string) => {
    e.preventDefault();
    setDragTarget(null);
    const raw = e.dataTransfer.getData('application/x-strata-paths');
    if (!raw) return;
    try {
      const paths = JSON.parse(raw) as string[];
      if (Array.isArray(paths) && paths.length > 0) {
        onDropPathsToFolder(paths, targetPath);
      }
    } catch {
      // ignore invalid drag payload
    }
  };

  const navItems: Array<{
    id: ActiveSection;
    label: string;
    icon: typeof HardDrive;
    count?: number;
  }> = [
    { id: 'files', label: 'Files', icon: HardDrive },
    { id: 'recent', label: 'Recent', icon: Clock },
    { id: 'starred', label: 'Starred', icon: Star },
    {
      id: 'sync',
      label: 'Cloud Sync',
      icon: Cloud,
      count: pendingSyncCount > 0 ? pendingSyncCount : undefined,
    },
    {
      id: 'trash',
      label: 'Trash',
      icon: Trash2,
      count: stats && stats.storage.trashCount > 0 ? stats.storage.trashCount : undefined,
    },
  ];

  const storagePct = stats
    ? Math.min(100, Math.max(0.5, (stats.storage.totalBytes / stats.storage.quotaBytes) * 100))
    : 0;

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 select-none">
      {/* Brand header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNavigateSection('files');
            onNavigateFolder('');
            onCloseMobile();
          }}
          className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
        >
          Strata
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleDark}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {darkMode ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Primary navigation */}
      <nav className="p-3 space-y-0.5 shrink-0" aria-label="Workspace sections">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onNavigateSection(item.id);
                onCloseMobile();
              }}
              className={`w-full min-h-[40px] px-3 py-2 rounded-lg flex items-center justify-between text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon size={17} strokeWidth={active ? 2.1 : 1.75} />
                {item.label}
              </span>
              {item.count !== undefined && (
                <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Directories tree (supports drag-and-drop moving) */}
      <div className="px-3 pt-3 pb-2 flex-1 overflow-y-auto border-t border-slate-100 dark:border-slate-800/80">
        <div className="px-3 pb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
          Directories
        </div>
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onNavigateSection('files');
              onNavigateFolder('');
              onCloseMobile();
            }}
            onDragOver={(e) => handleDragOver(e, '')}
            onDragLeave={() => setDragTarget(null)}
            onDrop={(e) => handleDrop(e, '')}
            className={`w-full min-h-[36px] px-3 py-1.5 rounded-lg flex items-center gap-2 text-sm transition-colors text-left ${
              dragTarget === ''
                ? 'bg-blue-100 text-blue-800 ring-1 ring-blue-500 dark:bg-blue-500/25 dark:text-blue-200'
                : activeSection === 'files' && currentPath === ''
                  ? 'bg-slate-100 text-slate-900 font-medium dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
            }`}
          >
            <Folder size={15} className="text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="truncate">VPS Root</span>
          </button>

          {folderTree?.children.map((child) => {
            const isActive = activeSection === 'files' && (currentPath === child.path || currentPath.startsWith(child.path + '/'));
            const isDrop = dragTarget === child.path;
            return (
              <button
                key={child.path}
                type="button"
                onClick={() => {
                  onNavigateSection('files');
                  onNavigateFolder(child.path);
                  onCloseMobile();
                }}
                onDragOver={(e) => handleDragOver(e, child.path)}
                onDragLeave={() => setDragTarget(null)}
                onDrop={(e) => handleDrop(e, child.path)}
                className={`w-full min-h-[36px] pl-6 pr-3 py-1.5 rounded-lg flex items-center gap-2 text-sm transition-colors text-left ${
                  isDrop
                    ? 'bg-blue-100 text-blue-800 ring-1 ring-blue-500 dark:bg-blue-500/25 dark:text-blue-200'
                    : isActive
                      ? 'bg-slate-100 text-slate-900 font-medium dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
                }`}
              >
                <Folder size={15} className="text-slate-400 dark:text-slate-500 shrink-0" />
                <span className="truncate">{child.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Real VPS storage & memory footprint summary */}
      <div className="p-4 border-t border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-baseline justify-between text-xs mb-1.5">
          <span className="font-medium text-slate-700 dark:text-slate-300">VPS Storage</span>
          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {stats ? formatBytes(stats.storage.totalBytes) : '—'}
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden mb-2">
          <div
            className="h-full rounded-full bg-blue-600 dark:bg-blue-500 transition-all duration-300"
            style={{ width: `${storagePct}%` }}
          />
        </div>
        {stats && (
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>
              {stats.storage.fileCount} files · {stats.storage.folderCount} dirs
            </span>
            <span title="Server process RSS memory">{formatBytes(stats.server.rssBytes)} RAM</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[82vw] h-full z-10 shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
