import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs/promises';
import net from 'net';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getActiveConfig, type LocationConfig, verifySessionToken } from './config.ts';

/**
 * Checks whether an absolute path falls on or inside any Protected Paths Blacklist entry.
 */
export function isPathProtected(absPath: string, protectedPaths?: string[]): boolean {
  const blacklist = protectedPaths ?? getActiveConfig().security.protectedPaths;
  const resolved = path.resolve(absPath);
  for (const rawBlocked of blacklist) {
    if (!rawBlocked) continue;
    const blocked = path.resolve(rawBlocked);
    if (blocked === path.sep) continue;
    if (resolved === blocked || resolved.startsWith(blocked + path.sep)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a user-supplied relative path strictly inside baseDir.
 * Properly handles baseDir === '/' as well as nested mount roots.
 */
export function resolveSafePath(baseDir: string, userPath: string = ''): {
  absPath: string;
  relPath: string;
} {
  if (typeof userPath !== 'string') {
    throw new Error('Invalid path input');
  }
  if (userPath.includes('\0')) {
    throw new Error('Null byte in path');
  }

  const normalizedBase = path.resolve(baseDir);
  const cleaned = userPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(normalizedBase, cleaned);

  const isInside =
    normalizedBase === path.sep
      ? resolved.startsWith(path.sep)
      : resolved === normalizedBase || resolved.startsWith(normalizedBase + path.sep);

  if (!isInside) {
    throw new Error('Access denied: path escapes managed root');
  }

  const rel = path.relative(normalizedBase, resolved).split(path.sep).join('/');
  return { absPath: resolved, relPath: rel === '' ? '' : rel };
}

/**
 * Resolves a path inside a configured Location, enforcing root confinement,
 * Protected Paths Blacklist, and (optionally) symlink escape checks.
 */
export async function resolveLocationPath(
  location: LocationConfig,
  userPath: string = '',
  options: { mustExist?: boolean; requireWritable?: boolean } = {}
): Promise<{ absPath: string; relPath: string }> {
  if (options.requireWritable && location.readOnly) {
    throw new Error(`Location "${location.label}" is locked in Read-Only mode.`);
  }

  const { absPath, relPath } = resolveSafePath(location.path, userPath);

  if (isPathProtected(absPath)) {
    throw new Error(`Access blocked: "${absPath}" is protected by the system path blacklist.`);
  }

  if (!location.followSymlinks) {
    const checkTarget = options.mustExist ? absPath : path.dirname(absPath);
    try {
      const realBase = await fs.realpath(location.path);
      const realTarget = await fs.realpath(checkTarget);
      const insideReal =
        realBase === path.sep
          ? realTarget.startsWith(path.sep)
          : realTarget === realBase || realTarget.startsWith(realBase + path.sep);
      if (!insideReal) {
        throw new Error(`Access denied: symlink escapes "${location.label}" (Follow Symlinks is disabled).`);
      }
      if (isPathProtected(realTarget)) {
        throw new Error(`Access blocked: symlink resolves into a protected system directory.`);
      }
    } catch (err) {
      if (err instanceof Error && (err.message.startsWith('Access denied') || err.message.startsWith('Access blocked'))) {
        throw err;
      }
      if (options.mustExist) {
        throw err;
      }
    }
  } else {
    // Even when followSymlinks is true, still block symlinks pointing into protected OS paths
    try {
      const realTarget = await fs.realpath(absPath);
      if (isPathProtected(realTarget)) {
        throw new Error(`Access blocked: symlink resolves into a protected system directory.`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Access blocked')) {
        throw err;
      }
    }
  }

  return { absPath, relPath };
}

/**
 * Verifies an existing path's realpath also stays within baseDir (blocks symlink escape).
 */
export async function assertRealPathInside(baseDir: string, targetAbsPath: string): Promise<void> {
  const realBase = await fs.realpath(baseDir);
  const realTarget = await fs.realpath(targetAbsPath);
  const inside =
    realBase === path.sep
      ? realTarget.startsWith(path.sep)
      : realTarget === realBase || realTarget.startsWith(realBase + path.sep);
  if (!inside) {
    throw new Error('Access denied: symlink escapes managed root');
  }
}

/**
 * Validates a single file or directory name (no slashes, traversal, or control chars).
 */
export function validateEntryName(name: string): string {
  if (typeof name !== 'string') {
    throw new Error('Name must be a string');
  }
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    throw new Error('Invalid file or folder name');
  }
  if (trimmed.length > 180) {
    throw new Error('Name exceeds 180 characters');
  }
  if (/[\/\\\0<>:"|?*\x00-\x1f]/.test(trimmed)) {
    throw new Error('Name contains forbidden characters');
  }
  return trimmed;
}

/**
 * Checks whether an IPv4/IPv6 address belongs to loopback, private, or link-local ranges.
 */
function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
    }
    return false;
  }
  return true;
}

/**
 * Validates an outbound remote endpoint URL (S3/WebDAV) against SSRF.
 */
export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid remote endpoint URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http and https remote endpoints are allowed');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Remote endpoint cannot target local or internal hosts');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Remote endpoint cannot target private or loopback IP addresses');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) {
      throw new Error('Could not resolve remote host');
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error('Remote endpoint resolves to a private or loopback IP address');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Remote endpoint')) {
      throw err;
    }
    throw new Error('Unable to verify remote host DNS safely');
  }

  return parsed;
}

/**
 * Unified auth middleware:
 * 1) If STRATA_ACCESS_TOKEN is set in process.env, requires that bearer token.
 * 2) Otherwise, if passwordEnabled is active in strata.config.json, requires a valid signed session bearer token.
 */
export function requireAccessToken(req: Request, res: Response, next: NextFunction): void {
  const configuredEnvToken = process.env.STRATA_ACCESS_TOKEN?.trim();
  const cfg = getActiveConfig();
  const passwordLockActive = cfg.security.passwordEnabled && Boolean(cfg.security.passwordHash);

  if (!configuredEnvToken && !passwordLockActive) {
    next();
    return;
  }

  const authHeader = req.headers.authorization || '';
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!provided) {
    res.status(401).json({
      error: 'Authentication required',
      authRequired: true,
      authMode: configuredEnvToken ? 'env-token' : 'password',
    });
    return;
  }

  if (configuredEnvToken) {
    const expectedBuf = Buffer.from(configuredEnvToken, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      res.status(403).json({ error: 'Invalid access token', authRequired: true, authMode: 'env-token' });
      return;
    }
    next();
    return;
  }

  if (!verifySessionToken(provided)) {
    res.status(401).json({ error: 'Session expired or invalid', authRequired: true, authMode: 'password' });
    return;
  }

  next();
}

const SAFE_RASTER_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const BASE_CODE_EXTENSIONS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.css', '.scss', '.html', '.htm',
  '.xml', '.svg', '.sql', '.py', '.go', '.rs', '.rb', '.php', '.java', '.c', '.h',
  '.cpp', '.toml', '.cfg', '.bash', '.zsh', '.dockerfile', '.csv', '.gitignore',
]);

export function getSafeRasterMime(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  return SAFE_RASTER_MIMES[ext] ?? null;
}

export function isTextEditable(filename: string, configuredExtensions?: string[]): boolean {
  const base = path.basename(filename).toLowerCase();
  const customExts = configuredExtensions ?? getActiveConfig().transfers.inlineEditorExtensions;
  const ext = path.extname(base);

  // Match exact filenames like ".env", ".env.local", "Dockerfile", "Caddyfile"
  if (base.startsWith('.env.') || customExts.includes(base) || (ext && customExts.includes(ext))) {
    return true;
  }
  if (['dockerfile', 'makefile', 'caddyfile', 'readme', 'license', '.gitignore'].includes(base)) {
    return true;
  }
  return BASE_CODE_EXTENSIONS.has(ext);
}

export function getFileCategory(filename: string, isDir: boolean): 'folder' | 'code' | 'document' | 'media' | 'archive' | 'other' {
  if (isDir) return 'folder';
  const ext = path.extname(filename).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.mp4', '.webm', '.mov', '.mp3', '.wav', '.ogg'].includes(ext)) {
    return 'media';
  }
  if (['.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar'].includes(ext)) {
    return 'archive';
  }
  if (['.md', '.markdown', '.txt', '.pdf', '.doc', '.docx', '.csv', '.rtf', '.log'].includes(ext)) {
    return 'document';
  }
  if (isTextEditable(filename)) {
    return 'code';
  }
  return 'other';
}

export function formatOctalMode(mode: number): { octal: string; symbolic: string } {
  const perms = mode & 0o777;
  const octal = perms.toString(8).padStart(3, '0');
  const map = ['---', '--x', '-w-', '-wx', 'r--', 'r-x', 'rw-', 'rwx'];
  const symbolic =
    map[(perms >> 6) & 7] +
    map[(perms >> 3) & 7] +
    map[perms & 7];
  return { octal, symbolic };
}
