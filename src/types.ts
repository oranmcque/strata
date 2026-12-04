export type FileCategory = 'folder' | 'code' | 'document' | 'media' | 'archive' | 'other';
export type LocationIcon = 'drive' | 'folder' | 'server' | 'cloud-mount';
export type ConflictBehavior = 'ask' | 'auto-rename' | 'overwrite';
export type SessionTimeoutOption = '1h' | '24h' | '7d' | 'never';

export interface LocationConfig {
  id: string;
  label: string;
  path: string;
  icon: LocationIcon;
  followSymlinks: boolean;
  readOnly: boolean;
  trashEnabled: boolean;
}

export interface InterfaceConfig {
  defaultViewMode: 'list' | 'compact';
  rememberFolderView: boolean;
  showHiddenFiles: boolean;
  defaultSortField: SortField;
  defaultSortOrder: SortOrder;
  foldersFirst: boolean;
  humanReadableSizes: boolean;
  timeFormat: '12h' | '24h';
  timestampStyle: 'relative' | 'absolute';
  theme: 'dark' | 'light';
  accentColor: string;
}

export interface TransfersConfig {
  maxFileSizeMb: number;
  chunkSizeMb: number;
  conflictBehavior: ConflictBehavior;
  trashAutoPurgeDays: number;
  inlineEditorExtensions: string[];
}

export interface SecurityConfigPublic {
  protectedPaths: string[];
  passwordEnabled: boolean;
  hasPassword: boolean;
  sessionTimeout: SessionTimeoutOption;
  envTokenActive: boolean;
}

export interface StrataConfig {
  version: number;
  locations: LocationConfig[];
  interface: InterfaceConfig;
  transfers: TransfersConfig;
  security: SecurityConfigPublic;
}

export interface MountHealth {
  locationId: string;
  label: string;
  path: string;
  icon: LocationIcon;
  readOnly: boolean;
  trashEnabled: boolean;
  available: boolean;
  readable: boolean;
  writable: boolean;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  error: string | null;
}

export interface PathValidationResult {
  valid: boolean;
  exists: boolean;
  isDirectory: boolean;
  readable: boolean;
  writable: boolean;
  normalizedPath: string;
  code?: string;
  message: string;
  disk?: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
  };
}

export interface FileEntry {
  locationId: string;
  name: string;
  path: string;
  parentPath: string;
  isDirectory: boolean;
  isSymlink: boolean;
  isHidden: boolean;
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
  locationId: string;
  locationLabel: string;
  name: string;
  originalPath: string;
  isDirectory: boolean;
  size: number;
  deletedAt: number;
  storedName: string;
}

export interface FolderTreeNode {
  locationId: string;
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
  mounts: MountHealth[];
  trash: {
    trashBytes: number;
    trashCount: number;
  };
  server: {
    hostname: string;
    rssBytes: number;
    uptimeSec: number;
    authProtected: boolean;
  };
}

export type ActiveSection = 'files' | 'editor' | 'recent' | 'starred' | 'sync' | 'trash' | 'settings';
export type ViewMode = 'list' | 'compact' | 'grid';
export type SortField = 'name' | 'size' | 'mtimeMs';
export type SortOrder = 'asc' | 'desc';

export interface ClipboardState {
  mode: 'cut' | 'copy';
  sourceLocationId: string;
  paths: string[];
}

export interface ToastNotice {
  id: string;
  message: string;
  tone: 'neutral' | 'success' | 'error';
  undoAction?: () => Promise<void>;
  undoLabel?: string;
}
