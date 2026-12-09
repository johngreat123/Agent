// Tools the AI agents can call. Each one is a real Concord action or a sandboxed
// file operation inside the workspace. Inputs come from the model: validate all.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { TEAM } from './agents.js';
import { ACTIVE_STATUSES, loadView } from './state.js';

const UPDATE_KINDS = ['intent', 'progress', 'assumption', 'decision', 'question', 'answer', 'blocker', 'finding'];
const HIDDEN = new Set(['.git', '.concord', '.watchtower', 'node_modules']);
const MAX_WRITE = 100_000;
const MAX_READ = 20_000;

const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const s = (description) => ({ type: 'string', description });

export const TOOL_DEFS = [
  { name: 'post_chat', description: 'Say something in the team chat everyone (and the human) reads. Use @id to mention someone.', input_schema: obj({ text: s('Your message') }) },
  {
    name: 'message_agent',
    description: 'Send a direct message to one teammate through Concord messaging. Use it for a request that needs an answer.',
    input_schema: obj({ to: { type: 'string', enum: TEAM.map((a) => a.id) }, text: s('The message') }),
  },
  {
    name: 'claim_task',
    description: 'Claim a task and the files you will write before writing them. Concord replies with overlaps if someone else already claimed those files.',
    input_schema: obj({ task_id: s('Short id, e.g. cart-api'), title: s('What the task delivers'), files: { type: 'array', items: { type: 'string' }, description: 'Repo-relative paths you will write' } }),
  },
  {
    name: 'record_update',
    description: 'Record a durable decision, progress note, question, blocker or finding on one of the tasks.',
    input_schema: obj({ task_id: s('Task id'), kind: { type: 'string', enum: UPDATE_KINDS }, content: s('The update') }),
  },
  { name: 'release_task', description: 'Give up a claim you own (for example to resolve an overlap).', input_schema: obj({ task_id: s('Task id') }) },
  { name: 'write_file', description: 'Create or replace a file you have claimed. Content is the whole file.', input_schema: obj({ path: s('Repo-relative path'), content: s('Full file content') }) },
  { name: 'read_file', description: 'Read a file in the project (for review or to use a teammate\'s API).', input_schema: obj({ path: s('Repo-relative path') }) },
  { name: 'list_files', description: 'List the files in the project.', input_schema: obj({}) },
  { name: 'finish_task', description: 'Mark your task review-ready when its files are written.', input_schema: obj({ task_id: s('Task id'), summary: s('One line: what changed') }) },
].map((t) => ({ ...t, strict: true }));

const normPath = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').trim();

/** Resolve a model-supplied path inside the workspace, or throw. */
export function safePath(repo, p) {
  const rel = normPath(p);
  if (!rel || rel.includes('\0')) throw new Error('Give a file path.');
  const full = resolve(repo, rel);
  const root = resolve(repo);
  if (full !== root && !full.startsWith(root + sep)) throw new Error('Path is outside the project.');
  const first = relative(root, full).split(sep)[0];
  if (HIDDEN.has(first)) throw new Error(`${first}/ is managed by tools and cannot be touched.`);
  return { full, rel: relative(root, full).split(sep).join('/') };
}

async function listFiles(dir, root, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (HIDDEN.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) await listFiles(p, root, out);
    else out.push(relative(root, p).split(sep).join('/'));
    if (out.length >= 200) break;
  }
  return out;
}

const str = (v, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const taskIdOk = (id) => /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id);

/** Execute one tool call for an agent. Returns { text, isError }. */
export async function runTool(ctx, agent, name, input) {
  const { concord, chat, repo } = ctx;
  const ok = (text) => ({ text, isError: false });
  const fail = (text) => ({ text, isError: true });
  const i = input && typeof input === 'object' ? input : {};
  try {
    switch (name) {
      case 'post_chat': {
        const text = str(i.text);
        if (!text) return fail('Empty message.');
        chat.post({ from: agent.id, text });
        return ok('Posted.');
      }
      case 'message_agent': {
        const to = str(i.to);
        const text = str(i.text);
        if (!TEAM.some((a) => a.id === to) || to === agent.id) return fail('Choose a teammate other than yourself.');
        if (!text) return fail('Empty message.');
        const r = await concord.message(agent, to, text);
        chat.post({ from: agent.id, to, kind: 'dm', text });
        return r.ok ? ok(`Sent to @${to} (${r.json?.receipt?.ticks ?? 'queued'}).`) : ok(`Shown in chat; Concord delivery failed: ${r.error}`);
      }
      case 'claim_task': {
        const id = str(i.task_id, 64);
        const title = str(i.title, 200) || id;
        const files = (Array.isArray(i.files) ? i.files : []).map(normPath).filter(Boolean).slice(0, 12);
        if (!taskIdOk(id)) return fail('task_id must be short letters, digits, dot, dash or underscore.');
        for (const f of files) safePath(repo, f);
        const r = await concord.start(agent, id, title, files);
        if (!r.ok) return fail(`Concord refused: ${r.error}`);
        const overlaps = r.json?.overlaps ?? [];
        chat.post({ from: agent.id, kind: 'event', taskId: id, text: `claimed ${id}: ${files.join(', ') || '(no files)'}` });
        for (const o of overlaps) chat.post({ from: 'concord', kind: 'event', taskId: id, text: `⚠ overlap: ${id} ↔ ${o.task_id} (${o.reasons.join('; ')})` });
        return ok(overlaps.length
          ? `Claimed, BUT Concord reports overlaps: ${overlaps.map((o) => `${o.task_id} (${o.reasons.join('; ')})`).join(', ')}. Do not write those files until you agree with the owner or release and reclaim.`
          : `Claimed ${id}. No overlaps. You may write: ${files.join(', ')}`);
      }
      case 'record_update': {
        const kind = UPDATE_KINDS.includes(i.kind) ? i.kind : 'progress';
        const r = await concord.record(agent, str(i.task_id, 64), kind, str(i.content));
        if (!r.ok) return fail(`Concord refused: ${r.error}`);
        chat.post({ from: agent.id, kind: 'event', taskId: str(i.task_id, 64), text: `${kind}: ${str(i.content, 300)}` });
        return ok('Recorded.');
      }
      case 'release_task': {
        const id = str(i.task_id, 64);
        const r = await concord.release(agent, id);
        if (!r.ok) return fail(`Concord refused: ${r.error}`);
        chat.post({ from: agent.id, kind: 'event', taskId: id, text: `released ${id}` });
        return ok(`Released ${id}.`);
      }
      case 'write_file': {
        const { full, rel } = safePath(repo, i.path);
        const content = typeof i.content === 'string' ? i.content : '';
        if (content.length > MAX_WRITE) return fail(`File too large (max ${MAX_WRITE} characters).`);
        const view = await loadView(join(repo, '.concord'));
        const mine = view.tasks.find((t) => t.agentId === agent.id && ACTIVE_STATUSES.has(t.status) && t.expectedFiles.map(normPath).includes(rel));
        if (!mine) return fail(`You have not claimed ${rel} in an active task. Claim it first with claim_task.`);
        const clash = view.overlaps.find((o) => (o.a === mine.taskId || o.b === mine.taskId) && o.files.map(normPath).includes(rel));
        if (clash) return fail(`${rel} is also claimed by ${clash.a === mine.taskId ? clash.b : clash.a}. Resolve the overlap first.`);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, content);
        chat.post({ from: agent.id, kind: 'event', taskId: mine.taskId, text: `wrote ${rel} (${content.split('\n').length} lines)` });
        return ok(`Wrote ${rel}.`);
      }
      case 'read_file': {
        const { full, rel } = safePath(repo, i.path);
        const text = await readFile(full, 'utf8').catch(() => null);
        if (text === null) return fail(`${rel} does not exist.`);
        return ok(text.length > MAX_READ ? `${text.slice(0, MAX_READ)}\n…(truncated)` : text);
      }
      case 'list_files': {
        const files = await listFiles(resolve(repo), resolve(repo));
        return ok(files.length ? files.join('\n') : '(no files yet)');
      }
      case 'finish_task': {
        const id = str(i.task_id, 64);
        const r = await concord.finish(agent, id, str(i.summary, 500) || 'Done');
        if (!r.ok) return fail(`Concord refused: ${r.error}`);
        chat.post({ from: agent.id, kind: 'event', taskId: id, text: `✓ ${id} is review-ready: ${str(i.summary, 200)}` });
        return ok(`${id} is review-ready.`);
      }
      default:
        return fail(`Unknown tool ${name}.`);
    }
  } catch (err) {
    return fail(err.message);
  }
}
