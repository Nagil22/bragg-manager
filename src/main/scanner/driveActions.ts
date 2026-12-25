import { DriveInfo, FileMeta } from '../../shared/types';
import * as fs from 'fs-extra';
import * as path from 'path';
import { execFile } from 'child_process';

// ── Drive detection ──────────────────────────────────────────────────────────

/** Resolve a promise with a timeout; resolves to `null` if time expires. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(v => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(null); });
  });
}

async function getStatfs(mountPath: string): Promise<{ total: number; free: number } | null> {
  try {
    const stats: any = await new Promise((resolve, reject) => {
      (fs as any).statfs(mountPath, (err: any, s: any) => (err ? reject(err) : resolve(s)));
    });
    return { total: stats.bsize * stats.blocks, free: stats.bsize * stats.bfree };
  } catch { return null; }
}

/** The writable non-system volume with the most free space (skips mounted DMGs and other read-only images). */
async function detectDriveMac(): Promise<DriveInfo | null> {
  let rootDev: number;
  try { rootDev = (await fs.stat('/')).dev; } catch { return null; }

  let names: string[];
  try { names = await fs.readdir('/Volumes'); } catch { return null; }

  let best: DriveInfo | null = null;
  for (const name of names) {
    if (name.startsWith('.') || name.startsWith('com.apple.')) continue;
    const mountPath = `/Volumes/${name}`;
    // 4-second timeout per path — prevents hanging on stale NFS/SMB mounts
    const stat = await withTimeout(fs.stat(mountPath), 4000);
    if (!stat || stat.dev === rootDev) continue; // timed out or same device as /
    const writable = await withTimeout(fs.access(mountPath, fs.constants.W_OK).then(() => true), 4000);
    if (!writable) continue;
    const space = await withTimeout(getStatfs(mountPath), 4000);
    if (!space) continue;
    if (!best || space.free > best.free) {
      best = { name, mountPoint: mountPath, capacity: space.total, free: space.free, isRemovable: true };
    }
  }
  return best;
}

/** Parse Get-CimInstance JSON (an object for one disk, an array for several). */
export function parseWindowsDisks(json: string, systemDrive = 'C:'): DriveInfo | null {
  let rows: any;
  try { rows = JSON.parse(json); } catch { return null; }
  const drives = (Array.isArray(rows) ? rows : [rows])
    // 2 = removable, 3 = fixed (USB hard drives report as fixed)
    .filter(d => d && d.Size > 0 && (d.DriveType === 2 || d.DriveType === 3)
      && String(d.DeviceID).toUpperCase() !== systemDrive.toUpperCase())
    .sort((a, b) => (a.DriveType - b.DriveType) || (b.FreeSpace - a.FreeSpace));
  const d = drives[0];
  return d ? {
    name: d.VolumeName || d.DeviceID,
    mountPoint: d.DeviceID + '\\',
    capacity: Number(d.Size), free: Number(d.FreeSpace) || 0,
    isRemovable: d.DriveType === 2,
  } : null;
}

// PowerShell rather than wmic: wmic is no longer installed by default on Windows 11
async function detectDriveWin(): Promise<DriveInfo | null> {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,FreeSpace,Size,VolumeName | ConvertTo-Json -Compress',
    ], { timeout: 15000, windowsHide: true }, (_err, stdout) => {
      resolve(stdout ? parseWindowsDisks(stdout, process.env.SystemDrive) : null);
    });
  });
}

export async function detectDrive(): Promise<DriveInfo | null> {
  if (process.platform === 'darwin') return detectDriveMac();
  if (process.platform === 'win32') return detectDriveWin();
  return null;
}

// ── Archive layout: Type/Year ────────────────────────────────────────────────

const TYPE_FOLDER: Record<string, string> = {
  video:     'Videos',
  photo:     'Photos',
  audio:     'Music',
  document:  'Documents',
  archive:   'Archives',
  diskimage: 'Disk Images',
  temp:      'Temp',
  other:     'Other',
};

/** Compute the destination directory for a file on the external drive. */
export function getDriveDestDir(file: FileMeta, driveMount: string): string {
  const year   = new Date(file.mtime).getFullYear();
  const folder = TYPE_FOLDER[file.type] ?? 'Other';
  return path.join(driveMount, folder, String(year));
}
