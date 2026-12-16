import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'vn.ekotech.ekoflow',
  appName: 'EkoFlow',
  webDir: '../client/dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    cleartext: true,
    allowNavigation: ['*'],
  },
  android: {
    allowMixedContent: true,
    webContentsDebuggingEnabled: false,
  },
  ios: {
    contentInset: 'never',
  },
  plugins: {
    Filesystem: {
      directory: 'DATA',
    },
    SplashScreen: {
      backgroundColor: '#0B1F5C',
      launchShowDuration: 600,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0B1F5C',
    },
    Keyboard: {
      resize: 'body',
      resizeOnFullScreen: true,
    },
  },
};

export default config;
