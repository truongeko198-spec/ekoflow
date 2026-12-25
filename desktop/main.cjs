const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
  systemPreferences,
} = require('electron');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const {
  DEFAULT_REMOTE_SERVER_URL,
  normalizeServerUrl,
  isAllowedExternalUrl,
  isAllowedAppOrigin,
  resolveDesktopLaunchConfig,
  extractDeepLinkFromArgv,
  parseDeepLink,
  createBadgeBitmapData,
  isMediaPermissionAllowed,
  isDisplayCaptureAllowed,
} = require('./desktopHelpers.cjs');
const { normalizeDesktopLocale, tDesktop } = require('./desktopI18n.cjs');

let desktopLocale = 'vi';

let activePort = null;
let activeLaunchConfig = { mode: 'remote', serverUrl: DEFAULT_REMOTE_SERVER_URL, source: 'default_remote' };
let activeAppUrl = DEFAULT_REMOTE_SERVER_URL;
let activeAllowedOrigin = new URL(DEFAULT_REMOTE_SERVER_URL).origin;
let remoteRetryAttempts = 0;
let serverProc = null;
let mainWindow = null;
let tray = null;
let serverLogStream = null;
let stderrTail = '';
let earlyExitError = null;
let pendingDisplaySourceId = null;
let pendingDisplayAudio = false;
let isQuitting = false;
let trayMutedUntil = 0;
let trayMuteTimer = null;
let pendingDeepLink = extractDeepLinkFromArgv(process.argv);
let lastBadgeCount = 0;

const DEFAULT_APP_PERMISSIONS = {
  camera: 'granted',
  microphone: 'granted',
  screen: 'granted',
  geolocation: 'granted',
  notifications: 'granted',
};

function getPermissionsFilePath() {
  return path.join(app.getPath('userData'), 'permissions.json');
}

function loadAppPermissions() {
  try {
    const p = getPermissionsFilePath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      return { ...DEFAULT_APP_PERMISSIONS, ...(parsed || {}) };
    }
  } catch {}
  return { ...DEFAULT_APP_PERMISSIONS };
}

function saveAppPermissions(next) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getPermissionsFilePath(), JSON.stringify(next, null, 2));
  } catch {}
}

let appPermissions = { ...DEFAULT_APP_PERMISSIONS };

function getDefaultServerFromBundle() {
  try {
    const p = path.join(__dirname, 'default-server.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      const clean = normalizeServerUrl(parsed?.defaultServerUrl);
      if (clean) return clean;
    }
  } catch {}
  return DEFAULT_REMOTE_SERVER_URL;
}

function getDesktopConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function loadDesktopConfig() {
  try {
    const p = getDesktopConfigPath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return null;
}

function saveDesktopConfig(next) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getDesktopConfigPath(), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  } catch {}
}

function isOfflineFallbackUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'file:') return false;
    const expectedPath = path.resolve(__dirname, 'offline.html').toLowerCase();
    const targetPath = path.resolve(decodeURIComponent(u.pathname).replace(/^\/([a-zA-Z]:)/, '$1')).toLowerCase();
    return targetPath === expectedPath;
  } catch {
    return false;
  }
}

function isAllowedAppOrOfflineUrl(rawUrl) {
  return isAllowedAppOrigin(rawUrl, activeAllowedOrigin) || isOfflineFallbackUrl(rawUrl);
}

function isLocalAppOrigin(originOrUrl) {
  if (!originOrUrl) return false;
  return isAllowedAppOrigin(originOrUrl, activeAllowedOrigin);
}

function mapElectronPermissionToKey(permission, details) {
  if (permission === 'media') {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    if (types.includes('video') && !types.includes('audio')) return 'camera';
    if (types.includes('audio') && !types.includes('video')) return 'microphone';
    // Both audio + video or unspecified media: allowed only if neither explicitly denied
    return 'media_both';
  }
  if (permission === 'videoCapture') return 'camera';
  if (permission === 'audioCapture') return 'microphone';
  if (permission === 'display-capture') return 'screen';
  if (permission === 'geolocation') return 'geolocation';
  if (permission === 'notifications') return 'notifications';
  return null;
}

function isPermissionAllowed(permission, requestingOrigin, details) {
  return isMediaPermissionAllowed({
    permission,
    requestingOrigin,
    allowedOrigin: activeAllowedOrigin,
    appPermissions,
    details,
  });
}

function checkPortFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function resolvePort() {
  if (process.env.EKOFLOW_PORT) {
    return String(process.env.EKOFLOW_PORT).trim();
  }
  if (!app.isPackaged) {
    return '3840';
  }
  for (let p = 3848; p <= 3880; p += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (await checkPortFree(p)) {
      return String(p);
    }
  }
  throw new Error('No available local TCP port found between 3848 and 3880.');
}

function appendStderrTail(chunk) {
  stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048);
}

function waitForServer(port, retries = 60) {
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const ping = () => {
      if (earlyExitError) {
        return reject(earlyExitError);
      }
      attempts += 1;
      const req = http.get(healthUrl, (res) => {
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
      if (earlyExitError) return reject(earlyExitError);
      if (attempts >= retries) {
        return reject(new Error(`EkoFlow local server did not respond on port ${port} within ${(retries * 250) / 1000}s.`));
      }
      setTimeout(ping, 250);
    };
    ping();
  });
}

function startLocalServer(port) {
  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const logPath = path.join(userDataDir, 'server.log');
  serverLogStream = fs.createWriteStream(logPath, { flags: 'a' });
  serverLogStream.write(`\n--- EkoFlow server boot ${new Date().toISOString()} (port=${port}, packaged=${app.isPackaged}) ---\n`);

  const rootDir = path.join(__dirname, '..');
  const serverEntry = app.isPackaged
    ? path.join(process.resourcesPath, 'server', 'index.mjs')
    : path.join(rootDir, 'server', 'index.mjs');
  const serverCwd = path.dirname(serverEntry);

  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    // The embedded server is for this computer only; keep it off the local network.
    EKOFLOW_HOST: process.env.EKOFLOW_HOST || '127.0.0.1',
    PORT: String(port),
  };

  if (app.isPackaged) {
    const dataRoot = path.join(userDataDir, 'ekoflow-data');
    fs.mkdirSync(dataRoot, { recursive: true });
    env.EKOFLOW_DATA_ROOT = dataRoot;
    env.EKOFLOW_CLIENT_DIST = path.join(process.resourcesPath, 'client-dist');
    env.EKOFLOW_DISABLE_PUBLIC_OPS = '1';
    if (process.env.EKOFLOW_CLEAN_START === undefined) {
      env.EKOFLOW_CLEAN_START = '1';
    }
  }

  stderrTail = '';
  earlyExitError = null;

  serverProc = spawn(process.execPath, [serverEntry], {
    cwd: serverCwd,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (serverProc.stdout) {
    serverProc.stdout.on('data', (chunk) => {
      serverLogStream?.write(chunk);
    });
  }
  if (serverProc.stderr) {
    serverProc.stderr.on('data', (chunk) => {
      serverLogStream?.write(chunk);
      appendStderrTail(chunk);
    });
  }

  serverProc.on('error', (err) => {
    earlyExitError = err;
    serverLogStream?.write(`Server spawn error: ${err.message}\n`);
  });

  serverProc.on('exit', (code, signal) => {
    serverLogStream?.write(`Server exited (code=${code}, signal=${signal})\n`);
    if (!earlyExitError && code !== 0 && code !== null) {
      earlyExitError = new Error(`Local server exited with code ${code}${stderrTail ? `\n\n${stderrTail.trim()}` : ''}`);
    }
    serverProc = null;
  });
}

function stopLocalServer() {
  if (serverProc && !serverProc.killed) {
    try {
      serverProc.kill();
    } catch {}
  }
  if (serverLogStream) {
    try {
      serverLogStream.end();
    } catch {}
    serverLogStream = null;
  }
}

function getIconPath() {
  const file = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  return app.isPackaged ? path.join(process.resourcesPath, file) : path.join(__dirname, file);
}

function focusMainWindow(target, targetId) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  try {
    mainWindow.flashFrame(false);
  } catch {}
  if (target) {
    const payload =
      typeof target === 'string'
        ? { target_tab: target, target_id: targetId || null }
        : {
            target_tab: target.target_tab || target.targetTab || null,
            target_id: target.target_id || target.targetId || null,
            target_type: target.target_type || target.targetType || null,
            channel_id: target.channel_id || target.channelId || null,
            meta: target.meta || undefined,
          };
    if (payload.target_tab || payload.target_type) {
      mainWindow.webContents.send('desktop:open-notification', payload);
    }
  }
}

function formatMuteUntilTime(ts) {
  const vn = new Date(ts + 7 * 3600_000);
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mm = String(vn.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function notifyTrayMuteState() {
  const effectiveUntil = trayMutedUntil > Date.now() ? trayMutedUntil : 0;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:mute-changed', { mutedUntil: effectiveUntil });
  }
}

function setTrayMuteForOneHour(enableMute) {
  if (trayMuteTimer) {
    clearTimeout(trayMuteTimer);
    trayMuteTimer = null;
  }
  if (enableMute) {
    trayMutedUntil = Date.now() + 3600_000;
    trayMuteTimer = setTimeout(() => {
      trayMutedUntil = 0;
      trayMuteTimer = null;
      rebuildTrayMenu();
      notifyTrayMuteState();
    }, 3600_000);
  } else {
    trayMutedUntil = 0;
  }
  rebuildTrayMenu();
  notifyTrayMuteState();
}

function rebuildTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const muted = trayMutedUntil > Date.now();
  const muteLabel = muted
    ? tDesktop(desktopLocale, 'tray.unmuteWithTime', { time: formatMuteUntilTime(trayMutedUntil) })
    : tDesktop(desktopLocale, 'tray.muteOneHour');
  const menu = Menu.buildFromTemplate([
    { label: tDesktop(desktopLocale, 'tray.openApp'), click: () => focusMainWindow() },
    { label: muteLabel, click: () => setTrayMuteForOneHour(!muted) },
    { label: tDesktop(desktopLocale, 'tray.attendance'), click: () => focusMainWindow('attendance') },
    { label: tDesktop(desktopLocale, 'tray.meetings'), click: () => focusMainWindow('meetings') },
    { type: 'separator' },
    {
      label: tDesktop(desktopLocale, 'tray.quit'),
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  try {
    const iconPath = getIconPath();
    if (!fs.existsSync(iconPath)) return;
    let img = nativeImage.createFromPath(iconPath);
    if (process.platform === 'darwin') img = img.resize({ width: 18, height: 18 });
    tray = new Tray(img);
    tray.setToolTip(tDesktop(desktopLocale, 'tray.tooltip'));
    rebuildTrayMenu();
    tray.on('click', () => focusMainWindow());
  } catch {}
}

function dispatchDeepLink(rawUrl) {
  const parsed = parseDeepLink(rawUrl);
  if (!parsed) return false;
  pendingDeepLink = rawUrl;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    focusMainWindow();
    mainWindow.webContents.send('desktop:deep-link', parsed);
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow();
  }
  return true;
}

function updateTaskbarBadge(rawCount) {
  const count = Math.max(0, Math.floor(Number(rawCount) || 0));
  lastBadgeCount = count;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (process.platform === 'win32') {
      if (count <= 0) {
        mainWindow.setOverlayIcon(null, '');
      } else {
        const { buffer, width, height, label } = createBadgeBitmapData(count);
        const img = nativeImage.createFromBitmap(buffer, { width, height });
        mainWindow.setOverlayIcon(img, label);
      }
    } else if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(count);
    }
  } catch {}
}

function configurePermissionsAndMedia() {
  appPermissions = loadAppPermissions();

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    return isPermissionAllowed(permission, requestingOrigin, details);
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details?.requestingUrl || webContents?.getURL?.() || '';
    callback(isPermissionAllowed(permission, origin, details));
  });

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const wantAudio = pendingDisplayAudio;
    const desiredSourceId = pendingDisplaySourceId;
    pendingDisplaySourceId = null;
    pendingDisplayAudio = false;
    try {
      const reqOrigin = request?.frame?.url || request?.securityOrigin || mainWindow?.webContents?.getURL?.() || '';
      if (!isDisplayCaptureAllowed({ requestingOrigin: reqOrigin, allowedOrigin: activeAllowedOrigin, screenPermission: appPermissions.screen })) {
        return callback({});
      }
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const chosen =
        (desiredSourceId && sources.find((s) => s.id === desiredSourceId)) ||
        sources.find((s) => s.id.startsWith('screen:')) ||
        sources[0];
      if (!chosen) return callback({});
      if (process.platform === 'win32' && wantAudio) {
        return callback({ video: chosen, audio: 'loopback' });
      }
      callback({ video: chosen });
    } catch {
      callback({});
    }
  });
}

function getSafeOsMediaStatus() {
  const result = { camera: 'unknown', microphone: 'unknown', screen: 'unknown' };
  if (typeof systemPreferences?.getMediaAccessStatus === 'function') {
    try {
      result.camera = systemPreferences.getMediaAccessStatus('camera');
    } catch {}
    try {
      result.microphone = systemPreferences.getMediaAccessStatus('microphone');
    } catch {}
    try {
      result.screen = systemPreferences.getMediaAccessStatus('screen');
    } catch {}
  }
  return result;
}

function registerDesktopIpc() {
  const getSenderUrl = (ev) => ev?.senderFrame?.url || ev?.sender?.getURL?.() || '';
  const assertTrustedSender = (ev, { allowOffline = false } = {}) => {
    const senderUrl = getSenderUrl(ev);
    if (isAllowedAppOrigin(senderUrl, activeAllowedOrigin)) return;
    if (allowOffline && isOfflineFallbackUrl(senderUrl)) return;
    throw new Error('Untrusted IPC sender origin');
  };
  const handleTrusted = (channel, handler, opts = {}) => {
    ipcMain.handle(channel, (ev, ...args) => {
      assertTrustedSender(ev, opts);
      return handler(ev, ...args);
    });
  };

  ipcMain.on('desktop:is-origin-allowed', (ev, rawUrl) => {
    const urlToCheck = typeof rawUrl === 'string' && rawUrl ? rawUrl : getSenderUrl(ev);
    ev.returnValue = isAllowedAppOrOfflineUrl(urlToCheck);
  });

  handleTrusted('desktop:get-server-config', () => ({
    mode: activeLaunchConfig.mode,
    serverUrl: activeAppUrl,
    defaultServerUrl: getDefaultServerFromBundle(),
    allowedOrigin: activeAllowedOrigin,
    isPackaged: app.isPackaged,
  }), { allowOffline: true });

  handleTrusted('desktop:get-locale', () => ({ locale: desktopLocale }), { allowOffline: true });

  handleTrusted('desktop:set-locale', (_ev, nextLocale) => {
    const normalized = normalizeDesktopLocale(nextLocale);
    desktopLocale = normalized;
    const cur = loadDesktopConfig() || {};
    saveDesktopConfig({ ...cur, locale: desktopLocale });
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(tDesktop(desktopLocale, 'tray.tooltip'));
      rebuildTrayMenu();
    }
    return { ok: true, locale: desktopLocale };
  }, { allowOffline: true });

  handleTrusted('desktop:set-server-config', async (_ev, payload = {}) => {
    const requestedMode = payload?.mode === 'local' ? 'local' : 'remote';
    const bundledDefault = getDefaultServerFromBundle();
    const nextRemoteUrl = normalizeServerUrl(payload?.serverUrl || '') || normalizeServerUrl(activeLaunchConfig.serverUrl) || bundledDefault;
    const curCfg = loadDesktopConfig() || {};
    const saved = { ...curCfg, mode: requestedMode, serverUrl: nextRemoteUrl, locale: desktopLocale };
    saveDesktopConfig(saved);

    if (requestedMode === 'local') {
      if (!activePort) activePort = await resolvePort();
      if (!serverProc) {
        try {
          await waitForServer(activePort, 3);
        } catch {
          startLocalServer(activePort);
          await waitForServer(activePort, 60);
        }
      }
      activeLaunchConfig = { mode: 'local', serverUrl: nextRemoteUrl, source: 'user_local' };
      activeAppUrl = `http://127.0.0.1:${activePort}`;
      activeAllowedOrigin = new URL(activeAppUrl).origin;
    } else {
      stopLocalServer();
      activePort = null;
      activeLaunchConfig = { mode: 'remote', serverUrl: nextRemoteUrl, source: 'user_remote' };
      activeAppUrl = nextRemoteUrl;
      activeAllowedOrigin = new URL(nextRemoteUrl).origin;
    }

    remoteRetryAttempts = 0;
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(activeAppUrl).catch(() => {});
    }
    return {
      ok: true,
      mode: activeLaunchConfig.mode,
      serverUrl: activeAppUrl,
      defaultServerUrl: bundledDefault,
    };
  }, { allowOffline: true });

  handleTrusted('desktop:retry-connection', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(activeAppUrl).catch(() => {});
      return { ok: true, serverUrl: activeAppUrl };
    }
    return { ok: false };
  }, { allowOffline: true });

  handleTrusted('desktop:open-external-auth', async (_ev, rawUrl) => {
    try {
      const target = rawUrl
        ? new URL(String(rawUrl), activeAllowedOrigin)
        : new URL(`${activeAllowedOrigin}/api/auth/google/start?platform=desktop`);
      if (target.origin !== activeAllowedOrigin || !target.pathname.startsWith('/api/auth/google/start')) {
        return { ok: false, error: 'Untrusted OAuth endpoint' };
      }
      target.searchParams.set('platform', 'desktop');
      await shell.openExternal(target.toString());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handleTrusted('desktop:get-permissions', () => ({
    platform: process.platform,
    isPackaged: app.isPackaged,
    osMedia: getSafeOsMediaStatus(),
    appPermissions: { ...appPermissions },
  }));

  handleTrusted('desktop:set-permission', (_ev, { key, state }) => {
    if (key && Object.prototype.hasOwnProperty.call(DEFAULT_APP_PERMISSIONS, key)) {
      appPermissions[key] = state === 'denied' ? 'denied' : 'granted';
      saveAppPermissions(appPermissions);
    }
    return { ...appPermissions };
  });

  handleTrusted('desktop:request-os-media', async (_ev, kind) => {
    const cleanKind = kind === 'camera' ? 'camera' : 'microphone';
    appPermissions[cleanKind] = 'granted';
    saveAppPermissions(appPermissions);

    let granted = true;
    if (typeof systemPreferences?.askForMediaAccess === 'function') {
      try {
        granted = await systemPreferences.askForMediaAccess(cleanKind);
      } catch {
        granted = true;
      }
    }
    return {
      granted,
      osMedia: getSafeOsMediaStatus(),
      appPermissions: { ...appPermissions },
    };
  });

  handleTrusted('desktop:open-system-privacy', async (_ev, kind) => {
    const winMap = {
      camera: 'ms-settings:privacy-webcam',
      microphone: 'ms-settings:privacy-microphone',
      location: 'ms-settings:privacy-location',
      notifications: 'ms-settings:notifications',
    };
    const macMap = {
      camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
      microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
      location: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices',
      notifications: 'x-apple.systempreferences:com.apple.preference.notifications',
    };
    const uri = process.platform === 'win32' ? winMap[kind] : process.platform === 'darwin' ? macMap[kind] : null;
    if (!uri) return { ok: false };
    try {
      await shell.openExternal(uri);
      return { ok: true, uri };
    } catch {
      return { ok: false };
    }
  });

  handleTrusted('desktop:get-screen-sources', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: false,
      });
      return sources.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnailDataUrl: s.thumbnail ? s.thumbnail.toDataURL() : '',
      }));
    } catch {
      return [];
    }
  });

  handleTrusted('desktop:select-screen-source', (_ev, sourceOrOpts) => {
    if (sourceOrOpts && typeof sourceOrOpts === 'object') {
      pendingDisplaySourceId = sourceOrOpts.sourceId ? String(sourceOrOpts.sourceId) : null;
      pendingDisplayAudio = Boolean(sourceOrOpts.withSystemAudio);
    } else {
      pendingDisplaySourceId = sourceOrOpts ? String(sourceOrOpts) : null;
      pendingDisplayAudio = false;
    }
    return { ok: true, sourceId: pendingDisplaySourceId, withSystemAudio: pendingDisplayAudio };
  });

  handleTrusted('desktop:get-wifi-info', () => {
    if (process.platform !== 'win32') {
      return Promise.resolve({ connected: false, ssid: '', bssid: '' });
    }
    return new Promise((resolve) => {
      execFile('netsh', ['wlan', 'show', 'interfaces'], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
        if (err || !stdout) {
          return resolve({ connected: false, ssid: '', bssid: '' });
        }
        const ssidMatch = stdout.match(/^\s*SSID\s*:\s*(.+)$/im);
        const bssidMatch = stdout.match(/^\s*(?:AP\s+)?BSSID\s*:\s*([0-9a-f:-]+)/im);
        const stateMatch = stdout.match(/^\s*State\s*:\s*(.+)$/im);
        const ssid = ssidMatch ? ssidMatch[1].trim() : '';
        const bssid = bssidMatch ? bssidMatch[1].trim().toUpperCase() : '';
        const connected = Boolean(ssid || bssid) && (!stateMatch || /connected/i.test(stateMatch[1]));
        resolve({ connected, ssid, bssid });
      });
    });
  });

  handleTrusted('desktop:show-notification', (_ev, payload = {}) => {
    try {
      const urgent = Boolean(payload?.urgent);
      const isMutedByTray = trayMutedUntil > Date.now();
      if (appPermissions.notifications === 'denied' || (isMutedByTray && !urgent) || !Notification.isSupported()) {
        return { ok: false, muted: isMutedByTray && !urgent };
      }
      const normalizedTarget = {
        target_tab: payload?.targetTab ?? payload?.target_tab ?? null,
        target_id: payload?.targetId ?? payload?.target_id ?? null,
        target_type: payload?.targetType ?? payload?.target_type ?? null,
        channel_id: payload?.channelId ?? payload?.channel_id ?? null,
        meta: payload?.meta,
      };
      const n = new Notification({
        title: String(payload?.title || tDesktop(desktopLocale, 'notifications.defaultTitle')),
        body: String(payload?.body || tDesktop(desktopLocale, 'notifications.defaultBody')),
        icon: fs.existsSync(getIconPath()) ? getIconPath() : undefined,
      });
      n.on('click', () => focusMainWindow(normalizedTarget));
      n.show();
      if ((payload?.mention || urgent) && mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isFocused() || !mainWindow.isVisible()) {
          try {
            mainWindow.flashFrame(true);
          } catch {}
        }
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  handleTrusted('desktop:get-mute-state', () => {
    if (trayMutedUntil > 0 && trayMutedUntil <= Date.now()) {
      trayMutedUntil = 0;
      rebuildTrayMenu();
    }
    return { mutedUntil: trayMutedUntil > Date.now() ? trayMutedUntil : 0 };
  });

  handleTrusted('desktop:set-badge-count', (_ev, count) => {
    updateTaskbarBadge(count);
    return { ok: true, count: lastBadgeCount };
  });

  handleTrusted('desktop:flash-taskbar', (_ev, flag = true) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    try {
      if (!flag || !mainWindow.isFocused() || !mainWindow.isVisible()) {
        mainWindow.flashFrame(Boolean(flag));
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  handleTrusted('desktop:get-login-item', () => {
    const supported = process.platform === 'win32' || process.platform === 'darwin';
    if (!supported) return { openAtLogin: false, supported: false };
    try {
      const settings = app.getLoginItemSettings();
      return { openAtLogin: Boolean(settings?.openAtLogin), supported: true };
    } catch {
      return { openAtLogin: false, supported: true };
    }
  });

  handleTrusted('desktop:set-login-item', (_ev, enabled) => {
    const supported = process.platform === 'win32' || process.platform === 'darwin';
    if (!supported) return { ok: false, openAtLogin: false, supported: false };
    try {
      const openAtLogin = Boolean(enabled);
      const opts = { openAtLogin };
      if (process.platform === 'win32') {
        opts.path = process.execPath;
        if (!app.isPackaged) {
          opts.args = [path.resolve(__dirname, 'main.cjs')];
        }
      }
      app.setLoginItemSettings(opts);
      const current = app.getLoginItemSettings();
      return { ok: true, openAtLogin: Boolean(current?.openAtLogin ?? openAtLogin), supported: true };
    } catch (err) {
      return { ok: false, openAtLogin: false, supported: true, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handleTrusted('desktop:consume-pending-deep-link', () => {
    const cur = pendingDeepLink;
    pendingDeepLink = null;
    return cur ? parseDeepLink(cur) : null;
  });

  handleTrusted('desktop:check-updates', async () => {
    const currentVersion = app.getVersion();
    const feedUrl = String(process.env.EKOFLOW_UPDATE_FEED_URL || '').trim();
    if (!feedUrl) {
      return {
        currentVersion,
        isPackaged: app.isPackaged,
        feedConfigured: false,
        updateAvailable: false,
        message: tDesktop(desktopLocale, 'updates.noFeed', { currentVersion }),
      };
    }
    try {
      const resp = await fetch(feedUrl, { signal: AbortSignal.timeout(5000) });
      if (!resp.ok) {
        return {
          currentVersion,
          isPackaged: app.isPackaged,
          feedConfigured: true,
          updateAvailable: false,
          message: tDesktop(desktopLocale, 'updates.httpError', { status: resp.status }),
        };
      }
      const data = await resp.json();
      const latestVersion = String(data?.latestVersion || data?.version || currentVersion).replace(/^v/i, '');
      const toTuple = (v) =>
        String(v || '0')
          .split('.')
          .map((n) => Number.parseInt(n, 10) || 0);
      const curParts = toTuple(currentVersion);
      const latParts = toTuple(latestVersion);
      let isNewer = false;
      for (let i = 0; i < Math.max(curParts.length, latParts.length); i++) {
        const a = curParts[i] || 0;
        const b = latParts[i] || 0;
        if (b > a) {
          isNewer = true;
          break;
        }
        if (b < a) break;
      }
      return {
        currentVersion,
        isPackaged: app.isPackaged,
        feedConfigured: true,
        updateAvailable: isNewer,
        latestVersion,
        downloadUrl: data?.downloadUrl || data?.url || null,
        message: isNewer
          ? tDesktop(desktopLocale, 'updates.available', { latestVersion, currentVersion })
          : tDesktop(desktopLocale, 'updates.upToDate', { currentVersion }),
      };
    } catch {
      return {
        currentVersion,
        isPackaged: app.isPackaged,
        feedConfigured: true,
        updateAvailable: false,
        message: tDesktop(desktopLocale, 'updates.connectError'),
      };
    }
  });

  // Real local disk Mesh Shard Storage (~/.config/EkoFlow/mesh-shards/*.ekoshard)
  const getMeshShardsDir = () => {
    const dir = path.join(app.getPath('userData'), 'mesh-shards');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const safeShardId = (raw) => {
    const clean = String(raw || '').trim();
    if (!/^[a-zA-Z0-9._-]{8,128}$/.test(clean)) {
      throw new Error('Invalid shardId');
    }
    return clean;
  };

  handleTrusted('desktop:mesh-write-shard', async (_ev, shardId, payloadBase64) => {
    const cleanId = safeShardId(shardId);
    const buf = Buffer.from(String(payloadBase64 || ''), 'base64');
    const dir = getMeshShardsDir();
    fs.writeFileSync(path.join(dir, `${cleanId}.ekoshard`), buf);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    return { ok: true, sha256: hash, sizeBytes: buf.length };
  });

  handleTrusted('desktop:mesh-read-shard', async (_ev, shardId) => {
    const cleanId = safeShardId(shardId);
    const filePath = path.join(getMeshShardsDir(), `${cleanId}.ekoshard`);
    if (!fs.existsSync(filePath)) return { ok: false };
    const buf = fs.readFileSync(filePath);
    return { ok: true, payloadBase64: buf.toString('base64'), sizeBytes: buf.length };
  });

  handleTrusted('desktop:mesh-stats', async () => {
    const dir = getMeshShardsDir();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ekoshard'));
    let usedBytes = 0;
    for (const f of files) {
      try {
        usedBytes += fs.statSync(path.join(dir, f)).size;
      } catch {}
    }
    return { shardCount: files.length, usedBytes, dirPath: dir };
  });
}

async function createWindow() {
  const iconPath = getIconPath();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'EkoFlow — EkoTech Workspace OS',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#FFFFFF',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      if (lastBadgeCount > 0) updateTaskbarBadge(lastBadgeCount);
    }
  });

  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.flashFrame(false);
      } catch {}
    }
  });

  mainWindow.on('close', (ev) => {
    if (!isQuitting && tray && !tray.isDestroyed()) {
      ev.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    const loadedUrl = mainWindow?.webContents?.getURL?.() || '';
    if (!isOfflineFallbackUrl(loadedUrl)) {
      remoteRetryAttempts = 0;
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (isOfflineFallbackUrl(validatedUrl)) return;
    remoteRetryAttempts += 1;
    const offlinePath = path.join(__dirname, 'offline.html');
    if (fs.existsSync(offlinePath) && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadFile(offlinePath, {
        query: {
          url: activeAppUrl,
          error: errorDescription || `ERR_${errorCode}`,
          code: String(errorCode),
          attempt: String(remoteRetryAttempts - 1),
        },
      }).catch(() => {});
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (typeof url === 'string' && /^ekoflow:\/\//i.test(url)) {
      dispatchDeepLink(url);
    } else if (isAllowedExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedAppOrOfflineUrl(url)) return;
    event.preventDefault();
    if (typeof url === 'string' && /^ekoflow:\/\//i.test(url)) {
      dispatchDeepLink(url);
    } else if (isAllowedExternalUrl(url)) {
      shell.openExternal(url);
    }
  });

  await mainWindow.loadURL(activeAppUrl).catch(() => {});
}

if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient('ekoflow', process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient('ekoflow');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const deepLink = extractDeepLinkFromArgv(argv);
    focusMainWindow();
    if (deepLink) {
      dispatchDeepLink(deepLink);
    }
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    dispatchDeepLink(url);
  });

  app.whenReady().then(async () => {
    try {
      const savedConfig = loadDesktopConfig();
      desktopLocale = normalizeDesktopLocale(savedConfig?.locale || app.getLocale());
      configurePermissionsAndMedia();
      registerDesktopIpc();
      setupTray();

      const bundledDefault = getDefaultServerFromBundle();
      activeLaunchConfig = resolveDesktopLaunchConfig({
        argv: process.argv,
        env: process.env,
        savedConfig,
        defaultServerUrl: bundledDefault,
      });

      if (activeLaunchConfig.mode === 'local') {
        activePort = await resolvePort();
        if (!app.isPackaged) {
          try {
            await waitForServer(activePort, 3);
          } catch {
            startLocalServer(activePort);
            await waitForServer(activePort, 60);
          }
        } else {
          startLocalServer(activePort);
          await waitForServer(activePort, 60);
        }
        activeAppUrl = `http://127.0.0.1:${activePort}`;
      } else {
        activePort = null;
        activeAppUrl = activeLaunchConfig.serverUrl;
      }

      activeAllowedOrigin = new URL(activeAppUrl).origin;
      await createWindow();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const tail = stderrTail ? `\n\nServer stderr:\n${stderrTail.trim()}` : '';
      dialog.showErrorBox('EkoFlow Startup Error', `${detail}${tail && !detail.includes(stderrTail.trim()) ? tail : ''}`);
      stopLocalServer();
      app.quit();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (trayMuteTimer) {
      clearTimeout(trayMuteTimer);
      trayMuteTimer = null;
    }
    stopLocalServer();
    if (tray) {
      try {
        tray.destroy();
      } catch {}
      tray = null;
    }
  });
  app.on('will-quit', stopLocalServer);

  app.on('window-all-closed', () => {
    if (!isQuitting && tray && !tray.isDestroyed()) return;
    if (process.platform !== 'darwin') app.quit();
  });
}
