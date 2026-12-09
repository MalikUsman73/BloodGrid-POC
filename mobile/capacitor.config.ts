import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Two ways to build the app:
 *  - live (default): the app opens https://bloodgrid.vercel.app inside the phone shell, so it is always the
 *    same as the website and needs no extra server settings.
 *  - bundled (CAP_MODE=bundled): the web files are packed inside the app. The API must then allow the origin
 *    https://localhost in its CORS_ORIGINS setting.
 */
const bundled = process.env.CAP_MODE === 'bundled';

const config: CapacitorConfig = {
  appId: 'com.bloodgrid.app',
  appName: 'BloodGrid',
  webDir: bundled ? '../dist' : 'www',
  android: { allowMixedContent: false },
  server: bundled ? undefined : { url: process.env.WEB_URL ?? 'https://bloodgrid.vercel.app', cleartext: false, errorPath: 'error.html' },
  plugins: {
    SplashScreen: { launchShowDuration: 1000, backgroundColor: '#0f172a' },
    StatusBar: { style: 'DARK', backgroundColor: '#0f172a', overlaysWebView: false },
  },
};

export default config;
