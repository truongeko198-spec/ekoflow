const { contextBridge, ipcRenderer } = require('electron');

const originAllowed = Boolean(ipcRenderer.sendSync('desktop:is-origin-allowed', window.location.href));

if (originAllowed) {
  contextBridge.exposeInMainWorld('ekoflowDesktop', {
    platform: process.platform,
    isElectron: true,
    getPermissions: () => ipcRenderer.invoke('desktop:get-permissions'),
    setPermission: (key, state) => ipcRenderer.invoke('desktop:set-permission', { key, state }),
    requestMediaPermission: (kind) => ipcRenderer.invoke('desktop:request-os-media', kind),
    openSystemPrivacy: (kind) => ipcRenderer.invoke('desktop:open-system-privacy', kind),
    getScreenSources: () => ipcRenderer.invoke('desktop:get-screen-sources'),
    selectScreenSource: (sourceOrOpts) => ipcRenderer.invoke('desktop:select-screen-source', sourceOrOpts),
    getWifiInfo: () => ipcRenderer.invoke('desktop:get-wifi-info'),
    checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
    meshWriteShard: (shardId, payloadBase64) => ipcRenderer.invoke('desktop:mesh-write-shard', shardId, payloadBase64),
    meshReadShard: (shardId) => ipcRenderer.invoke('desktop:mesh-read-shard', shardId),
    meshStats: () => ipcRenderer.invoke('desktop:mesh-stats'),
    showNotification: (payload) => ipcRenderer.invoke('desktop:show-notification', payload || {}),
    getMuteState: () => ipcRenderer.invoke('desktop:get-mute-state'),
    setBadgeCount: (count) => ipcRenderer.invoke('desktop:set-badge-count', count),
    flashTaskbar: (flag) => ipcRenderer.invoke('desktop:flash-taskbar', flag),
    getLoginItem: () => ipcRenderer.invoke('desktop:get-login-item'),
    setLoginItem: (enabled) => ipcRenderer.invoke('desktop:set-login-item', enabled),
    consumePendingDeepLink: () => ipcRenderer.invoke('desktop:consume-pending-deep-link'),
    getServerConfig: () => ipcRenderer.invoke('desktop:get-server-config'),
    setServerConfig: (payload) => ipcRenderer.invoke('desktop:set-server-config', payload || {}),
    getLocale: () => ipcRenderer.invoke('desktop:get-locale'),
    setLocale: (locale) => ipcRenderer.invoke('desktop:set-locale', locale),
    retryConnection: () => ipcRenderer.invoke('desktop:retry-connection'),
    openExternalAuth: (url) => ipcRenderer.invoke('desktop:open-external-auth', url),
    onOpenNotification: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('desktop:open-notification', handler);
      return () => ipcRenderer.removeListener('desktop:open-notification', handler);
    },
    onDeepLink: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('desktop:deep-link', handler);
      return () => ipcRenderer.removeListener('desktop:deep-link', handler);
    },
    onMuteChanged: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('desktop:mute-changed', handler);
      return () => ipcRenderer.removeListener('desktop:mute-changed', handler);
    },
  });
}
