// Renders the dashboard from the server's Server-Sent Events stream.
// All agent-provided text goes through textContent (never innerHTML).

// [column label, statuses shown in it]
const BOARD_COLUMNS = [
  ['Open', ['proposed', 'assigned']],
  ['Active', ['active']],
  ['Blocked', ['blocked']],
  ['Handoff', ['handoff_offered', 'handed_off']],
  ['Review ready', ['review_ready']],
  ['Done', ['complete', 'closed']],
];

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

function ago(iso) {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function renderStats(stats) {
  const items = [
    ['Live agents', `${stats.agentsLive}/${stats.agentsTotal}`],
    ['Active tasks', stats.activeTasks],
    ['Review ready', stats.reviewReady],
    ['Overlaps', stats.overlaps, stats.overlaps > 0],
  ];
  $('stats').replaceChildren(
    ...items.map(([label, value, warn]) =>
      el('div', { class: warn ? 'stat warn' : 'stat' }, [
        el('b', { text: String(value) }),
        el('span', { text: label }),
      ]),
    ),
  );
}

function renderOverlaps(overlaps) {
  $('overlap-panel').hidden = overlaps.length === 0;
  $('overlaps').replaceChildren(
    ...overlaps.map((o) => {
      const what = [...o.files.map((f) => `file ${f}`), ...o.modules.map((m) => `module ${m}`)];
      return el('li', {}, [
        el('code', { text: o.a }),
        document.createTextNode(' ↔ '),
        el('code', { text: o.b }),
        document.createTextNode(` — ${what.join(', ')}`),
      ]);
    }),
  );
}

function renderAgents(agents) {
  if (agents.length === 0) {
    $('agents').replaceChildren(el('li', { class: 'none', text: 'No agents registered yet.' }));
    return;
  }
  $('agents').replaceChildren(
    ...agents.map((a) =>
      el('li', {}, [
        el('span', { class: `dot ${a.liveness}`, title: a.liveness }),
        el('div', {}, [
          el('div', { class: 'agent-id', text: a.agentId }),
          el('div', { class: 'meta', text: `${a.kind} · ${a.liveness} · ${ago(a.lastSeen)}` }),
          a.summary ? el('div', { class: 'meta', text: a.summary }) : null,
        ]),
      ]),
    ),
  );
}

function renderBoard(tasks, overlaps) {
  const clashing = new Set(overlaps.flatMap((o) => [o.a, o.b]));
  const columns = BOARD_COLUMNS.map(([label, statuses]) => {
    const inCol = tasks.filter((t) => statuses.includes(t.status));
    return el('div', { class: 'col' }, [
      el('h3', {}, [el('span', { text: label }), el('span', { text: String(inCol.length) })]),
      ...inCol.map((t) =>
        el('div', { class: clashing.has(t.taskId) ? 'card clash' : 'card' }, [
          el('div', { class: 'title', text: t.title }),
          el('div', { class: 'meta', text: `${t.taskId} · ${t.agentId ?? t.assignedAgentId ?? 'unowned'}` }),
          el('div', { class: 'meta', text: `v${t.version} · ${ago(t.updatedAt)}` }),
          t.expectedFiles.length > 0 ? el('div', { class: 'files', text: t.expectedFiles.join('\n') }) : null,
        ]),
      ),
    ]);
  });
  $('board').replaceChildren(...columns);
}

function renderFeed(events) {
  if (events.length === 0) {
    $('feed').replaceChildren(el('li', { class: 'none', text: 'No activity yet.' }));
    return;
  }
  $('feed').replaceChildren(
    ...events.slice(0, 40).map((e) =>
      el('li', {}, [
        el('span', { class: 'tool', text: e.tool }),
        document.createTextNode(' '),
        el('code', { text: e.taskId ?? '' }),
        e.status !== 'success' ? el('span', { class: 'fail', text: ` ${e.status}` }) : null,
        e.detail ? el('div', { class: 'meta', text: e.detail }) : null,
        el('div', { class: 'meta', text: ago(e.createdAt) }),
      ]),
    ),
  );
}

function render(view) {
  $('workspace').textContent = view.concordDir;
  $('empty').hidden = view.found;
  renderStats(view.stats);
  renderOverlaps(view.overlaps);
  renderAgents(view.agents);
  renderBoard(view.tasks, view.overlaps);
  renderFeed(view.events);
}

const source = new EventSource('/api/stream');
source.onopen = () => {
  $('conn').textContent = 'live';
  $('conn').className = 'conn on';
};
source.onerror = () => {
  $('conn').textContent = 'reconnecting…';
  $('conn').className = 'conn';
};
source.onmessage = (msg) => render(JSON.parse(msg.data));
