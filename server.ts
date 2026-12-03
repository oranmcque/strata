import 'dotenv/config';
import express from 'express';
import fs from 'fs/promises';
import multer from 'multer';
import os from 'os';
import path from 'path';
import {
  assertRealPathInside,
  getSafeRasterMime,
  requireAccessToken,
  resolveSafePath,
  validateEntryName,
} from './server/security.ts';
import {
  VPS_FILES_ROOT,
  buildFolderTree,
  buildZipBuffer,
  chmodEntry,
  compressEntriesToZip,
  copyEntries,
  createFile,
  createFolder,
  deleteTrashPermanently,
  emptyTrash,
  ensureWorkspaceInitialized,
  extractZipArchive,
  getFileDetails,
  getRecentEntries,
  getStarredEntries,
  getStorageStats,
  getTrashIndex,
  listAllEntriesRecursive,
  listDirectory,
  moveEntries,
  moveToTrash,
  readTextFile,
  renameEntry,
  restoreFromTrash,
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

async function startServer() {
  await ensureWorkspaceInitialized();
  await ensureCloudSyncInitialized();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 25 * 1024 * 1024, // 25 MB per file
      files: 20,
    },
  });

  // Public auth status check (returns whether STRATA_ACCESS_TOKEN is enabled)
  app.get('/api/auth/status', (_req, res) => {
    res.json({
      authRequired: Boolean(process.env.STRATA_ACCESS_TOKEN?.trim()),
      hostname: os.hostname(),
      platform: os.platform(),
      rootLabel: path.basename(VPS_FILES_ROOT) || 'vps-root',
    });
  });

  // Protect all file, trash, sync, and system routes when STRATA_ACCESS_TOKEN is configured
  app.use('/api', (req, res, next) => {
    if (req.path === '/auth/status') return next();
    return requireAccessToken(req, res, next);
  });

  // ==========================================================================
  // Filesystem Routes
  // ==========================================================================
  app.get('/api/files', async (req, res) => {
    try {
      const dir = typeof req.query.path === 'string' ? req.query.path : '';
      const entries = await listDirectory(dir);
      const syncMap = await getPrimaryFileSyncMap();
      res.json({ path: dir.replace(/^\/+|\/+$/g, ''), entries, syncMap });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list directory' });
    }
  });

  app.get('/api/files/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const category = typeof req.query.category === 'string' ? req.query.category : 'all';
      const entries = await listAllEntriesRecursive('', { query: q, category });
      res.json({ entries });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Search failed' });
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

  app.get('/api/files/tree', async (_req, res) => {
    try {
      const tree = await buildFolderTree();
      res.json({ tree });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build folder tree' });
    }
  });

  app.get('/api/files/content', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const result = await readTextFile(target);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
    }
  });

  app.put('/api/files/content', async (req, res) => {
    try {
      const { path: target, content } = req.body ?? {};
      if (typeof target !== 'string' || typeof content !== 'string') {
        res.status(400).json({ error: 'path and content strings are required' });
        return;
      }
      const result = await writeTextFile(target, content);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save file' });
    }
  });

  app.get('/api/files/details', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const result = await getFileDetails(target);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect file' });
    }
  });

  app.get('/api/files/preview', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const { absPath } = resolveSafePath(VPS_FILES_ROOT, target);
      await assertRealPathInside(VPS_FILES_ROOT, absPath);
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
      res.status(400).json({ error: err instanceof Error ? err.message : 'Preview unavailable' });
    }
  });

  app.get('/api/files/download', async (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const { absPath, relPath } = resolveSafePath(VPS_FILES_ROOT, target);
      if (!relPath) {
        res.status(400).json({ error: 'Cannot download root directly' });
        return;
      }
      await assertRealPathInside(VPS_FILES_ROOT, absPath);
      const st = await fs.stat(absPath);

      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (st.isDirectory()) {
        const zipBuf = await buildZipBuffer([relPath]);
        const safeName = `${path.basename(relPath)}.zip`.replace(/["\r\n]/g, '');
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.send(zipBuf);
        return;
      }

      const safeName = path.basename(relPath).replace(/["\r\n]/g, '');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      const data = await fs.readFile(absPath);
      res.send(data);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Download failed' });
    }
  });

  app.post('/api/files/download-batch', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      if (paths.length === 0) {
        res.status(400).json({ error: 'No files selected' });
        return;
      }
      const zipBuf = await buildZipBuffer(paths);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="strata-selection.zip"');
      res.send(zipBuf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Batch download failed' });
    }
  });

  app.post('/api/files/folder', async (req, res) => {
    try {
      const { parentPath = '', name } = req.body ?? {};
      const entry = await createFolder(String(parentPath), String(name || ''));
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create folder' });
    }
  });

  app.post('/api/files/create', async (req, res) => {
    try {
      const { parentPath = '', name, content = '' } = req.body ?? {};
      const entry = await createFile(String(parentPath), String(name || ''), String(content));
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create file' });
    }
  });

  app.post('/api/files/upload', upload.array('files', 20), async (req, res) => {
    try {
      const targetDir = typeof req.body?.path === 'string' ? req.body.path : '';
      const { absPath: dirAbs, relPath: cleanDir } = resolveSafePath(VPS_FILES_ROOT, targetDir);
      await assertRealPathInside(VPS_FILES_ROOT, dirAbs);

      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No files received' });
        return;
      }

      const uploaded: string[] = [];
      for (const file of files) {
        const safeName = validateEntryName(path.basename(file.originalname));
        const destRel = cleanDir ? `${cleanDir}/${safeName}` : safeName;
        const { absPath: destAbs } = resolveSafePath(VPS_FILES_ROOT, destRel);
        await fs.writeFile(destAbs, file.buffer);
        uploaded.push(destRel);
      }

      res.status(201).json({ uploaded });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed' });
    }
  });

  app.post('/api/files/rename', async (req, res) => {
    try {
      const { path: target, newName } = req.body ?? {};
      const entry = await renameEntry(String(target || ''), String(newName || ''));
      res.json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rename failed' });
    }
  });

  app.post('/api/files/move', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      const result = await moveEntries(paths, destination);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Move failed' });
    }
  });

  app.post('/api/files/copy', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      const result = await copyEntries(paths, destination);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Copy failed' });
    }
  });

  app.post('/api/files/delete', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      if (paths.length === 0) {
        res.status(400).json({ error: 'No paths specified' });
        return;
      }
      const trashed = await moveToTrash(paths);
      res.json({ trashed });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.post('/api/files/star', async (req, res) => {
    try {
      const target = typeof req.body?.path === 'string' ? req.body.path : '';
      const { relPath } = resolveSafePath(VPS_FILES_ROOT, target);
      if (!relPath) throw new Error('Invalid path');
      const starred = await toggleStarredPath(relPath);
      res.json({ path: relPath, starred });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update star' });
    }
  });

  app.post('/api/files/chmod', async (req, res) => {
    try {
      const { path: target, mode } = req.body ?? {};
      const entry = await chmodEntry(String(target || ''), String(mode || ''));
      res.json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update permissions' });
    }
  });

  app.post('/api/files/compress', async (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p: unknown) => typeof p === 'string') : [];
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
      const name = typeof req.body?.name === 'string' ? req.body.name : 'archive.zip';
      const entry = await compressEntriesToZip(paths, destination, name);
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Compression failed' });
    }
  });

  app.post('/api/files/extract', async (req, res) => {
    try {
      const target = typeof req.body?.path === 'string' ? req.body.path : '';
      const destination = typeof req.body?.destination === 'string' ? req.body.destination : undefined;
      const result = await extractZipArchive(target, destination);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Extraction failed' });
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
      res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed' });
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
  // System & Storage Stats
  // ==========================================================================
  app.get('/api/system/stats', async (_req, res) => {
    try {
      const storage = await getStorageStats();
      const mem = process.memoryUsage();
      res.json({
        storage,
        server: {
          hostname: os.hostname(),
          rssBytes: mem.rss,
          uptimeSec: Math.floor(process.uptime()),
          authProtected: Boolean(process.env.STRATA_ACCESS_TOKEN?.trim()),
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
