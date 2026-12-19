// Production server: serves the built React app (dist/) plus the AttendFlow API
// (/api/...) and live WebSocket updates (/ws) from a single Node.js process.
//
//   npm run build && npm start
//
// Environment variables:
//   PORT      Port to listen on (default 3000; Render/Railway set this automatically)
//   DATA_DIR  Folder for the JSON database (default ./.data). Point this at a
//             persistent disk/volume in production so data survives redeploys.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnvFiles } from './loadEnv.js';
import { createLocalApiHandler } from './localApiPlugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
loadDotEnvFiles(ROOT_DIR);
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, '.data'));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const INDEX_FILE = path.join(DIST_DIR, 'index.html');
if (!fs.existsSync(INDEX_FILE)) {
  console.error('[attendflow] dist/index.html not found. Run "npm run build" before "npm start".');
  process.exit(1);
}

const sendFile = (res, filePath, { immutable = false } = {}) => {
  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  res.setHeader(
    'Cache-Control',
    immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
  );
  fs.createReadStream(filePath)
    .on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    })
    .pipe(res);
};

const serveStatic = (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  } catch {
    res.statusCode = 400;
    res.end();
    return;
  }

  if (pathname === '/healthz') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('ok');
    return;
  }

  // Resolve inside dist/ only (blocks ../ path traversal).
  const candidate = path.normalize(path.join(DIST_DIR, pathname));
  if (candidate.startsWith(DIST_DIR + path.sep) && fs.existsSync(candidate)) {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) {
      sendFile(res, candidate, { immutable: pathname.startsWith('/assets/') });
      return;
    }
  }

  // Missing asset files should 404 instead of returning the HTML shell.
  if (pathname.startsWith('/assets/') || path.extname(pathname)) {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }

  // SPA fallback: /login, /attend/ABC123, /sessions/... -> index.html
  sendFile(res, INDEX_FILE);
};

const api = createLocalApiHandler({ dbFilePath: path.join(DATA_DIR, 'attendflow.json') });

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; script-src 'self'; connect-src 'self' ws: wss: https:;"
  );
  if (req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  api.handleHttpRequest(req, res, () => serveStatic(req, res));
});

api.attachWebSocketUpgrade(server);

api.store
  .initCloud()
  .catch((err) => console.warn('[attendflow] Cloud init skipped:', err?.message))
  .finally(() => {
    server.listen(PORT, HOST, () => {
      console.log(`[attendflow] Server running on http://${HOST}:${PORT}`);
      console.log(`[attendflow] Data file: ${path.join(DATA_DIR, 'attendflow.json')}`);
      const st = api.store.getStorageStatus();
      if (st.cloud_configured) {
        console.log(`[attendflow] Cloud DB sync active (${st.provider})`);
      }
    });
  });

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
