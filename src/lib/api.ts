import type {
  AutoSyncInterval,
  CloudRemote,
  ConflictBehavior,
  ConflictPolicy,
  FileEntry,
  FolderTreeNode,
  InterfaceConfig,
  LocationConfig,
  MountHealth,
  PathValidationResult,
  PrimarySyncMap,
  SessionTimeoutOption,
  StrataConfig,
  SyncDiffResponse,
  SyncDirection,
  SyncHistoryEntry,
  SyncProviderType,
  SystemStats,
  TransfersConfig,
  TrashItem,
} from '../types';

// Held strictly in JS memory (never localStorage/sessionStorage)
let inMemoryToken: string | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryToken = token ? token.trim() : null;
}

export function getAccessToken(): string | null {
  return inMemoryToken;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: authHeaders({
      'Content-Type': 'application/json',
      ...(init?.headers as Record<string, string> | undefined),
    }),
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let conflict = false;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
      if (body?.conflict) conflict = true;
    } catch {
      // ignore non-json
    }
    const err = new Error(message) as Error & { status?: number; conflict?: boolean };
    err.status = res.status;
    err.conflict = conflict;
    throw err;
  }

  return (await res.json()) as T;
}

export interface SettingsUpdateRequest {
  locations?: LocationConfig[];
  interface?: Partial<InterfaceConfig>;
  transfers?: Partial<TransfersConfig>;
  security?: {
    protectedPaths?: string[];
    passwordEnabled?: boolean;
    newPassword?: string;
    clearPassword?: boolean;
    sessionTimeout?: SessionTimeoutOption;
  };
}

export const api = {
  // Auth
  getAuthStatus(): Promise<{
    authRequired: boolean;
    authMode: 'env-token' | 'password' | 'none';
    hostname: string;
    platform: string;
    theme: 'dark' | 'light';
    accentColor: string;
  }> {
    return requestJson('/api/auth/status');
  },

  login(password: string): Promise<{ token: string | null; expiresAt: number | null }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/logout', { method: 'POST' });
  },

  // Settings
  getSettings(): Promise<{ config: StrataConfig; mounts: MountHealth[] }> {
    return requestJson('/api/settings');
  },

  saveSettings(
    payload: SettingsUpdateRequest
  ): Promise<{ config: StrataConfig; mounts: MountHealth[]; newToken?: string }> {
    return requestJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  validatePath(path: string, readOnly: boolean = false): Promise<PathValidationResult> {
    return requestJson('/api/settings/validate-path', {
      method: 'POST',
      body: JSON.stringify({ path, readOnly }),
    });
  },

  // Filesystem
  listFiles(
    path: string,
    locationId?: string,
    showHidden?: boolean
  ): Promise<{ location: LocationConfig; path: string; entries: FileEntry[]; syncMap: PrimarySyncMap }> {
    const params = new URLSearchParams({ path });
    if (locationId) params.set('locationId', locationId);
    if (showHidden !== undefined) params.set('showHidden', String(showHidden));
    return requestJson(`/api/files?${params.toString()}`);
  },

  searchFiles(q: string, category: string = 'all', locationId?: string): Promise<{ entries: FileEntry[] }> {
    const params = new URLSearchParams({ q, category });
    if (locationId) params.set('locationId', locationId);
    return requestJson(`/api/files/search?${params.toString()}`);
  },

  listStarred(): Promise<{ entries: FileEntry[]; syncMap: PrimarySyncMap }> {
    return requestJson('/api/files/starred');
  },

  listRecent(): Promise<{ entries: FileEntry[]; syncMap: PrimarySyncMap }> {
    return requestJson('/api/files/recent');
  },

  getFolderTree(locationId?: string): Promise<{ tree: FolderTreeNode }> {
    const q = locationId ? `?locationId=${encodeURIComponent(locationId)}` : '';
    return requestJson(`/api/files/tree${q}`);
  },

  readFileContent(
    path: string,
    locationId?: string
  ): Promise<{ entry: FileEntry; content: string; sha256: string }> {
    const params = new URLSearchParams({ path });
    if (locationId) params.set('locationId', locationId);
    return requestJson(`/api/files/content?${params.toString()}`);
  },

  saveFileContent(
    path: string,
    content: string,
    locationId?: string
  ): Promise<{ entry: FileEntry; sha256: string }> {
    return requestJson('/api/files/content', {
      method: 'PUT',
      body: JSON.stringify({ path, content, locationId }),
    });
  },

  getFileDetails(path: string, locationId?: string): Promise<{ entry: FileEntry; sha256: string | null }> {
    const params = new URLSearchParams({ path });
    if (locationId) params.set('locationId', locationId);
    return requestJson(`/api/files/details?${params.toString()}`);
  },

  getPreviewUrl(path: string, locationId?: string): string {
    const params = new URLSearchParams({ path });
    if (locationId) params.set('locationId', locationId);
    return `/api/files/preview?${params.toString()}`;
  },

  getDownloadUrl(path: string, locationId?: string): string {
    const params = new URLSearchParams({ path });
    if (locationId) params.set('locationId', locationId);
    return `/api/files/download?${params.toString()}`;
  },

  async downloadFileAuthenticated(path: string, fileName: string, locationId?: string): Promise<void> {
    const url = this.getDownloadUrl(path, locationId);
    if (!inMemoryToken) {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    const res = await fetch(url, { headers: authHeaders() });
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  },

  async downloadBatch(paths: string[], locationId?: string): Promise<void> {
    const res = await fetch('/api/files/download-batch', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths, locationId }),
    });
    if (!res.ok) throw new Error('Failed to create download archive');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'strata-selection.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  createFolder(parentPath: string, name: string, locationId?: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/folder', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name, locationId }),
    });
  },

  createFile(
    parentPath: string,
    name: string,
    content: string = '',
    locationId?: string
  ): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/create', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name, content, locationId }),
    });
  },

  async uploadFiles(
    targetDir: string,
    files: File[],
    options?: {
      locationId?: string;
      chunkSizeMb?: number;
      conflictBehavior?: ConflictBehavior;
      onProgress?: (pct: number) => void;
    }
  ): Promise<{ uploaded: string[] }> {
    const chunkBytes = Math.max(1, options?.chunkSizeMb ?? 10) * 1024 * 1024;
    const uploaded: string[] = [];
    const totalBytesAll = files.reduce((acc, f) => acc + Math.max(1, f.size), 0);
    let completedBytes = 0;

    for (const file of files) {
      if (file.size > chunkBytes) {
        // Stable chunked upload path for large files to mounted storage
        const totalChunks = Math.ceil(file.size / chunkBytes);
        const uploadId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

        for (let idx = 0; idx < totalChunks; idx++) {
          const slice = file.slice(idx * chunkBytes, Math.min(file.size, (idx + 1) * chunkBytes));
          const form = new FormData();
          form.append('uploadId', uploadId);
          form.append('chunkIndex', String(idx));
          form.append('chunk', slice, file.name);

          const res = await fetch('/api/files/upload-chunk', {
            method: 'POST',
            headers: authHeaders(),
            body: form,
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body?.error || `Chunk ${idx + 1} failed`);
          }
          completedBytes += slice.size;
          options?.onProgress?.(Math.min(99, Math.round((completedBytes / totalBytesAll) * 100)));
        }

        const done = await requestJson<{ uploaded: string[] }>('/api/files/upload-complete', {
          method: 'POST',
          body: JSON.stringify({
            uploadId,
            totalChunks,
            fileName: file.name,
            path: targetDir,
            locationId: options?.locationId,
            conflictBehavior: options?.conflictBehavior,
          }),
        });
        uploaded.push(...done.uploaded);
      } else {
        // Direct multipart upload for small/medium files
        const res = await new Promise<{ uploaded: string[] }>((resolve, reject) => {
          const form = new FormData();
          form.append('path', targetDir);
          if (options?.locationId) form.append('locationId', options.locationId);
          if (options?.conflictBehavior) form.append('conflictBehavior', options.conflictBehavior);
          form.append('files', file);

          const xhr = new XMLHttpRequest();
          xhr.open('POST', '/api/files/upload');
          if (inMemoryToken) xhr.setRequestHeader('Authorization', `Bearer ${inMemoryToken}`);
          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable && options?.onProgress) {
              const pct = Math.min(99, Math.round(((completedBytes + ev.loaded) / totalBytesAll) * 100));
              options.onProgress(pct);
            }
          };
          xhr.onload = () => {
            try {
              const parsed = JSON.parse(xhr.responseText);
              if (xhr.status >= 200 && xhr.status < 300) {
                resolve(parsed);
              } else {
                const err = new Error(parsed?.error || `Upload failed (${xhr.status})`) as Error & {
                  status?: number;
                  conflict?: boolean;
                };
                err.status = xhr.status;
                err.conflict = Boolean(parsed?.conflict);
                reject(err);
              }
            } catch {
              reject(new Error(`Upload failed (${xhr.status})`));
            }
          };
          xhr.onerror = () => reject(new Error('Network error during upload'));
          xhr.send(form);
        });
        completedBytes += Math.max(1, file.size);
        uploaded.push(...res.uploaded);
      }
    }

    options?.onProgress?.(100);
    return { uploaded };
  },

  renameEntry(path: string, newName: string, locationId?: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/rename', {
      method: 'POST',
      body: JSON.stringify({ path, newName, locationId }),
    });
  },

  moveEntries(
    paths: string[],
    destination: string,
    options?: { sourceLocationId?: string; destLocationId?: string; conflictBehavior?: ConflictBehavior }
  ): Promise<{ moved: Array<{ from: string; to: string }> }> {
    return requestJson('/api/files/move', {
      method: 'POST',
      body: JSON.stringify({ paths, destination, ...options }),
    });
  },

  copyEntries(
    paths: string[],
    destination: string,
    options?: { sourceLocationId?: string; destLocationId?: string; conflictBehavior?: ConflictBehavior }
  ): Promise<{ copied: Array<{ from: string; to: string }> }> {
    return requestJson('/api/files/copy', {
      method: 'POST',
      body: JSON.stringify({ paths, destination, ...options }),
    });
  },

  deleteEntries(
    paths: string[],
    locationId?: string
  ): Promise<{ trashed: TrashItem[]; deletedDirectly: string[] }> {
    return requestJson('/api/files/delete', {
      method: 'POST',
      body: JSON.stringify({ paths, locationId }),
    });
  },

  toggleStar(path: string, locationId?: string): Promise<{ locationId: string; path: string; starred: boolean }> {
    return requestJson('/api/files/star', {
      method: 'POST',
      body: JSON.stringify({ path, locationId }),
    });
  },

  chmodEntry(path: string, mode: string, locationId?: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/chmod', {
      method: 'POST',
      body: JSON.stringify({ path, mode, locationId }),
    });
  },

  compressEntries(
    paths: string[],
    destination: string,
    name: string,
    locationId?: string
  ): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/compress', {
      method: 'POST',
      body: JSON.stringify({ paths, destination, name, locationId }),
    });
  },

  extractArchive(
    path: string,
    destination?: string,
    locationId?: string
  ): Promise<{ extractedTo: string; fileCount: number }> {
    return requestJson('/api/files/extract', {
      method: 'POST',
      body: JSON.stringify({ path, destination, locationId }),
    });
  },

  // Trash
  listTrash(): Promise<{ items: TrashItem[] }> {
    return requestJson('/api/trash');
  },

  restoreTrash(ids: string[]): Promise<{ restored: string[] }> {
    return requestJson('/api/trash/restore', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  },

  deleteTrashPermanently(ids: string[]): Promise<{ deletedCount: number }> {
    return requestJson('/api/trash/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  },

  emptyTrash(): Promise<{ deletedCount: number }> {
    return requestJson('/api/trash/empty', { method: 'POST' });
  },

  // Cloud Sync
  listRemotes(): Promise<{ remotes: CloudRemote[]; history: SyncHistoryEntry[] }> {
    return requestJson('/api/sync/remotes');
  },

  createRemote(payload: {
    name: string;
    provider: SyncProviderType;
    region?: string;
    bucket?: string;
    endpoint?: string;
    prefix?: string;
    accessKey?: string;
    secretKey?: string;
    username?: string;
    password?: string;
    direction?: SyncDirection;
    conflictPolicy?: ConflictPolicy;
    autoSync?: AutoSyncInterval;
  }): Promise<{ remote: CloudRemote }> {
    return requestJson('/api/sync/remotes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateRemote(
    id: string,
    patch: Partial<Pick<CloudRemote, 'name' | 'direction' | 'conflictPolicy' | 'autoSync'>>
  ): Promise<{ remote: CloudRemote }> {
    return requestJson(`/api/sync/remotes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteRemote(id: string): Promise<{ deleted: boolean }> {
    return requestJson(`/api/sync/remotes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  getSyncDiff(id: string, direction?: SyncDirection): Promise<SyncDiffResponse> {
    const q = direction ? `?direction=${encodeURIComponent(direction)}` : '';
    return requestJson(`/api/sync/remotes/${encodeURIComponent(id)}/diff${q}`);
  },

  runSync(
    id: string,
    options?: { direction?: SyncDirection; conflictPolicy?: ConflictPolicy }
  ): Promise<{ historyEntry: SyncHistoryEntry; remote: CloudRemote }> {
    return requestJson(`/api/sync/remotes/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify(options || {}),
    });
  },

  // System stats
  getSystemStats(): Promise<SystemStats> {
    return requestJson('/api/system/stats');
  },
};
