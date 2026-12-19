// Lightweight zero-dependency .env loader for Node (populates process.env without overwriting
// variables already set by the OS / cloud host such as Render, Railway, or Docker).
import fs from 'node:fs';
import path from 'node:path';

let loaded = false;

export function loadDotEnvFiles(rootDir = process.cwd()) {
  if (loaded) return;
  loaded = true;

  for (const filename of ['.env.local', '.env']) {
    const filePath = path.resolve(rootDir, filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
        const eqIdx = cleaned.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = cleaned.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        if (process.env[key] !== undefined) continue;

        let value = cleaned.slice(eqIdx + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        process.env[key] = value;
      }
    } catch {
      // Ignore unreadable .env file
    }
  }
}
