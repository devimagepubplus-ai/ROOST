import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.roost.browser',
  appName: 'ROOST Browser',
  webDir: '../web/dist',
  server: {
    androidScheme: 'https',
    cleartext: true
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#0b0e17'
  },
  plugins: {
    LiveUpdate: {
      enabled: true,
      autoUpdateStrategy: 'none'
    }
  }
};

export default config;
