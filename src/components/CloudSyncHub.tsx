import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Check,
  Cloud,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';
import type {
  AutoSyncInterval,
  CloudRemote,
  ConflictPolicy,
  SyncDiffResponse,
  SyncDirection,
  SyncHistoryEntry,
  SyncProviderType,
} from '../types';
import { SyncStateLabel } from './FileGlyph';

interface CloudSyncHubProps {
  onSyncCompleted: () => void;
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
}

export function CloudSyncHub({ onSyncCompleted, onNotify }: CloudSyncHubProps) {
  const [remotes, setRemotes] = useState<CloudRemote[]>([]);
  const [history, setHistory] = useState<SyncHistoryEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diff, setDiff] = useState<SyncDiffResponse | null>(null);
  const [diffFilter, setDiffFilter] = useState<'all' | 'pending' | 'synced'>('all');
  const [loadingRemotes, setLoadingRemotes] = useState(true);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const loadRemotes = useCallback(async () => {
    setLoadingRemotes(true);
    try {
      const res = await api.listRemotes();
      setRemotes(res.remotes);
      setHistory(res.history);
      setSelectedId((prev) => {
        if (prev && res.remotes.some((r) => r.id === prev)) return prev;
        return res.remotes[0]?.id ?? null;
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load cloud remotes', 'error');
    } finally {
      setLoadingRemotes(false);
    }
  }, [onNotify]);

  const loadDiff = useCallback(async (remoteId: string, direction?: SyncDirection) => {
    setLoadingDiff(true);
    setDiffError(null);
    try {
      const res = await api.getSyncDiff(remoteId, direction);
      setDiff(res);
    } catch (err) {
      setDiff(null);
      setDiffError(err instanceof Error ? err.message : 'Could not compute sync diff');
    } finally {
      setLoadingDiff(false);
    }
  }, []);

  useEffect(() => {
    loadRemotes();
  }, [loadRemotes]);

  useEffect(() => {
    if (selectedId) {
      loadDiff(selectedId);
    } else {
      setDiff(null);
    }
  }, [selectedId, loadDiff]);

  const selectedRemote = remotes.find((r) => r.id === selectedId) ?? null;

  const handleRunSync = async () => {
    if (!selectedRemote || syncing) return;
    setSyncing(true);
    try {
      const res = await api.runSync(selectedRemote.id, {
        direction: selectedRemote.direction,
        conflictPolicy: selectedRemote.conflictPolicy,
      });
      onNotify(res.historyEntry.message, 'success');
      await loadRemotes();
      await loadDiff(selectedRemote.id);
      onSyncCompleted();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Sync failed', 'error');
      await loadRemotes();
    } finally {
      setSyncing(false);
    }
  };

  const handlePatchRemote = async (
    patch: Partial<Pick<CloudRemote, 'direction' | 'conflictPolicy' | 'autoSync'>>
  ) => {
    if (!selectedRemote) return;
    try {
      const res = await api.updateRemote(selectedRemote.id, patch);
      setRemotes((prev) => prev.map((r) => (r.id === res.remote.id ? res.remote : r)));
      if (patch.direction) {
        await loadDiff(selectedRemote.id, patch.direction);
      }
      onNotify('Sync configuration updated', 'neutral');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed', 'error');
    }
  };

  const handleDeleteRemote = async (remote: CloudRemote) => {
    try {
      await api.deleteRemote(remote.id);
      onNotify(`Removed remote "${remote.name}"`, 'neutral');
      await loadRemotes();
      onSyncCompleted();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not remove remote', 'error');
    }
  };

  const visibleDiffItems = (diff?.items ?? []).filter((item) => {
    if (diffFilter === 'pending') return item.action !== 'synced';
    if (diffFilter === 'synced') return item.action === 'synced';
    return true;
  });

  const pendingTotal = diff
    ? diff.summary.toPush + diff.summary.toPull + diff.summary.conflicts + diff.summary.toDelete
    : 0;

  return (
    <div className="space-y-6">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Cloud Storage Synchronization
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Compare SHA-256 checksums across your VPS root and connected cloud buckets, then push, pull, or mirror bidirectionally.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 whitespace-nowrap transition-colors"
        >
          <Plus size={16} />
          Add remote
        </button>
      </div>

      {/* Remotes Selector Strip */}
      {loadingRemotes ? (
        <div className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : remotes.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">No cloud remotes configured</p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Connect an S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO), WebDAV server, or local mirror volume.
          </p>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="mt-4 min-h-[42px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-2"
          >
            <Plus size={16} />
            Connect first remote
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {remotes.map((remote) => {
            const active = remote.id === selectedId;
            return (
              <div
                key={remote.id}
                onClick={() => setSelectedId(remote.id)}
                className={`p-4 rounded-xl border cursor-pointer transition-colors ${
                  active
                    ? 'border-blue-600 bg-white dark:bg-slate-900 ring-1 ring-blue-600/20'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Cloud
                      size={18}
                      className={active ? 'text-blue-600 dark:text-blue-400 shrink-0' : 'text-slate-400 shrink-0'}
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {remote.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate mt-0.5">
                        {remote.provider === 'mirror'
                          ? `Bucket · ${remote.bucket}`
                          : remote.provider === 's3'
                            ? `S3 · ${remote.bucket}`
                            : `WebDAV · ${remote.endpoint}`}
                      </div>
                    </div>
                  </div>

                  {remotes.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove ${remote.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteRemote(remote);
                      }}
                      className="w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 shrink-0"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>

                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  <span>
                    {remote.direction === 'bidirectional'
                      ? 'Two-way'
                      : remote.direction === 'push'
                        ? 'Push only'
                        : 'Pull only'}{' '}
                    · Auto: {remote.autoSync}
                  </span>
                  <span>
                    {remote.lastStatus === 'error' ? (
                      <span className="text-red-600 dark:text-red-400 font-medium">Error</span>
                    ) : (
                      `Synced ${formatRelativeTime(remote.lastSyncedAt)}`
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Active Remote Controls & Diff Inspector */}
      {selectedRemote && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {/* Control Toolbar */}
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              {/* Direction */}
              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                {(
                  [
                    { id: 'bidirectional', label: 'Two-way', icon: ArrowLeftRight },
                    { id: 'push', label: 'Push', icon: ArrowUpFromLine },
                    { id: 'pull', label: 'Pull', icon: ArrowDownToLine },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = selectedRemote.direction === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handlePatchRemote({ direction: opt.id })}
                      className={`min-h-[34px] px-3 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <Icon size={13} />
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Conflict policy */}
              <label className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>Conflicts</span>
                <select
                  value={selectedRemote.conflictPolicy}
                  onChange={(e) => handlePatchRemote({ conflictPolicy: e.target.value as ConflictPolicy })}
                  className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="newest">Newest wins</option>
                  <option value="prefer-local">Prefer VPS</option>
                  <option value="prefer-remote">Prefer Cloud</option>
                </select>
              </label>

              {/* Auto-sync interval */}
              <label className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>Schedule</span>
                <select
                  value={selectedRemote.autoSync}
                  onChange={(e) => handlePatchRemote({ autoSync: e.target.value as AutoSyncInterval })}
                  className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="off">Manual only</option>
                  <option value="5m">Every 5 min</option>
                  <option value="15m">Every 15 min</option>
                  <option value="60m">Hourly</option>
                </select>
              </label>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={loadingDiff}
                onClick={() => loadDiff(selectedRemote.id)}
                className="min-h-[40px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw size={14} className={loadingDiff ? 'animate-spin' : ''} />
                Scan diff
              </button>
              <button
                type="button"
                disabled={syncing || loadingDiff}
                onClick={handleRunSync}
                className="min-h-[40px] px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
                {syncing
                  ? 'Syncing...'
                  : pendingTotal > 0
                    ? `Sync now (${pendingTotal})`
                    : 'Sync now'}
              </button>
            </div>
          </div>

          {/* Summary KPI strip */}
          {diff && (
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 dark:divide-slate-800 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30">
              <div className="px-4 py-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">In sync</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {diff.summary.synced}
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Pending push</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-amber-700 dark:text-amber-400 mt-0.5">
                  {diff.summary.toPush}
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Cloud updates</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-blue-700 dark:text-blue-400 mt-0.5">
                  {diff.summary.toPull}
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Conflicts / Prune</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {diff.summary.conflicts + diff.summary.toDelete}
                </div>
              </div>
            </div>
          )}

          {/* Filter tabs */}
          <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(['all', 'pending', 'synced'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setDiffFilter(f)}
                  className={`px-3 py-1 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                    diffFilter === f
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {visibleDiffItems.length} files
            </span>
          </div>

          {/* Diff Table */}
          {diffError ? (
            <div className="p-6 flex items-start gap-3 text-sm text-red-600 dark:text-red-400">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Unable to inspect remote</p>
                <p className="text-xs mt-0.5 opacity-90">{diffError}</p>
              </div>
            </div>
          ) : loadingDiff ? (
            <div className="p-6 text-sm text-slate-500">Comparing local VPS and remote cloud checksums...</div>
          ) : visibleDiffItems.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {diffFilter === 'pending'
                ? 'Everything is mirrored cleanly. No pending changes.'
                : 'No files found in this view.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pl-4 pr-3">File Path</th>
                    <th className="py-2.5 px-3 w-36">Action</th>
                    <th className="py-2.5 px-3 hidden sm:table-cell">Reason</th>
                    <th className="py-2.5 pl-3 pr-4 w-28 text-right">Size</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                  {visibleDiffItems.map((item) => (
                    <tr key={item.relPath} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pl-4 pr-3 font-mono text-xs text-slate-800 dark:text-slate-200 break-all">
                        /{item.relPath}
                      </td>
                      <td className="py-2.5 px-3">
                        <SyncStateLabel action={item.action} />
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-500 dark:text-slate-400 hidden sm:table-cell">
                        {item.reason}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {formatBytes(item.localSize ?? item.remoteSize ?? 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sync Activity Log */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sync Activity Log</h3>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Last {history.length} runs
          </span>
        </div>
        {history.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">No sync activity recorded yet.</div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {history.slice(0, 10).map((entry) => (
              <div
                key={entry.id}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {entry.status === 'success' ? (
                      <Check size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle size={14} className="text-red-600 dark:text-red-400 shrink-0" />
                    )}
                    <span className="font-medium text-slate-900 dark:text-slate-100">{entry.remoteName}</span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300 truncate">{entry.message}</span>
                  </div>
                </div>
                <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                  {formatBytes(entry.bytesTransferred)} · {formatRelativeTime(entry.timestamp)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showAddModal && (
        <AddRemoteModal
          onClose={() => setShowAddModal(false)}
          onCreated={async (created) => {
            setShowAddModal(false);
            onNotify(`Connected "${created.name}"`, 'success');
            await loadRemotes();
            setSelectedId(created.id);
          }}
        />
      )}
    </div>
  );
}

function AddRemoteModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (remote: CloudRemote) => Promise<void>;
}) {
  const [provider, setProvider] = useState<SyncProviderType>('s3');
  const [name, setName] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [bucket, setBucket] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [prefix, setPrefix] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [direction, setDirection] = useState<SyncDirection>('bidirectional');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createRemote({
        name,
        provider,
        endpoint: provider !== 'mirror' ? endpoint : undefined,
        bucket: bucket || undefined,
        region: region || undefined,
        prefix: prefix || undefined,
        accessKey: provider === 's3' ? accessKey : undefined,
        secretKey: provider === 's3' ? secretKey : undefined,
        username: provider === 'webdav' ? username : undefined,
        password: provider === 'webdav' ? password : undefined,
        direction,
      });
      await onCreated(res.remote);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create remote');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={onClose} aria-hidden="true" />
      <form
        onSubmit={handleSubmit}
        className="relative z-10 w-full sm:max-w-lg bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden flex flex-col max-h-[90vh] pb-safe"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">Connect Cloud Storage</h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Provider picker */}
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Storage Provider
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 's3', label: 'S3 / R2 / B2' },
                  { id: 'webdav', label: 'WebDAV' },
                  { id: 'mirror', label: 'Local Mirror' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setProvider(opt.id)}
                  className={`min-h-[40px] px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                    provider === opt.id
                      ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Remote Name
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                provider === 's3'
                  ? 'e.g. Cloudflare R2 Production'
                  : provider === 'webdav'
                    ? 'e.g. Nextcloud Storage'
                    : 'e.g. Secondary Backup Volume'
              }
              className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          {provider !== 'mirror' && (
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Endpoint URL (HTTPS)
              </label>
              <input
                type="url"
                required
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={
                  provider === 's3'
                    ? 'https://s3.us-east-1.amazonaws.com'
                    : 'https://cloud.example.com/remote.php/dav/files/user'
                }
                className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}

          {provider === 's3' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Bucket Name
                  </label>
                  <input
                    type="text"
                    required
                    value={bucket}
                    onChange={(e) => setBucket(e.target.value)}
                    placeholder="vps-backups"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Region
                  </label>
                  <input
                    type="text"
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    placeholder="us-east-1"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Access Key ID
                  </label>
                  <input
                    type="text"
                    required
                    value={accessKey}
                    onChange={(e) => setAccessKey(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Secret Access Key
                  </label>
                  <input
                    type="password"
                    required
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            </>
          )}

          {provider === 'webdav' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Username
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  App Password
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          )}

          {provider === 'mirror' && (
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Mirror Bucket Label
              </label>
              <input
                type="text"
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                placeholder="offsite-snapshot-02"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Default Mode
              </label>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as SyncDirection)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="bidirectional">Two-way mirror</option>
                <option value="push">Push (VPS to Cloud)</option>
                <option value="pull">Pull (Cloud to VPS)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Remote Path Prefix (optional)
              </label>
              <input
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="vps-node-01"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Credentials remain on your VPS server and are never returned to the browser. External endpoints are verified to block private or local network targets.
          </p>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-500/10 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="min-h-[40px] px-5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium"
          >
            {submitting ? 'Connecting...' : 'Save remote'}
          </button>
        </div>
      </form>
    </div>
  );
}
