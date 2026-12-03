import type {
  AutoSyncInterval,
  CloudRemote,
  ConflictPolicy,
  FileEntry,
  FolderTreeNode,
  PrimarySyncMap,
  SyncDiffResponse,
  SyncDirection,
  SyncHistoryEntry,
  SyncProviderType,
  SystemStats,
  TrashItem,
} from '../types';

// Stored strictly in JS memory (never localStorage/sessionStorage)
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
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      // ignore non-json error body
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return (await res.json()) as T;
}

export const api = {
  getAuthStatus(): Promise<{ authRequired: boolean; hostname: string; platform: string; rootLabel: string }> {
    return requestJson('/api/auth/status');
  },

  listFiles(path: string): Promise<{ path: string; entries: FileEntry[]; syncMap: PrimarySyncMap }> {
    return requestJson(`/api/files?path=${encodeURIComponent(path)}`);
  },

  searchFiles(q: string, category: string = 'all'): Promise<{ entries: FileEntry[] }> {
    return requestJson(`/api/files/search?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}`);
  },

  listStarred(): Promise<{ entries: FileEntry[]; syncMap: PrimarySyncMap }> {
    return requestJson('/api/files/starred');
  },

  listRecent(): Promise<{ entries: FileEntry[]; syncMap: PrimarySyncMap }> {
    return requestJson('/api/files/recent');
  },

  getFolderTree(): Promise<{ tree: FolderTreeNode }> {
    return requestJson('/api/files/tree');
  },

  readFileContent(path: string): Promise<{ entry: FileEntry; content: string; sha256: string }> {
    return requestJson(`/api/files/content?path=${encodeURIComponent(path)}`);
  },

  saveFileContent(path: string, content: string): Promise<{ entry: FileEntry; sha256: string }> {
    return requestJson('/api/files/content', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    });
  },

  getFileDetails(path: string): Promise<{ entry: FileEntry; sha256: string | null }> {
    return requestJson(`/api/files/details?path=${encodeURIComponent(path)}`);
  },

  getPreviewUrl(path: string): string {
    return `/api/files/preview?path=${encodeURIComponent(path)}`;
  },

  getDownloadUrl(path: string): string {
    return `/api/files/download?path=${encodeURIComponent(path)}`;
  },

  async downloadBatch(paths: string[]): Promise<void> {
    const res = await fetch('/api/files/download-batch', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths }),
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

  createFolder(parentPath: string, name: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/folder', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name }),
    });
  },

  createFile(parentPath: string, name: string, content: string = ''): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/create', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name, content }),
    });
  },

  uploadFiles(
    targetDir: string,
    files: File[],
    onProgress?: (pct: number) => void
  ): Promise<{ uploaded: string[] }> {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('path', targetDir);
      for (const file of files) {
        form.append('files', file);
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/files/upload');
      if (inMemoryToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${inMemoryToken}`);
      }
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            reject(new Error(parsed?.error || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.send(form);
    });
  },

  renameEntry(path: string, newName: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/rename', {
      method: 'POST',
      body: JSON.stringify({ path, newName }),
    });
  },

  moveEntries(paths: string[], destination: string): Promise<{ moved: Array<{ from: string; to: string }> }> {
    return requestJson('/api/files/move', {
      method: 'POST',
      body: JSON.stringify({ paths, destination }),
    });
  },

  copyEntries(paths: string[], destination: string): Promise<{ copied: Array<{ from: string; to: string }> }> {
    return requestJson('/api/files/copy', {
      method: 'POST',
      body: JSON.stringify({ paths, destination }),
    });
  },

  deleteEntries(paths: string[]): Promise<{ trashed: TrashItem[] }> {
    return requestJson('/api/files/delete', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    });
  },

  toggleStar(path: string): Promise<{ path: string; starred: boolean }> {
    return requestJson('/api/files/star', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },

  chmodEntry(path: string, mode: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/chmod', {
      method: 'POST',
      body: JSON.stringify({ path, mode }),
    });
  },

  compressEntries(paths: string[], destination: string, name: string): Promise<{ entry: FileEntry }> {
    return requestJson('/api/files/compress', {
      method: 'POST',
      body: JSON.stringify({ paths, destination, name }),
    });
  },

  extractArchive(path: string, destination?: string): Promise<{ extractedTo: string; fileCount: number }> {
    return requestJson('/api/files/extract', {
      method: 'POST',
      body: JSON.stringify({ path, destination }),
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
