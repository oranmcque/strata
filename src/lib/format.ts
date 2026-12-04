export function formatBytes(bytes: number, humanReadable: boolean = true): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (!humanReadable) return `${Math.round(bytes).toLocaleString()} B`;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeTime(timestampMs: number | null): string {
  if (!timestampMs) return 'Never';
  const diffSec = Math.floor((Date.now() - timestampMs) / 1000);
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}d ago`;

  const d = new Date(timestampMs);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatExactTimestamp(timestampMs: number, timeFormat: '12h' | '24h' = '24h'): string {
  const d = new Date(timestampMs);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: timeFormat === '12h',
  });
}

export function formatConfiguredTimestamp(
  timestampMs: number,
  options?: { timeFormat?: '12h' | '24h'; timestampStyle?: 'relative' | 'absolute' }
): string {
  if (options?.timestampStyle === 'absolute') {
    return formatExactTimestamp(timestampMs, options.timeFormat ?? '24h');
  }
  return formatRelativeTime(timestampMs);
}

export function getParentPath(relPath: string): string {
  const clean = relPath.replace(/^\/+|\/+$/g, '');
  if (!clean.includes('/')) return '';
  return clean.slice(0, clean.lastIndexOf('/'));
}

export function splitBreadcrumbs(
  relPath: string,
  rootLabel: string = 'VPS Root'
): Array<{ label: string; path: string }> {
  const clean = relPath.replace(/^\/+|\/+$/g, '');
  const crumbs: Array<{ label: string; path: string }> = [{ label: rootLabel, path: '' }];
  if (!clean) return crumbs;
  const parts = clean.split('/');
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}
