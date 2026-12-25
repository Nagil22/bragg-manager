import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { FileMeta, FileType } from '../../shared/types';
import { classifyRisk, isProjectRoot, isRegenerableCache, shouldSkipDir } from './safety';
import { markDuplicates } from './duplicates';

export class ScanCancelledError extends Error {
  constructor() { super('Scan cancelled'); this.name = 'ScanCancelledError'; }
}

export async function scanDirectory(
  dirPath: string,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<FileMeta[]> {
  const throwIfCancelled = () => { if (signal?.aborted) throw new ScanCancelledError(); };

  // Only report when the whole number changes — one IPC message per file would flood the UI
  let lastPct = -1;
  const report = (pct: number) => {
    const p = Math.round(pct);
    if (p > lastPct) { lastPct = p; onProgress?.(p); }
  };

  // Surface "folder not readable" as an error instead of an empty result
  await fs.readdir(dirPath);

  // Phase 1: count entries so progress is real
  let total = 0;
  const countEntries = async (dir: string) => {
    throwIfCancelled();
    let entries: fs.Dirent[];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    total += entries.length;
    for (const e of entries) {
      if (e.isDirectory() && !shouldSkipDir(e.name)) await countEntries(path.join(dir, e.name));
    }
  };
  await countEntries(dirPath);
  report(0);

  // Phase 2: walk and collect (0–70%)
  let counted = 0;
  const fileList: FileMeta[] = [];
  const seenInodes = new Set<string>();
  const home = os.homedir();
  // A stray package.json or dotfiles repo in these shouldn't mark all of someone's files as a project
  const personalDirs = new Set([home, ...['Desktop', 'Documents', 'Downloads', 'Movies', 'Videos', 'Music', 'Pictures'].map(d => path.join(home, d))]);

  const walk = async (dir: string, inProject: boolean) => {
    throwIfCancelled();
    let entries: fs.Dirent[];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    const project = inProject || (!personalDirs.has(dir) && isProjectRoot(entries.map(e => e.name)));

    for (const entry of entries) {
      throwIfCancelled();
      counted++;
      report(Math.min((counted / Math.max(total, 1)) * 70, 70));

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!shouldSkipDir(entry.name)) await walk(fullPath, project);
        continue;
      }
      // Symlinks point at files counted elsewhere: treating one as a "duplicate" could delete the original
      if (!entry.isFile()) continue;

      try {
        const stat = await fs.lstat(fullPath);
        if (stat.nlink > 1) { // hard links share storage — count the data once
          const key = `${stat.dev}:${stat.ino}`;
          if (seenInodes.has(key)) continue;
          seenInodes.add(key);
        }
        // iCloud/OneDrive placeholders have a size but no blocks. Reading one would download it.
        const onlineOnly = stat.size > 4096 && stat.blocks === 0;
        fileList.push({
          id: uuidv4(),
          name: entry.name,
          path: fullPath,
          size: stat.size,
          mtime: stat.mtimeMs,
          atime: stat.atimeMs,
          birthtime: stat.birthtimeMs,
          extension: path.extname(entry.name).toLowerCase(),
          type: isRegenerableCache(fullPath) ? 'temp' : categorizeFile(entry.name),
          risk: classifyRisk(fullPath, home) ?? (project ? 'project' : onlineOnly ? 'cloud' : undefined),
        });
      } catch { /* vanished or inaccessible */ }
    }
  };
  await walk(dirPath, false);

  // Phase 3: compare contents of same-sized files (70–99%)
  await markDuplicates(fileList, f => report(70 + f * 29), signal);
  throwIfCancelled();

  report(100);
  return fileList;
}

const TYPES: Array<[FileType, string[]]> = [
  ['video',     ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v']],
  ['photo',     ['.jpg', '.jpeg', '.png', '.gif', '.cr2', '.raw', '.nef', '.heic', '.webp', '.tiff']],
  ['audio',     ['.mp3', '.wav', '.flac', '.aac', '.m4a', '.ogg']],
  ['document',  ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md', '.pages', '.numbers', '.key']],
  ['archive',   ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz']],
  ['diskimage', ['.dmg', '.iso', '.pkg']],
  ['temp',      ['.tmp', '.log', '.cache']],
];

export function categorizeFile(name: string): FileType {
  const lower = name.toLowerCase();
  if (lower === '.ds_store' || lower === 'thumbs.db') return 'temp';
  const ext = path.extname(lower);
  return TYPES.find(([, exts]) => exts.includes(ext))?.[0] ?? 'other';
}
