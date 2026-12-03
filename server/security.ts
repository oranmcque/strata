import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs/promises';
import net from 'net';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';

/**
 * Resolves a user-supplied relative path strictly inside baseDir.
 * Prevents path traversal, null-byte injection, and absolute escapes.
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

  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Access denied: path escapes managed root');
  }

  const rel = path.relative(normalizedBase, resolved).split(path.sep).join('/');
  return { absPath: resolved, relPath: rel === '' ? '' : rel };
}

/**
 * Verifies an existing path's realpath also stays within baseDir (blocks symlink escape).
 */
export async function assertRealPathInside(baseDir: string, targetAbsPath: string): Promise<void> {
  const realBase = await fs.realpath(baseDir);
  const realTarget = await fs.realpath(targetAbsPath);
  if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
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
 * Optional bearer token middleware activated whenever STRATA_ACCESS_TOKEN is set in env.
 */
export function requireAccessToken(req: Request, res: Response, next: NextFunction): void {
  const configuredToken = process.env.STRATA_ACCESS_TOKEN?.trim();
  if (!configuredToken) {
    next();
    return;
  }

  const authHeader = req.headers.authorization || '';
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!provided) {
    res.status(401).json({ error: 'Authentication required', authRequired: true });
    return;
  }

  const expectedBuf = Buffer.from(configuredToken, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    res.status(403).json({ error: 'Invalid access token', authRequired: true });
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

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg',
  '.env', '.sh', '.bash', '.zsh', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs',
  '.css', '.scss', '.html', '.htm', '.xml', '.svg', '.sql', '.py', '.go', '.rs',
  '.rb', '.php', '.java', '.c', '.h', '.cpp', '.dockerfile', '.log', '.csv', '.gitignore',
]);

export function getSafeRasterMime(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  return SAFE_RASTER_MIMES[ext] ?? null;
}

export function isTextEditable(filename: string): boolean {
  const base = path.basename(filename).toLowerCase();
  if (['dockerfile', 'makefile', 'caddyfile', 'readme', 'license', '.env', '.gitignore'].includes(base)) {
    return true;
  }
  const ext = path.extname(base);
  return TEXT_EXTENSIONS.has(ext);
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
