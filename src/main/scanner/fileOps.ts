/** Low-level delete/move with safety checks. No Electron imports, so it can be unit-tested. */
import * as fs from 'fs-extra';
import * as path from 'path';
import { ActionResult, FileMeta } from '../../shared/types';
import { classifyRisk } from './safety';
import { hashFile } from './duplicates';

/** mtimes can lose sub-second precision on some filesystems (exFAT rounds to 2 s). */
const sameTime = (a: number, b: number) => Math.abs(a - b) < 2000;

/** Results can come from a scan done days ago — refuse anything that is no longer what the user reviewed. */
async function assertUnchanged(file: FileMeta): Promise<void> {
  if (classifyRisk(file.path)) throw new Error('This file is protected');
  let stat: fs.Stats;
  try { stat = await fs.lstat(file.path); } catch { throw new Error('File no longer exists'); }
  if (!stat.isFile()) throw new Error('Not a regular file');
  if (stat.size !== file.size || !sameTime(stat.mtimeMs, file.mtime)) throw new Error('File changed since the scan — rescan first');
}

/** A duplicate may only go while the copy we promised to keep is still there, unmodified. */
async function assertKeeperExists(file: FileMeta): Promise<void> {
  const keep = file.duplicateOf;
  if (!keep) return;
  if (path.resolve(keep.path) === path.resolve(file.path)) throw new Error('Refusing to delete the only copy');
  try {
    const s = await fs.lstat(keep.path);
    if (s.isFile() && s.size === keep.size && sameTime(s.mtimeMs, keep.mtime)) return;
  } catch { /* fall through */ }
  throw new Error('The other copy is missing or changed — kept this one');
}

async function runAll(
  files: FileMeta[],
  verb: string,
  each: (f: FileMeta) => Promise<number>, // resolves to bytes freed on the source disk
  onProgress?: (done: number, total: number, currentFile: string) => void,
): Promise<ActionResult> {
  const doneIds: string[] = [];
  const failed: ActionResult['failed'] = [];
  let doneBytes = 0;
  // The same file can sit in several recommendations (e.g. old AND large)
  const unique = [...new Map(files.map(f => [f.path, f])).values()];
  for (const [i, file] of unique.entries()) {
    try {
      doneBytes += await each(file);
      doneIds.push(file.id);
    } catch (err: any) {
      failed.push({ file: file.name, error: err?.message ?? String(err) });
    }
    onProgress?.(i + 1, unique.length, file.name);
  }
  const n = doneIds.length;
  return {
    success: failed.length === 0,
    message: `${verb} ${n} file${n === 1 ? '' : 's'}${failed.length ? `, ${failed.length} skipped (${failed[0].error})` : ''}`,
    doneIds, doneBytes, failed,
  };
}

/** Send files to the Trash/Recycle Bin. Never falls back to permanent deletion. */
export function trashFiles(files: FileMeta[], trash: (p: string) => Promise<void>): Promise<ActionResult> {
  return runAll(files, 'Moved to Trash:', async f => {
    await assertUnchanged(f);
    await assertKeeperExists(f);
    await trash(f.path);
    return f.size;
  });
}

async function freePath(dir: string, name: string): Promise<string> {
  const ext = path.extname(name), base = path.basename(name, ext);
  let dest = path.join(dir, name);
  for (let i = 1; await fs.pathExists(dest); i++) dest = path.join(dir, `${base}_${i}${ext}`);
  return dest;
}

/**
 * Same disk: rename. Different disk: copy → compare contents → remove the original.
 * Never overwrites; keeps dates. Resolves to the bytes freed on the source disk.
 */
export async function moveFileSafely(file: FileMeta, destDir: string): Promise<number> {
  await assertUnchanged(file);
  if (path.resolve(path.dirname(file.path)) === path.resolve(destDir)) throw new Error('Already in that folder');
  await fs.mkdirp(destDir);
  const dest = await freePath(destDir, file.name);
  const [src, dir] = await Promise.all([fs.stat(file.path), fs.stat(destDir)]);
  if (src.dev === dir.dev) {
    await fs.rename(file.path, dest);
    return 0;
  }
  try {
    await fs.copy(file.path, dest, { preserveTimestamps: true, overwrite: false, errorOnExist: true });
    const [a, b] = await Promise.all([hashFile(file.path), hashFile(dest)]);
    if (a !== b) throw new Error('Copy did not match the original — original kept');
  } catch (err) {
    await fs.remove(dest).catch(() => {}); // our own partial copy
    throw err;
  }
  await fs.unlink(file.path);
  return file.size;
}

export function moveFiles(
  files: FileMeta[],
  destFor: (f: FileMeta) => string,
  onProgress?: (done: number, total: number, currentFile: string) => void,
): Promise<ActionResult> {
  return runAll(files, 'Moved', f => moveFileSafely(f, destFor(f)), onProgress);
}
