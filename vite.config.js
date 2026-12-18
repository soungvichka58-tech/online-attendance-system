import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { attendFlowLocalApiPlugin } from './server/localApiPlugin.js';

// By default, Vite runs the built-in local AttendFlow API & WebSocket server
// (persisted in .data/attendflow.json) and binds `host: true` (0.0.0.0) so both
// your laptop AND classmates' mobile phones on the same Wi-Fi/Hotspot can connect.
// Set DEV_API_PROXY (e.g. http://localhost:8080) to proxy to an external platform backend instead.
const externalApiTarget = process.env.DEV_API_PROXY || '';
const externalWsTarget =
  process.env.DEV_WS_PROXY ||
  (externalApiTarget ? externalApiTarget.replace(/^http/, 'ws') : '');

export default defineConfig({
  plugins: [
    react(),
    ...(!externalApiTarget ? [attendFlowLocalApiPlugin()] : []),
  ],
  server: {
    host: true,
    ...(externalApiTarget
      ? {
          proxy: {
            '/api': {
              target: externalApiTarget,
              changeOrigin: true,
              cookieDomainRewrite: '',
            },
            '/ws': {
              target: externalWsTarget,
              ws: true,
              changeOrigin: true,
            },
          },
        }
      : {}),
  },
  preview: {
    host: true,
  },
});
