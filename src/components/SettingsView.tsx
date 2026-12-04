import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Cloud,
  Folder,
  HardDrive,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Shield,
  Sliders,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { api, setAccessToken } from '../lib/api';
import { formatBytes } from '../lib/format';
import type {
  ConflictBehavior,
  LocationConfig,
  LocationIcon,
  MountHealth,
  PathValidationResult,
  SessionTimeoutOption,
  SortField,
  SortOrder,
  StrataConfig,
} from '../types';

type SettingsTab = 'locations' | 'interface' | 'transfers' | 'security';

interface SettingsViewProps {
  config: StrataConfig;
  mounts: MountHealth[];
  onSaved: (nextConfig: StrataConfig, nextMounts: MountHealth[]) => void;
  onRefreshMounts: () => Promise<void>;
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
}

const ACCENT_PRESETS = [
  { name: 'Cobalt', hex: '#2563eb' },
  { name: 'Indigo', hex: '#4f46e5' },
  { name: 'Emerald', hex: '#059669' },
  { name: 'Teal', hex: '#0d9488' },
  { name: 'Amber', hex: '#d97706' },
  { name: 'Rose', hex: '#e11d48' },
  { name: 'Slate', hex: '#475569' },
];

export function LocationIconGlyph({ icon, size = 16, className = '' }: { icon: LocationIcon; size?: number; className?: string }) {
  switch (icon) {
    case 'drive':
      return <HardDrive size={size} className={className} />;
    case 'server':
      return <Server size={size} className={className} />;
    case 'cloud-mount':
      return <Cloud size={size} className={className} />;
    default:
      return <Folder size={size} className={className} />;
  }
}

function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-blue-600 ${
        checked ? 'accent-bg' : 'bg-slate-300 dark:bg-slate-700'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function SettingsView({
  config,
  mounts,
  onSaved,
  onRefreshMounts,
  onNotify,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('locations');
  const [draft, setDraft] = useState<StrataConfig>(() => structuredClone(config));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [refreshingMounts, setRefreshingMounts] = useState(false);

  // Per-location live path test states
  const [validations, setValidations] = useState<Record<string, PathValidationResult | { testing: true }>>({});

  // Extension input & Blacklist input
  const [newExtension, setNewExtension] = useState('');
  const [newProtectedPath, setNewProtectedPath] = useState('');

  // Security password form state
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [clearPasswordFlag, setClearPasswordFlag] = useState(false);

  useEffect(() => {
    setDraft(structuredClone(config));
    setNewPassword('');
    setConfirmPassword('');
    setClearPasswordFlag(false);
  }, [config]);

  const hasPasswordChanges = newPassword.length > 0 || clearPasswordFlag;
  const isDirty =
    hasPasswordChanges || JSON.stringify(draft) !== JSON.stringify(config);

  const handleTestPath = async (loc: LocationConfig) => {
    setValidations((prev) => ({ ...prev, [loc.id]: { testing: true } }));
    try {
      const res = await api.validatePath(loc.path, loc.readOnly);
      setValidations((prev) => ({ ...prev, [loc.id]: res }));
    } catch (err) {
      setValidations((prev) => ({
        ...prev,
        [loc.id]: {
          valid: false,
          exists: false,
          isDirectory: false,
          readable: false,
          writable: false,
          normalizedPath: loc.path,
          message: err instanceof Error ? err.message : 'Validation failed',
        },
      }));
    }
  };

  const handleAddLocation = () => {
    const id = `loc-${Date.now().toString(36)}`;
    const nextLoc: LocationConfig = {
      id,
      label: 'Mounted Drive',
      path: '/mnt/',
      icon: 'drive',
      followSymlinks: false,
      readOnly: false,
      trashEnabled: true,
    };
    setDraft((prev) => ({ ...prev, locations: [...prev.locations, nextLoc] }));
  };

  const handleUpdateLocation = (idx: number, patch: Partial<LocationConfig>) => {
    setDraft((prev) => {
      const next = [...prev.locations];
      next[idx] = { ...next[idx], ...patch };
      return { ...prev, locations: next };
    });
    const targetId = draft.locations[idx]?.id;
    if (targetId && ('path' in patch || 'readOnly' in patch)) {
      setValidations((prev) => {
        const copy = { ...prev };
        delete copy[targetId];
        return copy;
      });
    }
  };

  const handleMoveLocation = (idx: number, dir: -1 | 1) => {
    setDraft((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.locations.length) return prev;
      const next = [...prev.locations];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return { ...prev, locations: next };
    });
  };

  const handleRemoveLocation = (idx: number) => {
    if (draft.locations.length <= 1) {
      onNotify(
        'At least one storage location is required — add another location first, or edit this one directly.',
        'error'
      );
      return;
    }
    setDraft((prev) => ({
      ...prev,
      locations: prev.locations.filter((_, i) => i !== idx),
    }));
  };

  const handleAddExtension = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newExtension.trim().toLowerCase();
    if (!cleaned) return;
    const withDot = cleaned.startsWith('.') ? cleaned : `.${cleaned}`;
    if (!/^\.[a-z0-9._-]{1,24}$/.test(withDot)) {
      onNotify('Enter a valid extension such as .toml or .caddy', 'error');
      return;
    }
    if (!draft.transfers.inlineEditorExtensions.includes(withDot)) {
      setDraft((prev) => ({
        ...prev,
        transfers: {
          ...prev.transfers,
          inlineEditorExtensions: [...prev.transfers.inlineEditorExtensions, withDot],
        },
      }));
    }
    setNewExtension('');
  };

  const handleRemoveExtension = (ext: string) => {
    setDraft((prev) => ({
      ...prev,
      transfers: {
        ...prev.transfers,
        inlineEditorExtensions: prev.transfers.inlineEditorExtensions.filter((e) => e !== ext),
      },
    }));
  };

  const handleAddProtectedPath = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProtectedPath.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('/')) {
      onNotify('Protected paths must be absolute paths starting with "/"', 'error');
      return;
    }
    if (trimmed === '/') {
      onNotify('Cannot blacklist "/" itself.', 'error');
      return;
    }
    if (!draft.security.protectedPaths.includes(trimmed)) {
      setDraft((prev) => ({
        ...prev,
        security: {
          ...prev.security,
          protectedPaths: [...prev.security.protectedPaths, trimmed],
        },
      }));
    }
    setNewProtectedPath('');
  };

  const handleRemoveProtectedPath = (target: string) => {
    setDraft((prev) => ({
      ...prev,
      security: {
        ...prev.security,
        protectedPaths: prev.security.protectedPaths.filter((p) => p !== target),
      },
    }));
  };

  const handleDiscard = () => {
    setDraft(structuredClone(config));
    setNewPassword('');
    setConfirmPassword('');
    setClearPasswordFlag(false);
    setSaveError(null);
    setValidations({});
  };

  const handleSave = async () => {
    setSaveError(null);
    if (newPassword && newPassword !== confirmPassword) {
      setSaveError('New password and confirmation do not match.');
      setActiveTab('security');
      return;
    }
    if (draft.security.passwordEnabled && !draft.security.hasPassword && !newPassword) {
      setSaveError('Enter a Password or PIN before enabling web UI lock.');
      setActiveTab('security');
      return;
    }

    setSaving(true);
    try {
      const res = await api.saveSettings({
        locations: draft.locations,
        interface: draft.interface,
        transfers: draft.transfers,
        security: {
          protectedPaths: draft.security.protectedPaths,
          passwordEnabled: clearPasswordFlag ? false : draft.security.passwordEnabled,
          newPassword: newPassword || undefined,
          clearPassword: clearPasswordFlag || undefined,
          sessionTimeout: draft.security.sessionTimeout,
        },
      });

      if (res.newToken) {
        setAccessToken(res.newToken);
      } else if (clearPasswordFlag || !res.config.security.passwordEnabled) {
        if (!res.config.security.envTokenActive) {
          setAccessToken(null);
        }
      }

      setNewPassword('');
      setConfirmPassword('');
      setClearPasswordFlag(false);
      onSaved(res.config, res.mounts);
      onNotify('Settings saved and hot-reloaded.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save settings';
      setSaveError(msg);
      onNotify(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof HardDrive }> = [
    { id: 'locations', label: 'Locations & Mounts', icon: HardDrive },
    { id: 'interface', label: 'Interface & Browsing', icon: Sliders },
    { id: 'transfers', label: 'File Operations', icon: UploadCloud },
    { id: 'security', label: 'Security & System', icon: Shield },
  ];

  return (
    <div className="space-y-5 pb-24">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Settings</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Configure VPS mount locations, browsing defaults, transfer behavior, and security rules in{' '}
            <span className="font-mono text-xs text-slate-700 dark:text-slate-300">strata.config.json</span> — hot-reloaded with zero restarts.
          </p>
        </div>
      </div>

      {/* 4-Tab Bar */}
      <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors shrink-0 ${
                active
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon size={15} />
              {tab.label}
            </button>
          );
        })}
      </div>

      {saveError && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 flex items-start gap-2.5">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <span>{saveError}</span>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 1: LOCATIONS & MOUNTS                                            */}
      {/* ==================================================================== */}
      {activeTab === 'locations' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Mounted Drives & Root Directories
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Add any absolute VPS path such as <span className="font-mono">/mnt/hetzner</span>,{' '}
                <span className="font-mono">/srv</span>, or <span className="font-mono">/</span>. Test paths before saving to verify mount permissions.
              </p>
            </div>
            <button
              type="button"
              onClick={handleAddLocation}
              className="min-h-[40px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus size={15} />
              Add location
            </button>
          </div>

          <div className="space-y-3">
            {draft.locations.map((loc, idx) => {
              const validation = validations[loc.id];
              const isTesting = validation && 'testing' in validation;
              const testRes = validation && !('testing' in validation) ? validation : null;

              return (
                <div
                  key={loc.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4"
                >
                  {/* Top row: Icon, Label, Path, Reorder & Remove */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className="md:col-span-3">
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Label
                      </label>
                      <input
                        type="text"
                        value={loc.label}
                        onChange={(e) => handleUpdateLocation(idx, { label: e.target.value })}
                        placeholder="e.g. Hetzner Box"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div className="md:col-span-5">
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Absolute Path
                      </label>
                      <input
                        type="text"
                        value={loc.path}
                        onChange={(e) => handleUpdateLocation(idx, { path: e.target.value })}
                        placeholder="/mnt/hetzner"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Icon
                      </label>
                      <select
                        value={loc.icon}
                        onChange={(e) => handleUpdateLocation(idx, { icon: e.target.value as LocationIcon })}
                        className="w-full h-10 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="drive">Drive</option>
                        <option value="server">Server</option>
                        <option value="folder">Folder</option>
                        <option value="cloud-mount">Cloud Mount</option>
                      </select>
                    </div>

                    <div className="md:col-span-2 flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveLocation(idx, -1)}
                        aria-label="Move location up"
                        className="min-h-[38px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-35"
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === draft.locations.length - 1}
                        onClick={() => handleMoveLocation(idx, 1)}
                        aria-label="Move location down"
                        className="min-h-[38px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-35"
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveLocation(idx)}
                        title={
                          draft.locations.length <= 1
                            ? 'Add another location before removing the last one, or edit this path directly'
                            : `Remove ${loc.label}`
                        }
                        aria-label={`Remove ${loc.label}`}
                        className={`min-h-[38px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center transition-colors ${
                          draft.locations.length <= 1
                            ? 'text-slate-400/70 hover:text-amber-600 hover:border-amber-300 dark:text-slate-500 dark:hover:text-amber-400'
                            : 'text-slate-500 hover:text-red-600 hover:border-red-300 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-500/10'
                        }`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Toggles + Test Path */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-6">
                      <div className="flex items-center gap-2.5">
                        <ToggleSwitch
                          checked={loc.followSymlinks}
                          onChange={(v) => handleUpdateLocation(idx, { followSymlinks: v })}
                          label={`Follow symlinks for ${loc.label}`}
                        />
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Follow Symlinks
                        </span>
                      </div>

                      <div className="flex items-center gap-2.5">
                        <ToggleSwitch
                          checked={loc.readOnly}
                          onChange={(v) => handleUpdateLocation(idx, { readOnly: v })}
                          label={`Read-only lock for ${loc.label}`}
                        />
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1">
                          <Lock size={12} className="text-slate-400" />
                          Read-Only Lock
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={Boolean(isTesting)}
                      onClick={() => handleTestPath(loc)}
                      className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <RefreshCw size={13} className={isTesting ? 'animate-spin' : ''} />
                      {isTesting ? 'Testing...' : 'Test path'}
                    </button>
                  </div>

                  {/* Live Validation Result */}
                  {testRes && (
                    <div
                      className={`px-3.5 py-2.5 rounded-lg text-xs flex flex-wrap items-center justify-between gap-2 ${
                        testRes.valid
                          ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/25'
                          : 'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-500/25'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 font-medium">
                        {testRes.valid ? <Check size={14} /> : <AlertTriangle size={14} />}
                        {testRes.message}
                      </span>
                      {testRes.disk && testRes.disk.totalBytes > 0 && (
                        <span className="font-mono tabular-nums opacity-85">
                          {formatBytes(testRes.disk.freeBytes)} free of {formatBytes(testRes.disk.totalBytes)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: INTERFACE & BROWSING                                          */}
      {/* ==================================================================== */}
      {activeTab === 'interface' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Browsing & Density */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">View & Visibility</h3>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Default View Mode
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'list', label: 'Standard List' },
                    { id: 'compact', label: 'Compact Table' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        interface: { ...prev.interface, defaultViewMode: opt.id },
                      }))
                    }
                    className={`min-h-[40px] px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                      draft.interface.defaultViewMode === opt.id
                        ? 'accent-border accent-soft accent-text'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Remember per-folder view mode
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Saves view layout preferences per directory in browser storage.
                </p>
              </div>
              <ToggleSwitch
                checked={draft.interface.rememberFolderView}
                onChange={(v) =>
                  setDraft((prev) => ({ ...prev, interface: { ...prev.interface, rememberFolderView: v } }))
                }
                label="Remember per-folder view mode"
              />
            </div>

            <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Show hidden dotfiles
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Reveal files starting with a dot such as <span className="font-mono">.env</span>,{' '}
                  <span className="font-mono">.htaccess</span>, and <span className="font-mono">.git</span>.
                </p>
              </div>
              <ToggleSwitch
                checked={draft.interface.showHiddenFiles}
                onChange={(v) =>
                  setDraft((prev) => ({ ...prev, interface: { ...prev.interface, showHiddenFiles: v } }))
                }
                label="Show hidden dotfiles"
              />
            </div>
          </div>

          {/* Sorting & Formatting */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sorting & Formatting</h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Default Sort Field
                </label>
                <select
                  value={draft.interface.defaultSortField}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      interface: { ...prev.interface, defaultSortField: e.target.value as SortField },
                    }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
                >
                  <option value="name">Name</option>
                  <option value="size">Size</option>
                  <option value="mtimeMs">Modified Date</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Direction
                </label>
                <select
                  value={draft.interface.defaultSortOrder}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      interface: { ...prev.interface, defaultSortOrder: e.target.value as SortOrder },
                    }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Folders First</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Keep directories grouped above files regardless of sort column.
                </p>
              </div>
              <ToggleSwitch
                checked={draft.interface.foldersFirst}
                onChange={(v) =>
                  setDraft((prev) => ({ ...prev, interface: { ...prev.interface, foldersFirst: v } }))
                }
                label="Folders first"
              />
            </div>

            <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Human-Readable Sizes</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Display KB / MB / GB instead of raw byte counts.
                </p>
              </div>
              <ToggleSwitch
                checked={draft.interface.humanReadableSizes}
                onChange={(v) =>
                  setDraft((prev) => ({ ...prev, interface: { ...prev.interface, humanReadableSizes: v } }))
                }
                label="Human-readable sizes"
              />
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Clock Format
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['24h', '12h'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, interface: { ...prev.interface, timeFormat: fmt } }))
                      }
                      className={`h-9 rounded-lg border text-xs font-mono font-medium transition-colors ${
                        draft.interface.timeFormat === fmt
                          ? 'accent-border accent-soft accent-text'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Timestamp Style
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['relative', 'absolute'] as const).map((style) => (
                    <button
                      key={style}
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, interface: { ...prev.interface, timestampStyle: style } }))
                      }
                      className={`h-9 rounded-lg border text-xs font-medium capitalize transition-colors ${
                        draft.interface.timestampStyle === style
                          ? 'accent-border accent-soft accent-text'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {style}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Theme & Accent */}
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Palette size={16} className="text-slate-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Theme & Accent Color</h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
                  Appearance
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['dark', 'light'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, interface: { ...prev.interface, theme: t } }))
                      }
                      className={`min-h-[42px] px-4 rounded-lg border text-xs font-medium capitalize transition-colors ${
                        draft.interface.theme === t
                          ? 'accent-border accent-soft accent-text'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {t} mode
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
                  Accent Color
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {ACCENT_PRESETS.map((preset) => {
                    const selected = draft.interface.accentColor.toLowerCase() === preset.hex;
                    return (
                      <button
                        key={preset.hex}
                        type="button"
                        title={preset.name}
                        aria-label={`Select ${preset.name} accent`}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            interface: { ...prev.interface, accentColor: preset.hex },
                          }))
                        }
                        className={`w-8 h-8 rounded-lg flex items-center justify-center transition-transform ${
                          selected ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-slate-900 scale-105' : 'hover:scale-105'
                        }`}
                        style={{ backgroundColor: preset.hex }}
                      >
                        {selected && <Check size={14} className="text-white" strokeWidth={2.75} />}
                      </button>
                    );
                  })}

                  <div className="flex items-center gap-1.5 ml-1">
                    <input
                      type="color"
                      aria-label="Pick custom hex accent"
                      value={draft.interface.accentColor}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          interface: { ...prev.interface, accentColor: e.target.value },
                        }))
                      }
                      className="w-8 h-8 rounded border border-slate-300 dark:border-slate-700 bg-transparent cursor-pointer"
                    />
                    <input
                      type="text"
                      value={draft.interface.accentColor}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          interface: { ...prev.interface, accentColor: e.target.value },
                        }))
                      }
                      maxLength={7}
                      className="w-24 h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: FILE OPERATIONS & TRANSFERS                                   */}
      {/* ==================================================================== */}
      {activeTab === 'transfers' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Upload Limits & Conflicts */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Upload Limits & Conflict Handling
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Max File Size (MB, 0 = Unlimited)
                </label>
                <input
                  type="number"
                  min={0}
                  step={128}
                  value={draft.transfers.maxFileSizeMb}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      transfers: { ...prev.transfers, maxFileSizeMb: Math.max(0, Number(e.target.value) || 0) },
                    }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100"
                />
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-500">
                  {[
                    { label: '512 MB', val: 512 },
                    { label: '5 GB', val: 5120 },
                    { label: 'Unlimited', val: 0 },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          transfers: { ...prev.transfers, maxFileSizeMb: p.val },
                        }))
                      }
                      className="underline underline-offset-2 hover:text-slate-900 dark:hover:text-slate-200"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Chunked Upload Size (MB)
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={draft.transfers.chunkSizeMb}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      transfers: {
                        ...prev.transfers,
                        chunkSizeMb: Math.min(100, Math.max(1, Number(e.target.value) || 10)),
                      },
                    }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Files larger than {draft.transfers.chunkSizeMb} MB stream in chunks for stable mount writes.
                </p>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Duplicate Filename Conflict Policy
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'ask', label: 'Ask' },
                    { id: 'auto-rename', label: 'Auto-rename' },
                    { id: 'overwrite', label: 'Overwrite' },
                  ] as Array<{ id: ConflictBehavior; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        transfers: { ...prev.transfers, conflictBehavior: opt.id },
                      }))
                    }
                    className={`min-h-[40px] px-3 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                      draft.transfers.conflictBehavior === opt.id
                        ? 'accent-border accent-soft accent-text'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Trash Policy */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Trash Policy</h3>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Auto-Purge Trash After (Days, 0 = Manual Only)
              </label>
              <input
                type="number"
                min={0}
                max={365}
                value={draft.transfers.trashAutoPurgeDays}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    transfers: {
                      ...prev.transfers,
                      trashAutoPurgeDays: Math.max(0, Number(e.target.value) || 0),
                    },
                  }))
                }
                className="w-36 h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Trash Per Location (disable on remote mounts for fast direct deletes)
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                {draft.locations.map((loc, idx) => (
                  <div key={loc.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        {loc.label}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {loc.path} · {loc.trashEnabled ? 'Moves to Trash' : 'Deletes directly'}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={loc.trashEnabled}
                      onChange={(v) => handleUpdateLocation(idx, { trashEnabled: v })}
                      label={`Enable trash for ${loc.label}`}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Inline Editor Extensions */}
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Inline Text Editor Extensions
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Files matching these extensions open directly in Strata’s lightweight text & config editor.
              </p>
            </div>

            <form onSubmit={handleAddExtension} className="flex items-center gap-2 max-w-md">
              <input
                type="text"
                value={newExtension}
                onChange={(e) => setNewExtension(e.target.value)}
                placeholder="Add extension (e.g. .toml, .caddy, .service)"
                className="flex-1 h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                className="min-h-[40px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap"
              >
                Add
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2">
              {draft.transfers.inlineEditorExtensions.map((ext) => (
                <button
                  key={ext}
                  type="button"
                  onClick={() => handleRemoveExtension(ext)}
                  title={`Remove ${ext}`}
                  className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:border-red-300 dark:hover:border-red-800 text-xs font-mono text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <span>{ext}</span>
                  <X size={12} className="text-slate-400" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 4: SECURITY & SYSTEM                                             */}
      {/* ==================================================================== */}
      {activeTab === 'security' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Protected Paths Blacklist */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Protected Paths Blacklist
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Strictly blocked from browsing, editing, moving, or deleting — even when <span className="font-mono">/</span> is added as a location.
                </p>
              </div>

              <form onSubmit={handleAddProtectedPath} className="flex items-center gap-2">
                <input
                  type="text"
                  value={newProtectedPath}
                  onChange={(e) => setNewProtectedPath(e.target.value)}
                  placeholder="/etc/shadow or /root"
                  className="flex-1 h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="submit"
                  className="min-h-[40px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap"
                >
                  Block path
                </button>
              </form>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg max-h-56 overflow-y-auto">
                {draft.security.protectedPaths.map((p) => (
                  <div key={p} className="px-3.5 py-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-slate-800 dark:text-slate-200 truncate">{p}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveProtectedPath(p)}
                      aria-label={`Remove ${p} from blacklist`}
                      className="w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Access & Session Lock */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Access & Session</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Protect Strata with a server-verified scrypt Password or PIN hash stored in{' '}
                  <span className="font-mono">strata.config.json</span>.
                </p>
              </div>

              {draft.security.envTokenActive && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-300">
                  <span className="font-mono">STRATA_ACCESS_TOKEN</span> is active in the server environment and overrides UI password login.
                </div>
              )}

              <div className="flex items-center justify-between gap-4 pt-1">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Require Password / PIN Lock
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {draft.security.hasPassword && !clearPasswordFlag
                      ? 'Password hash configured on server.'
                      : 'No password set yet.'}
                  </p>
                </div>
                <ToggleSwitch
                  checked={draft.security.passwordEnabled && !clearPasswordFlag}
                  onChange={(v) => {
                    setClearPasswordFlag(false);
                    setDraft((prev) => ({
                      ...prev,
                      security: { ...prev.security, passwordEnabled: v },
                    }));
                  }}
                  label="Require Password or PIN Lock"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {draft.security.hasPassword ? 'New Password / PIN' : 'Set Password / PIN'}
                  </label>
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setClearPasswordFlag(false);
                      if (e.target.value.length > 0 && !draft.security.passwordEnabled) {
                        setDraft((prev) => ({
                          ...prev,
                          security: { ...prev.security, passwordEnabled: true },
                        }));
                      }
                    }}
                    placeholder="Min 4 characters"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Confirm Password / PIN
                  </label>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span>Session timeout</span>
                  <select
                    value={draft.security.sessionTimeout}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        security: { ...prev.security, sessionTimeout: e.target.value as SessionTimeoutOption },
                      }))
                    }
                    className="h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
                  >
                    <option value="1h">1 hour</option>
                    <option value="24h">24 hours</option>
                    <option value="7d">7 days</option>
                    <option value="never">Never</option>
                  </select>
                </label>

                {draft.security.hasPassword && !clearPasswordFlag && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearPasswordFlag(true);
                      setNewPassword('');
                      setConfirmPassword('');
                      setDraft((prev) => ({
                        ...prev,
                        security: { ...prev.security, passwordEnabled: false },
                      }));
                    }}
                    className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                  >
                    Remove saved password
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Live Mount Health Readout */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Mount Health & Disk Capacity
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Live filesystem telemetry via <span className="font-mono">fs.statfs</span> for every configured location.
                </p>
              </div>
              <button
                type="button"
                disabled={refreshingMounts}
                onClick={async () => {
                  setRefreshingMounts(true);
                  try {
                    await onRefreshMounts();
                  } finally {
                    setRefreshingMounts(false);
                  }
                }}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw size={13} className={refreshingMounts ? 'animate-spin' : ''} />
                Refresh mounts
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {mounts.map((mount) => {
                const warnHigh = mount.usedPercent >= 85;
                return (
                  <div
                    key={mount.locationId}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <LocationIconGlyph icon={mount.icon} size={16} className="accent-text shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {mount.label}
                          </div>
                          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                            {mount.path}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-medium whitespace-nowrap ${
                          mount.available
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {mount.available
                          ? mount.readOnly || !mount.writable
                            ? 'Healthy · RO'
                            : 'Healthy · RW'
                          : 'Offline'}
                      </span>
                    </div>

                    {mount.available && mount.totalBytes > 0 ? (
                      <>
                        <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              warnHigh ? 'bg-amber-500' : 'accent-bg'
                            }`}
                            style={{ width: `${Math.max(1, mount.usedPercent)}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          <span>
                            {formatBytes(mount.usedBytes, draft.interface.humanReadableSizes)} used ({mount.usedPercent}%)
                          </span>
                          <span>
                            {formatBytes(mount.freeBytes, draft.interface.humanReadableSizes)} free /{' '}
                            {formatBytes(mount.totalBytes, draft.interface.humanReadableSizes)}
                          </span>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-red-600 dark:text-red-400">
                        {mount.error || 'Mount capacity stats unavailable.'}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Sticky Save Changes Bar */}
      {isDirty && (
        <div className="fixed bottom-16 lg:bottom-5 left-3 right-3 lg:left-[280px] lg:right-6 z-40">
          <div className="max-w-4xl mx-auto px-4 py-3 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 shadow-2xl flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-medium">
              Unsaved changes in <span className="font-mono text-slate-300">strata.config.json</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={handleDiscard}
                className="min-h-[38px] px-3.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RotateCcw size={13} />
                Discard
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="min-h-[38px] px-4 rounded-lg accent-bg text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Save size={14} />
                {saving ? 'Validating & saving...' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
