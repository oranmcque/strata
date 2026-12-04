import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs/promises';
import multer from 'multer';
import os from 'os';
import path from 'path';
import {
  checkLoginRateLimit,
  createSessionToken,
  ensureConfigLoaded,
  getActiveConfig,
  getAllMountHealth,
  getLocationById,
  revokeSessionToken,
  saveAndHotReloadSettings,
  toPublicConfig,
  validateLocationPath,
  verifyPasswordScrypt,
} from './server/config.ts';
import {
  getSafeRasterMime,
  requireAccessToken,
  resolveLocationPath,
} from './server/security.ts';
import {
  assembleUploadChunks,
  buildFolderTree,
  buildZipBuffer,
  chmodEntry,
  compressEntriesToZip,
  copyEntries,
  createFile,
  createFolder,
  deleteOrTrashEntries,
  deleteTrashPermanently,
  emptyTrash,
  ensureWorkspaceInitialized,
  extractZipArchive,
  getFileDetails,
  getRecentEntries,
  getStarredEntries,
  getTrashIndex,
  getTrashSummary,
  listAllEntriesRecursive,
  listDirectory,
  moveEntries,
  readTextFile,
  renameEntry,
  restoreFromTrash,
  saveUploadedBuffer,
  storeUploadChunk,
  toggleStarredPath,
  writeTextFile,
} from './server/storage.ts';
import {
  computeSyncDiff,
  createRemote,
  deleteRemote,
  ensureCloudSyncInitialized,
  getPrimaryFileSyncMap,
  listRemotes,
  runSync,
  updateRemoteSettings,
} from './server/cloudSync.ts';

const PORT = 3000;

function statusForError(err: unknown): number {
  const code = (err as { code?: string })?.code;
  if (code === 'CONFLICT') return 409;
  const msg = err instanceof Error ? err.message : '';
  if (msg.includes('Read-Only') || msg.includes('Access blocked') || msg.includes('Access denied')) {
    return 403;
  }
  return 400;
}

async function startServer() {
  await ensureWorkspaceInitialized();
  await ensureConfigLoaded();
  await ensureCloudSyncInitialized();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  // Per-request memory multer (105 MB cap per individual HTTP request; large files use chunked uploads)
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 105 * 1024 * 1024,
      files: 20,
    },
  });

  // ==========================================================================
  // Public Auth Routes
  // ==========================================================================
  app.get('/api/auth/status', (_req, res) => {
    const cfg = getActiveConfig();
    const envTokenActive = Boolean(process.env.STRATA_ACCESS_TOKEN?.trim());
    const passwordLockActive = cfg.security.passwordEnabled && Boolean(cfg.security.passwordHash);
    res.json({
      authRequired: envTokenActive || passwordLockActive,
      authMode: envTokenActive ? 'env-token' : passwordLockActive ? 'password' : 'none',
      hostname: os.hostname(),
      platform: os.platform(),
      theme: cfg.interface.theme,
      accentColor: cfg.interface.accentColor,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const ipKey = req.ip || 'local';
    if (!checkLoginRateLimit(ipKey)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait one minute.' });
      return;
    }

    const cfg = getActiveConfig();
    const envToken = process.env.STRATA_ACCESS_TOKEN?.trim();
    const credential = typeof req.body?.password === 'string' ? req.body.password : '';

    if (envToken) {
      const a = Buffer.from(credential, 'utf8');
      const b = Buffer.from(envToken, 'utf8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        res.json({ token: envToken, expiresAt: null });
        return;
      }
      res.status(403).json({ error: 'Invalid access token.' });
      return;
    }

    if (!cfg.security.passwordEnabled || !cfg.security.passwordHash) {
      res.json({ token: null, expiresAt: null });
      return;
    }

    if (!verifyPasswordScrypt(credential, cfg.security.passwordHash)) {
      res.status(403).json({ error: 'Incorrect password or PIN.' });
      return;
    }

    const session = createSessionToken(cfg.security.sessionTimeout);
    res.json(session);
  });

  app.post('/api/auth/logout', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) revokeSessionToken(token);
    res.json({ ok: true });
  });

  // Protect all remaining /api/* routes
  app.use('/api', (req, res, next) => {
    if (req.path === '/auth/status' || req.path === '/auth/login' || req.path === '/auth/logout') {
      return next();
    }
    return requireAccessToken(req, res, next);
  });

  // ==========================================================================
  // Settings & Mount Validation Routes (Hot-Reloaded strata.config.json)
  // ==========================================================================
  app.get('/api/settings', async (_req, res) => {
    try {
      const cfg = getActiveConfig();
      const mounts = await getAllMountHealth(cfg);
      res.json({ config: toPublicConfig(cfg), mounts });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load settings' });
    }
  });

  app.put('/api/settings', async (req, res) => {
    try {
      const { config, mounts, sessionInvalidated } = await saveAndHotReloadSettings(req.body ?? {});
      // If user just enabled/updated password while authenticated, issue a fresh session token so they aren't locked out abruptly
      let newToken: string | undefined;
      if (sessionInvalidated && config.security.passwordEnabled && config.security.passwordHash && !process.env.STRATA_ACCESS_TOKEN?.trim()) {
        newToken = createSessionToken(config.security.sessionTimeout).token;
      }
      res.json({
        config: toPublicConfig(config),
        mounts,
        newToken,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save settings' });
    }
  });

  app.post('/api/settings/validate-path', async (req, res) => {
    try {
      const targetPath = typeof req.body?.path === 'string' ? req.body.path : '';
      const readOnly = Boolean(req.body?.readOnly);
      const result = await validateLocationPath(targetPath, readOnly);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Path validation failed' });
    }
  });

  // ==========================================================================
  // Filesystem Routes (Dynamic Locations, Read-Only & Blacklist Enforced)
  // ==========================================================================
  app.get('/api/files', async (req, res) => {
    try {
      const dir = typeof req.query.path === 'string' ? req.query.path : '';
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const showHidden =
        req.query.showHidden === 'true' ? true : req.query.showHidden === 'false' ? false : undefined;
      const result = await listDirectory(dir, locationId, { showHidden });
      const syncMap = await getPrimaryFileSyncMap();
      res.json({
        location: result.location,
        path: result.path,
        entries: result.entries,
        syncMap,
      });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to list directory' });
    }
  });

  app.get('/api/files/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const category = typeof req.query.category === 'string' ? req.query.category : 'all';
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const entries = await listAllEntriesRecursive('', { query: q, category, locationId });
      res.json({ entries });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Search failed' });
    }
  });

  app.get('/api/files/starred', async (_req, res) => {
    try {
      const entries = await getStarredEntries();
      const syncMap = await getPrimaryFileSyncMap();
      res.json({ entries, syncMap });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load starred items' });
    }
  });

  app.get('/api/files/recent', async (_req, res) => {
    try {
      const entries = await getRecentEntries();
      const syncMap = await getPrimaryFileSyncMap();
      res.json({ entries, syncMap });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load recent items' });
    }
  });

  app.get('/api/files/tree', async (req, res) => {
    try {
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const tree = await buildFolderTree(locationId);
      res.json({ tree });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to build folder tree' });
    }
  });

  app.get('/api/files/content', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const result = await readTextFile(target, locationId);
      res.json(result);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
    }
  });

  app.put('/api/files/content', async (req, res) => {
    try {
      const { path: target, content, locationId } = req.body ?? {};
      if (typeof target !== 'string' || typeof content !== 'string') {
        res.status(400).json({ error: 'path and content strings are required' });
        return;
      }
      const result = await writeTextFile(target, content, typeof locationId === 'string' ? locationId : undefined);
      res.json(result);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to save file' });
    }
  });

  app.get('/api/files/details', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const result = await getFileDetails(target, locationId);
      res.json(result);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to inspect file' });
    }
  });

  app.get('/api/files/preview', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const location = getLocationById(locationId);
      const { absPath } = await resolveLocationPath(location, target, { mustExist: true });
      const mime = getSafeRasterMime(absPath);
      if (!mime) {
        res.status(415).json({ error: 'Inline preview is restricted to safe raster images' });
        return;
      }
      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      const data = await fs.readFile(absPath);
      res.send(data);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Preview unavailable' });
    }
  });

  app.get('/api/files/download', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const location = getLocationById(locationId);
      const { absPath, relPath } = await resolveLocationPath(location, target, { mustExist: true });
      if (!relPath) {
        res.status(400).json({ error: 'Cannot download location root directly' });
        return;
      }
      const st = await fs.stat(absPath);

      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (st.isDirectory()) {
        const zipBuf = await buildZipBuffer([relPath], location.id);
        const safeName = `${path.basename(relPath)}.zip`.replace(/["\r\n;\\]/g, '');
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.send(zipBuf);
        return;
      }

      const safeName = path.basename(relPath).replace(/["\r\n;\\]/g, '');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      const data = await fs.readFile(absPath);
      res.send(data);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Download failed' });
    }
  });

  app.post('/api/files/download-batch', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      if (paths.length === 0) {
        res.status(400).json({ error: 'No files selected' });
        return;
      }
      const zipBuf = await buildZipBuffer(paths, locationId);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="strata-selection.zip"');
      res.send(zipBuf);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Batch download failed' });
    }
  });

  app.post('/api/files/folder', async (req, res) => {
    try {
      const { parentPath = '', name, locationId } = req.body ?? {};
      const entry = await createFolder(
        String(parentPath),
        String(name || ''),
        typeof locationId === 'string' ? locationId : undefined
      );
      res.status(201).json({ entry });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to create folder' });
    }
  });

  app.post('/api/files/create', async (req, res) => {
    try {
      const { parentPath = '', name, content = '', locationId } = req.body ?? {};
      const entry = await createFile(
        String(parentPath),
        String(name || ''),
        String(content),
        typeof locationId === 'string' ? locationId : undefined
      );
      res.status(201).json({ entry });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to create file' });
    }
  });

  app.post('/api/files/upload', upload.array('files', 20), async (req, res) => {
    try {
      const targetDir = typeof req.body?.path === 'string' ? req.body.path : '';
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      const conflictBehavior =
        req.body?.conflictBehavior === 'overwrite' || req.body?.conflictBehavior === 'auto-rename'
          ? req.body.conflictBehavior
          : undefined;

      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No files received' });
        return;
      }

      const uploaded: string[] = [];
      for (const file of files) {
        const destRel = await saveUploadedBuffer(targetDir, file.originalname, file.buffer, locationId, conflictBehavior);
        uploaded.push(destRel);
      }

      res.status(201).json({ uploaded });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      res.status(statusForError(err)).json({
        error: err instanceof Error ? err.message : 'Upload failed',
        conflict: code === 'CONFLICT',
      });
    }
  });

  // Chunked upload endpoints for stable large transfers onto mounted storage
  app.post('/api/files/upload-chunk', upload.single('chunk'), async (req, res) => {
    try {
      const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
      const chunkIndex = Number(req.body?.chunkIndex);
      const file = req.file;
      if (!uploadId || !file) {
        res.status(400).json({ error: 'Missing uploadId or chunk payload' });
        return;
      }
      await storeUploadChunk(uploadId, chunkIndex, file.buffer);
      res.json({ ok: true, chunkIndex });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Chunk upload failed' });
    }
  });

  app.post('/api/files/upload-complete', async (req, res) => {
    try {
      const { uploadId, totalChunks, fileName, path: targetDir = '', locationId, conflictBehavior } = req.body ?? {};
      const destRel = await assembleUploadChunks({
        uploadId: String(uploadId || ''),
        totalChunks: Number(totalChunks),
        fileName: String(fileName || ''),
        targetDirRel: String(targetDir),
        locationId: typeof locationId === 'string' ? locationId : undefined,
        conflictOverride:
          conflictBehavior === 'overwrite' || conflictBehavior === 'auto-rename' ? conflictBehavior : undefined,
      });
      res.status(201).json({ uploaded: [destRel] });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      res.status(statusForError(err)).json({
        error: err instanceof Error ? err.message : 'Chunk assembly failed',
        conflict: code === 'CONFLICT',
      });
    }
  });

  app.post('/api/files/rename', async (req, res) => {
    try {
      const { path: target, newName, locationId } = req.body ?? {};
      const entry = await renameEntry(
        String(target || ''),
        String(newName || ''),
        typeof locationId === 'string' ? locationId : undefined
      );
      res.json({ entry });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Rename failed' });
    }
  });

  app.post('/api/files/move', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      const sourceLocationId = typeof req.body?.sourceLocationId === 'string' ? req.body.sourceLocationId : typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      const destLocationId = typeof req.body?.destLocationId === 'string' ? req.body.destLocationId : sourceLocationId;
      const conflictBehavior =
        req.body?.conflictBehavior === 'overwrite' || req.body?.conflictBehavior === 'auto-rename'
          ? req.body.conflictBehavior
          : undefined;
      const result = await moveEntries(paths, destination, {
        sourceLocationId,
        destLocationId,
        conflictBehavior,
      });
      res.json(result);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      res.status(statusForError(err)).json({
        error: err instanceof Error ? err.message : 'Move failed',
        conflict: code === 'CONFLICT',
      });
    }
  });

  app.post('/api/files/copy', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      const sourceLocationId = typeof req.body?.sourceLocationId === 'string' ? req.body.sourceLocationId : typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      const destLocationId = typeof req.body?.destLocationId === 'string' ? req.body.destLocationId : sourceLocationId;
      const conflictBehavior =
        req.body?.conflictBehavior === 'overwrite' || req.body?.conflictBehavior === 'auto-rename'
          ? req.body.conflictBehavior
          : undefined;
      const result = await copyEntries(paths, destination, {
        sourceLocationId,
        destLocationId,
        conflictBehavior,
      });
      res.json(result);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      res.status(statusForError(err)).json({
        error: err instanceof Error ? err.message : 'Copy failed',
        conflict: code === 'CONFLICT',
      });
    }
  });

  app.post('/api/files/delete', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      if (paths.length === 0) {
        res.status(400).json({ error: 'No paths specified' });
        return;
      }
      const result = await deleteOrTrashEntries(paths, locationId);
      res.json(result);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.post('/api/files/star', async (req, res) => {
    try {
      const target = typeof req.body?.path === 'string' ? req.body.path : '';
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      const location = getLocationById(locationId);
      const { relPath } = await resolveLocationPath(location, target, { mustExist: true });
      if (!relPath) throw new Error('Invalid path');
      const starred = await toggleStarredPath(location.id, relPath);
      res.json({ locationId: location.id, path: relPath, starred });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to update star' });
    }
  });

  app.post('/api/files/chmod', async (req, res) => {
    try {
      const { path: target, mode, locationId } = req.body ?? {};
      const entry = await chmodEntry(
        String(target || ''),
        String(mode || ''),
        typeof locationId === 'string' ? locationId : undefined
      );
      res.json({ entry });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Failed to update permissions' });
    }
  });

  app.post('/api/files/compress', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      const name = typeof req.body?.name === 'string' ? req.body.name : 'archive.zip';
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      const entry = await compressEntriesToZip(paths, destination, name, locationId);
      res.status(201).json({ entry });
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Compression failed' });
    }
  });

  app.post('/api/files/extract', async (req, res) => {
    try {
      const target = typeof req.body?.path === 'string' ? req.body.path : '';
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : undefined;
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId : undefined;
      const result = await extractZipArchive(target, destination, locationId);
      res.json(result);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Extraction failed' });
    }
  });

  // ==========================================================================
  // Trash Routes
  // ==========================================================================
  app.get('/api/trash', async (_req, res) => {
    try {
      const items = await getTrashIndex();
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load trash' });
    }
  });

  app.post('/api/trash/restore', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((i: unknown) => typeof i === 'string') : [];
      const result = await restoreFromTrash(ids);
      res.json(result);
    } catch (err) {
      res.status(statusForError(err)).json({ error: err instanceof Error ? err.message : 'Restore failed' });
    }
  });

  app.post('/api/trash/delete', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((i: unknown) => typeof i === 'string') : [];
      const result = await deleteTrashPermanently(ids);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Permanent delete failed' });
    }
  });

  app.post('/api/trash/empty', async (_req, res) => {
    try {
      const result = await emptyTrash();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to empty trash' });
    }
  });

  // ==========================================================================
  // Cloud Sync Routes
  // ==========================================================================
  app.get('/api/sync/remotes', async (_req, res) => {
    try {
      const data = await listRemotes();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load remotes' });
    }
  });

  app.post('/api/sync/remotes', async (req, res) => {
    try {
      const remote = await createRemote(req.body ?? {});
      res.status(201).json({ remote });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add remote' });
    }
  });

  app.patch('/api/sync/remotes/:id', async (req, res) => {
    try {
      const remote = await updateRemoteSettings(req.params.id, req.body ?? {});
      res.json({ remote });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update remote' });
    }
  });

  app.delete('/api/sync/remotes/:id', async (req, res) => {
    try {
      await deleteRemote(req.params.id);
      res.json({ deleted: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete remote' });
    }
  });

  app.get('/api/sync/remotes/:id/diff', async (req, res) => {
    try {
      const dirParam = typeof req.query.direction === 'string' ? req.query.direction : undefined;
      const validDir = dirParam === 'push' || dirParam === 'pull' || dirParam === 'bidirectional' ? dirParam : undefined;
      const diff = await computeSyncDiff(req.params.id, validDir);
      res.json(diff);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to compute diff' });
    }
  });

  app.post('/api/sync/remotes/:id/run', async (req, res) => {
    try {
      const { direction, conflictPolicy } = req.body ?? {};
      const result = await runSync(req.params.id, { direction, conflictPolicy });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sync run failed' });
    }
  });

  // ==========================================================================
  // System & Live Mount Health Stats
  // ==========================================================================
  app.get('/api/system/stats', async (_req, res) => {
    try {
      const cfg = getActiveConfig();
      const [mounts, trash] = await Promise.all([getAllMountHealth(cfg), getTrashSummary()]);
      const mem = process.memoryUsage();
      res.json({
        mounts,
        trash,
        server: {
          hostname: os.hostname(),
          rssBytes: mem.rss,
          uptimeSec: Math.floor(process.uptime()),
          authProtected: Boolean(
            process.env.STRATA_ACCESS_TOKEN?.trim() || (cfg.security.passwordEnabled && cfg.security.passwordHash)
          ),
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read stats' });
    }
  });

  // ==========================================================================
  // Frontend Serving (Vite dev middleware or production dist)
  // ==========================================================================
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Strata VPS File Manager running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
