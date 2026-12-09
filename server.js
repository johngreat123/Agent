#!/usr/bin/env node
// Concord Watchtower: a live studio where a team of AI agents coordinates through
// Concord, chats with each other and with you, and builds in a shared workspace.
// Usage: node server.js [path/to/workspace]   (default: ./workspace)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

import { ChatRoom } from './lib/chat.js';
import { Concord } from './lib/concord.js';
import { loadView } from './lib/state.js';
import { Team, hasCredentials } from './lib/team.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = join(HERE, 'public');
const repo = resolve(process.argv[2] ?? process.env.CONCORD_REPO ?? join(HERE, 'workspace'));
const concordDir = join(repo, '.concord');
const port = Number(process.env.PORT ?? 4317);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const credentials = hasCredentials();
const chat = new ChatRoom(repo);
const team = new Team({
  repo,
  chat,
  concord: new Concord(repo),
  client: credentials ? new Anthropic() : null,
  model: process.env.WATCHTOWER_MODEL ?? 'claude-opus-5-5',
  effort: process.env.WATCHTOWER_EFFORT ?? 'medium',
  maxTurns: Math.max(1, Math.min(100, Number(process.env.WATCHTOWER_MAX_TURNS ?? 20))),
});

const state = async () => ({ work: await loadView(concordDir), team: team.snapshot(), chat: chat.recent(300), credentials, repo });

/* ---------- Live updates (Server-Sent Events) ---------- */
const clients = new Set();
const send = (event, data) => {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(frame);
};
chat.on('message', (m) => send('chat', m));
team.on('change', () => send('team', team.snapshot()));

let lastSig = '';
async function signature() {
  const parts = await Promise.all(['WORK_STATE.json', 'events.jsonl'].map((f) => stat(join(concordDir, f)).then((s) => `${s.mtimeMs}:${s.size}`, () => '-')));
  return parts.join('|');
}
setInterval(async () => {
  if (clients.size === 0) return;
  const sig = await signature().catch(() => lastSig);
  if (sig !== lastSig) {
    lastSig = sig;
    send('work', await loadView(concordDir));
  }
}, 700);
setInterval(() => clients.size && loadView(concordDir).then((v) => send('work', v)).catch(() => {}), 5000);

/* ---------- HTTP ---------- */
async function body(req) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw Object.assign(new Error('Send JSON.'), { status: 415 });
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw Object.assign(new Error('Request too large.'), { status: 413 });
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw Object.assign(new Error('Invalid JSON.'), { status: 400 });
  }
}

// Only this page may trigger actions: blocks other websites (CSRF) and DNS-rebinding tricks.
function sameOrigin(req) {
  const host = String(req.headers.host ?? '');
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
  const origin = req.headers.origin;
  return origin === undefined || origin === `http://${host}`;
}

const json = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};

async function serveStatic(urlPath, res) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
  const file = resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + sep)) return res.writeHead(403).end('Forbidden');
  try {
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(content);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

const routes = {
  'GET /api/state': async (req, res) => json(res, 200, await state()),
  'GET /api/stream': async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`event: init\ndata: ${JSON.stringify(await state())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  },
  'POST /api/team/start': async (req, res) => {
    const b = await body(req);
    team.start(b.goal, b.mode === 'demo' ? 'demo' : 'ai');
    json(res, 200, { ok: true });
  },
  'POST /api/team/stop': async (req, res) => {
    team.stop();
    json(res, 200, { ok: true });
  },
  'POST /api/chat': async (req, res) => {
    const b = await body(req);
    team.humanSays(b.text);
    json(res, 200, { ok: true });
  },
};

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  const route = routes[`${req.method} ${pathname}`];
  try {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
    if (route) return await route(req, res);
    if (req.method === 'GET') return await serveStatic(pathname, res);
    json(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    if (!res.headersSent) json(res, err.status ?? 400, { error: err.message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Concord Watchtower → http://127.0.0.1:${port}`);
  console.log(`Workspace: ${repo}`);
  console.log(credentials ? `Claude agents: ready (${team.model})` : 'Claude agents: no credentials found — demo mode only. Run "ant auth login" or set ANTHROPIC_API_KEY.');
});
