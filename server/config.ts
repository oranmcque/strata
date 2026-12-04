import crypto from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';

export const DATA_ROOT = path.resolve(process.cwd(), 'vps-data');
export const DEFAULT_FILES_ROOT = process.env.VPS_ROOT_DIR?.trim()
  ? path.resolve(process.env.VPS_ROOT_DIR.trim())
  : path.join(DATA_ROOT, 'files');
export const CONFIG_FILE_PATH = path.join(DATA_ROOT, 'strata.config.json');

export type LocationIcon = 'drive' | 'folder' | 'server' | 'cloud-mount';
export type ViewDensityMode = 'list' | 'compact' | 'grid';
export type SortFieldConfig = 'name' | 'size' | 'mtimeMs';
export type SortOrderConfig = 'asc' | 'desc';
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
  defaultSortField: SortFieldConfig;
  defaultSortOrder: SortOrderConfig;
  foldersFirst: boolean;
  humanReadableSizes: boolean;
  timeFormat: '12h' | '24h';
  timestampStyle: 'relative' | 'absolute';
  theme: 'dark' | 'light';
  accentColor: string;
}

export interface TransfersConfig {
  maxFileSizeMb: number; // 0 = unlimited
  chunkSizeMb: number;
  conflictBehavior: ConflictBehavior;
  trashAutoPurgeDays: number; // 0 = manual only
  inlineEditorExtensions: string[];
}

export interface SecurityConfigStored {
  protectedPaths: string[];
  passwordEnabled: boolean;
  passwordHash: string | null;
  sessionTimeout: SessionTimeoutOption;
}

export interface StrataConfigStored {
  version: number;
  locations: LocationConfig[];
  interface: InterfaceConfig;
  transfers: TransfersConfig;
  security: SecurityConfigStored;
}

export interface SecurityConfigPublic {
  protectedPaths: string[];
  passwordEnabled: boolean;
  hasPassword: boolean;
  sessionTimeout: SessionTimeoutOption;
  envTokenActive: boolean;
}

export interface StrataConfigPublic {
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

export function createDefaultConfig(): StrataConfigStored {
  return {
    version: 1,
    locations: [
      {
        id: 'vps-workspace',
        label: 'VPS Workspace',
        path: DEFAULT_FILES_ROOT,
        icon: 'server',
        followSymlinks: false,
        readOnly: false,
        trashEnabled: true,
      },
    ],
    interface: {
      defaultViewMode: 'list',
      rememberFolderView: true,
      showHiddenFiles: false,
      defaultSortField: 'name',
      defaultSortOrder: 'asc',
      foldersFirst: true,
      humanReadableSizes: true,
      timeFormat: '24h',
      timestampStyle: 'relative',
      theme: 'dark',
      accentColor: '#2563eb',
    },
    transfers: {
      maxFileSizeMb: 5120,
      chunkSizeMb: 10,
      conflictBehavior: 'auto-rename',
      trashAutoPurgeDays: 30,
      inlineEditorExtensions: [
        '.conf',
        '.yml',
        '.yaml',
        '.json',
        '.sh',
        '.md',
        '.env',
        '.txt',
        '.ini',
        '.log',
      ],
    },
    security: {
      protectedPaths: ['/boot', '/proc', '/sys', '/dev', '/run'],
      passwordEnabled: false,
      passwordHash: null,
      sessionTimeout: '24h',
    },
  };
}

let cachedConfig: StrataConfigStored | null = null;

// In-memory session store & HMAC secret (never written to disk)
const SESSION_SECRET = process.env.STRATA_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const activeSessions = new Map<string, { createdAt: number; expiresAt: number | null }>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function timeoutToMs(timeout: SessionTimeoutOption): number | null {
  switch (timeout) {
    case '1h':
      return 60 * 60 * 1000;
    case '24h':
      return 24 * 60 * 60 * 1000;
    case '7d':
      return 7 * 24 * 60 * 60 * 1000;
    case 'never':
      return null;
  }
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function checkLoginRateLimit(ipKey: string): boolean {
  const now = Date.now();
  const rec = loginAttempts.get(ipKey);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(ipKey, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  rec.count++;
  return rec.count <= 12;
}

export function createSessionToken(timeout: SessionTimeoutOption): { token: string; expiresAt: number | null } {
  const rawId = crypto.randomBytes(24).toString('hex');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(rawId).digest('hex');
  const token = `${rawId}.${sig}`;
  const now = Date.now();
  const ttl = timeoutToMs(timeout);
  const expiresAt = ttl === null ? null : now + ttl;
  activeSessions.set(token, { createdAt: now, expiresAt });
  return { token, expiresAt };
}

export function verifySessionToken(token: string): boolean {
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const rawId = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(rawId).digest('hex');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  const session = activeSessions.get(token);
  if (!session) return false;
  if (session.expiresAt !== null && Date.now() > session.expiresAt) {
    activeSessions.delete(token);
    return false;
  }
  return true;
}

export function revokeSessionToken(token: string): void {
  activeSessions.delete(token);
}

export function revokeAllSessions(): void {
  activeSessions.clear();
}

export function normalizeAbsoluteDir(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Path must be a non-empty valid absolute path');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('Location path must be an absolute path starting with "/"');
  }
  const resolved = path.resolve(trimmed);
  return resolved;
}

function mergeWithDefaults(raw: Partial<StrataConfigStored>): StrataConfigStored {
  const defaults = createDefaultConfig();
  const locations =
    Array.isArray(raw.locations) && raw.locations.length > 0
      ? raw.locations.map((loc, idx) => ({
          id: typeof loc.id === 'string' && loc.id.trim() ? loc.id.trim() : `loc-${idx + 1}`,
          label: typeof loc.label === 'string' && loc.label.trim() ? loc.label.trim() : `Location ${idx + 1}`,
          path: typeof loc.path === 'string' && path.isAbsolute(loc.path) ? path.resolve(loc.path) : DEFAULT_FILES_ROOT,
          icon: (['drive', 'folder', 'server', 'cloud-mount'].includes(loc.icon) ? loc.icon : 'folder') as LocationIcon,
          followSymlinks: Boolean(loc.followSymlinks),
          readOnly: Boolean(loc.readOnly),
          trashEnabled: loc.trashEnabled !== false,
        }))
      : defaults.locations;

  return {
    version: 1,
    locations,
    interface: {
      ...defaults.interface,
      ...(raw.interface || {}),
    },
    transfers: {
      ...defaults.transfers,
      ...(raw.transfers || {}),
      inlineEditorExtensions: Array.isArray(raw.transfers?.inlineEditorExtensions)
        ? raw.transfers!.inlineEditorExtensions
        : defaults.transfers.inlineEditorExtensions,
    },
    security: {
      ...defaults.security,
      ...(raw.security || {}),
      protectedPaths: Array.isArray(raw.security?.protectedPaths)
        ? raw.security!.protectedPaths
        : defaults.security.protectedPaths,
    },
  };
}

export async function atomicWriteConfig(cfg: StrataConfigStored): Promise<void> {
  await fsPromises.mkdir(DATA_ROOT, { recursive: true });
  const tmpPath = path.join(DATA_ROOT, `.strata.config.tmp.${process.pid}.${Date.now()}`);
  await fsPromises.writeFile(tmpPath, JSON.stringify(cfg, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fsPromises.rename(tmpPath, CONFIG_FILE_PATH);
  cachedConfig = cfg;
}

export async function ensureConfigLoaded(): Promise<StrataConfigStored> {
  if (cachedConfig) return cachedConfig;
  await fsPromises.mkdir(DEFAULT_FILES_ROOT, { recursive: true });

  try {
    const raw = await fsPromises.readFile(CONFIG_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StrataConfigStored>;
    cachedConfig = mergeWithDefaults(parsed);
    return cachedConfig;
  } catch {
    const defaults = createDefaultConfig();
    await atomicWriteConfig(defaults);
    return defaults;
  }
}

export function getActiveConfig(): StrataConfigStored {
  if (!cachedConfig) {
    cachedConfig = createDefaultConfig();
  }
  return cachedConfig;
}

export function toPublicConfig(cfg: StrataConfigStored): StrataConfigPublic {
  return {
    version: cfg.version,
    locations: cfg.locations,
    interface: cfg.interface,
    transfers: cfg.transfers,
    security: {
      protectedPaths: cfg.security.protectedPaths,
      passwordEnabled: cfg.security.passwordEnabled,
      hasPassword: Boolean(cfg.security.passwordHash),
      sessionTimeout: cfg.security.sessionTimeout,
      envTokenActive: Boolean(process.env.STRATA_ACCESS_TOKEN?.trim()),
    },
  };
}

export function getLocationById(locationId?: string): LocationConfig {
  const cfg = getActiveConfig();
  if (locationId) {
    const found = cfg.locations.find((l) => l.id === locationId);
    if (!found) {
      throw new Error(`Unknown storage location "${locationId}"`);
    }
    return found;
  }
  return cfg.locations[0];
}

function explainOsError(err: unknown, targetPath: string): { code: string; message: string } {
  const code = (err as NodeJS.ErrnoException)?.code || 'ERR_UNKNOWN';
  switch (code) {
    case 'ENOENT':
      return { code, message: `Path "${targetPath}" does not exist on disk.` };
    case 'EACCES':
    case 'EPERM':
      return {
        code,
        message: `Permission denied (${code}) accessing "${targetPath}". Check Unix ownership or FUSE/rclone allow_other mount options.`,
      };
    case 'ENOTDIR':
      return { code, message: `"${targetPath}" is a file, not a directory.` };
    case 'EIO':
    case 'ENOTCONN':
    case 'ESTALE':
      return {
        code,
        message: `Mount I/O error (${code}) on "${targetPath}". The FUSE/network mount may be disconnected or stale.`,
      };
    default:
      return {
        code,
        message: err instanceof Error ? err.message : `Unable to access "${targetPath}" (${code}).`,
      };
  }
}

/**
 * Synchronous + statfs live validation of a candidate location path.
 */
export async function validateLocationPath(rawPath: string, readOnly: boolean = false): Promise<PathValidationResult> {
  let normalizedPath: string;
  try {
    normalizedPath = normalizeAbsoluteDir(rawPath);
  } catch (err) {
    return {
      valid: false,
      exists: false,
      isDirectory: false,
      readable: false,
      writable: false,
      normalizedPath: rawPath,
      code: 'EINVAL',
      message: err instanceof Error ? err.message : 'Invalid absolute path',
    };
  }

  if (!fs.existsSync(normalizedPath)) {
    return {
      valid: false,
      exists: false,
      isDirectory: false,
      readable: false,
      writable: false,
      normalizedPath,
      code: 'ENOENT',
      message: `Directory "${normalizedPath}" does not exist.`,
    };
  }

  try {
    const st = fs.statSync(normalizedPath);
    if (!st.isDirectory()) {
      return {
        valid: false,
        exists: true,
        isDirectory: false,
        readable: false,
        writable: false,
        normalizedPath,
        code: 'ENOTDIR',
        message: `"${normalizedPath}" exists but is not a directory.`,
      };
    }
  } catch (err) {
    const info = explainOsError(err, normalizedPath);
    return {
      valid: false,
      exists: true,
      isDirectory: false,
      readable: false,
      writable: false,
      normalizedPath,
      code: info.code,
      message: info.message,
    };
  }

  let readable = false;
  let writable = false;

  try {
    fs.accessSync(normalizedPath, fs.constants.R_OK);
    readable = true;
  } catch (err) {
    const info = explainOsError(err, normalizedPath);
    return {
      valid: false,
      exists: true,
      isDirectory: true,
      readable: false,
      writable: false,
      normalizedPath,
      code: info.code,
      message: info.message,
    };
  }

  try {
    fs.accessSync(normalizedPath, fs.constants.W_OK);
    writable = true;
  } catch (err) {
    if (!readOnly) {
      const info = explainOsError(err, normalizedPath);
      return {
        valid: false,
        exists: true,
        isDirectory: true,
        readable: true,
        writable: false,
        normalizedPath,
        code: info.code,
        message: `Readable, but not writable (${info.code}). Enable "Read-Only Lock" for this mount or fix write permissions.`,
      };
    }
  }

  let disk: PathValidationResult['disk'];
  try {
    const statfs = await fsPromises.statfs(normalizedPath);
    const totalBytes = Number(statfs.blocks) * Number(statfs.bsize);
    const freeBytes = Number(statfs.bavail) * Number(statfs.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    disk = { totalBytes, usedBytes, freeBytes };
  } catch {
    // statfs optional on some virtual FUSE mounts
  }

  return {
    valid: true,
    exists: true,
    isDirectory: true,
    readable,
    writable,
    normalizedPath,
    message: writable
      ? 'Verified — read & write access available.'
      : 'Verified — read-only access confirmed.',
    disk,
  };
}

export async function getLocationMountHealth(loc: LocationConfig): Promise<MountHealth> {
  const check = await validateLocationPath(loc.path, loc.readOnly);
  const totalBytes = check.disk?.totalBytes ?? 0;
  const freeBytes = check.disk?.freeBytes ?? 0;
  const usedBytes = check.disk?.usedBytes ?? 0;
  const usedPercent = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 1000) / 10) : 0;

  return {
    locationId: loc.id,
    label: loc.label,
    path: loc.path,
    icon: loc.icon,
    readOnly: loc.readOnly,
    trashEnabled: loc.trashEnabled,
    available: check.valid,
    readable: check.readable,
    writable: check.writable,
    totalBytes,
    usedBytes,
    freeBytes,
    usedPercent,
    error: check.valid ? null : check.message,
  };
}

export async function getAllMountHealth(cfg: StrataConfigStored = getActiveConfig()): Promise<MountHealth[]> {
  return Promise.all(cfg.locations.map((loc) => getLocationMountHealth(loc)));
}

export interface SettingsUpdatePayload {
  locations?: Array<Partial<LocationConfig>>;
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

/**
 * Validates every location & setting, writes atomically to strata.config.json, and hot-reloads in memory.
 */
export async function saveAndHotReloadSettings(payload: SettingsUpdatePayload): Promise<{
  config: StrataConfigStored;
  mounts: MountHealth[];
  sessionInvalidated: boolean;
}> {
  const current = getActiveConfig();
  const next: StrataConfigStored = structuredClone(current);
  let sessionInvalidated = false;

  // 1. Validate Locations
  if (Array.isArray(payload.locations)) {
    if (payload.locations.length === 0) {
      throw new Error('At least one storage location must be configured.');
    }

    const seenIds = new Set<string>();
    const validatedLocations: LocationConfig[] = [];

    for (let i = 0; i < payload.locations.length; i++) {
      const raw = payload.locations[i];
      const label = String(raw.label || '').trim();
      if (!label || label.length > 60) {
        throw new Error(`Location #${i + 1} requires a label between 1 and 60 characters.`);
      }

      const rawPath = String(raw.path || '').trim();
      const readOnly = Boolean(raw.readOnly);
      const check = await validateLocationPath(rawPath, readOnly);
      if (!check.valid) {
        throw new Error(`Location "${label}" (${rawPath}): ${check.message}`);
      }

      let id = typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{2,48}$/.test(raw.id.trim())
        ? raw.id.trim()
        : `loc-${crypto.randomBytes(4).toString('hex')}`;
      while (seenIds.has(id)) {
        id = `${id}-${i + 1}`;
      }
      seenIds.add(id);

      const icon: LocationIcon = ['drive', 'folder', 'server', 'cloud-mount'].includes(String(raw.icon))
        ? (raw.icon as LocationIcon)
        : 'folder';

      validatedLocations.push({
        id,
        label,
        path: check.normalizedPath,
        icon,
        followSymlinks: Boolean(raw.followSymlinks),
        readOnly,
        trashEnabled: raw.trashEnabled !== false,
      });
    }

    next.locations = validatedLocations;
  }

  // 2. Interface settings
  if (payload.interface) {
    const ui = payload.interface;
    if (ui.defaultViewMode === 'list' || ui.defaultViewMode === 'compact') {
      next.interface.defaultViewMode = ui.defaultViewMode;
    }
    if (typeof ui.rememberFolderView === 'boolean') next.interface.rememberFolderView = ui.rememberFolderView;
    if (typeof ui.showHiddenFiles === 'boolean') next.interface.showHiddenFiles = ui.showHiddenFiles;
    if (ui.defaultSortField && ['name', 'size', 'mtimeMs'].includes(ui.defaultSortField)) {
      next.interface.defaultSortField = ui.defaultSortField;
    }
    if (ui.defaultSortOrder && ['asc', 'desc'].includes(ui.defaultSortOrder)) {
      next.interface.defaultSortOrder = ui.defaultSortOrder;
    }
    if (typeof ui.foldersFirst === 'boolean') next.interface.foldersFirst = ui.foldersFirst;
    if (typeof ui.humanReadableSizes === 'boolean') next.interface.humanReadableSizes = ui.humanReadableSizes;
    if (ui.timeFormat === '12h' || ui.timeFormat === '24h') next.interface.timeFormat = ui.timeFormat;
    if (ui.timestampStyle === 'relative' || ui.timestampStyle === 'absolute') {
      next.interface.timestampStyle = ui.timestampStyle;
    }
    if (ui.theme === 'dark' || ui.theme === 'light') next.interface.theme = ui.theme;
    if (typeof ui.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ui.accentColor.trim())) {
      next.interface.accentColor = ui.accentColor.trim().toLowerCase();
    }
  }

  // 3. Transfers & File Ops settings
  if (payload.transfers) {
    const tr = payload.transfers;
    if (typeof tr.maxFileSizeMb === 'number' && Number.isFinite(tr.maxFileSizeMb) && tr.maxFileSizeMb >= 0) {
      next.transfers.maxFileSizeMb = Math.round(tr.maxFileSizeMb);
    }
    if (typeof tr.chunkSizeMb === 'number' && Number.isFinite(tr.chunkSizeMb) && tr.chunkSizeMb >= 1 && tr.chunkSizeMb <= 100) {
      next.transfers.chunkSizeMb = Math.round(tr.chunkSizeMb);
    }
    if (tr.conflictBehavior && ['ask', 'auto-rename', 'overwrite'].includes(tr.conflictBehavior)) {
      next.transfers.conflictBehavior = tr.conflictBehavior;
    }
    if (typeof tr.trashAutoPurgeDays === 'number' && Number.isFinite(tr.trashAutoPurgeDays) && tr.trashAutoPurgeDays >= 0) {
      next.transfers.trashAutoPurgeDays = Math.round(tr.trashAutoPurgeDays);
    }
    if (Array.isArray(tr.inlineEditorExtensions)) {
      const cleaned = Array.from(
        new Set(
          tr.inlineEditorExtensions
            .map((ext) => String(ext || '').trim().toLowerCase())
            .filter(Boolean)
            .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
            .filter((ext) => /^\.[a-z0-9._-]{1,24}$/.test(ext))
        )
      );
      next.transfers.inlineEditorExtensions = cleaned;
    }
  }

  // 4. Security settings
  if (payload.security) {
    const sec = payload.security;
    if (Array.isArray(sec.protectedPaths)) {
      const cleanedPaths: string[] = [];
      for (const p of sec.protectedPaths) {
        const trimmed = String(p || '').trim();
        if (!trimmed) continue;
        if (!path.isAbsolute(trimmed)) {
          throw new Error(`Protected blacklist path "${trimmed}" must be an absolute path.`);
        }
        const norm = path.resolve(trimmed);
        if (norm === path.sep) {
          throw new Error('Cannot add "/" itself to the protected blacklist.');
        }
        if (!cleanedPaths.includes(norm)) cleanedPaths.push(norm);
      }
      next.security.protectedPaths = cleanedPaths;
    }

    if (sec.sessionTimeout && ['1h', '24h', '7d', 'never'].includes(sec.sessionTimeout)) {
      next.security.sessionTimeout = sec.sessionTimeout;
    }

    if (sec.clearPassword) {
      next.security.passwordHash = null;
      next.security.passwordEnabled = false;
      revokeAllSessions();
      sessionInvalidated = true;
    } else if (typeof sec.newPassword === 'string' && sec.newPassword.length > 0) {
      if (sec.newPassword.length < 4) {
        throw new Error('Password or PIN must be at least 4 characters.');
      }
      next.security.passwordHash = hashPasswordScrypt(sec.newPassword);
      next.security.passwordEnabled = sec.passwordEnabled !== false;
      revokeAllSessions();
      sessionInvalidated = true;
    } else if (typeof sec.passwordEnabled === 'boolean') {
      if (sec.passwordEnabled && !next.security.passwordHash) {
        throw new Error('Set a password or PIN before enabling UI lock.');
      }
      if (sec.passwordEnabled !== next.security.passwordEnabled) {
        next.security.passwordEnabled = sec.passwordEnabled;
        if (!sec.passwordEnabled) {
          revokeAllSessions();
        }
      }
    }
  }

  await atomicWriteConfig(next);
  const mounts = await getAllMountHealth(next);
  return { config: next, mounts, sessionInvalidated };
}
