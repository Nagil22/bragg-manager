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
  // `hash` is only set by the scanner on files whose full contents matched another file.
  const byHash = new Map<string, FileMeta[]>();
  for (const f of files) {
    if (!f.hash || !isSafe(f)) continue;
    const g = byHash.get(f.hash);
    if (g) g.push(f); else byHash.set(f.hash, [f]);
  }
  const dupGroups = [...byHash.values()]
    .filter(g => g.length > 1)
    .sort((a, b) => b[0].size * (b.length - 1) - a[0].size * (a.length - 1));

  if (dupGroups.length > 0) {
    const topGroups = dupGroups.slice(0, MAX_DUP_GROUPS);
    const dupFiles  = topGroups.flatMap(g => {
      const [keep, ...rest] = g.slice().sort(keepFirst);
      return rest.map(f => ({ ...f, duplicateOf: { path: keep.path, size: keep.size, mtime: keep.mtime } }));
    });
    const bytes = sumSize(dupFiles);
    recs.push({
      id: 'dup-all',
      type: 'delete',
      title: 'Duplicate Files',
      description: `${plural(dupFiles.length, 'extra copy', 'extra copies')} with identical contents. One copy of each is kept.`
        + (dupGroups.length > topGroups.length ? ` Showing the ${topGroups.length} largest of ${dupGroups.length.toLocaleString()} sets.` : ''),
      action: 'Move Extras to Trash',
      size: formatBytes(bytes),
      sizeBytes: bytes,
      priority: 'medium',
      icon: '🔁',
      source: 'rule',
      files: dupFiles,
    });
  }

  // ── Old files (by last access time) ────────────────────────────────────────
  // Neither opened nor changed. Limited to recognised user content: an unknown file type may belong to an app.
  const oldFiles     = files.filter(f => f.type !== 'other' && f.type !== 'temp'
    && Date.now() - Math.max(f.atime, f.mtime, f.birthtime) > ONE_YEAR_MS);
  const safeOldFiles = oldFiles.filter(isSafe);
  if (safeOldFiles.length) {
    const excludedOld = oldFiles.length - safeOldFiles.length;
    const oldByType   = groupBy(safeOldFiles, 'type');
    for (const type in oldByType) {
      const group   = oldByType[type as FileMeta['type']];
      const listed  = topBySize(group, MAX_REC_FILES);
      const totalSz = sumSize(listed);
      const note    = excludedOld > 0 ? ` (${excludedOld.toLocaleString()} protected excluded)` : '';
      recs.push({
        id: `old-${type}`,
        type: 'move',
        title: `Old ${capitalize(type)} Files`,
        description: `${plural(group.length, 'file', 'files')} not opened in over a year${note}${capNote(group.length)}`,
        action: 'Move to…',
        size: formatBytes(totalSz),
        sizeBytes: totalSz,
        priority: 'medium',
        icon: getIcon(type),
        source: 'rule',
        files: listed,
      });
    }
  }

  // ── Large files ─────────────────────────────────────────────────────────────
  const largeFiles     = files.filter(f => f.size > LARGE_FILE_THRESHOLD);
  const safeLargeFiles = largeFiles.filter(isSafe);
  if (safeLargeFiles.length) {
    const excludedLarge = largeFiles.length - safeLargeFiles.length;
    const listed        = topBySize(safeLargeFiles, MAX_REC_FILES);
    const totalSz       = sumSize(listed);
    const note          = excludedLarge > 0 ? ` (${excludedLarge.toLocaleString()} protected excluded)` : '';
    recs.push({
      id: 'large-files',
      type: 'move',
      title: 'Large Files',
      description: `${plural(safeLargeFiles.length, 'file', 'files')} larger than 500 MB${note}${capNote(safeLargeFiles.length)}`,
      action: 'Move to…',
      size: formatBytes(totalSz),
      sizeBytes: totalSz,
      priority: 'high',
      icon: '📦',
      source: 'rule',
      files: listed,
    });
  }

  // ── Junk / temp ─────────────────────────────────────────────────────────────
  const junkFiles     = files.filter(f => f.type === 'temp' && Date.now() - f.mtime > THIRTY_DAY_MS);
  const safeJunkFiles = junkFiles.filter(isSafe);
  if (safeJunkFiles.length) {
    const excludedJunk = junkFiles.length - safeJunkFiles.length;
    const listed       = topBySize(safeJunkFiles, MAX_REC_FILES);
    const totalSz      = sumSize(listed);
    const note         = excludedJunk > 0 ? ` (${excludedJunk.toLocaleString()} protected excluded)` : '';
    recs.push({
      id: 'junk-files',
      type: 'delete',
      title: 'Cache & Temp Files',
      description: `${plural(safeJunkFiles.length, 'temporary or log file', 'temporary or log files')} untouched for 30+ days${note}${capNote(safeJunkFiles.length)}`,
      action: 'Move to Trash',
      size: formatBytes(totalSz),
      sizeBytes: totalSz,
      priority: 'low',
      icon: '🧹',
      source: 'rule',
      files: listed,
    });
  }

  return recs;
}

/** Which copy to keep: one outside Downloads, then the oldest, then the shortest path. */
function keepFirst(a: FileMeta, b: FileMeta): number {
  const dl = (f: FileMeta) => (/[\\/]Downloads[\\/]/i.test(f.path) ? 1 : 0);
  return dl(a) - dl(b) || a.birthtime - b.birthtime || a.path.length - b.path.length || (a.path < b.path ? -1 : 1);
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const capNote = (n: number) => (n > MAX_REC_FILES ? ` · showing the ${MAX_REC_FILES} largest` : '');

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
