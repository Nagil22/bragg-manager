import { FileMeta, Recommendation } from '../../shared/types';

const ONE_YEAR_MS   = 365 * 24 * 60 * 60 * 1000;
const THIRTY_DAY_MS = 30  * 24 * 60 * 60 * 1000;
const LARGE_FILE_THRESHOLD = 500 * 1024 * 1024;

// Max files stored in a single rec's files array.
const MAX_REC_FILES = 200;

// Max duplicate groups surfaced in the consolidated dup rec.
const MAX_DUP_GROUPS = 50;

/** True if a file has no known risk and can safely be recommended for deletion. */
const isSafe = (f: FileMeta) => !f.risk;

export function getRuleRecommendations(files: FileMeta[]): Recommendation[] {
  const recs: Recommendation[] = [];

  // ── Duplicates ──────────────────────────────────────────────────────────────
  const sizeNameMap = new Map<string, FileMeta[]>();
  for (const file of files) {
    const key = `${file.size}-${file.name}`;
    if (!sizeNameMap.has(key)) sizeNameMap.set(key, []);
    sizeNameMap.get(key)!.push(file);
  }

  const allDupGroups:  FileMeta[][] = [];
  const safeDupGroups: FileMeta[][] = [];
  let dupTotalBytes = 0;

  for (const group of sizeNameMap.values()) {
    if (group.length < 2) continue;
    allDupGroups.push(group);
    dupTotalBytes += group[0].size * (group.length - 1);
    // A safe deletable group must have ≥2 safe copies (keep one, delete the rest)
    const safeInGroup = group.filter(isSafe);
    if (safeInGroup.length >= 2) safeDupGroups.push(safeInGroup);
  }

  if (allDupGroups.length > 0) {
    const protectedGroupCount = allDupGroups.length - safeDupGroups.length;
    safeDupGroups.sort((a, b) => (b[0].size * (b.length - 1)) - (a[0].size * (a.length - 1)));
    const topGroups = safeDupGroups.slice(0, MAX_DUP_GROUPS);
    const dupFiles  = topGroups.flatMap(g => g.slice(1)); // keep one, list the rest

    const protectedNote = protectedGroupCount > 0
      ? ` · ${protectedGroupCount.toLocaleString()} protected groups excluded`
      : '';

    recs.push({
      id: 'dup-all',
      type: 'delete',
      title: 'Duplicate Files',
      description: `${allDupGroups.length.toLocaleString()} duplicate groups · showing top ${topGroups.length} safe by size${protectedNote}`,
      action: 'Delete Duplicates',
      size: formatBytes(dupTotalBytes),
      sizeBytes: dupTotalBytes,
      priority: 'medium',
      icon: '🗑️',
      source: 'rule',
      files: dupFiles,
    });
  }

  // ── Old files (by last access time) ────────────────────────────────────────
  const oldFiles     = files.filter(f => Date.now() - f.atime > ONE_YEAR_MS);
  const safeOldFiles = oldFiles.filter(isSafe);
  if (safeOldFiles.length) {
    const excludedOld = oldFiles.length - safeOldFiles.length;
    const oldByType   = groupBy(safeOldFiles, 'type');
    for (const type in oldByType) {
      const group   = oldByType[type as FileMeta['type']];
      const totalSz = sumSize(group);
      const note    = excludedOld > 0 ? ` (${excludedOld.toLocaleString()} protected excluded)` : '';
      recs.push({
        id: `old-${type}`,
        type: 'move',
        title: `Old ${capitalize(type)} Files`,
        description: `${group.length.toLocaleString()} files not opened in over a year${note}`,
        action: 'Move to External',
        size: formatBytes(totalSz),
        sizeBytes: totalSz,
        priority: 'medium',
        icon: getIcon(type),
        source: 'rule',
        files: topBySize(group, MAX_REC_FILES),
      });
    }
  }

  // ── Large files ─────────────────────────────────────────────────────────────
  const largeFiles     = files.filter(f => f.size > LARGE_FILE_THRESHOLD);
  const safeLargeFiles = largeFiles.filter(isSafe);
  if (safeLargeFiles.length) {
    const excludedLarge = largeFiles.length - safeLargeFiles.length;
    const totalSz       = sumSize(safeLargeFiles);
    const note          = excludedLarge > 0 ? ` (${excludedLarge.toLocaleString()} protected excluded)` : '';
    recs.push({
      id: 'large-files',
      type: 'move',
      title: 'Large Files',
      description: `${safeLargeFiles.length.toLocaleString()} files larger than 500 MB${note}`,
      action: 'Move to External',
      size: formatBytes(totalSz),
      sizeBytes: totalSz,
      priority: 'high',
      icon: '📦',
      source: 'rule',
      files: topBySize(safeLargeFiles, MAX_REC_FILES),
    });
  }

  // ── Junk / temp ─────────────────────────────────────────────────────────────
  const junkFiles     = files.filter(f => f.type === 'temp' && Date.now() - f.mtime > THIRTY_DAY_MS);
  const safeJunkFiles = junkFiles.filter(isSafe);
  if (safeJunkFiles.length) {
    const excludedJunk = junkFiles.length - safeJunkFiles.length;
    const totalSz      = sumSize(safeJunkFiles);
    const note         = excludedJunk > 0 ? ` (${excludedJunk.toLocaleString()} protected excluded)` : '';
    recs.push({
      id: 'junk-files',
      type: 'delete',
      title: 'Cache & Temp Files',
      description: `${safeJunkFiles.length.toLocaleString()} temporary or log files untouched for 30+ days${note}`,
      action: 'Delete Now',
      size: formatBytes(totalSz),
      sizeBytes: totalSz,
      priority: 'low',
      icon: '🧹',
      source: 'rule',
      files: topBySize(safeJunkFiles, MAX_REC_FILES),
    });
  }

  return recs;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function topBySize(files: FileMeta[], n: number): FileMeta[] {
  if (files.length <= n) return files;
  return files.slice().sort((a, b) => b.size - a.size).slice(0, n);
}

function groupBy<T>(arr: T[], key: keyof T): Record<string, T[]> {
  return arr.reduce((acc, obj) => {
    const val = String(obj[key]);
    if (!acc[val]) acc[val] = [];
    acc[val].push(obj);
    return acc;
  }, {} as Record<string, T[]>);
}

function sumSize(files: FileMeta[]): number {
  return files.reduce((s, f) => s + f.size, 0);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024)             return bytes + ' B';
  if (bytes < 1024 * 1024)      return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function getIcon(type: string): string {
  const icons: Record<string, string> = {
    video: '🎬', photo: '🖼️', audio: '🎵', document: '📄', archive: '📦',
  };
  return icons[type] || '📁';
}
