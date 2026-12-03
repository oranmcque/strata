import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { unzipSync, zipSync } from 'fflate';
import {
  assertRealPathInside,
  formatOctalMode,
  getFileCategory,
  getSafeRasterMime,
  isTextEditable,
  resolveSafePath,
  validateEntryName,
} from './security.ts';

export const DATA_ROOT = path.resolve(process.cwd(), 'vps-data');
export const VPS_FILES_ROOT = process.env.VPS_ROOT_DIR?.trim()
  ? path.resolve(process.env.VPS_ROOT_DIR.trim())
  : path.join(DATA_ROOT, 'files');
export const TRASH_DIR = path.join(DATA_ROOT, '.trash');
export const TRASH_INDEX_FILE = path.join(DATA_ROOT, 'trash-index.json');
export const META_STATE_FILE = path.join(DATA_ROOT, 'workspace-state.json');

export interface FileEntry {
  name: string;
  path: string;
  parentPath: string;
  isDirectory: boolean;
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
  name: string;
  originalPath: string;
  isDirectory: boolean;
  size: number;
  deletedAt: number;
  storedName: string;
}

export interface WorkspaceState {
  starred: string[];
  recent: Array<{ path: string; openedAt: number }>;
}

export interface FolderTreeNode {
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

export async function getWorkspaceState(): Promise<WorkspaceState> {
  return readJsonFile<WorkspaceState>(META_STATE_FILE, { starred: [], recent: [] });
}

export async function saveWorkspaceState(state: WorkspaceState): Promise<void> {
  await writeJsonFile(META_STATE_FILE, state);
}

export async function getTrashIndex(): Promise<TrashItem[]> {
  return readJsonFile<TrashItem[]>(TRASH_INDEX_FILE, []);
}

async function saveTrashIndex(items: TrashItem[]): Promise<void> {
  await writeJsonFile(TRASH_INDEX_FILE, items);
}

export async function recordRecentPath(relPath: string): Promise<void> {
  const state = await getWorkspaceState();
  const filtered = state.recent.filter((r) => r.path !== relPath);
  filtered.unshift({ path: relPath, openedAt: Date.now() });
  state.recent = filtered.slice(0, 24);
  await saveWorkspaceState(state);
}

export async function toggleStarredPath(relPath: string): Promise<boolean> {
  const state = await getWorkspaceState();
  const exists = state.starred.includes(relPath);
  if (exists) {
    state.starred = state.starred.filter((p) => p !== relPath);
  } else {
    state.starred.push(relPath);
  }
  await saveWorkspaceState(state);
  return !exists;
}

/**
 * Creates starter VPS workspace directories & files if VPS_FILES_ROOT is empty.
 */
export async function ensureWorkspaceInitialized(): Promise<void> {
  await fs.mkdir(VPS_FILES_ROOT, { recursive: true });
  await fs.mkdir(TRASH_DIR, { recursive: true });

  const existing = await fs.readdir(VPS_FILES_ROOT);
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
    'deployments/release-notes.md': `# Release 2.4.0 — Edge Cache & Sync

## Summary
- Reduced container memory footprint by 38% on 2GB VPS nodes.
- Added automated nightly snapshot sync to EU-Central bucket.
- Enabled Brotli compression for static web assets.

## Rollback Procedure
1. Restore previous compose manifest from \`/backups/manifest-2026-12.json\`.
2. Run \`docker compose up -d --remove-orphans\`.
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
- Verify Cloud Sync completed cleanly in **Cloud Sync** tab.
- Confirm disk utilization stays under 80% capacity.
- Review \`/configs/nginx.conf\` before reloading reverse proxy.

## Useful Shortcuts
- Press \`Ctrl/Cmd + X\` then \`Ctrl/Cmd + V\` to move files across folders.
- Drag any row directly onto a folder or breadcrumb segment to move immediately.
- Delete moves files safely to Trash with one-click Undo.
`,
    'README.md': `# Strata VPS Workspace

This directory is your managed VPS file root. Every create, move, edit, archive, delete, and cloud sync action operates directly on real files on disk.

## Directories
- \`configs/\` — Reverse proxy and container definitions
- \`deployments/\` — Release scripts and changelogs
- \`backups/\` — Backup manifests and archives
- \`notes/\` — Server runbooks and operational documentation
`,
  };

  for (const [rel, content] of Object.entries(starterFiles)) {
    const abs = path.join(VPS_FILES_ROOT, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }

  // Create a real sample ZIP archive in backups/
  const sampleZip = zipSync({
    'db-schema.sql': new TextEncoder().encode('-- Snapshot schema\nCREATE TABLE health_check (id INT PRIMARY KEY, checked_at TIMESTAMP);\n'),
    'env-template.txt': new TextEncoder().encode('NODE_ENV=production\nPORT=3000\n'),
  });
  await fs.writeFile(path.join(VPS_FILES_ROOT, 'backups/schema-snapshot.zip'), Buffer.from(sampleZip));

  // Star useful folders by default
  await saveWorkspaceState({
    starred: ['configs', 'deployments', 'notes/vps-runbook.md'],
    recent: [
      { path: 'notes/vps-runbook.md', openedAt: Date.now() - 1000 * 60 * 12 },
      { path: 'configs/docker-compose.yml', openedAt: Date.now() - 1000 * 60 * 48 },
      { path: 'deployments/release-notes.md', openedAt: Date.now() - 1000 * 60 * 95 },
    ],
  });
}

async function computeDirSize(absDir: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        total += await computeDirSize(full);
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

async function buildEntry(absPath: string, relPath: string, starredSet: Set<string>): Promise<FileEntry> {
  const st = await fs.lstat(absPath);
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
    name,
    path: relPath,
    parentPath,
    isDirectory,
    size: isDirectory ? 0 : st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    extension: isDirectory ? '' : path.extname(name).toLowerCase(),
    category: getFileCategory(name, isDirectory),
    modeOctal: octal,
    modeSymbolic: symbolic,
    isTextEditable: !isDirectory && isTextEditable(name),
    isPreviewImage: !isDirectory && getSafeRasterMime(name) !== null,
    starred: starredSet.has(relPath),
    itemCount,
  };
}

export async function listDirectory(relDir: string): Promise<FileEntry[]> {
  const { absPath, relPath } = resolveSafePath(VPS_FILES_ROOT, relDir);
  await assertRealPathInside(VPS_FILES_ROOT, absPath);
  const st = await fs.stat(absPath);
  if (!st.isDirectory()) {
    throw new Error('Target path is not a directory');
  }

  const state = await getWorkspaceState();
  const starredSet = new Set(state.starred);
  const names = await fs.readdir(absPath);

  const entries: FileEntry[] = [];
  for (const name of names) {
    const childAbs = path.join(absPath, name);
    const childRel = relPath ? `${relPath}/${name}` : name;
    try {
      entries.push(await buildEntry(childAbs, childRel, starredSet));
    } catch {
      // Skip unreadable entries
    }
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return entries;
}

export async function listAllEntriesRecursive(
  baseRel: string = '',
  filter?: { query?: string; category?: string }
): Promise<FileEntry[]> {
  const state = await getWorkspaceState();
  const starredSet = new Set(state.starred);
  const results: FileEntry[] = [];
  const q = filter?.query?.trim().toLowerCase() || '';

  async function walk(curAbs: string, curRel: string) {
    const names = await fs.readdir(curAbs);
    for (const name of names) {
      const childAbs = path.join(curAbs, name);
      const childRel = curRel ? `${curRel}/${name}` : name;
      try {
        const entry = await buildEntry(childAbs, childRel, starredSet);
        const matchesQuery = !q || entry.name.toLowerCase().includes(q) || entry.path.toLowerCase().includes(q);
        const matchesCat = !filter?.category || filter.category === 'all' || entry.category === filter.category;
        if (matchesQuery && matchesCat) {
          results.push(entry);
        }
        if (entry.isDirectory) {
          await walk(childAbs, childRel);
        }
      } catch {
        // skip
      }
    }
  }

  const { absPath, relPath } = resolveSafePath(VPS_FILES_ROOT, baseRel);
  await assertRealPathInside(VPS_FILES_ROOT, absPath);
  await walk(absPath, relPath);
  return results;
}

export async function getStarredEntries(): Promise<FileEntry[]> {
  const state = await getWorkspaceState();
  const starredSet = new Set(state.starred);
  const items: FileEntry[] = [];
  for (const rel of state.starred) {
    try {
      const { absPath, relPath } = resolveSafePath(VPS_FILES_ROOT, rel);
      await assertRealPathInside(VPS_FILES_ROOT, absPath);
      items.push(await buildEntry(absPath, relPath, starredSet));
    } catch {
      // File may have been deleted
    }
  }
  return items;
}

export async function getRecentEntries(): Promise<FileEntry[]> {
  const state = await getWorkspaceState();
  const starredSet = new Set(state.starred);
  const items: FileEntry[] = [];
  const seen = new Set<string>();

  for (const rec of state.recent) {
    if (seen.has(rec.path)) continue;
    try {
      const { absPath, relPath } = resolveSafePath(VPS_FILES_ROOT, rec.path);
      await assertRealPathInside(VPS_FILES_ROOT, absPath);
      items.push(await buildEntry(absPath, relPath, starredSet));
      seen.add(rec.path);
    } catch {
      // skip
    }
  }

  // Also include most recently modified files if recent list is short
  if (items.length < 10) {
    const all = await listAllEntriesRecursive('');
    const filesOnly = all.filter((e) => !e.isDirectory && !seen.has(e.path));
    filesOnly.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const f of filesOnly.slice(0, 12 - items.length)) {
      items.push(f);
    }
  }

  return items;
}

export async function buildFolderTree(): Promise<FolderTreeNode> {
  async function walk(absDir: string, relDir: string, name: string): Promise<FolderTreeNode> {
    const children: FolderTreeNode[] = [];
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        children.push(await walk(path.join(absDir, entry.name), childRel, entry.name));
      }
    }
    return { name, path: relDir, children };
  }
  return walk(VPS_FILES_ROOT, '', 'VPS Root');
}

export async function createFolder(parentRel: string, name: string): Promise<FileEntry> {
  const safeName = validateEntryName(name);
  const { absPath: parentAbs, relPath: cleanParent } = resolveSafePath(VPS_FILES_ROOT, parentRel);
  await assertRealPathInside(VPS_FILES_ROOT, parentAbs);
  const targetRel = cleanParent ? `${cleanParent}/${safeName}` : safeName;
  const { absPath: targetAbs } = resolveSafePath(VPS_FILES_ROOT, targetRel);

  await fs.mkdir(targetAbs, { recursive: false });
  const state = await getWorkspaceState();
  return buildEntry(targetAbs, targetRel, new Set(state.starred));
}

export async function createFile(parentRel: string, name: string, content: string = ''): Promise<FileEntry> {
  const safeName = validateEntryName(name);
  const { absPath: parentAbs, relPath: cleanParent } = resolveSafePath(VPS_FILES_ROOT, parentRel);
  await assertRealPathInside(VPS_FILES_ROOT, parentAbs);
  const targetRel = cleanParent ? `${cleanParent}/${safeName}` : safeName;
  const { absPath: targetAbs } = resolveSafePath(VPS_FILES_ROOT, targetRel);

  try {
    await fs.access(targetAbs);
    throw new Error('A file or folder with that name already exists');
  } catch (err) {
    if (err instanceof Error && err.message.includes('already exists')) throw err;
  }

  await fs.writeFile(targetAbs, content, 'utf8');
  await recordRecentPath(targetRel);
  const state = await getWorkspaceState();
  return buildEntry(targetAbs, targetRel, new Set(state.starred));
}

export async function readTextFile(relPath: string): Promise<{ entry: FileEntry; content: string; sha256: string }> {
  const { absPath, relPath: cleanRel } = resolveSafePath(VPS_FILES_ROOT, relPath);
  await assertRealPathInside(VPS_FILES_ROOT, absPath);
  const st = await fs.stat(absPath);
  if (st.isDirectory()) throw new Error('Cannot read directory as text');
  if (st.size > 2 * 1024 * 1024) throw new Error('File exceeds 2 MB inline editor limit');

  const buf = await fs.readFile(absPath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  await recordRecentPath(cleanRel);
  const state = await getWorkspaceState();
  const entry = await buildEntry(absPath, cleanRel, new Set(state.starred));
  return { entry, content: buf.toString('utf8'), sha256 };
}

export async function writeTextFile(relPath: string, content: string): Promise<{ entry: FileEntry; sha256: string }> {
  const { absPath, relPath: cleanRel } = resolveSafePath(VPS_FILES_ROOT, relPath);
  await assertRealPathInside(VPS_FILES_ROOT, absPath);
  const st = await fs.stat(absPath);
  if (st.isDirectory()) throw new Error('Cannot write text to a directory');

  await fs.writeFile(absPath, content, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  await recordRecentPath(cleanRel);
  const state = await getWorkspaceState();
  const entry = await buildEntry(absPath, cleanRel, new Set(state.starred));
  return { entry, sha256 };
}

export async function getFileDetails(relPath: string): Promise<{ entry: FileEntry; sha256: string | null }> {
  const { absPath, relPath: cleanRel } = resolveSafePath(VPS_FILES_ROOT, relPath);
  await assertRealPathInside(VPS_FILES_ROOT, absPath);
  const state = await getWorkspaceState();
  const entry = await buildEntry(absPath, cleanRel, new Set(state.starred));
  let sha256: string | null = null;
  if (!entry.isDirectory && entry.size <= 25 * 1024 * 1024) {
    sha256 = await sha256File(absPath);
  }
  return { entry, sha256 };
}

export async function renameEntry(relPath: string, newName: string): Promise<FileEntry> {
  const safeNewName = validateEntryName(newName);
  const { absPath: oldAbs, relPath: oldRel } = resolveSafePath(VPS_FILES_ROOT, relPath);
  if (!oldRel) throw new Error('Cannot rename root directory');
  await assertRealPathInside(VPS_FILES_ROOT, oldAbs);

  const parentRel = oldRel.includes('/') ? oldRel.slice(0, oldRel.lastIndexOf('/')) : '';
  const newRel = parentRel ? `${parentRel}/${safeNewName}` : safeNewName;
  const { absPath: newAbs } = resolveSafePath(VPS_FILES_ROOT, newRel);

  if (oldAbs !== newAbs) {
    try {
      await fs.access(newAbs);
      throw new Error('Target name already exists');
    } catch (err) {
      if (err instanceof Error && err.message.includes('already exists')) throw err;
    }
    await fs.rename(oldAbs, newAbs);
    await updateMetadataPaths(oldRel, newRel);
  }

  const state = await getWorkspaceState();
  return buildEntry(newAbs, newRel, new Set(state.starred));
}

async function updateMetadataPaths(oldRel: string, newRel: string): Promise<void> {
  const state = await getWorkspaceState();
  const remap = (p: string) => {
    if (p === oldRel) return newRel;
    if (p.startsWith(oldRel + '/')) return newRel + p.slice(oldRel.length);
    return p;
  };
  state.starred = Array.from(new Set(state.starred.map(remap)));
  state.recent = state.recent.map((r) => ({ ...r, path: remap(r.path) }));
  await saveWorkspaceState(state);
}

async function uniqueDestinationPath(destDirAbs: string, baseName: string): Promise<string> {
  const ext = path.extname(baseName);
  const stem = ext ? baseName.slice(0, -ext.length) : baseName;
  let candidate = baseName;
  let counter = 1;
  while (true) {
    try {
      await fs.access(path.join(destDirAbs, candidate));
      candidate = `${stem} (${counter})${ext}`;
      counter++;
    } catch {
      return candidate;
    }
  }
}

export async function moveEntries(sourcePaths: string[], destDirRel: string): Promise<{ moved: Array<{ from: string; to: string }> }> {
  const { absPath: destDirAbs, relPath: cleanDestRel } = resolveSafePath(VPS_FILES_ROOT, destDirRel);
  await assertRealPathInside(VPS_FILES_ROOT, destDirAbs);
  const destStat = await fs.stat(destDirAbs);
  if (!destStat.isDirectory()) throw new Error('Destination must be a folder');

  const moved: Array<{ from: string; to: string }> = [];

  for (const src of sourcePaths) {
    const { absPath: srcAbs, relPath: srcRel } = resolveSafePath(VPS_FILES_ROOT, src);
    if (!srcRel) throw new Error('Cannot move root directory');
    await assertRealPathInside(VPS_FILES_ROOT, srcAbs);

    if (cleanDestRel === srcRel || cleanDestRel.startsWith(srcRel + '/')) {
      throw new Error(`Cannot move "${path.basename(srcRel)}" into itself`);
    }

    const srcParent = srcRel.includes('/') ? srcRel.slice(0, srcRel.lastIndexOf('/')) : '';
    if (srcParent === cleanDestRel) {
      continue;
    }

    const uniqueName = await uniqueDestinationPath(destDirAbs, path.basename(srcRel));
    const finalRel = cleanDestRel ? `${cleanDestRel}/${uniqueName}` : uniqueName;
    const { absPath: finalAbs } = resolveSafePath(VPS_FILES_ROOT, finalRel);

    await fs.rename(srcAbs, finalAbs);
    await updateMetadataPaths(srcRel, finalRel);
    moved.push({ from: srcRel, to: finalRel });
  }

  return { moved };
}

export async function copyEntries(sourcePaths: string[], destDirRel: string): Promise<{ copied: Array<{ from: string; to: string }> }> {
  const { absPath: destDirAbs, relPath: cleanDestRel } = resolveSafePath(VPS_FILES_ROOT, destDirRel);
  await assertRealPathInside(VPS_FILES_ROOT, destDirAbs);
  const destStat = await fs.stat(destDirAbs);
  if (!destStat.isDirectory()) throw new Error('Destination must be a folder');

  const copied: Array<{ from: string; to: string }> = [];

  for (const src of sourcePaths) {
    const { absPath: srcAbs, relPath: srcRel } = resolveSafePath(VPS_FILES_ROOT, src);
    if (!srcRel) throw new Error('Cannot copy root directory');
    await assertRealPathInside(VPS_FILES_ROOT, srcAbs);

    if (cleanDestRel === srcRel || cleanDestRel.startsWith(srcRel + '/')) {
      throw new Error(`Cannot copy "${path.basename(srcRel)}" into itself`);
    }

    const uniqueName = await uniqueDestinationPath(destDirAbs, path.basename(srcRel));
    const finalRel = cleanDestRel ? `${cleanDestRel}/${uniqueName}` : uniqueName;
    const { absPath: finalAbs } = resolveSafePath(VPS_FILES_ROOT, finalRel);

    await fs.cp(srcAbs, finalAbs, { recursive: true, errorOnExist: true });
    copied.push({ from: srcRel, to: finalRel });
  }

  return { copied };
}

export async function moveToTrash(pathsToDelete: string[]): Promise<TrashItem[]> {
  const index = await getTrashIndex();
  const created: TrashItem[] = [];

  for (const rel of pathsToDelete) {
    const { absPath, relPath: cleanRel } = resolveSafePath(VPS_FILES_ROOT, rel);
    if (!cleanRel) throw new Error('Cannot delete root directory');
    await assertRealPathInside(VPS_FILES_ROOT, absPath);

    const st = await fs.lstat(absPath);
    const id = crypto.randomUUID();
    const storedName = `${id}_${path.basename(cleanRel)}`;
    const trashTarget = path.join(TRASH_DIR, storedName);
    const size = st.isDirectory() ? await computeDirSize(absPath) : st.size;

    await fs.rename(absPath, trashTarget);

    const item: TrashItem = {
      id,
      name: path.basename(cleanRel),
      originalPath: cleanRel,
      isDirectory: st.isDirectory(),
      size,
      deletedAt: Date.now(),
      storedName,
    };
    index.unshift(item);
    created.push(item);
  }

  await saveTrashIndex(index);
  return created;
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
    const storedAbs = path.join(TRASH_DIR, item.storedName);
    const parentRel = item.originalPath.includes('/')
      ? item.originalPath.slice(0, item.originalPath.lastIndexOf('/'))
      : '';
    const { absPath: parentAbs, relPath: cleanParent } = resolveSafePath(VPS_FILES_ROOT, parentRel);
    await fs.mkdir(parentAbs, { recursive: true });

    const finalName = await uniqueDestinationPath(parentAbs, item.name);
    const finalRel = cleanParent ? `${cleanParent}/${finalName}` : finalName;
    const { absPath: destAbs } = resolveSafePath(VPS_FILES_ROOT, finalRel);

    await fs.rename(storedAbs, destAbs);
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

export async function chmodEntry(relPath: string, octalStr: string): Promise<FileEntry> {
  if (!/^[0-7]{3}$/.test(octalStr)) {
    throw new Error('Permissions must be a 3-digit octal string (e.g. 644 or 755)');
  }
  const { absPath, relPath: cleanRel } = resolveSafePath(VPS_FILES_ROOT, relPath);
  if (!cleanRel) throw new Error('Cannot change root directory permissions');
  await assertRealPathInside(VPS_FILES_ROOT, absPath);

  await fs.chmod(absPath, parseInt(octalStr, 8));
  const state = await getWorkspaceState();
  return buildEntry(absPath, cleanRel, new Set(state.starred));
}

async function collectFilesForZip(absTarget: string, prefix: string, out: Record<string, Uint8Array>): Promise<void> {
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

export async function buildZipBuffer(relPaths: string[]): Promise<Buffer> {
  const zipInput: Record<string, Uint8Array> = {};
  for (const rel of relPaths) {
    const { absPath, relPath: cleanRel } = resolveSafePath(VPS_FILES_ROOT, rel);
    if (!cleanRel) continue;
    await assertRealPathInside(VPS_FILES_ROOT, absPath);
    await collectFilesForZip(absPath, path.basename(cleanRel), zipInput);
  }
  const zipped = zipSync(zipInput, { level: 6 });
  return Buffer.from(zipped);
}

export async function compressEntriesToZip(relPaths: string[], destDirRel: string, archiveName: string): Promise<FileEntry> {
  let cleanName = validateEntryName(archiveName);
  if (!cleanName.toLowerCase().endsWith('.zip')) {
    cleanName += '.zip';
  }
  const { absPath: destDirAbs, relPath: cleanDestRel } = resolveSafePath(VPS_FILES_ROOT, destDirRel);
  await assertRealPathInside(VPS_FILES_ROOT, destDirAbs);

  const uniqueName = await uniqueDestinationPath(destDirAbs, cleanName);
  const targetRel = cleanDestRel ? `${cleanDestRel}/${uniqueName}` : uniqueName;
  const { absPath: targetAbs } = resolveSafePath(VPS_FILES_ROOT, targetRel);

  const buf = await buildZipBuffer(relPaths);
  await fs.writeFile(targetAbs, buf);

  const state = await getWorkspaceState();
  return buildEntry(targetAbs, targetRel, new Set(state.starred));
}

export async function extractZipArchive(zipRelPath: string, destDirRel?: string): Promise<{ extractedTo: string; fileCount: number }> {
  const { absPath: zipAbs, relPath: cleanZipRel } = resolveSafePath(VPS_FILES_ROOT, zipRelPath);
  await assertRealPathInside(VPS_FILES_ROOT, zipAbs);

  const defaultFolderName = path.basename(cleanZipRel, path.extname(cleanZipRel));
  const parentRel = cleanZipRel.includes('/') ? cleanZipRel.slice(0, cleanZipRel.lastIndexOf('/')) : '';
  const targetBaseRel = destDirRel !== undefined ? destDirRel : (parentRel ? `${parentRel}/${defaultFolderName}` : defaultFolderName);
  const { absPath: targetBaseAbs, relPath: cleanTargetBaseRel } = resolveSafePath(VPS_FILES_ROOT, targetBaseRel);

  await fs.mkdir(targetBaseAbs, { recursive: true });

  const raw = await fs.readFile(zipAbs);
  const unzipped = unzipSync(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  let fileCount = 0;

  for (const [entryName, content] of Object.entries(unzipped)) {
    const normalized = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..')) continue;

    // Resolve safely inside targetBaseAbs (Zip Slip protection)
    const { absPath: outAbs } = resolveSafePath(targetBaseAbs, normalized);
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

export async function getStorageStats(): Promise<{
  totalBytes: number;
  quotaBytes: number;
  fileCount: number;
  folderCount: number;
  trashBytes: number;
  trashCount: number;
  categories: Record<'code' | 'document' | 'media' | 'archive' | 'other', number>;
}> {
  const all = await listAllEntriesRecursive('');
  const categories = { code: 0, document: 0, media: 0, archive: 0, other: 0 };
  let totalBytes = 0;
  let fileCount = 0;
  let folderCount = 0;

  for (const entry of all) {
    if (entry.isDirectory) {
      folderCount++;
    } else {
      fileCount++;
      totalBytes += entry.size;
      if (entry.category !== 'folder') {
        categories[entry.category] += entry.size;
      }
    }
  }

  const trash = await getTrashIndex();
  const trashBytes = trash.reduce((acc, item) => acc + item.size, 0);

  return {
    totalBytes,
    quotaBytes: 25 * 1024 * 1024 * 1024, // 25 GB VPS partition budget indicator
    fileCount,
    folderCount,
    trashBytes,
    trashCount: trash.length,
    categories,
  };
}
