import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ChatRoom } from '../lib/chat.js';
import { TEAM } from '../lib/agents.js';
import { Team } from '../lib/team.js';
import { TOOL_DEFS, runTool, safePath } from '../lib/tools.js';

const backend = TEAM.find((a) => a.id === 'backend');

function workspace(tasks = []) {
  const repo = mkdtempSync(join(tmpdir(), 'wt-'));
  mkdirSync(join(repo, '.concord'));
  writeFileSync(join(repo, '.concord', 'WORK_STATE.json'), JSON.stringify({ presence: [], tasks }));
  return repo;
}

/** Records calls instead of running the real Concord CLI. */
function fakeConcord() {
  const calls = [];
  const ok = (json = {}) => ({ ok: true, json });
  return {
    calls,
    setup: async () => {},
    start: async (a, id, title, files) => (calls.push(['start', a.id, id, files]), ok({ task_id: id, version: 1, overlaps: [] })),
    record: async (a, id, kind) => (calls.push(['record', a.id, id, kind]), ok()),
    message: async (a, to) => (calls.push(['message', a.id, to]), ok({ receipt: { ticks: '✓' } })),
    release: async (a, id) => (calls.push(['release', a.id, id]), ok()),
    finish: async (a, id) => (calls.push(['finish', a.id, id]), ok()),
  };
}

test('safePath keeps agents inside the workspace and out of tool folders', () => {
  const repo = workspace();
  assert.equal(safePath(repo, 'src\\api\\a.js').rel, 'src/api/a.js');
  assert.throws(() => safePath(repo, '../outside.txt'), /outside/);
  assert.throws(() => safePath(repo, '.concord/concord.db'), /managed/);
  assert.throws(() => safePath(repo, '.git/config'), /managed/);
});

test('write_file refuses files the agent has not claimed', async () => {
  const repo = workspace([{ task_id: 'ui', status: 'active', agent_id: 'frontend', expected_files: ['src/ui/a.html'], modules: [] }]);
  const ctx = { repo, chat: new ChatRoom(null), concord: fakeConcord() };
  const r = await runTool(ctx, backend, 'write_file', { path: 'src/ui/a.html', content: 'x' });
  assert.equal(r.isError, true);
  assert.match(r.text, /not claimed/);
  assert.equal(existsSync(join(repo, 'src/ui/a.html')), false);
});

test('write_file writes a claimed file and refuses one under an overlap', async () => {
  const repo = workspace([
    { task_id: 'api', status: 'active', agent_id: 'backend', expected_files: ['src/api/a.js', 'src/shared.js'], modules: [] },
    { task_id: 'ui', status: 'active', agent_id: 'frontend', expected_files: ['src/shared.js'], modules: [] },
  ]);
  const ctx = { repo, chat: new ChatRoom(null), concord: fakeConcord() };
  assert.equal((await runTool(ctx, backend, 'write_file', { path: 'src/api/a.js', content: 'ok' })).isError, false);
  assert.equal(readFileSync(join(repo, 'src/api/a.js'), 'utf8'), 'ok');
  const clash = await runTool(ctx, backend, 'write_file', { path: 'src/shared.js', content: 'no' });
  assert.match(clash.text, /also claimed by ui/);
});

test('message_agent goes through Concord and shows in chat as a direct message', async () => {
  const chat = new ChatRoom(null);
  const ctx = { repo: workspace(), chat, concord: fakeConcord() };
  const r = await runTool(ctx, backend, 'message_agent', { to: 'frontend', text: 'can you add the fetch?' });
  assert.equal(r.isError, false);
  assert.deepEqual(ctx.concord.calls[0], ['message', 'backend', 'frontend']);
  assert.equal(chat.recent(1)[0].kind, 'dm');
  assert.equal((await runTool(ctx, backend, 'message_agent', { to: 'backend', text: 'me' })).isError, true);
});

test('every tool schema is strict', () => {
  for (const t of TOOL_DEFS) {
    assert.equal(t.strict, true);
    assert.equal(t.input_schema.additionalProperties, false);
  }
});

test('chat mentions and inbox', () => {
  const chat = new ChatRoom(null);
  chat.post({ from: 'you', text: 'hey @qa can you check this' });
  chat.post({ from: 'lead', kind: 'dm', to: 'backend', text: 'private' });
  assert.equal(chat.mentions('qa', 0), true);
  assert.equal(chat.mentions('frontend', 0), false);
  assert.equal(chat.inboxFor('backend', 0).length, 2);
  assert.equal(chat.inboxFor('frontend', 0).length, 1);
});

test('an AI turn runs the tool loop with a (fake) Claude client and counts usage', async () => {
  const replies = [
    { stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: 'tool_use', id: 't1', name: 'post_chat', input: { text: 'Hi team' } }] },
    { stop_reason: 'end_turn', usage: { input_tokens: 120, output_tokens: 5 }, content: [{ type: 'text', text: 'done' }] },
  ];
  const requests = [];
  const client = { beta: { messages: { create: async (req) => (requests.push(structuredClone(req)), replies.shift()) } } };
  const chat = new ChatRoom(null);
  const team = new Team({ repo: workspace(), chat, concord: fakeConcord(), client });
  const used = await team.aiTurn(TEAM[0]);
  assert.equal(used, 1);
  assert.equal(chat.recent(1)[0].text, 'Hi team');
  assert.equal(team.usage.input, 220);
  assert.equal(requests[0].model, 'claude-opus-5-5');
  assert.equal(requests[1].messages.at(-1).content[0].type, 'tool_result');
});

test('a refusal stops the turn and is reported in chat', async () => {
  const client = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', usage: {}, content: [] }) } } };
  const chat = new ChatRoom(null);
  const team = new Team({ repo: workspace(), chat, concord: fakeConcord(), client });
  assert.equal(await team.aiTurn(TEAM[1]), 0);
  assert.equal(chat.recent(1)[0].kind, 'error');
});

test('the scripted demo runs end to end through the tools', async () => {
  const repo = workspace();
  const chat = new ChatRoom(null);
  const concord = fakeConcord();
  const team = new Team({ repo, chat, concord, demoDelayMs: 0 });
  // write_file needs real claims: keep WORK_STATE.json in step with fake starts
  const claims = [];
  concord.start = async (a, id, title, files) => {
    claims.push({ task_id: id, status: 'active', agent_id: a.id, expected_files: files, modules: [] });
    writeFileSync(join(repo, '.concord', 'WORK_STATE.json'), JSON.stringify({ presence: [], tasks: claims.filter((c) => !c.released) }));
    return { ok: true, json: { task_id: id, version: 1, overlaps: [] } };
  };
  concord.release = async (a, id) => {
    for (const c of claims) if (c.task_id === id) c.released = true;
    writeFileSync(join(repo, '.concord', 'WORK_STATE.json'), JSON.stringify({ presence: [], tasks: claims.filter((c) => !c.released) }));
    return { ok: true, json: {} };
  };
  await team.runDemo();
  assert.ok(existsSync(join(repo, 'src/api/discount.js')));
  assert.ok(existsSync(join(repo, 'src/ui/checkout.html')));
  assert.ok(existsSync(join(repo, 'test/discount.test.js')));
  assert.equal(chat.messages.filter((m) => m.kind === 'error').length, 0);
});
