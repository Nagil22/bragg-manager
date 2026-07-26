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

import { app, BrowserWindow, globalShortcut } from 'electron';
import { registerIpcHandlers } from './ipcHandlers';

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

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
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:9000');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
  }

  // DevTools toggle — Cmd+Option+I (mac) / Ctrl+Shift+I (win/linux)
  // Available in both dev and packaged builds for performance profiling.
  const devToolsShortcut = process.platform === 'darwin' ? 'CommandOrControl+Alt+I' : 'CommandOrControl+Shift+I';
  globalShortcut.register(devToolsShortcut, () => {
    mainWindow?.webContents.toggleDevTools();
  });
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
