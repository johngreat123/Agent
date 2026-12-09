#!/usr/bin/env node
// Concord Watchtower: a live, read-only web dashboard for a Concord workspace.
// Usage: node server.js [path/to/repo]   (or set CONCORD_REPO, PORT)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadView } from './lib/state.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = join(HERE, 'public');
const repo = resolve(process.argv[2] ?? process.env.CONCORD_REPO ?? process.cwd());
const concordDir = join(repo, '.concord');
const port = Number(process.env.PORT ?? 4317);
const POLL_MS = 1000;
const TICK_MS = 5000; // re-send so "seconds ago" and liveness stay current

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const clients = new Set();

async function signature() {
  const parts = await Promise.all(
    ['WORK_STATE.json', 'events.jsonl'].map(async (f) => {
      try {
        const s = await stat(join(concordDir, f));
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return 'none';
      }
    }),
  );
  return parts.join('|');
}

async function broadcast() {
  if (clients.size === 0) return;
  const payload = `data: ${JSON.stringify(await loadView(concordDir))}\n\n`;
  for (const res of clients) res.write(payload);
}

let lastSig = '';
setInterval(async () => {
  try {
    const sig = await signature();
    if (sig !== lastSig) {
      lastSig = sig;
      await broadcast();
    }
  } catch (err) {
    console.error('poll failed:', err.message);
  }
}, POLL_MS);
setInterval(() => broadcast().catch((err) => console.error(err.message)), TICK_MS);

async function serveStatic(urlPath, res) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
  const file = resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (req.method !== 'GET') {
      res.writeHead(405).end('Method not allowed');
    } else if (pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(await loadView(concordDir)));
    } else if (pathname === '/api/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(await loadView(concordDir))}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
    } else {
      await serveStatic(pathname, res);
    }
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end('Internal error');
  }
});

// Bind to localhost only: work-state can include file paths and task titles.
server.listen(port, '127.0.0.1', () => {
  console.log(`Concord Watchtower → http://127.0.0.1:${port}`);
  console.log(`Watching ${concordDir}`);
});
