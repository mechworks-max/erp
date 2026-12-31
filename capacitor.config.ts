import type { CapacitorConfig } from '@capacitor/cli';

// APKs use the hosted app by default. Override explicitly for LAN development.
const serverUrl = new URL(process.env.CAPACITOR_SERVER_URL || 'https://erp-black-beta.vercel.app');

const config: CapacitorConfig = {
  appId: 'com.mechworks.app',
  appName: 'MECHWORKS',
  webDir: 'public',
  server: {
    url: serverUrl.toString().replace(/\/$/, ''),
    cleartext: serverUrl.protocol === 'http:'
  }
};

export default config;
