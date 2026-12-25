// Load .env before any other imports so process.env is populated for getApiKey fallback.
// The try/catch is a no-op in packaged builds where .env doesn't exist.
import * as fs from 'fs';
import * as path from 'path';
try {
  const envPath = path.resolve(__dirname, '../../.env');
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^([^#=\s][^=]*?)\s*=\s*(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
} catch { /* .env absent — packaged build or intentionally not present */ }

import { app, BrowserWindow } from 'electron';
import { registerIpcHandlers } from './ipcHandlers';
import { revalidateLicense } from './license';

// BRAGG_PROD_UI=1 runs an unpackaged build against the built UI instead of the dev server
const isDev = !app.isPackaged && !process.env.BRAGG_PROD_UI;

let mainWindow: BrowserWindow | null = null;

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'Bragg Manager',
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0C0C0E',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:9000');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
  }

  // The window only ever shows our own UI
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', e => e.preventDefault());
  mainWindow.on('closed', () => { mainWindow = null; });
}

// Two copies would overwrite each other's licence and scan files
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();
    revalidateLicense();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
