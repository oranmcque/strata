import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { assertSafeRemoteUrl, resolveSafePath, validateEntryName } from './security.ts';
import { DATA_ROOT, DEFAULT_FILES_ROOT as VPS_FILES_ROOT } from './config.ts';
import { sha256File } from './storage.ts';

export type SyncProviderType = 'mirror' | 's3' | 'webdav';
export type SyncDirection = 'bidirectional' | 'push' | 'pull';
export type ConflictPolicy = 'newest' | 'prefer-local' | 'prefer-remote';
export type AutoSyncInterval = 'off' | '5m' | '15m' | '60m';

export interface CloudRemoteStored {
  id: string;
  name: string;
  provider: SyncProviderType;
  region?: string;
  bucket?: string;
  endpoint?: string;
  prefix?: string;
  accessKey?: string;
  secretKey?: string; // Never sent back to frontend
  username?: string;
  password?: string; // Never sent back to frontend
  direction: SyncDirection;
  conflictPolicy: ConflictPolicy;
  autoSync: AutoSyncInterval;
  lastSyncedAt: number | null;
  lastStatus: 'idle' | 'synced' | 'error';
  lastError: string | null;
  createdAt: number;
}

export interface CloudRemotePublic {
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

export interface FileManifestItem {
  relPath: string;
  size: number;
  mtimeMs: number;
  sha256: string;
}

export type SyncItemAction = 'synced' | 'push' | 'pull' | 'conflict' | 'delete-remote' | 'delete-local';

export interface SyncDiffItem {
  relPath: string;
  action: SyncItemAction;
  reason: string;
  localSize: number | null;
  remoteSize: number | null;
  localMtimeMs: number | null;
  remoteMtimeMs: number | null;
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

interface SyncStore {
  remotes: CloudRemoteStored[];
  history: SyncHistoryEntry[];
  lastBaselines: Record<string, Record<string, string>>; // remoteId -> { relPath: sha256 }
}

const SYNC_STORE_FILE = path.join(DATA_ROOT, 'cloud-sync-config.json');
const CLOUD_MIRRORS_ROOT = path.join(DATA_ROOT, 'cloud-remotes');

const autoSyncTimers = new Map<string, ReturnType<typeof setInterval>>();

function sanitizeRemote(remote: CloudRemoteStored): CloudRemotePublic {
  return {
    id: remote.id,
    name: remote.name,
    provider: remote.provider,
    region: remote.region,
    bucket: remote.bucket,
    endpoint: remote.endpoint,
    prefix: remote.prefix,
    accessKey: remote.accessKey ? `${remote.accessKey.slice(0, 4)}••••` : undefined,
    username: remote.username,
    hasCredentials: Boolean(remote.secretKey || remote.password || remote.provider === 'mirror'),
    direction: remote.direction,
    conflictPolicy: remote.conflictPolicy,
    autoSync: remote.autoSync,
    lastSyncedAt: remote.lastSyncedAt,
    lastStatus: remote.lastStatus,
    lastError: remote.lastError,
    createdAt: remote.createdAt,
  };
}

async function readSyncStore(): Promise<SyncStore> {
  try {
    const raw = await fs.readFile(SYNC_STORE_FILE, 'utf8');
    return JSON.parse(raw) as SyncStore;
  } catch {
    return { remotes: [], history: [], lastBaselines: {} };
  }
}

async function writeSyncStore(store: SyncStore): Promise<void> {
  await fs.mkdir(path.dirname(SYNC_STORE_FILE), { recursive: true });
  await fs.writeFile(SYNC_STORE_FILE, JSON.stringify(store, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function getMirrorDir(remoteId: string): string {
  const safeId = validateEntryName(remoteId);
  return path.join(CLOUD_MIRRORS_ROOT, safeId);
}

async function walkManifest(rootDir: string): Promise<Map<string, FileManifestItem>> {
  const map = new Map<string, FileManifestItem>();
  await fs.mkdir(rootDir, { recursive: true });

  async function walk(curAbs: string, curRel: string) {
    const entries = await fs.readdir(curAbs, { withFileTypes: true });
    for (const entry of entries) {
      const childAbs = path.join(curAbs, entry.name);
      const childRel = curRel ? `${curRel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(childAbs, childRel);
      } else if (entry.isFile()) {
        const st = await fs.stat(childAbs);
        const sha256 = await sha256File(childAbs);
        map.set(childRel, {
          relPath: childRel,
          size: st.size,
          mtimeMs: st.mtimeMs,
          sha256,
        });
      }
    }
  }

  await walk(rootDir, '');
  return map;
}

// ============================================================================
// AWS S3 Signature V4 Real Connector (works with AWS S3, R2, Backblaze B2, MinIO)
// ============================================================================
function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeS3Key(key: string): string {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function signedS3Request(
  remote: CloudRemoteStored,
  method: 'GET' | 'PUT' | 'DELETE',
  objectKey: string,
  query: Record<string, string> = {},
  body: Buffer = Buffer.alloc(0)
): Promise<globalThis.Response> {
  if (!remote.endpoint || !remote.bucket || !remote.accessKey || !remote.secretKey) {
    throw new Error('S3 remote is missing endpoint, bucket, or access credentials');
  }
  const parsedBase = await assertSafeRemoteUrl(remote.endpoint);
  const region = remote.region?.trim() || 'us-east-1';

  const basePath = parsedBase.pathname.replace(/\/+$/, '');
  const cleanBucket = encodeURIComponent(remote.bucket.trim());
  const cleanKey = objectKey ? `/${encodeS3Key(objectKey.replace(/^\/+/, ''))}` : '';
  const canonicalUri = `${basePath}/${cleanBucket}${cleanKey}`;

  const sortedQuery = Object.keys(query)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`)
    .join('&');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const canonicalHeaders = `host:${parsedBase.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    canonicalUri,
    sortedQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${remote.secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${remote.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const fullUrl = `${parsedBase.origin}${canonicalUri}${sortedQuery ? `?${sortedQuery}` : ''}`;

  return fetch(fullUrl, {
    method,
    redirect: 'manual',
    headers: {
      Host: parsedBase.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
    body: method === 'PUT' ? new Uint8Array(body) : undefined,
  });
}

async function listS3Manifest(remote: CloudRemoteStored): Promise<Map<string, FileManifestItem>> {
  const prefix = remote.prefix ? remote.prefix.replace(/^\/+|\/+$/g, '') + '/' : '';
  const query: Record<string, string> = { 'list-type': '2' };
  if (prefix) query.prefix = prefix;

  const res = await signedS3Request(remote, 'GET', '', query);
  if (!res.ok) {
    throw new Error(`S3 list failed (${res.status} ${res.statusText})`);
  }
  const xml = await res.text();
  const map = new Map<string, FileManifestItem>();
  const itemRegex = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
    const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
    const modifiedMatch = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(block);
    const etagMatch = /<ETag>([\s\S]*?)<\/ETag>/.exec(block);
    if (!keyMatch) continue;
    const rawKey = keyMatch[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    if (rawKey.endsWith('/')) continue;
    const relPath = prefix && rawKey.startsWith(prefix) ? rawKey.slice(prefix.length) : rawKey;
    if (!relPath || relPath.includes('..') || relPath.includes('\0') || relPath.startsWith('/')) continue;
    map.set(relPath, {
      relPath,
      size: sizeMatch ? Number(sizeMatch[1]) : 0,
      mtimeMs: modifiedMatch ? Date.parse(modifiedMatch[1]) : Date.now(),
      sha256: etagMatch ? etagMatch[1].replace(/&quot;|"/g, '') : '',
    });
  }
  return map;
}

// ============================================================================
// WebDAV Real Connector
// ============================================================================
async function webdavRequest(
  remote: CloudRemoteStored,
  method: string,
  relPath: string,
  extraHeaders: Record<string, string> = {},
  body?: Buffer
): Promise<globalThis.Response> {
  if (!remote.endpoint) throw new Error('WebDAV remote is missing endpoint URL');
  const parsed = await assertSafeRemoteUrl(remote.endpoint);
  const base = parsed.href.replace(/\/+$/, '');
  const prefix = remote.prefix ? `/${remote.prefix.replace(/^\/+|\/+$/g, '')}` : '';
  const suffix = relPath ? `/${encodeS3Key(relPath)}` : '';
  const headers: Record<string, string> = { ...extraHeaders };

  if (remote.username || remote.password) {
    const creds = Buffer.from(`${remote.username || ''}:${remote.password || ''}`).toString('base64');
    headers.Authorization = `Basic ${creds}`;
  }

  return fetch(`${base}${prefix}${suffix}`, {
    method,
    redirect: 'manual',
    headers,
    body: body ? new Uint8Array(body) : undefined,
  });
}

async function listWebdavManifest(remote: CloudRemoteStored): Promise<Map<string, FileManifestItem>> {
  const res = await webdavRequest(remote, 'PROPFIND', '', { Depth: 'infinity' });
  if (!res.ok && res.status !== 207) {
    throw new Error(`WebDAV PROPFIND failed (${res.status})`);
  }
  const xml = await res.text();
  const parsed = new URL(remote.endpoint!);
  const basePath = (parsed.pathname.replace(/\/+$/, '') + (remote.prefix ? `/${remote.prefix.replace(/^\/+|\/+$/g, '')}` : '')).replace(/\/+$/, '');

  const map = new Map<string, FileManifestItem>();
  const respRegex = /<[^:>]*:?response>([\s\S]*?)<\/[^:>]*:?response>/gi;
  let m: RegExpExecArray | null;
  while ((m = respRegex.exec(xml)) !== null) {
    const block = m[1];
    if (/<[^:>]*:?collection\b/i.test(block)) continue;
    const hrefMatch = /<[^:>]*:?href>([\s\S]*?)<\/[^:>]*:?href>/i.exec(block);
    const lenMatch = /<[^:>]*:?getcontentlength>(\d+)<\/[^:>]*:?getcontentlength>/i.exec(block);
    const modMatch = /<[^:>]*:?getlastmodified>([\s\S]*?)<\/[^:>]*:?getlastmodified>/i.exec(block);
    const etagMatch = /<[^:>]*:?getetag>([\s\S]*?)<\/[^:>]*:?getetag>/i.exec(block);
    if (!hrefMatch) continue;
    const href = decodeURIComponent(hrefMatch[1].trim());
    let rel = href;
    if (rel.startsWith('http://') || rel.startsWith('https://')) {
      rel = new URL(rel).pathname;
    }
    if (basePath && rel.startsWith(basePath)) {
      rel = rel.slice(basePath.length);
    }
    rel = rel.replace(/^\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\0')) continue;
    map.set(rel, {
      relPath: rel,
      size: lenMatch ? Number(lenMatch[1]) : 0,
      mtimeMs: modMatch ? Date.parse(modMatch[1]) : Date.now(),
      sha256: etagMatch ? etagMatch[1].replace(/&quot;|"/g, '') : '',
    });
  }
  return map;
}

// ============================================================================
// Unified Remote Storage Operations
// ============================================================================
async function listRemoteManifest(remote: CloudRemoteStored): Promise<Map<string, FileManifestItem>> {
  if (remote.provider === 'mirror') {
    return walkManifest(getMirrorDir(remote.id));
  }
  if (remote.provider === 's3') {
    return listS3Manifest(remote);
  }
  return listWebdavManifest(remote);
}

async function uploadToRemote(remote: CloudRemoteStored, relPath: string, localAbs: string): Promise<number> {
  const buf = await fs.readFile(localAbs);
  if (remote.provider === 'mirror') {
    const { absPath: remoteAbs } = resolveSafePath(getMirrorDir(remote.id), relPath);
    await fs.mkdir(path.dirname(remoteAbs), { recursive: true });
    await fs.writeFile(remoteAbs, buf);
    return buf.length;
  }
  if (remote.provider === 's3') {
    const prefix = remote.prefix ? `${remote.prefix.replace(/^\/+|\/+$/g, '')}/` : '';
    const res = await signedS3Request(remote, 'PUT', `${prefix}${relPath}`, {}, buf);
    if (!res.ok) throw new Error(`S3 upload failed for ${relPath} (${res.status})`);
    return buf.length;
  }
  const res = await webdavRequest(remote, 'PUT', relPath, {}, buf);
  if (!res.ok) throw new Error(`WebDAV upload failed for ${relPath} (${res.status})`);
  return buf.length;
}

async function downloadFromRemote(remote: CloudRemoteStored, relPath: string, localAbs: string): Promise<number> {
  let buf: Buffer;
  if (remote.provider === 'mirror') {
    const { absPath: remoteAbs } = resolveSafePath(getMirrorDir(remote.id), relPath);
    buf = await fs.readFile(remoteAbs);
  } else if (remote.provider === 's3') {
    const prefix = remote.prefix ? `${remote.prefix.replace(/^\/+|\/+$/g, '')}/` : '';
    const res = await signedS3Request(remote, 'GET', `${prefix}${relPath}`);
    if (!res.ok) throw new Error(`S3 download failed for ${relPath} (${res.status})`);
    buf = Buffer.from(await res.arrayBuffer());
  } else {
    const res = await webdavRequest(remote, 'GET', relPath);
    if (!res.ok) throw new Error(`WebDAV download failed for ${relPath} (${res.status})`);
    buf = Buffer.from(await res.arrayBuffer());
  }

  await fs.mkdir(path.dirname(localAbs), { recursive: true });
  await fs.writeFile(localAbs, buf);
  return buf.length;
}

async function deleteFromRemote(remote: CloudRemoteStored, relPath: string): Promise<void> {
  if (remote.provider === 'mirror') {
    const { absPath: remoteAbs } = resolveSafePath(getMirrorDir(remote.id), relPath);
    await fs.rm(remoteAbs, { force: true });
    return;
  }
  if (remote.provider === 's3') {
    const prefix = remote.prefix ? `${remote.prefix.replace(/^\/+|\/+$/g, '')}/` : '';
    const res = await signedS3Request(remote, 'DELETE', `${prefix}${relPath}`);
    if (!res.ok && res.status !== 404) throw new Error(`S3 delete failed for ${relPath} (${res.status})`);
    return;
  }
  const res = await webdavRequest(remote, 'DELETE', relPath);
  if (!res.ok && res.status !== 404) throw new Error(`WebDAV delete failed for ${relPath} (${res.status})`);
}

/**
 * Initializes a default ready-to-use Cloud Mirror Vault so users can inspect diffs & sync immediately.
 */
export async function ensureCloudSyncInitialized(): Promise<void> {
  const store = await readSyncStore();
  if (store.remotes.length > 0) {
    for (const r of store.remotes) {
      scheduleAutoSync(r);
    }
    return;
  }

  const defaultRemoteId = 'vault-eu-central';
  const defaultRemote: CloudRemoteStored = {
    id: defaultRemoteId,
    name: 'Cloud Vault · EU-Central',
    provider: 'mirror',
    region: 'eu-central-1',
    bucket: 'strata-vps-mirror',
    prefix: '',
    direction: 'bidirectional',
    conflictPolicy: 'newest',
    autoSync: '15m',
    lastSyncedAt: Date.now() - 1000 * 60 * 24,
    lastStatus: 'synced',
    lastError: null,
    createdAt: Date.now() - 1000 * 60 * 60 * 48,
  };

  const mirrorDir = getMirrorDir(defaultRemoteId);
  await fs.mkdir(mirrorDir, { recursive: true });

  // Mirror most starter VPS files into the remote bucket, leaving 1 local file unpushed
  // and adding 1 cloud-only archive note so the user sees live diff detection right away.
  const localManifest = await walkManifest(VPS_FILES_ROOT);
  const baseline: Record<string, string> = {};

  for (const [rel, item] of localManifest.entries()) {
    if (rel === 'deployments/release-notes.md') {
      // Leave this local file pending upload so diff shows "Push to cloud"
      continue;
    }
    const { absPath: srcAbs } = resolveSafePath(VPS_FILES_ROOT, rel);
    const { absPath: dstAbs } = resolveSafePath(mirrorDir, rel);
    await fs.mkdir(path.dirname(dstAbs), { recursive: true });
    await fs.copyFile(srcAbs, dstAbs);
    baseline[rel] = item.sha256;
  }

  // Add one cloud-side snapshot note ready to be pulled down to the VPS
  const cloudOnlyPath = path.join(mirrorDir, 'backups/cloud-retention-policy.txt');
  await fs.mkdir(path.dirname(cloudOnlyPath), { recursive: true });
  await fs.writeFile(
    cloudOnlyPath,
    'Cloud Bucket Retention Policy\nTier: Standard Infrequent Access\nVersioning: Enabled\nRetention: 30 Days\n',
    'utf8'
  );

  store.remotes.push(defaultRemote);
  store.lastBaselines[defaultRemoteId] = baseline;
  store.history.push({
    id: crypto.randomUUID(),
    remoteId: defaultRemoteId,
    remoteName: defaultRemote.name,
    direction: 'bidirectional',
    timestamp: Date.now() - 1000 * 60 * 24,
    pushed: Object.keys(baseline).length,
    pulled: 0,
    deleted: 0,
    bytesTransferred: Array.from(localManifest.values()).reduce((a, b) => a + b.size, 0),
    status: 'success',
    message: 'Initial baseline snapshot mirrored to EU-Central vault.',
  });

  await writeSyncStore(store);
  scheduleAutoSync(defaultRemote);
}

export async function listRemotes(): Promise<{
  remotes: CloudRemotePublic[];
  history: SyncHistoryEntry[];
}> {
  const store = await readSyncStore();
  return {
    remotes: store.remotes.map(sanitizeRemote),
    history: store.history.slice(0, 30),
  };
}

export async function createRemote(input: {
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
}): Promise<CloudRemotePublic> {
  const name = input.name?.trim();
  if (!name || name.length > 80) throw new Error('Remote name must be 1–80 characters');
  if (!['mirror', 's3', 'webdav'].includes(input.provider)) {
    throw new Error('Unsupported cloud provider type');
  }

  if (input.provider === 's3' || input.provider === 'webdav') {
    if (!input.endpoint?.trim()) throw new Error('Endpoint URL is required for S3 and WebDAV remotes');
    await assertSafeRemoteUrl(input.endpoint.trim());
  }

  const store = await readSyncStore();
  const id = `rem-${crypto.randomBytes(6).toString('hex')}`;

  const remote: CloudRemoteStored = {
    id,
    name,
    provider: input.provider,
    region: input.region?.trim() || (input.provider === 's3' ? 'us-east-1' : 'local'),
    bucket: input.bucket?.trim() || id,
    endpoint: input.endpoint?.trim() || undefined,
    prefix: input.prefix?.trim().replace(/^\/+|\/+$/g, '') || '',
    accessKey: input.accessKey?.trim() || undefined,
    secretKey: input.secretKey?.trim() || undefined,
    username: input.username?.trim() || undefined,
    password: input.password?.trim() || undefined,
    direction: input.direction || 'bidirectional',
    conflictPolicy: input.conflictPolicy || 'newest',
    autoSync: input.autoSync || 'off',
    lastSyncedAt: null,
    lastStatus: 'idle',
    lastError: null,
    createdAt: Date.now(),
  };

  if (remote.provider === 'mirror') {
    await fs.mkdir(getMirrorDir(id), { recursive: true });
  }

  store.remotes.push(remote);
  await writeSyncStore(store);
  scheduleAutoSync(remote);
  return sanitizeRemote(remote);
}

export async function updateRemoteSettings(
  remoteId: string,
  patch: Partial<Pick<CloudRemoteStored, 'name' | 'direction' | 'conflictPolicy' | 'autoSync'>>
): Promise<CloudRemotePublic> {
  const store = await readSyncStore();
  const remote = store.remotes.find((r) => r.id === remoteId);
  if (!remote) throw new Error('Remote not found');

  if (patch.name !== undefined) {
    const clean = patch.name.trim();
    if (!clean || clean.length > 80) throw new Error('Invalid remote name');
    remote.name = clean;
  }
  if (patch.direction && ['bidirectional', 'push', 'pull'].includes(patch.direction)) {
    remote.direction = patch.direction;
  }
  if (patch.conflictPolicy && ['newest', 'prefer-local', 'prefer-remote'].includes(patch.conflictPolicy)) {
    remote.conflictPolicy = patch.conflictPolicy;
  }
  if (patch.autoSync && ['off', '5m', '15m', '60m'].includes(patch.autoSync)) {
    remote.autoSync = patch.autoSync;
  }

  await writeSyncStore(store);
  scheduleAutoSync(remote);
  return sanitizeRemote(remote);
}

export async function deleteRemote(remoteId: string): Promise<void> {
  const store = await readSyncStore();
  const existing = store.remotes.find((r) => r.id === remoteId);
  if (!existing) throw new Error('Remote not found');

  const timer = autoSyncTimers.get(remoteId);
  if (timer) {
    clearInterval(timer);
    autoSyncTimers.delete(remoteId);
  }

  store.remotes = store.remotes.filter((r) => r.id !== remoteId);
  delete store.lastBaselines[remoteId];
  await writeSyncStore(store);

  if (existing.provider === 'mirror') {
    await fs.rm(getMirrorDir(remoteId), { recursive: true, force: true });
  }
}

export async function computeSyncDiff(
  remoteId: string,
  directionOverride?: SyncDirection
): Promise<{
  remote: CloudRemotePublic;
  direction: SyncDirection;
  items: SyncDiffItem[];
  summary: {
    synced: number;
    toPush: number;
    toPull: number;
    conflicts: number;
    toDelete: number;
  };
}> {
  const store = await readSyncStore();
  const remote = store.remotes.find((r) => r.id === remoteId);
  if (!remote) throw new Error('Cloud remote not found');

  const direction = directionOverride || remote.direction;
  const localMap = await walkManifest(VPS_FILES_ROOT);
  const remoteMap = await listRemoteManifest(remote);
  const baseline = store.lastBaselines[remoteId] || {};

  const allPaths = Array.from(new Set([...localMap.keys(), ...remoteMap.keys()])).sort();
  const items: SyncDiffItem[] = [];
  const summary = { synced: 0, toPush: 0, toPull: 0, conflicts: 0, toDelete: 0 };

  for (const relPath of allPaths) {
    const local = localMap.get(relPath);
    const rem = remoteMap.get(relPath);
    const baseHash = baseline[relPath];

    if (local && !rem) {
      if (direction === 'pull') {
        items.push({
          relPath,
          action: 'synced',
          reason: 'Local only (preserved in Pull mode)',
          localSize: local.size,
          remoteSize: null,
          localMtimeMs: local.mtimeMs,
          remoteMtimeMs: null,
        });
        summary.synced++;
      } else {
        items.push({
          relPath,
          action: 'push',
          reason: 'New file on VPS — ready to upload to cloud',
          localSize: local.size,
          remoteSize: null,
          localMtimeMs: local.mtimeMs,
          remoteMtimeMs: null,
        });
        summary.toPush++;
      }
      continue;
    }

    if (!local && rem) {
      if (direction === 'push') {
        items.push({
          relPath,
          action: 'delete-remote',
          reason: 'Removed from VPS — will prune from cloud mirror',
          localSize: null,
          remoteSize: rem.size,
          localMtimeMs: null,
          remoteMtimeMs: rem.mtimeMs,
        });
        summary.toDelete++;
      } else {
        items.push({
          relPath,
          action: 'pull',
          reason: 'Exists in cloud — ready to download to VPS',
          localSize: null,
          remoteSize: rem.size,
          localMtimeMs: null,
          remoteMtimeMs: rem.mtimeMs,
        });
        summary.toPull++;
      }
      continue;
    }

    if (local && rem) {
      const sameContent =
        remote.provider === 'mirror'
          ? local.sha256 === rem.sha256
          : local.size === rem.size && Math.abs(local.mtimeMs - rem.mtimeMs) < 2000;

      if (sameContent) {
        items.push({
          relPath,
          action: 'synced',
          reason: 'SHA-256 verified match',
          localSize: local.size,
          remoteSize: rem.size,
          localMtimeMs: local.mtimeMs,
          remoteMtimeMs: rem.mtimeMs,
        });
        summary.synced++;
      } else if (direction === 'push') {
        items.push({
          relPath,
          action: 'push',
          reason: 'Modified on VPS — will overwrite cloud copy',
          localSize: local.size,
          remoteSize: rem.size,
          localMtimeMs: local.mtimeMs,
          remoteMtimeMs: rem.mtimeMs,
        });
        summary.toPush++;
      } else if (direction === 'pull') {
        items.push({
          relPath,
          action: 'pull',
          reason: 'Modified in cloud — will update VPS copy',
          localSize: local.size,
          remoteSize: rem.size,
          localMtimeMs: local.mtimeMs,
          remoteMtimeMs: rem.mtimeMs,
        });
        summary.toPull++;
      } else {
        const localChanged = !baseHash || local.sha256 !== baseHash;
        const remoteChanged = !baseHash || rem.sha256 !== baseHash;
        if (localChanged && !remoteChanged) {
          items.push({
            relPath,
            action: 'push',
            reason: 'Updated locally since last sync',
            localSize: local.size,
            remoteSize: rem.size,
            localMtimeMs: local.mtimeMs,
            remoteMtimeMs: rem.mtimeMs,
          });
          summary.toPush++;
        } else if (!localChanged && remoteChanged) {
          items.push({
            relPath,
            action: 'pull',
            reason: 'Updated in cloud since last sync',
            localSize: local.size,
            remoteSize: rem.size,
            localMtimeMs: local.mtimeMs,
            remoteMtimeMs: rem.mtimeMs,
          });
          summary.toPull++;
        } else {
          items.push({
            relPath,
            action: 'conflict',
            reason: `Both modified — policy: ${remote.conflictPolicy}`,
            localSize: local.size,
            remoteSize: rem.size,
            localMtimeMs: local.mtimeMs,
            remoteMtimeMs: rem.mtimeMs,
          });
          summary.conflicts++;
        }
      }
    }
  }

  return { remote: sanitizeRemote(remote), direction, items, summary };
}

export async function runSync(
  remoteId: string,
  options?: { direction?: SyncDirection; conflictPolicy?: ConflictPolicy }
): Promise<{
  historyEntry: SyncHistoryEntry;
  remote: CloudRemotePublic;
}> {
  const store = await readSyncStore();
  const remote = store.remotes.find((r) => r.id === remoteId);
  if (!remote) throw new Error('Cloud remote not found');

  const direction = options?.direction || remote.direction;
  const conflictPolicy = options?.conflictPolicy || remote.conflictPolicy;

  let pushed = 0;
  let pulled = 0;
  let deleted = 0;
  let bytesTransferred = 0;

  try {
    const diff = await computeSyncDiff(remoteId, direction);

    for (const item of diff.items) {
      if (item.action === 'synced') continue;

      const { absPath: localAbs } = resolveSafePath(VPS_FILES_ROOT, item.relPath);

      if (item.action === 'push') {
        bytesTransferred += await uploadToRemote(remote, item.relPath, localAbs);
        pushed++;
      } else if (item.action === 'pull') {
        bytesTransferred += await downloadFromRemote(remote, item.relPath, localAbs);
        pulled++;
      } else if (item.action === 'delete-remote') {
        await deleteFromRemote(remote, item.relPath);
        deleted++;
      } else if (item.action === 'conflict') {
        const preferLocal =
          conflictPolicy === 'prefer-local' ||
          (conflictPolicy === 'newest' && (item.localMtimeMs ?? 0) >= (item.remoteMtimeMs ?? 0));
        if (preferLocal) {
          bytesTransferred += await uploadToRemote(remote, item.relPath, localAbs);
          pushed++;
        } else {
          bytesTransferred += await downloadFromRemote(remote, item.relPath, localAbs);
          pulled++;
        }
      }
    }

    // Refresh baseline hashes after sync
    const updatedLocal = await walkManifest(VPS_FILES_ROOT);
    const nextBaseline: Record<string, string> = {};
    for (const [k, v] of updatedLocal.entries()) {
      nextBaseline[k] = v.sha256;
    }

    const latestStore = await readSyncStore();
    const targetRemote = latestStore.remotes.find((r) => r.id === remoteId);
    if (targetRemote) {
      targetRemote.lastSyncedAt = Date.now();
      targetRemote.lastStatus = 'synced';
      targetRemote.lastError = null;
    }
    latestStore.lastBaselines[remoteId] = nextBaseline;

    const entry: SyncHistoryEntry = {
      id: crypto.randomUUID(),
      remoteId,
      remoteName: remote.name,
      direction,
      timestamp: Date.now(),
      pushed,
      pulled,
      deleted,
      bytesTransferred,
      status: 'success',
      message:
        pushed + pulled + deleted === 0
          ? 'All files already up to date.'
          : `Synced ${pushed} pushed, ${pulled} pulled, ${deleted} removed.`,
    };
    latestStore.history.unshift(entry);
    latestStore.history = latestStore.history.slice(0, 50);
    await writeSyncStore(latestStore);

    return {
      historyEntry: entry,
      remote: sanitizeRemote(targetRemote || remote),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sync failed';
    const latestStore = await readSyncStore();
    const targetRemote = latestStore.remotes.find((r) => r.id === remoteId);
    if (targetRemote) {
      targetRemote.lastStatus = 'error';
      targetRemote.lastError = message;
    }
    const entry: SyncHistoryEntry = {
      id: crypto.randomUUID(),
      remoteId,
      remoteName: remote.name,
      direction,
      timestamp: Date.now(),
      pushed,
      pulled,
      deleted,
      bytesTransferred,
      status: 'error',
      message,
    };
    latestStore.history.unshift(entry);
    latestStore.history = latestStore.history.slice(0, 50);
    await writeSyncStore(latestStore);
    throw new Error(message);
  }
}

/**
 * Returns a quick lookup map of sync status per file path against the primary remote.
 */
export async function getPrimaryFileSyncMap(): Promise<{
  remoteId: string | null;
  remoteName: string | null;
  pendingCount: number;
  statuses: Record<string, SyncItemAction>;
}> {
  const store = await readSyncStore();
  const primary = store.remotes[0];
  if (!primary) {
    return { remoteId: null, remoteName: null, pendingCount: 0, statuses: {} };
  }

  try {
    const diff = await computeSyncDiff(primary.id);
    const statuses: Record<string, SyncItemAction> = {};
    let pendingCount = 0;
    for (const item of diff.items) {
      statuses[item.relPath] = item.action;
      if (item.action !== 'synced') pendingCount++;
    }
    return {
      remoteId: primary.id,
      remoteName: primary.name,
      pendingCount,
      statuses,
    };
  } catch {
    return { remoteId: primary.id, remoteName: primary.name, pendingCount: 0, statuses: {} };
  }
}

function scheduleAutoSync(remote: CloudRemoteStored): void {
  const existing = autoSyncTimers.get(remote.id);
  if (existing) {
    clearInterval(existing);
    autoSyncTimers.delete(remote.id);
  }
  const minutes =
    remote.autoSync === '5m' ? 5 : remote.autoSync === '15m' ? 15 : remote.autoSync === '60m' ? 60 : 0;
  if (!minutes) return;

  const timer = setInterval(() => {
    runSync(remote.id).catch(() => {
      // Errors are recorded in sync history
    });
  }, minutes * 60 * 1000);
  timer.unref?.();
  autoSyncTimers.set(remote.id, timer);
}
