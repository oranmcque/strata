import { useState } from 'react';
import {
  Clock,
  Cloud,
  FileCode2,
  Folder,
  HardDrive,
  Lock,
  Moon,
  Settings,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes } from '../lib/format';
import type {
  ActiveSection,
  FolderTreeNode,
  LocationConfig,
  MountHealth,
  SystemStats,
} from '../types';
import { LocationIconGlyph } from './SettingsView';

interface SidebarProps {
  activeSection: ActiveSection;
  activeLocationId: string;
  currentPath: string;
  locations: LocationConfig[];
  folderTree: FolderTreeNode | null;
  mounts: MountHealth[];
  stats: SystemStats | null;
  pendingSyncCount: number;
  openEditorTabsCount: number;
  darkMode: boolean;
  humanReadableSizes: boolean;
  onToggleDark: () => void;
  onNavigateSection: (section: ActiveSection) => void;
  onSelectLocation: (locationId: string, path?: string) => void;
  onDropPathsToLocation: (paths: string[], destLocationId: string, destFolder: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  activeLocationId,
  currentPath,
  locations,
  folderTree,
  mounts,
  stats,
  pendingSyncCount,
  openEditorTabsCount,
  darkMode,
  humanReadableSizes,
  onToggleDark,
  onNavigateSection,
  onSelectLocation,
  onDropPathsToLocation,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [dragTargetKey, setDragTargetKey] = useState<string | null>(null);

  const handleDragOver = (e: React.DragEvent, key: string, readOnly: boolean) => {
    if (readOnly || !e.dataTransfer.types.includes('application/x-strata-paths')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragTargetKey(key);
  };

  const handleDrop = (e: React.DragEvent, destLocationId: string, targetPath: string, readOnly: boolean) => {
    e.preventDefault();
    setDragTargetKey(null);
    if (readOnly) return;
    const raw = e.dataTransfer.getData('application/x-strata-paths');
    if (!raw) return;
    try {
      const paths = JSON.parse(raw) as string[];
      if (Array.isArray(paths) && paths.length > 0) {
        onDropPathsToLocation(paths, destLocationId, targetPath);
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
    {
      id: 'editor',
      label: 'Editor',
      icon: FileCode2,
      count: openEditorTabsCount > 0 ? openEditorTabsCount : undefined,
    },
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
      count: stats && stats.trash.trashCount > 0 ? stats.trash.trashCount : undefined,
    },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const activeMount = mounts.find((m) => m.locationId === activeLocationId) ?? mounts[0] ?? null;
  const activeLocObj = locations.find((l) => l.id === activeLocationId) ?? locations[0] ?? null;

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 select-none">
      {/* Brand header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNavigateSection('files');
            if (locations[0]) onSelectLocation(locations[0].id, '');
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
                  ? 'accent-soft accent-text'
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

      {/* Dynamic Locations & Mounted Drives */}
      <div className="px-3 pt-3 pb-2 flex-1 overflow-y-auto border-t border-slate-100 dark:border-slate-800/80 space-y-3">
        <div>
          <div className="px-3 pb-1.5 flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Locations</span>
            <button
              type="button"
              onClick={() => {
                onNavigateSection('settings');
                onCloseMobile();
              }}
              className="text-[11px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
            >
              Manage
            </button>
          </div>
          <div className="space-y-0.5">
            {locations.map((loc) => {
              const isSelectedLoc = activeSection === 'files' && activeLocationId === loc.id;
              const dropKey = `loc::${loc.id}`;
              const isDrop = dragTargetKey === dropKey;
              const mount = mounts.find((m) => m.locationId === loc.id);
              const offline = mount && !mount.available;

              return (
                <div key={loc.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectLocation(loc.id, '');
                      onCloseMobile();
                    }}
                    onDragOver={(e) => handleDragOver(e, dropKey, loc.readOnly)}
                    onDragLeave={() => setDragTargetKey(null)}
                    onDrop={(e) => handleDrop(e, loc.id, '', loc.readOnly)}
                    className={`w-full min-h-[38px] px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-sm transition-colors text-left ${
                      isDrop
                        ? 'accent-soft accent-text ring-1 accent-border'
                        : isSelectedLoc && currentPath === ''
                          ? 'bg-slate-100 text-slate-900 font-medium dark:bg-slate-800 dark:text-slate-100'
                          : isSelectedLoc
                            ? 'text-slate-900 dark:text-slate-100 font-medium hover:bg-slate-100 dark:hover:bg-slate-800/70'
                            : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <LocationIconGlyph
                        icon={loc.icon}
                        size={15}
                        className={offline ? 'text-red-500 shrink-0' : isSelectedLoc ? 'accent-text shrink-0' : 'text-slate-400 shrink-0'}
                      />
                      <span className="truncate">{loc.label}</span>
                    </span>
                    {loc.readOnly && (
                      <Lock size={12} className="text-slate-400 shrink-0" aria-label="Read-only location" />
                    )}
                  </button>

                  {/* Subfolders of the currently active location */}
                  {isSelectedLoc && folderTree && folderTree.locationId === loc.id && folderTree.children.length > 0 && (
                    <div className="mt-0.5 space-y-0.5">
                      {folderTree.children.slice(0, 14).map((child) => {
                        const isActiveSub = currentPath === child.path || currentPath.startsWith(child.path + '/');
                        const subDropKey = `sub::${loc.id}::${child.path}`;
                        const isSubDrop = dragTargetKey === subDropKey;
                        return (
                          <button
                            key={child.path}
                            type="button"
                            onClick={() => {
                              onSelectLocation(loc.id, child.path);
                              onCloseMobile();
                            }}
                            onDragOver={(e) => handleDragOver(e, subDropKey, loc.readOnly)}
                            onDragLeave={() => setDragTargetKey(null)}
                            onDrop={(e) => handleDrop(e, loc.id, child.path, loc.readOnly)}
                            className={`w-full min-h-[34px] pl-7 pr-3 py-1 rounded-lg flex items-center gap-2 text-xs transition-colors text-left ${
                              isSubDrop
                                ? 'accent-soft accent-text ring-1 accent-border'
                                : isActiveSub
                                  ? 'bg-slate-100 text-slate-900 font-medium dark:bg-slate-800 dark:text-slate-100'
                                  : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
                            }`}
                          >
                            <Folder size={13} className="text-slate-400 dark:text-slate-500 shrink-0" />
                            <span className="truncate">{child.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Live Mount Health Storage Footer (replaces static demo storage counter) */}
      <div className="p-4 border-t border-slate-200 dark:border-slate-800 shrink-0">
        {activeMount && activeMount.available && activeMount.totalBytes > 0 ? (
          <>
            <div className="flex items-baseline justify-between gap-2 text-xs mb-1.5">
              <span className="font-medium text-slate-700 dark:text-slate-300 truncate">
                {activeMount.label}
              </span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                {activeMount.usedPercent}%
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden mb-2">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  activeMount.usedPercent >= 85 ? 'bg-amber-500' : 'accent-bg'
                }`}
                style={{ width: `${Math.max(1, activeMount.usedPercent)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span>{formatBytes(activeMount.freeBytes, humanReadableSizes)} free</span>
              <span>{formatBytes(activeMount.totalBytes, humanReadableSizes)}</span>
            </div>
          </>
        ) : (
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {activeLocObj?.label || 'Mount'} · {activeMount?.error ? 'Mount offline' : 'Checking disk...'}
          </div>
        )}
        {stats && (
          <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500 font-mono tabular-nums">
            <span className="truncate">{stats.server.hostname}</span>
            <span title="Server process RSS memory">{formatBytes(stats.server.rssBytes, true)} RAM</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">
        {sidebarContent}
      </aside>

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
