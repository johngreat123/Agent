// Live studio: state from the server's event stream, actions through small JSON POSTs.
import { $, el, messageNode, renderAgents, renderBoard, renderOverlaps, renderStats } from './ui.js';

const store = { work: null, team: null, chat: [], credentials: false, mode: 'ai' };

async function post(path, data) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `Request failed (${res.status})`);
  return out;
}

function notice(text) {
  $('notice').hidden = !text;
  $('notice').textContent = text ?? '';
}

/* ---------- Chat ---------- */
function nearBottom() {
  const box = $('messages');
  return box.scrollHeight - box.scrollTop - box.clientHeight < 120;
}

function renderChat() {
  const agents = store.team?.agents ?? [];
  if (store.chat.length === 0) {
    $('messages').replaceChildren(el('li', { class: 'empty', text: 'Give the team a goal above. Their conversation, claims and Concord warnings appear here, and you can jump in at any time.' }));
    return;
  }
  $('messages').replaceChildren(...store.chat.map((m) => messageNode(m, agents)));
  $('messages').scrollTop = $('messages').scrollHeight;
}

function addMessage(m) {
  if (store.chat.some((x) => x.id === m.id)) return;
  const stick = nearBottom();
  if (store.chat.length === 0) $('messages').replaceChildren();
  store.chat.push(m);
  $('messages').append(messageNode(m, store.team?.agents ?? []));
  if (stick || m.from === 'you') $('messages').scrollTop = $('messages').scrollHeight;
}

function renderTyping() {
  const busy = (store.team?.agents ?? []).filter((a) => a.state !== 'idle');
  $('typing').replaceChildren(
    ...(busy.length ? [document.createTextNode(`${busy.map((a) => a.name).join(', ')} ${busy.length > 1 ? 'are' : 'is'} ${busy.some((a) => a.state === 'acting') ? 'working' : 'thinking'} `), el('i'), el('i'), el('i')] : []),
  );
}

/* ---------- Team + work ---------- */
function renderTeam() {
  const t = store.team;
  if (!t) return;
  renderAgents(t.agents, (id) => {
    const box = $('say');
    box.value = `${box.value.trim()} @${id} `.trimStart();
    box.focus();
  });
  $('status').textContent = t.status === 'running' ? `working · turn ${t.turns}` : t.status;
  $('status').className = `pill ${t.status}`;
  $('mode').textContent = store.credentials ? `${t.model}` : 'demo only';
  $('start').hidden = t.status !== 'idle';
  $('stop').hidden = t.status === 'idle';
  $('stop').disabled = t.status === 'stopping';
  $('goal').disabled = t.status !== 'idle';
  if (store.work) renderStats(store.work.stats, t.usage);
  renderTyping();
}

function renderWork() {
  const w = store.work;
  if (!w) return;
  renderStats(w.stats, store.team?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  renderOverlaps(w.overlaps);
  renderBoard(w.tasks, w.overlaps, store.team?.agents ?? []);
}

function setMode(mode) {
  store.mode = mode;
  for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  notice(mode === 'ai' && !store.credentials ? 'No Claude credentials found: run "ant auth login" (or set ANTHROPIC_API_KEY) and restart the server to use real AI agents. Demo mode works now.' : null);
}

/* ---------- Events ---------- */
const source = new EventSource('/api/stream');
source.addEventListener('init', (e) => {
  const s = JSON.parse(e.data);
  Object.assign(store, { work: s.work, team: s.team, chat: s.chat, credentials: s.credentials });
  $('workspace').textContent = s.repo;
  $('workspace').title = s.repo;
  setMode(s.credentials ? store.mode : 'demo');
  for (const b of document.querySelectorAll('.seg button[data-mode="ai"]')) b.disabled = !s.credentials;
  renderTeam();
  renderWork();
  renderChat();
});
source.addEventListener('chat', (e) => addMessage(JSON.parse(e.data)));
source.addEventListener('team', (e) => {
  store.team = JSON.parse(e.data);
  renderTeam();
});
source.addEventListener('work', (e) => {
  store.work = JSON.parse(e.data);
  renderWork();
});
source.onopen = () => $('conn').classList.add('on');
source.onerror = () => $('conn').classList.remove('on');

for (const b of document.querySelectorAll('.seg button')) b.addEventListener('click', () => setMode(b.dataset.mode));

$('goal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await post('/api/team/start', { goal: $('goal').value, mode: store.mode });
    notice(null);
  } catch (err) {
    notice(err.message);
  }
});
$('stop').addEventListener('click', () => post('/api/team/stop', {}).catch((err) => notice(err.message)));

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('say').value.trim();
  if (!text) return;
  $('say').value = '';
  try {
    await post('/api/chat', { text });
  } catch (err) {
    notice(err.message);
    $('say').value = text;
  }
});
$('say').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});
