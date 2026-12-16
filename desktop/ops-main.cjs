const { app, BrowserWindow, shell } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { isAllowedExternalUrl, isLocalAppUrl } = require('./desktopHelpers.cjs');

let serverProc = null;
let opsWindow = null;

function findAvailablePort(startPort) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(findAvailablePort(startPort + 1)));
    srv.listen(startPort, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitForOpsHealth(port, retries = 60) {
  const url = `http://127.0.0.1:${port}/api/health`;
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const ping = () => {
      attempts += 1;
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
      req.setTimeout(500, () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (attempts >= retries) {
        return reject(new Error(`EkoTech Ops Console server did not respond on port ${port}`));
      }
      setTimeout(ping, 250);
    };
    ping();
  });
}

async function bootOpsApp() {
  const rootDir = path.join(__dirname, '..');
  const mainPort = await findAvailablePort(3840);
  const opsPort = await findAvailablePort(3841);

  const serverEntry = app.isPackaged
    ? path.join(process.resourcesPath, 'server', 'index.mjs')
    : path.join(rootDir, 'server', 'index.mjs');

  serverProc = spawn(process.execPath, [serverEntry], {
    cwd: path.dirname(serverEntry),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      // The embedded server is for this computer only; keep it off the local network.
      EKOFLOW_HOST: process.env.EKOFLOW_HOST || '127.0.0.1',
      PORT: String(mainPort),
      EKOFLOW_OPS_PORT: String(opsPort),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_OPS_HOST: '127.0.0.1',
    },
    windowsHide: true,
    stdio: 'ignore',
  });

  await waitForOpsHealth(opsPort);

  opsWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'EkoTech Platform Ops Console',
    icon: path.join(__dirname, 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  opsWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  opsWindow.webContents.on('will-navigate', (event, url) => {
    if (isLocalAppUrl(url, opsPort)) return;
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url);
    }
  });

  await opsWindow.loadURL(`http://127.0.0.1:${opsPort}/`);
}

app.whenReady().then(() => {
  bootOpsApp().catch((err) => {
    console.error('Failed to start EkoTech Platform Ops Console:', err);
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (serverProc && !serverProc.killed) {
    try {
      serverProc.kill();
    } catch {}
  }
  app.quit();
});
