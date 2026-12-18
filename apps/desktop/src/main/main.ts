import { app, BrowserWindow, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

const isDev = process.env.ORGSAATHI_DEV === '1';
const screenshotPath = process.env.ORGSAATHI_SCREENSHOT;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'OrgSaathi Studio',
    backgroundColor: '#0b2e2a',
    autoHideMenuBar: true,
    show: !screenshotPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDev) {
    void win.loadURL('http://127.0.0.1:5173');
  } else {
    const query: Record<string, string> = {};
    if (process.env.ORGSAATHI_OPEN_BUILDER === '1') query.builder = '1';
    if (process.env.ORGSAATHI_OPEN_PALETTE === '1') query.palette = '1';
    if (process.env.ORGSAATHI_OPEN_CONNECTIONS === '1') query.connections = '1';
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query });
  }

  if (screenshotPath) {
    win.webContents.once('did-finish-load', () => {
      // Give React a moment to paint before capturing proof.
      setTimeout(() => {
        void (async () => {
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
          fs.writeFileSync(screenshotPath, image.toPNG());
          app.quit();
        })();
      }, 900);
    });
  }

  return win;
}

// Minimal typed IPC surface. Real services (project, Salesforce,
// capture, runner) register their channels here as they land.
ipcMain.handle('app:get-info', () => ({
  name: 'OrgSaathi',
  version: app.getVersion(),
  platform: process.platform,
}));

void app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
