const defaultServerUrl = String(process.env.EKOFLOW_DEFAULT_SERVER || 'https://app.ekotech.io.vn')
  .trim()
  .replace(/\/+$/, '');
const useCleartext = defaultServerUrl.startsWith('http://');

const config = {
  appId: 'vn.ekotech.ekoflow',
  appName: 'EkoFlow',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: useCleartext,
  },
};

export default config;
