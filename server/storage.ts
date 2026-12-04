import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { unzipSync, zipSync } from 'fflate';
import {
  type ConflictBehavior,
  DATA_ROOT,
  DEFAULT_FILES_ROOT,
  getActiveConfig,
  getLocationById,
  type LocationConfig,
} from './config.ts';
import {
  formatOctalMode,
  getFileCategory,
  getSafeRasterMime,
  isPathProtected,
  isTextEditable,
  resolveLocationPath,
  resolveSafePath,
  validateEntryName,
} from './security.ts';

export { DATA_ROOT };
export const VPS_FILES_ROOT = DEFAULT_FILES_ROOT;
export const TRASH_DIR = path.join(DATA_ROOT, '.trash');
export const CHUNKS_DIR = path.join(DATA_ROOT, '.chunks');
export const TRASH_INDEX_FILE = path.join(DATA_ROOT, 'trash-index.json');
export const META_STATE_FILE = path.join(DATA_ROOT, 'workspace-state.json');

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
  category: 'folder' | 'code' | 'document' | 'media' | 'archive' | 'other';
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

export interface WorkspaceState {
  starred: Array<{ locationId: string; path: string } | string>;
  recent: Array<{ locationId?: string; path: string; openedAt: number }>;
}

export interface FolderTreeNode {
  locationId: string;
  name: string;
  path: string;
  children: FolderTreeNode[];
}

export async function sha256File(absPath: string): Promise<string> {
  const buf = await fs.readFile(absPath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function starKey(locationId: string, relPath: string): string {
  return `${locationId}::${relPath}`;
}

function normalizeStarredSet(state: WorkspaceState, defaultLocId: string): Set<string> {
  const set = new Set<string>();
  for (const item of state.starred) {
    if (typeof item === 'string') {
      set.add(starKey(defaultLocId, item));
    } else if (item && typeof item.path === 'string') {
      set.add(starKey(item.locationId || defaultLocId, item.path));
    }
  }
  return set;
}

export async function getWorkspaceState(): Promise<WorkspaceState> {
  return readJsonFile<WorkspaceState>(META_STATE_FILE, { starred: [], recent: [] });
}

export async function saveWorkspaceState(state: WorkspaceState): Promise<void> {
  await writeJsonFile(META_STATE_FILE, state);
}

export async function getTrashIndex(): Promise<TrashItem[]> {
  const raw = await readJsonFile<TrashItem[]>(TRASH_INDEX_FILE, []);
  const cfg = getActiveConfig();
  const purgeDays = cfg.transfers.trashAutoPurgeDays;

  if (purgeDays > 0 && raw.length > 0) {
    const cutoff = Date.now() - purgeDays * 24 * 60 * 60 * 1000;
    const expired = raw.filter((item) => item.deletedAt < cutoff);
    if (expired.length > 0) {
      for (const item of expired) {
        await fs.rm(path.join(TRASH_DIR, item.storedName), { recursive: true, force: true }).catch(() => {});
      }
      const remaining = raw.filter((item) => item.deletedAt >= cutoff);
      await saveTrashIndex(remaining);
      return remaining;
    }
  }

  return raw;
}

async function saveTrashIndex(items: TrashItem[]): Promise<void> {
  await writeJsonFile(TRASH_INDEX_FILE, items);
}

/**
 * Safe move across devices/mounts: falls back to copy+remove if fs.rename throws EXDEV.
 */
async function safeMoveFs(srcAbs: string, destAbs: string): Promise<void> {
  try {
    await fs.rename(srcAbs, destAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
      await fs.cp(srcAbs, destAbs, { recursive: true, force: true });
      await fs.rm(srcAbs, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

export async function recordRecentPath(locationId: string, relPath: string): Promise<void> {
  const state = await getWorkspaceState();
  const defaultLocId = getActiveConfig().locations[0]?.id || 'vps-workspace';
  const filtered = state.recent.filter(
    (r) => !((r.locationId || defaultLocId) === locationId && r.path === relPath)
  );
  filtered.unshift({ locationId, path: relPath, openedAt: Date.now() });
  state.recent = filtered.slice(0, 24);
  await saveWorkspaceState(state);
}

export async function toggleStarredPath(locationId: string, relPath: string): Promise<boolean> {
  const state = await getWorkspaceState();
  const defaultLocId = getActiveConfig().locations[0]?.id || 'vps-workspace';
  const normalized: Array<{ locationId: string; path: string }> = state.starred.map((s) =>
    typeof s === 'string' ? { locationId: defaultLocId, path: s } : { locationId: s.locationId || defaultLocId, path: s.path }
  );

  const exists = normalized.some((s) => s.locationId === locationId && s.path === relPath);
  if (exists) {
    state.starred = normalized.filter((s) => !(s.locationId === locationId && s.path === relPath));
  } else {
    state.starred = [...normalized, { locationId, path: relPath }];
  }
  await saveWorkspaceState(state);
  return !exists;
}

export async function ensureWorkspaceInitialized(): Promise<void> {
  await fs.mkdir(DEFAULT_FILES_ROOT, { recursive: true });
  await fs.mkdir(TRASH_DIR, { recursive: true });
  await fs.mkdir(CHUNKS_DIR, { recursive: true });

  const existing = await fs.readdir(DEFAULT_FILES_ROOT);
  if (existing.length > 0) return;

  const starterFiles: Record<string, string> = {
    'configs/nginx.conf': `worker_processes auto;

events {
  worker_connections 1024;
}

http {
  include mime.types;
  sendfile on;
  keepalive_timeout 65;

  server {
    listen 80;
    server_name vps.strata.local;

    location / {
      proxy_pass http://127.0.0.1:3000;
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
    }
  }
}
`,
    'configs/docker-compose.yml': `services:
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro

  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: app_prod
    volumes:
      - pg_data:/var/lib/postgresql/data

volumes:
  pg_data:
`,
    'deployments/deploy.sh': `#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/srv/production/api"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"

echo "Building release \${TIMESTAMP}..."
npm ci --omit=dev
systemctl reload app-api.service
echo "Deployment complete."
`,
    'deployments/release-notes.md': `# Release 2.4.0 — Dynamic Mounts & Sync

## Summary
- Added live Settings configuration backed by \`strata.config.json\`.
- Supported multi-location mounts (e.g. \`/mnt/hetzner\`, \`/\`) with per-mount Read-Only & Symlink controls.
- Protected OS directories are strictly blocked from browsing or modification.
`,
    'backups/manifest-2026-12.json': JSON.stringify(
      {
        snapshotId: 'snap-20261203-0400',
        node: 'vps-fra-01',
        retentionDays: 30,
        databases: ['app_prod', 'analytics_core'],
        verifiedChecksum: true,
      },
      null,
      2
    ),
    'notes/vps-runbook.md': `# VPS Maintenance Runbook

## Daily Checks
- Open **Settings -> Locations & Mounts** to attach mounted drives such as \`/mnt/hetzner\` or \`/\`.
- Verify live mount capacity bars in **Settings -> Security & System**.
- Use **Cloud Sync** to mirror configs and snapshots off-server.
`,
    'README.md': `# Strata VPS Workspace

Manage local VPS directories, mounted storage boxes, and cloud sync remotes from one lightweight web interface.
`,
  };

  for (const [rel, content] of Object.entries(starterFiles)) {
    const abs = path.join(DEFAULT_FILES_ROOT, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }

  const sampleZip = zipSync({
    'db-schema.sql': new TextEncoder().encode('-- Snapshot schema\nCREATE TABLE health_check (id INT PRIMARY KEY, checked_at TIMESTAMP);\n'),
    'env-template.txt': new TextEncoder().encode('NODE_ENV=production\nPORT=3000\n'),
  });
  await fs.writeFile(path.join(DEFAULT_FILES_ROOT, 'backups/schema-snapshot.zip'), Buffer.from(sampleZip));

  await saveWorkspaceState({
    starred: [
      { locationId: 'vps-workspace', path: 'configs' },
      { locationId: 'vps-workspace', path: 'deployments' },
      { locationId: 'vps-workspace', path: 'notes/vps-runbook.md' },
    ],
    recent: [
      { locationId: 'vps-workspace', path: 'notes/vps-runbook.md', openedAt: Date.now() - 1000 * 60 * 12 },
      { locationId: 'vps-workspace', path: 'configs/docker-compose.yml', openedAt: Date.now() - 1000 * 60 * 48 },
    ],
  });
}

async function computeDirSize(absDir: string, depth: number = 0): Promise<number> {
  if (depth > 8) return 0;
  let total = 0;
  try {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(absDir, entry.name);
      if (isPathProtected(full)) continue;
      if (entry.isDirectory()) {
        total += await computeDirSize(full, depth + 1);
      } else if (entry.isFile()) {
        const st = await fs.stat(full);
        total += st.size;
      }
    }
  } catch {
    return total;
  }
  return total;
}

async function buildEntry(
  location: LocationConfig,
  absPath: string,
  relPath: string,
  starredSet: Set<string>
): Promise<FileEntry | null> {
  if (isPathProtected(absPath)) return null;

  const lst = await fs.lstat(absPath);
  const isSymlink = lst.isSymbolicLink();
  let st = lst;

  if (isSymlink) {
    if (!location.followSymlinks) {
      // Show symlink entry metadata without dereferencing outside root
      st = lst;
    } else {
      try {
        const real = await fs.realpath(absPath);
        if (isPathProtected(real)) return null;
        st = await fs.stat(absPath);
      } catch {
        st = lst;
      }
    }
  }

  const isDirectory = st.isDirectory();
  const name = path.basename(relPath);
  const parentPath = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
  const { octal, symbolic } = formatOctalMode(st.mode);

  let itemCount: number | undefined;
  if (isDirectory) {
    try {
      const children = await fs.readdir(absPath);
      itemCount = children.length;
    } catch {
      itemCount = 0;
    }
  }

  return {
    locationId: location.id,
    name,
    path: relPath,
    parentPath,
    isDirectory,
    isSymlink,
    isHidden: name.startsWith('.'),
    size: isDirectory ? 0 : st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    extension: isDirectory ? '' : path.extname(name).toLowerCase(),
    category: getFileCategory(name, isDirectory),
    modeOctal: octal,
    modeSymbolic: symbolic,
    isTextEditable: !isDirectory && isTextEditable(name),
    isPreviewImage: !isDirectory && getSafeRasterMime(name) !== null,
    starred: starredSet.has(starKey(location.id, relPath)),
    itemCount,
  };
}

export async function listDirectory(
  relDir: string,
  locationId?: string,
  options?: { showHidden?: boolean }
): Promise<{ location: LocationConfig; path: string; entries: FileEntry[] }> {
  const location = getLocationById(locationId);
  const cfg = getActiveConfig();
  const showHidden = options?.showHidden ?? cfg.interface.showHiddenFiles;

  const { absPath, relPath } = await resolveLocationPath(location, relDir, { mustExist: true });
  const st = await fs.stat(absPath);
  if (!st.isDirectory()) {
    throw new Error('Target path is not a directory');
  }

  const state = await getWorkspaceState();
  const starredSet = normalizeStarredSet(state, cfg.locations[0]?.id || location.id);
  const names = await fs.readdir(absPath);

  const entries: FileEntry[] = [];
  for (const name of names) {
    if (!showHidden && name.startsWith('.')) continue;
    const childAbs = path.join(absPath, name);
    if (isPathProtected(childAbs)) continue;
    const childRel = relPath ? `${relPath}/${name}` : name;
    try {
      const built = await buildEntry(location, childAbs, childRel, starredSet);
      if (built) entries.push(built);
    } catch {
      // Skip unreadable entries (e.g. root-only files on '/')
    }
  }

  entries.sort((a, b) => {
    if (cfg.interface.foldersFirst && a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return { location, path: relPath, entries };
}

export async function listAllEntriesRecursive(
  baseRel: string = '',
  filter?: { query?: string; category?: string; locationId?: string; maxDepth?: number; maxResults?: number }
): Promise<FileEntry[]> {
  const location = getLocationById(filter?.locationId);
  const cfg = getActiveConfig();
  const showHidden = cfg.interface.showHiddenFiles;
  const state = await getWorkspaceState();
  const starredSet = normalizeStarredSet(state, cfg.locations[0]?.id || location.id);
  const results: FileEntry[] = [];
  const q = filter?.query?.trim().toLowerCase() || '';
  const maxDepth = filter?.maxDepth ?? (location.path === path.sep ? 4 : 8);
  const maxResults = filter?.maxResults ?? 300;

  async function walk(curAbs: string, curRel: string, depth: number) {
    if (depth > maxDepth || results.length >= maxResults) return;
    let names: string[];
    try {
      names = await fs.readdir(curAbs);
    } catch {
      return;
    }
    for (const name of names) {
      if (results.length >= maxResults) break;
      if (!showHidden && name.startsWith('.')) continue;
      const childAbs = path.join(curAbs, name);
      if (isPathProtected(childAbs)) continue;
      const childRel = curRel ? `${curRel}/${name}` : name;
      try {
        const entry = await buildEntry(location, childAbs, childRel, starredSet);
        if (!entry) continue;
        const matchesQuery = !q || entry.name.toLowerCase().includes(q) || entry.path.toLowerCase().includes(q);
        const matchesCat = !filter?.category || filter.category === 'all' || entry.category === filter.category;
        if (matchesQuery && matchesCat) {
          results.push(entry);
        }
        if (entry.isDirectory && !entry.isSymlink) {
          await walk(childAbs, childRel, depth + 1);
        }
      } catch {
        // skip
      }
    }
  }

  const { absPath, relPath } = await resolveLocationPath(location, baseRel, { mustExist: true });
  await walk(absPath, relPath, 0);
  return results;
}

export async function getStarredEntries(): Promise<FileEntry[]> {
  const cfg = getActiveConfig();
  const state = await getWorkspaceState();
  const defaultLocId = cfg.locations[0]?.id || 'vps-workspace';
  const starredSet = normalizeStarredSet(state, defaultLocId);
  const items: FileEntry[] = [];

  for (const raw of state.starred) {
    const locId = typeof raw === 'string' ? defaultLocId : raw.locationId || defaultLocId;
    const rel = typeof raw === 'string' ? raw : raw.path;
    try {
      const location = getLocationById(locId);
      const { absPath, relPath } = await resolveLocationPath(location, rel, { mustExist: true });
      const entry = await buildEntry(location, absPath, relPath, starredSet);
      if (entry) items.push(entry);
    } catch {
      // Skip deleted or removed locations
    }
  }
  return items;
}

export async function getRecentEntries(): Promise<FileEntry[]> {
  const cfg = getActiveConfig();
  const state = await getWorkspaceState();
  const defaultLocId = cfg.locations[0]?.id || 'vps-workspace';
  const starredSet = normalizeStarredSet(state, defaultLocId);
  const items: FileEntry[] = [];
  const seen = new Set<string>();

  for (const rec of state.recent) {
    const locId = rec.locationId || defaultLocId;
    const key = starKey(locId, rec.path);
    if (seen.has(key)) continue;
    try {
      const location = getLocationById(locId);
      const { absPath, relPath } = await resolveLocationPath(location, rec.path, { mustExist: true });
      const entry = await buildEntry(location, absPath, relPath, starredSet);
      if (entry) {
        items.push(entry);
        seen.add(key);
      }
    } catch {
      // skip
    }
  }

  if (items.length < 10) {
    try {
      const all = await listAllEntriesRecursive('', { locationId: defaultLocId, maxDepth: 4, maxResults: 100 });
      const filesOnly = all.filter((e) => !e.isDirectory && !seen.has(starKey(e.locationId, e.path)));
      filesOnly.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const f of filesOnly.slice(0, 12 - items.length)) {
        items.push(f);
      }
    } catch {
      // ignore
    }
  }

  return items;
}

export async function buildFolderTree(locationId?: string, maxDepth: number = 3): Promise<FolderTreeNode> {
  const location = getLocationById(locationId);
  const showHidden = getActiveConfig().interface.showHiddenFiles;

  async function walk(absDir: string, relDir: string, name: string, depth: number): Promise<FolderTreeNode> {
    const children: FolderTreeNode[] = [];
    if (depth >= maxDepth) {
      return { locationId: location.id, name, path: relDir, children };
    }
    try {
      const entries = await fs.readdir(absDir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      let count = 0;
      for (const entry of entries) {
        if (count >= 40) break;
        if (!showHidden && entry.name.startsWith('.')) continue;
        if (!entry.isDirectory()) continue;
        const childAbs = path.join(absDir, entry.name);
        if (isPathProtected(childAbs)) continue;
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        children.push(await walk(childAbs, childRel, entry.name, depth + 1));
        count++;
      }
    } catch {
      // unreadable subfolder
    }
    return { locationId: location.id, name, path: relDir, children };
  }

  return walk(location.path, '', location.label, 0);
}

async function resolveConflictTarget(
  destDirAbs: string,
  baseName: string,
  behavior: ConflictBehavior
): Promise<{ finalName: string; overwrite: boolean }> {
  const candidateAbs = path.join(destDirAbs, baseName);
  try {
    await fs.access(candidateAbs);
  } catch {
    return { finalName: baseName, overwrite: false };
  }

  if (behavior === 'overwrite') {
    return { finalName: baseName, overwrite: true };
  }
  if (behavior === 'ask') {
    const err = new Error(`"${baseName}" already exists in the destination folder.`) as Error & {
      code?: string;
      conflictName?: string;
    };
    err.code = 'CONFLICT';
    err.conflictName = baseName;
    throw err;
  }

  const ext = path.extname(baseName);
  const stem = ext ? baseName.slice(0, -ext.length) : baseName;
  let counter = 1;
  while (true) {
    const candidate = `${stem} (${counter})${ext}`;
    try {
      await fs.access(path.join(destDirAbs, candidate));
      counter++;
    } catch {
      return { finalName: candidate, overwrite: false };
    }
  }
}

export async function createFolder(parentRel: string, name: string, locationId?: string): Promise<FileEntry> {
  const location = getLocationById(locationId);
  const safeName = validateEntryName(name);
  const { relPath: cleanParent } = await resolveLocationPath(location, parentRel, {
    mustExist: true,
    requireWritable: true,
  });
  const targetRel = cleanParent ? `${cleanParent}/${safeName}` : safeName;
  const { absPath: targetAbs } = await resolveLocationPath(location, targetRel, { requireWritable: true });

  await fs.mkdir(targetAbs, { recursive: false });
  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    targetAbs,
    targetRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Folder created in protected scope');
  return entry;
}

export async function createFile(
  parentRel: string,
  name: string,
  content: string = '',
  locationId?: string
): Promise<FileEntry> {
  const location = getLocationById(locationId);
  const safeName = validateEntryName(name);
  const { relPath: cleanParent } = await resolveLocationPath(location, parentRel, {
    mustExist: true,
    requireWritable: true,
  });
  const targetRel = cleanParent ? `${cleanParent}/${safeName}` : safeName;
  const { absPath: targetAbs } = await resolveLocationPath(location, targetRel, { requireWritable: true });

  try {
    await fs.access(targetAbs);
    throw new Error('A file or folder with that name already exists');
  } catch (err) {
    if (err instanceof Error && err.message.includes('already exists')) throw err;
  }

  await fs.writeFile(targetAbs, content, 'utf8');
  await recordRecentPath(location.id, targetRel);
  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    targetAbs,
    targetRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('File inaccessible');
  return entry;
}

export async function saveUploadedBuffer(
  targetDirRel: string,
  originalName: string,
  buffer: Buffer,
  locationId?: string,
  conflictOverride?: ConflictBehavior
): Promise<string> {
  const location = getLocationById(locationId);
  const cfg = getActiveConfig();
  const maxBytes = cfg.transfers.maxFileSizeMb > 0 ? cfg.transfers.maxFileSizeMb * 1024 * 1024 : Infinity;
  if (buffer.length > maxBytes) {
    throw new Error(`File "${originalName}" exceeds the configured ${cfg.transfers.maxFileSizeMb} MB limit.`);
  }

  const { absPath: dirAbs, relPath: cleanDir } = await resolveLocationPath(location, targetDirRel, {
    mustExist: true,
    requireWritable: true,
  });

  const safeName = validateEntryName(path.basename(originalName));
  const behavior = conflictOverride || cfg.transfers.conflictBehavior;
  const { finalName } = await resolveConflictTarget(dirAbs, safeName, behavior);
  const destRel = cleanDir ? `${cleanDir}/${finalName}` : finalName;
  const { absPath: destAbs } = await resolveLocationPath(location, destRel, { requireWritable: true });

  await fs.writeFile(destAbs, buffer);
  return destRel;
}

export async function storeUploadChunk(uploadId: string, chunkIndex: number, buffer: Buffer): Promise<void> {
  const safeId = validateEntryName(uploadId);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 50000) {
    throw new Error('Invalid chunk index');
  }
  const chunkDir = path.join(CHUNKS_DIR, safeId);
  await fs.mkdir(chunkDir, { recursive: true });
  await fs.writeFile(path.join(chunkDir, `part_${String(chunkIndex).padStart(6, '0')}`), buffer);
}

export async function assembleUploadChunks(params: {
  uploadId: string;
  totalChunks: number;
  fileName: string;
  targetDirRel: string;
  locationId?: string;
  conflictOverride?: ConflictBehavior;
}): Promise<string> {
  const safeId = validateEntryName(params.uploadId);
  const location = getLocationById(params.locationId);
  const cfg = getActiveConfig();
  const maxBytes = cfg.transfers.maxFileSizeMb > 0 ? cfg.transfers.maxFileSizeMb * 1024 * 1024 : Infinity;

  const { absPath: dirAbs, relPath: cleanDir } = await resolveLocationPath(location, params.targetDirRel, {
    mustExist: true,
    requireWritable: true,
  });

  const safeName = validateEntryName(path.basename(params.fileName));
  const behavior = params.conflictOverride || cfg.transfers.conflictBehavior;
  const { finalName } = await resolveConflictTarget(dirAbs, safeName, behavior);
  const destRel = cleanDir ? `${cleanDir}/${finalName}` : finalName;
  const { absPath: destAbs } = await resolveLocationPath(location, destRel, { requireWritable: true });

  const chunkDir = path.join(CHUNKS_DIR, safeId);
  let totalWritten = 0;

  const fh = await fs.open(destAbs, 'w');
  try {
    for (let i = 0; i < params.totalChunks; i++) {
      const partPath = path.join(chunkDir, `part_${String(i).padStart(6, '0')}`);
      const partBuf = await fs.readFile(partPath);
      totalWritten += partBuf.length;
      if (totalWritten > maxBytes) {
        throw new Error(`Uploaded file exceeds configured ${cfg.transfers.maxFileSizeMb} MB limit.`);
      }
      await fh.write(partBuf);
    }
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.rm(destAbs, { force: true }).catch(() => {});
    await fs.rm(chunkDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  await fh.close();
  await fs.rm(chunkDir, { recursive: true, force: true }).catch(() => {});
  return destRel;
}

export async function readTextFile(
  relPath: string,
  locationId?: string
): Promise<{ entry: FileEntry; content: string; sha256: string }> {
  const location = getLocationById(locationId);
  const { absPath, relPath: cleanRel } = await resolveLocationPath(location, relPath, { mustExist: true });
  const st = await fs.stat(absPath);
  if (st.isDirectory()) throw new Error('Cannot read directory as text');
  if (st.size > 2 * 1024 * 1024) throw new Error('File exceeds 2 MB inline editor limit');

  const buf = await fs.readFile(absPath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  await recordRecentPath(location.id, cleanRel);
  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    absPath,
    cleanRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Access blocked');
  return { entry, content: buf.toString('utf8'), sha256 };
}

export async function writeTextFile(
  relPath: string,
  content: string,
  locationId?: string
): Promise<{ entry: FileEntry; sha256: string }> {
  const location = getLocationById(locationId);
  const { absPath, relPath: cleanRel } = await resolveLocationPath(location, relPath, {
    mustExist: true,
    requireWritable: true,
  });
  const st = await fs.stat(absPath);
  if (st.isDirectory()) throw new Error('Cannot write text to a directory');

  await fs.writeFile(absPath, content, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  await recordRecentPath(location.id, cleanRel);
  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    absPath,
    cleanRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Access blocked');
  return { entry, sha256 };
}

export async function getFileDetails(
  relPath: string,
  locationId?: string
): Promise<{ entry: FileEntry; sha256: string | null }> {
  const location = getLocationById(locationId);
  const { absPath, relPath: cleanRel } = await resolveLocationPath(location, relPath, { mustExist: true });
  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    absPath,
    cleanRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Access blocked');
  let sha256: string | null = null;
  if (!entry.isDirectory && entry.size <= 25 * 1024 * 1024) {
    sha256 = await sha256File(absPath);
  }
  return { entry, sha256 };
}

export async function renameEntry(relPath: string, newName: string, locationId?: string): Promise<FileEntry> {
  const location = getLocationById(locationId);
  const safeNewName = validateEntryName(newName);
  const { absPath: oldAbs, relPath: oldRel } = await resolveLocationPath(location, relPath, {
    mustExist: true,
    requireWritable: true,
  });
  if (!oldRel) throw new Error('Cannot rename location root directory');

  const parentRel = oldRel.includes('/') ? oldRel.slice(0, oldRel.lastIndexOf('/')) : '';
  const newRel = parentRel ? `${parentRel}/${safeNewName}` : safeNewName;
  const { absPath: newAbs } = await resolveLocationPath(location, newRel, { requireWritable: true });

  if (oldAbs !== newAbs) {
    try {
      await fs.access(newAbs);
      throw new Error('Target name already exists');
    } catch (err) {
      if (err instanceof Error && err.message.includes('already exists')) throw err;
    }
    await safeMoveFs(oldAbs, newAbs);
    await updateMetadataPaths(location.id, oldRel, location.id, newRel);
  }

  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    newAbs,
    newRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Access blocked');
  return entry;
}

async function updateMetadataPaths(
  oldLocId: string,
  oldRel: string,
  newLocId: string,
  newRel: string
): Promise<void> {
  const state = await getWorkspaceState();
  const defaultLocId = getActiveConfig().locations[0]?.id || 'vps-workspace';
  const remap = (locId: string, p: string) => {
    if (locId !== oldLocId) return { locationId: locId, path: p };
    if (p === oldRel) return { locationId: newLocId, path: newRel };
    if (p.startsWith(oldRel + '/')) return { locationId: newLocId, path: newRel + p.slice(oldRel.length) };
    return { locationId: locId, path: p };
  };

  state.starred = state.starred.map((s) => {
    const locId = typeof s === 'string' ? defaultLocId : s.locationId || defaultLocId;
    const p = typeof s === 'string' ? s : s.path;
    return remap(locId, p);
  });
  state.recent = state.recent.map((r) => {
    const mapped = remap(r.locationId || defaultLocId, r.path);
    return { ...r, locationId: mapped.locationId, path: mapped.path };
  });
  await saveWorkspaceState(state);
}

export async function moveEntries(
  sourcePaths: string[],
  destDirRel: string,
  options?: { sourceLocationId?: string; destLocationId?: string; conflictBehavior?: ConflictBehavior }
): Promise<{ moved: Array<{ from: string; to: string }> }> {
  const srcLoc = getLocationById(options?.sourceLocationId);
  const dstLoc = getLocationById(options?.destLocationId ?? options?.sourceLocationId);
  const cfg = getActiveConfig();
  const behavior = options?.conflictBehavior || cfg.transfers.conflictBehavior;

  if (srcLoc.readOnly) {
    throw new Error(`Source location "${srcLoc.label}" is Read-Only and items cannot be moved out.`);
  }
  const { absPath: destDirAbs, relPath: cleanDestRel } = await resolveLocationPath(dstLoc, destDirRel, {
    mustExist: true,
    requireWritable: true,
  });
  const destStat = await fs.stat(destDirAbs);
  if (!destStat.isDirectory()) throw new Error('Destination must be a folder');

  const moved: Array<{ from: string; to: string }> = [];

  for (const src of sourcePaths) {
    const { absPath: srcAbs, relPath: srcRel } = await resolveLocationPath(srcLoc, src, {
      mustExist: true,
      requireWritable: true,
    });
    if (!srcRel) throw new Error('Cannot move location root directory');

    if (srcLoc.id === dstLoc.id && (cleanDestRel === srcRel || cleanDestRel.startsWith(srcRel + '/'))) {
      throw new Error(`Cannot move "${path.basename(srcRel)}" into itself`);
    }

    const srcParent = srcRel.includes('/') ? srcRel.slice(0, srcRel.lastIndexOf('/')) : '';
    if (srcLoc.id === dstLoc.id && srcParent === cleanDestRel) {
      continue;
    }

    const { finalName, overwrite } = await resolveConflictTarget(destDirAbs, path.basename(srcRel), behavior);
    const finalRel = cleanDestRel ? `${cleanDestRel}/${finalName}` : finalName;
    const { absPath: finalAbs } = await resolveLocationPath(dstLoc, finalRel, { requireWritable: true });

    if (overwrite) {
      await fs.rm(finalAbs, { recursive: true, force: true });
    }
    await safeMoveFs(srcAbs, finalAbs);
    await updateMetadataPaths(srcLoc.id, srcRel, dstLoc.id, finalRel);
    moved.push({ from: srcRel, to: finalRel });
  }

  return { moved };
}

export async function copyEntries(
  sourcePaths: string[],
  destDirRel: string,
  options?: { sourceLocationId?: string; destLocationId?: string; conflictBehavior?: ConflictBehavior }
): Promise<{ copied: Array<{ from: string; to: string }> }> {
  const srcLoc = getLocationById(options?.sourceLocationId);
  const dstLoc = getLocationById(options?.destLocationId ?? options?.sourceLocationId);
  const cfg = getActiveConfig();
  const behavior = options?.conflictBehavior || cfg.transfers.conflictBehavior;

  const { absPath: destDirAbs, relPath: cleanDestRel } = await resolveLocationPath(dstLoc, destDirRel, {
    mustExist: true,
    requireWritable: true,
  });
  const destStat = await fs.stat(destDirAbs);
  if (!destStat.isDirectory()) throw new Error('Destination must be a folder');

  const copied: Array<{ from: string; to: string }> = [];

  for (const src of sourcePaths) {
    const { absPath: srcAbs, relPath: srcRel } = await resolveLocationPath(srcLoc, src, { mustExist: true });
    if (!srcRel) throw new Error('Cannot copy location root directory');

    if (srcLoc.id === dstLoc.id && (cleanDestRel === srcRel || cleanDestRel.startsWith(srcRel + '/'))) {
      throw new Error(`Cannot copy "${path.basename(srcRel)}" into itself`);
    }

    const { finalName, overwrite } = await resolveConflictTarget(destDirAbs, path.basename(srcRel), behavior);
    const finalRel = cleanDestRel ? `${cleanDestRel}/${finalName}` : finalName;
    const { absPath: finalAbs } = await resolveLocationPath(dstLoc, finalRel, { requireWritable: true });

    await fs.cp(srcAbs, finalAbs, { recursive: true, force: overwrite, errorOnExist: !overwrite });
    copied.push({ from: srcRel, to: finalRel });
  }

  return { copied };
}

export async function deleteOrTrashEntries(
  pathsToDelete: string[],
  locationId?: string
): Promise<{ trashed: TrashItem[]; deletedDirectly: string[] }> {
  const location = getLocationById(locationId);
  if (location.readOnly) {
    throw new Error(`Location "${location.label}" is locked in Read-Only mode.`);
  }

  const trashed: TrashItem[] = [];
  const deletedDirectly: string[] = [];

  if (!location.trashEnabled) {
    for (const rel of pathsToDelete) {
      const { absPath, relPath: cleanRel } = await resolveLocationPath(location, rel, {
        mustExist: true,
        requireWritable: true,
      });
      if (!cleanRel) throw new Error('Cannot delete location root directory');
      await fs.rm(absPath, { recursive: true, force: false });
      deletedDirectly.push(cleanRel);
    }
    return { trashed, deletedDirectly };
  }

  const index = await getTrashIndex();

  for (const rel of pathsToDelete) {
    const { absPath, relPath: cleanRel } = await resolveLocationPath(location, rel, {
      mustExist: true,
      requireWritable: true,
    });
    if (!cleanRel) throw new Error('Cannot delete location root directory');

    const st = await fs.lstat(absPath);
    const id = crypto.randomUUID();
    const storedName = `${id}_${path.basename(cleanRel)}`;
    const trashTarget = path.join(TRASH_DIR, storedName);
    const size = st.isDirectory() ? await computeDirSize(absPath) : st.size;

    await safeMoveFs(absPath, trashTarget);

    const item: TrashItem = {
      id,
      locationId: location.id,
      locationLabel: location.label,
      name: path.basename(cleanRel),
      originalPath: cleanRel,
      isDirectory: st.isDirectory(),
      size,
      deletedAt: Date.now(),
      storedName,
    };
    index.unshift(item);
    trashed.push(item);
  }

  await saveTrashIndex(index);
  return { trashed, deletedDirectly };
}

export async function restoreFromTrash(ids: string[]): Promise<{ restored: string[] }> {
  const index = await getTrashIndex();
  const idSet = new Set(ids);
  const remaining: TrashItem[] = [];
  const restored: string[] = [];

  for (const item of index) {
    if (!idSet.has(item.id)) {
      remaining.push(item);
      continue;
    }

    const location = getLocationById(item.locationId);
    if (location.readOnly) {
      throw new Error(`Cannot restore "${item.name}" because "${location.label}" is Read-Only.`);
    }

    const storedAbs = path.join(TRASH_DIR, item.storedName);
    const parentRel = item.originalPath.includes('/')
      ? item.originalPath.slice(0, item.originalPath.lastIndexOf('/'))
      : '';
    const { absPath: parentAbs, relPath: cleanParent } = await resolveLocationPath(location, parentRel, {
      requireWritable: true,
    });
    await fs.mkdir(parentAbs, { recursive: true });

    const { finalName } = await resolveConflictTarget(parentAbs, item.name, 'auto-rename');
    const finalRel = cleanParent ? `${cleanParent}/${finalName}` : finalName;
    const { absPath: destAbs } = await resolveLocationPath(location, finalRel, { requireWritable: true });

    await safeMoveFs(storedAbs, destAbs);
    restored.push(finalRel);
  }

  await saveTrashIndex(remaining);
  return { restored };
}

export async function deleteTrashPermanently(ids: string[]): Promise<{ deletedCount: number }> {
  const index = await getTrashIndex();
  const idSet = new Set(ids);
  const remaining: TrashItem[] = [];
  let deletedCount = 0;

  for (const item of index) {
    if (!idSet.has(item.id)) {
      remaining.push(item);
      continue;
    }
    const storedAbs = path.join(TRASH_DIR, item.storedName);
    await fs.rm(storedAbs, { recursive: true, force: true });
    deletedCount++;
  }

  await saveTrashIndex(remaining);
  return { deletedCount };
}

export async function emptyTrash(): Promise<{ deletedCount: number }> {
  const index = await getTrashIndex();
  for (const item of index) {
    const storedAbs = path.join(TRASH_DIR, item.storedName);
    await fs.rm(storedAbs, { recursive: true, force: true });
  }
  await saveTrashIndex([]);
  return { deletedCount: index.length };
}

export async function chmodEntry(relPath: string, octalStr: string, locationId?: string): Promise<FileEntry> {
  if (!/^[0-7]{3}$/.test(octalStr)) {
    throw new Error('Permissions must be a 3-digit octal string (e.g. 644 or 755)');
  }
  const location = getLocationById(locationId);
  const { absPath, relPath: cleanRel } = await resolveLocationPath(location, relPath, {
    mustExist: true,
    requireWritable: true,
  });
  if (!cleanRel) throw new Error('Cannot change root directory permissions');

  await fs.chmod(absPath, parseInt(octalStr, 8));
  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    absPath,
    cleanRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Access blocked');
  return entry;
}

async function collectFilesForZip(absTarget: string, prefix: string, out: Record<string, Uint8Array>): Promise<void> {
  if (isPathProtected(absTarget)) return;
  const st = await fs.stat(absTarget);
  if (st.isDirectory()) {
    const entries = await fs.readdir(absTarget);
    if (entries.length === 0) {
      out[`${prefix}/`] = new Uint8Array(0);
    }
    for (const entry of entries) {
      await collectFilesForZip(path.join(absTarget, entry), `${prefix}/${entry}`, out);
    }
  } else {
    const data = await fs.readFile(absTarget);
    out[prefix] = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
}

export async function buildZipBuffer(relPaths: string[], locationId?: string): Promise<Buffer> {
  const location = getLocationById(locationId);
  const zipInput: Record<string, Uint8Array> = {};
  for (const rel of relPaths) {
    const { absPath, relPath: cleanRel } = await resolveLocationPath(location, rel, { mustExist: true });
    if (!cleanRel) continue;
    await collectFilesForZip(absPath, path.basename(cleanRel), zipInput);
  }
  const zipped = zipSync(zipInput, { level: 6 });
  return Buffer.from(zipped);
}

export async function compressEntriesToZip(
  relPaths: string[],
  destDirRel: string,
  archiveName: string,
  locationId?: string
): Promise<FileEntry> {
  const location = getLocationById(locationId);
  let cleanName = validateEntryName(archiveName);
  if (!cleanName.toLowerCase().endsWith('.zip')) {
    cleanName += '.zip';
  }
  const { absPath: destDirAbs, relPath: cleanDestRel } = await resolveLocationPath(location, destDirRel, {
    mustExist: true,
    requireWritable: true,
  });

  const { finalName } = await resolveConflictTarget(destDirAbs, cleanName, 'auto-rename');
  const targetRel = cleanDestRel ? `${cleanDestRel}/${finalName}` : finalName;
  const { absPath: targetAbs } = await resolveLocationPath(location, targetRel, { requireWritable: true });

  const buf = await buildZipBuffer(relPaths, location.id);
  await fs.writeFile(targetAbs, buf);

  const state = await getWorkspaceState();
  const entry = await buildEntry(
    location,
    targetAbs,
    targetRel,
    normalizeStarredSet(state, getActiveConfig().locations[0]?.id || location.id)
  );
  if (!entry) throw new Error('Access blocked');
  return entry;
}

export async function extractZipArchive(
  zipRelPath: string,
  destDirRel?: string,
  locationId?: string
): Promise<{ extractedTo: string; fileCount: number }> {
  const location = getLocationById(locationId);
  const { absPath: zipAbs, relPath: cleanZipRel } = await resolveLocationPath(location, zipRelPath, {
    mustExist: true,
    requireWritable: true,
  });

  const defaultFolderName = path.basename(cleanZipRel, path.extname(cleanZipRel));
  const parentRel = cleanZipRel.includes('/') ? cleanZipRel.slice(0, cleanZipRel.lastIndexOf('/')) : '';
  const targetBaseRel =
    destDirRel !== undefined ? destDirRel : parentRel ? `${parentRel}/${defaultFolderName}` : defaultFolderName;
  const { absPath: targetBaseAbs, relPath: cleanTargetBaseRel } = await resolveLocationPath(location, targetBaseRel, {
    requireWritable: true,
  });

  await fs.mkdir(targetBaseAbs, { recursive: true });

  const raw = await fs.readFile(zipAbs);
  const unzipped = unzipSync(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  let fileCount = 0;

  for (const [entryName, content] of Object.entries(unzipped)) {
    const normalized = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..')) continue;

    // Resolve safely inside targetBaseAbs (Zip Slip protection)
    const { absPath: outAbs } = resolveSafePath(targetBaseAbs, normalized);
    if (isPathProtected(outAbs)) continue;
    if (normalized.endsWith('/')) {
      await fs.mkdir(outAbs, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(outAbs), { recursive: true });
      await fs.writeFile(outAbs, Buffer.from(content));
      fileCount++;
    }
  }

  return { extractedTo: cleanTargetBaseRel, fileCount };
}

export async function getTrashSummary(): Promise<{ trashBytes: number; trashCount: number }> {
  const trash = await getTrashIndex();
  const trashBytes = trash.reduce((acc, item) => acc + item.size, 0);
  return { trashBytes, trashCount: trash.length };
}
