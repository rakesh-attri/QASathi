import { app, BrowserWindow, WebContentsView, desktopCapturer, ipcMain, screen, session } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerServiceIpc } from './ipc';
import { configureProxyFromEnv, parseProxyEnv, applyProxyToSession } from './services/proxy-service';
import { initAutoUpdate } from './services/update-service';

const isDev = process.env.ORGSAATHI_DEV === '1';
const captureDemo = process.env.ORGSAATHI_CAPTURE_DEMO === '1';
const screenshotPath =
  process.env.ORGSAATHI_SCREENSHOT ??
  (captureDemo
    ? path.join(__dirname, '..', 'screenshots', 'capture-proof.png')
    : undefined);

let mainWindow: BrowserWindow | undefined;
let captureView: WebContentsView | undefined;
let lastSnapshotKey = '';
let lastSnapshotAt = 0;

function layoutCaptureView(): void {
  if (!mainWindow || !captureView) return;
  const { width, height } = mainWindow.getContentBounds();
  // The embedded org browser takes most of the window, like a real
  // desktop browser; only the icon rail (56px) and the Step Builder
  // draft panel (380px) stay uncovered. Lightning needs desktop
  // width or its layout collapses into a squeezed column.
  const railWidth = 0; // browser covers the rail while recording
  const panelWidth = 380;
  const headerHeight = 56;
  const statusHeight = 28;
  captureView.setBounds({
    x: railWidth,
    y: headerHeight,
    width: Math.max(480, width - railWidth - panelWidth),
    height: Math.max(320, height - headerHeight - statusHeight),
  });
}

async function collectorScript(): Promise<string> {
  // @orgsaathi/capture is ESM-only and the main process compiles to
  // CommonJS, so load it with a native dynamic import by file URL.
  const entry = pathToFileURL(
    path.join(__dirname, '..', '..', '..', 'packages', 'capture', 'dist', 'index.js'),
  ).toString();
  const nativeImport = new Function('specifier', 'return import(specifier)') as (
    specifier: string,
  ) => Promise<{ COLLECTOR_SCRIPT: string }>;
  const capture = await nativeImport(entry);
  return capture.COLLECTOR_SCRIPT;
}

async function startCapture(url: string): Promise<void> {
  if (!mainWindow) return;
  if (!captureView) {
    captureView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'capture-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // The capture view must reach the org through the same proxy as
    // the main window when one is configured via the environment.
    // (No-op on machines without proxy env vars.)
    const proxy = parseProxyEnv(process.env);
    if (proxy) {
      await applyProxyToSession(captureView.webContents.session, proxy);
    }
    mainWindow.contentView.addChildView(captureView);
    captureView.webContents.on('did-finish-load', () => {
      void collectorScript().then((script) =>
        captureView?.webContents.executeJavaScript(script),
      );
    });
  }
  layoutCaptureView();
  // Reopening the Step Builder must not reload the org and lose the
  // form being recorded; only navigate when the view is fresh or the
  // requested URL differs from the current page's origin path.
  const current = captureView.webContents.getURL();
  if (!current || current === 'about:blank') {
    await captureView.webContents.loadURL(url);
  }
  await captureView.webContents.executeJavaScript(await collectorScript());
}

function stopCapture(): void {
  if (mainWindow && captureView) {
    mainWindow.contentView.removeChildView(captureView);
  }
  captureView = undefined;
}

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
  mainWindow = win;
  win.on('resize', layoutCaptureView);

  if (isDev) {
    void win.loadURL('http://127.0.0.1:5173');
  } else {
    const query: Record<string, string> = {};
    if (process.env.ORGSAATHI_OPEN_BUILDER === '1') query.builder = '1';
    if (process.env.ORGSAATHI_OPEN_PALETTE === '1') query.palette = '1';
    if (process.env.ORGSAATHI_OPEN_CONNECTIONS === '1') query.connections = '1';
    if (process.env.ORGSAATHI_OPEN_EXPLORER === '1') query.explorer = '1';
    if (process.env.ORGSAATHI_OPEN_SETTINGS === '1') query.settings = '1';
    if (process.env.ORGSAATHI_DEMO_STUDIO === '1' || process.env.ORGSAATHI_DEMO === '1') {
      // Explicit demo mode only: preloads the example test/connections
      // for screenshots. A normal launch starts on the welcome screen.
      query.demo = '1';
      if (process.env.ORGSAATHI_OPEN_SETTINGS === '1') query.settings = '1';
      if (process.env.ORGSAATHI_OPEN_CONNECTIONS === '1') query.connections = '1';
    }
    if (process.env.ORGSAATHI_OPEN_AI === '1') query.ai = '1';
    if (process.env.ORGSAATHI_DEMO_AI === '1') {
      query.ai = '1';
      query.demoAi = '1';
    }
    if (process.env.ORGSAATHI_DEMO_RUN === '1') {
      query.executions = '1';
      query.demoRun = '1';
    }
    if (process.env.ORGSAATHI_DEMO_TM === '1') {
      query.plans = '1';
      query.demoTm = '1';
    }
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query });
  }

  if (captureDemo && screenshotPath) {
    win.webContents.once('did-finish-load', () => {
      void (async () => {
        const mockUrl = pathToFileURL(
          path.join(__dirname, '..', 'mock', 'lead-new.html'),
        ).toString();
        await startCapture(mockUrl);
        // Right-click the Lead Status field inside its shadow root.
        await captureView?.webContents.executeJavaScript(`(() => {
          const host = document.querySelector('mock-field[data-label="Lead Status"]');
          const control = host.shadowRoot.querySelector('select');
          control.focus();
          control.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, composed: true, cancelable: true,
          }));
        })()`);
        // Let the snapshot reach the renderer and the draft panel paint.
        await new Promise((resolve) => setTimeout(resolve, 1600));
        // capturePage on the renderer cannot composite the child
        // WebContentsView, so capture the whole screen instead.
        win.show();
        win.focus();
        await new Promise((resolve) => setTimeout(resolve, 600));
        const display = screen.getPrimaryDisplay();
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: {
            width: Math.round(display.size.width * display.scaleFactor),
            height: Math.round(display.size.height * display.scaleFactor),
          },
        });
        const image = sources[0]?.thumbnail ?? (await win.webContents.capturePage());
        fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
        fs.writeFileSync(screenshotPath, image.toPNG());
        app.quit();
      })();
    });
  } else if (screenshotPath) {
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

ipcMain.handle('capture:start', async (_event, url: string) => {
  await startCapture(url);
  return { ok: true };
});

ipcMain.handle('capture:stop', () => {
  stopCapture();
  return { ok: true };
});

// Snapshots arrive from the embedded view preload. The collector posts
// each capture twice (postMessage and CustomEvent), so de-duplicate.
ipcMain.on('capture:snapshot', (_event, snapshot: { label?: string }) => {
  const key = JSON.stringify(snapshot);
  const now = Date.now();
  if (key === lastSnapshotKey && now - lastSnapshotAt < 500) return;
  lastSnapshotKey = key;
  lastSnapshotAt = now;
  mainWindow?.webContents.send('capture:snapshot', snapshot);
});

void app.whenReady().then(async () => {
  // Sandbox/corporate environments may require an authenticated HTTP
  // proxy from https_proxy env vars; normal machines are unaffected.
  await configureProxyFromEnv(app, [session.defaultSession]);
  registerServiceIpc({ startCapture });
  initAutoUpdate();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
