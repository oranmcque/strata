export type FileCategory = 'folder' | 'code' | 'document' | 'media' | 'archive' | 'other';

export interface FileEntry {
  name: string;
  path: string;
  parentPath: string;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  extension: string;
  category: FileCategory;
  modeOctal: string;
  modeSymbolic: string;
  isTextEditable: boolean;
  isPreviewImage: boolean;
  starred: boolean;
  itemCount?: number;
}

export interface TrashItem {
  id: string;
  name: string;
  originalPath: string;
  isDirectory: boolean;
  size: number;
  deletedAt: number;
  storedName: string;
}

export interface FolderTreeNode {
  name: string;
  path: string;
  children: FolderTreeNode[];
}

export type SyncProviderType = 'mirror' | 's3' | 'webdav';
export type SyncDirection = 'bidirectional' | 'push' | 'pull';
export type ConflictPolicy = 'newest' | 'prefer-local' | 'prefer-remote';
export type AutoSyncInterval = 'off' | '5m' | '15m' | '60m';
export type SyncItemAction = 'synced' | 'push' | 'pull' | 'conflict' | 'delete-remote' | 'delete-local';

export interface CloudRemote {
  id: string;
  name: string;
  provider: SyncProviderType;
  region?: string;
  bucket?: string;
  endpoint?: string;
  prefix?: string;
  accessKey?: string;
  username?: string;
  hasCredentials: boolean;
  direction: SyncDirection;
  conflictPolicy: ConflictPolicy;
  autoSync: AutoSyncInterval;
  lastSyncedAt: number | null;
  lastStatus: 'idle' | 'synced' | 'error';
  lastError: string | null;
  createdAt: number;
}

export interface SyncDiffItem {
  relPath: string;
  action: SyncItemAction;
  reason: string;
  localSize: number | null;
  remoteSize: number | null;
  localMtimeMs: number | null;
  remoteMtimeMs: number | null;
}

export interface SyncDiffResponse {
  remote: CloudRemote;
  direction: SyncDirection;
  items: SyncDiffItem[];
  summary: {
    synced: number;
    toPush: number;
    toPull: number;
    conflicts: number;
    toDelete: number;
  };
}

export interface SyncHistoryEntry {
  id: string;
  remoteId: string;
  remoteName: string;
  direction: SyncDirection;
  timestamp: number;
  pushed: number;
  pulled: number;
  deleted: number;
  bytesTransferred: number;
  status: 'success' | 'error';
  message: string;
}

export interface PrimarySyncMap {
  remoteId: string | null;
  remoteName: string | null;
  pendingCount: number;
  statuses: Record<string, SyncItemAction>;
}

export interface SystemStats {
  storage: {
    totalBytes: number;
    quotaBytes: number;
    fileCount: number;
    folderCount: number;
    trashBytes: number;
    trashCount: number;
    categories: Record<'code' | 'document' | 'media' | 'archive' | 'other', number>;
  };
  server: {
    hostname: string;
    rssBytes: number;
    uptimeSec: number;
    authProtected: boolean;
  };
}

export type ActiveSection = 'files' | 'recent' | 'starred' | 'sync' | 'trash';
export type ViewMode = 'list' | 'grid';
export type SortField = 'name' | 'size' | 'mtimeMs';
export type SortOrder = 'asc' | 'desc';

export interface ClipboardState {
  mode: 'cut' | 'copy';
  paths: string[];
}

export interface ToastNotice {
  id: string;
  message: string;
  tone: 'neutral' | 'success' | 'error';
  undoAction?: () => Promise<void>;
  undoLabel?: string;
}
