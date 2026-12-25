import * as fs from 'fs';
import { createHash } from 'crypto';
import { FileMeta } from '../../shared/types';

/** Below this, duplicates aren't worth the read time or the user's attention. */
const MIN_DUP_SIZE = 16 * 1024;
const HEAD_BYTES   = 64 * 1024;

/** SHA-256 of a file's contents (or just its first `limit` bytes). */
export function hashFile(filePath: string, limit?: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath, {
      highWaterMark: 1024 * 1024, signal, ...(limit ? { end: limit - 1 } : {}),
    });
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function groupBy<T>(items: T[], key: (t: T) => string | number): T[][] {
  const map = new Map<string | number, T[]>();
  for (const item of items) {
    const k = key(item);
    const g = map.get(k);
    if (g) g.push(item); else map.set(k, [item]);
  }
  return [...map.values()].filter(g => g.length > 1);
}

/**
 * Mark files whose contents are byte-for-byte identical by setting `hash`.
 * Size → first 64 KB → full contents, so only real candidates are fully read.
 * Name is irrelevant: "a.jpg" and "a (1).jpg" match; two different "IMG_0001.jpg" don't.
 */
export async function markDuplicates(
  files: FileMeta[],
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const candidates = files.filter(f => !f.risk && f.size >= MIN_DUP_SIZE);
  const sizeGroups = groupBy(candidates, f => f.size);
  const totalBytes = sizeGroups.reduce((s, g) => s + g[0].size * g.length, 0) || 1;
  let doneBytes = 0;

  for (const group of sizeGroups) {
    if (signal?.aborted) return;
    const heads = new Map<FileMeta, string>();
    for (const f of group) {
      if (signal?.aborted) return;
      try { heads.set(f, await hashFile(f.path, HEAD_BYTES, signal)); } catch { /* unreadable: never a duplicate */ }
    }
    for (const sameHead of groupBy([...heads.keys()], f => heads.get(f)!)) {
      const full = new Map<FileMeta, string>();
      for (const f of sameHead) {
        if (signal?.aborted) return;
        try { full.set(f, f.size <= HEAD_BYTES ? heads.get(f)! : await hashFile(f.path, undefined, signal)); } catch { /* skip */ }
      }
      for (const same of groupBy([...full.keys()], f => full.get(f)!)) {
        for (const f of same) f.hash = full.get(f)!;
      }
    }
    doneBytes += group[0].size * group.length;
    onProgress?.(doneBytes / totalBytes);
  }
}
