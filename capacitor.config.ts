import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mechworks.app',
  appName: 'MECHWORKS',
  webDir: 'public',
  server: {
    url: 'http://10.18.187.246:3000',
    cleartext: true
  }
};

export default config;
