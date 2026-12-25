import { ipcMain, BrowserWindow, dialog, nativeImage, app, shell, IpcMainInvokeEvent } from 'electron';
import * as os from 'os';
import * as path from 'path';
import * as fse from 'fs-extra';
import { statfs } from 'fs/promises';
import { spawn } from 'child_process';
import { scanDirectory, ScanCancelledError } from './scanner/fileScanner';
import { getRuleRecommendations }             from './engine/ruleEngine';
import { enhanceWithAI }                      from './engine/aiEnhancer';
import { chatWithAI }                         from './engine/chatAI';
import { detectDrive, getDriveDestDir }         from './scanner/driveActions';
import { moveFiles, trashFiles }              from './scanner/fileOps';
import { classifyRisk, toRelativeFolder }     from './scanner/safety';
import { getApiKey, setApiKey, clearApiKey }  from './config';
import {
  getLicenseState, activateLicense, deactivateLicense, incrementScanCount, resetScanCount, setProMode, canUse,
  incrementAiChatCount, incrementMoveCount, incrementDeleteCount,
} from './license';
import { FileMeta, Recommendation, StorageAction, ActionResult, ChatMessage, ScanContext } from '../shared/types';

let currentScanController: AbortController | null = null;

const MAX_FILES_RENDERER = 100_000;

/**
 * Sort files largest-first and cap at MAX_FILES_RENDERER.
 * Run AFTER ruleEngine (which needs the full set); this caps what goes to the renderer.
 * Pre-sorting means FileBrowserTab's default "largest first" view needs zero JS sort work.
 */
function capFiles(files: FileMeta[]): FileMeta[] {
  if (files.length <= MAX_FILES_RENDERER) {
    files.sort((a, b) => b.size - a.size);
    return files;
  }
  return files.sort((a, b) => b.size - a.size).slice(0, MAX_FILES_RENDERER);
}

const LIMIT_REACHED: ActionResult = {
  success: false, limitReached: true, message: 'Free limit reached', doneIds: [], doneBytes: 0, failed: [],
};
const CANCELLED: ActionResult = {
  success: false, cancelled: true, message: 'Cancelled', doneIds: [], doneBytes: 0, failed: [],
};

/** Run a move against the free allowance; only counts if something actually moved. */
async function meteredMove(run: () => Promise<ActionResult>): Promise<ActionResult> {
  if (!canUse('move')) return LIMIT_REACHED;
  const result = await run();
  if (result.doneIds.length > 0) incrementMoveCount();
  return result;
}

/** A drive can be unplugged between detection and the click. */
async function assertDriveReady(mountPoint: string): Promise<void> {
  const drive = await detectDrive();
  if (!drive || drive.mountPoint !== mountPoint) throw new Error('Drive is no longer connected');
}

export function registerIpcHandlers(): void {

  // ── Scan ──────────────────────────────────────────────────────────────────

  ipcMain.handle('scan-directory', async (
    event: IpcMainInvokeEvent,
    dirPath: string
  ): Promise<{ files: FileMeta[]; recs: Recommendation[] } | null> => {
    const license = getLicenseState();
    if (license.trialExpired || license.scanCooldownActive) throw new Error('Free scan limit reached');
    currentScanController?.abort();
    currentScanController = new AbortController();
    const { signal } = currentScanController;
    const onProgress = (pct: number) => event.sender.send('scan-progress', pct);
    try {
      const files = await scanDirectory(dirPath, onProgress, signal);
      if (files.length > 0) await incrementScanCount(); // an empty folder shouldn't cost a scan
      // Run rule engine on full file set for accurate recommendations
      const recs = getRuleRecommendations(files);
      // Cap to 100k largest files — reduces IPC payload from 60MB+ to ~17MB,
      // and pre-sorts so FileBrowserTab's default view needs zero JS sort work.
      const cappedFiles = capFiles(files);
      const cachePath = path.join(app.getPath('userData'), 'last-scan.json');
      setImmediate(() => {
        fse.outputJson(cachePath, { files: cappedFiles, recs, dirPath, timestamp: Date.now() }).catch(() => {});
      });
      return { files: cappedFiles, recs };
    } catch (err) {
      if (err instanceof ScanCancelledError) return null;
      throw err;
    }
  });

  ipcMain.on('cancel-scan', () => {
    currentScanController?.abort();
    currentScanController = null;
  });

  // ── Recommendations ───────────────────────────────────────────────────────

  ipcMain.handle('get-rule-recommendations', async (_e: IpcMainInvokeEvent, files: FileMeta[]): Promise<Recommendation[]> => {
    return getRuleRecommendations(files);
  });

  ipcMain.handle('enhance-with-ai', async (_e: IpcMainInvokeEvent, recs: Recommendation[]): Promise<Recommendation[]> => {
    return enhanceWithAI(recs);
  });

  // ── Drive ─────────────────────────────────────────────────────────────────

  ipcMain.handle('detect-drive', async (): Promise<any> => {
    return detectDrive();
  });

  ipcMain.handle('move-to-drive', (
    event: IpcMainInvokeEvent, files: FileMeta[], driveMountPoint: string
  ): Promise<ActionResult> => meteredMove(async () => {
    await assertDriveReady(driveMountPoint);
    return moveFiles(files, f => getDriveDestDir(f, driveMountPoint),
      (done, total) => event.sender.send('drive-move-progress', done, total));
  }));

  ipcMain.handle('ai-move-to-drive', (
    event: IpcMainInvokeEvent, recs: Recommendation[], driveMountPoint: string
  ): Promise<ActionResult> => meteredMove(async () => {
    await assertDriveReady(driveMountPoint);
    const folderFor = new Map<string, string>();
    const files = recs.filter(r => r.type === 'move').flatMap(r => {
      const rel = toRelativeFolder(r.suggestedFolder);
      for (const f of r.files) {
        folderFor.set(f.path, rel ? path.join(driveMountPoint, rel) : getDriveDestDir(f, driveMountPoint));
      }
      return r.files;
    });
    return moveFiles(files, f => folderFor.get(f.path)!,
      (done, total, name) => event.sender.send('ai-drive-progress', done, total, name));
  }));

  // ── Actions ───────────────────────────────────────────────────────────────

  ipcMain.handle('execute-action', async (
    event: IpcMainInvokeEvent, action: StorageAction, suggestedFolder?: string
  ): Promise<ActionResult> => {
    if (action.type === 'delete') {
      if (!canUse('delete')) return LIMIT_REACHED;
      const result = await trashFiles(action.files, p => shell.trashItem(p));
      if (result.doneIds.length > 0) incrementDeleteCount();
      return result;
    }
    if (action.type !== 'move') throw new Error('Unknown action');
    return meteredMove(async () => {
      const drive = await detectDrive();
      const options: Electron.OpenDialogOptions = {
        title: 'Choose where to move these files',
        message: 'Choose where to move these files',
        buttonLabel: 'Move Here',
        defaultPath: drive?.mountPoint,
        properties: ['openDirectory', 'createDirectory'],
      };
      const win = BrowserWindow.fromWebContents(event.sender);
      const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
      if (picked.canceled || !picked.filePaths[0]) return CANCELLED;
      const dest = path.join(picked.filePaths[0], toRelativeFolder(suggestedFolder));
      return moveFiles(action.files, () => dest);
    });
  });

  // ── Thumbnails ────────────────────────────────────────────────────────────

  ipcMain.handle('get-thumbnail', async (_e: IpcMainInvokeEvent, filePath: string): Promise<string | null> => {
    try {
      const img = await nativeImage.createThumbnailFromPath(filePath, { width: 200, height: 150 });
      if (img.isEmpty()) return null;
      return img.toDataURL();
    } catch {
      return null;
    }
  });

  // ── Dialogs + device ──────────────────────────────────────────────────────

  ipcMain.handle('select-directory', async (): Promise<string | null> => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select a folder to scan',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('get-device-info', async (): Promise<{ hostname: string; totalStorageGB: number; usedStorageGB: number }> => {
    const gb = (blocks: number, size: number) => Math.round((blocks * size) / 1e8) / 10; // 1 decimal, as Finder counts
    try {
      const s = await statfs(os.homedir());
      return { hostname: os.hostname(), totalStorageGB: gb(s.blocks, s.bsize), usedStorageGB: gb(s.blocks - s.bavail, s.bsize) };
    } catch {
      return { hostname: os.hostname(), totalStorageGB: 0, usedStorageGB: 0 }; // unknown — the UI hides it
    }
  });

  // ── API key ───────────────────────────────────────────────────────────────

  ipcMain.handle('get-api-key',   (): string | null => (getApiKey() ? 'set' : null)); // the renderer only needs to know one exists
  ipcMain.handle('set-api-key',   (_e: IpcMainInvokeEvent, key: string) => setApiKey(key));
  ipcMain.handle('clear-api-key', () => clearApiKey());

  // ── Onboarding ────────────────────────────────────────────────────────────

  ipcMain.handle('get-onboarded', async (): Promise<boolean> => {
    const p = path.join(app.getPath('userData'), 'onboarded.json');
    try {
      const d = await fse.readJson(p);
      // If the stored app version differs from the current version (fresh install or
      // version bump), treat as unboarded so the welcome screen shows again.
      if (d.appVersion !== app.getVersion()) return false;
      return d.done === true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('set-onboarded', async (): Promise<void> => {
    const p = path.join(app.getPath('userData'), 'onboarded.json');
    await fse.outputJson(p, { done: true, appVersion: app.getVersion() });
  });

  // ── OS-level open-file check (lsof) ──────────────────────────────────────
  // Streams lsof output and returns only paths from the provided list that are
  // currently held open by a running process. Windows returns empty (no lsof).

  ipcMain.handle('check-files-in-use', (_e: IpcMainInvokeEvent, filePaths: string[]): Promise<string[]> => {
    if (process.platform === 'win32' || filePaths.length === 0) return Promise.resolve([]);

    return new Promise(resolve => {
      const pathSet  = new Set(filePaths);
      const inUse    = new Set<string>();
      let   resolved = false;
      let   buf      = '';

      const done = () => {
        if (!resolved) { resolved = true; resolve([...inUse]); }
      };

      const proc = spawn('lsof', ['-F', 'n'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      proc.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('n/')) {
            const p = line.slice(1);
            if (pathSet.has(p)) inUse.add(p);
          }
        }
      });

      proc.on('close', () => {
        // Flush remaining buffer
        if (buf.startsWith('n/') && pathSet.has(buf.slice(1))) inUse.add(buf.slice(1));
        done();
      });

      proc.on('error', done);

      // Safety timeout — lsof can be slow on large systems
      const t = setTimeout(() => { try { proc.kill(); } catch {} done(); }, 20_000);
      proc.on('close', () => clearTimeout(t));
    });
  });

  // ── Shell ─────────────────────────────────────────────────────────────────

  ipcMain.handle('open-external', (_e: IpcMainInvokeEvent, url: string) => {
    if (/^(https:\/\/|mailto:)/i.test(url)) return shell.openExternal(url);
  });

  ipcMain.handle('show-in-folder', (_e: IpcMainInvokeEvent, filePath: string) => shell.showItemInFolder(filePath));

  // ── Scan cache ────────────────────────────────────────────────────────────

  ipcMain.handle('load-scan-cache', async (): Promise<{
    files: FileMeta[]; recs: Recommendation[]; dirPath: string; timestamp: number;
  } | null> => {
    const cachePath = path.join(app.getPath('userData'), 'last-scan.json');
    try {
      const data = await fse.readJson(cachePath);
      if (!data?.files?.length) return null;
      // Cap + sort files (handles old caches written before the 100k cap)
      data.files = capFiles(data.files);
      // Re-check protection too: caches from older versions used weaker rules
      for (const f of data.files) f.risk = classifyRisk(f.path) ?? (f.risk === 'in-use' ? undefined : f.risk);
      // Always re-derive recs from the capped files using the current rule engine.
      // This fixes old caches that stored 50k+ dup recs (one per group),
      // and ensures any rule-engine improvements apply without requiring a rescan.
      data.recs = getRuleRecommendations(data.files);
      return data;
    } catch {
      return null;
    }
  });

  // ── AI Chat ───────────────────────────────────────────────────────────────

  ipcMain.handle('chat-with-ai', async (
    _e: IpcMainInvokeEvent,
    messages: ChatMessage[],
    ctx: ScanContext
  ): Promise<string> => {
    if (!canUse('chat')) throw new Error('LIMIT_REACHED');
    const reply = await chatWithAI(messages, ctx);
    incrementAiChatCount();
    return reply;
  });

  // ── License ───────────────────────────────────────────────────────────────

  ipcMain.handle('get-license-state',      () => getLicenseState());
  ipcMain.handle('activate-license',       async (_e: IpcMainInvokeEvent, key: string) => activateLicense(key));
  ipcMain.handle('deactivate-license',     () => deactivateLicense());

  // ── Developer panel — not registered in shipped builds, so it can't be used to unlock Pro ──
  if (app.isPackaged) return;

  ipcMain.handle('admin-reset-scans', (): void => {
    resetScanCount();
  });

  ipcMain.handle('admin-set-pro', (_e: IpcMainInvokeEvent, isPro: boolean): void => {
    setProMode(isPro);
  });
}
