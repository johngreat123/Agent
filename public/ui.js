// Rendering helpers. Agent-written text is only ever set with textContent.

export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

export function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Text with @mentions highlighted, built from text nodes (safe). */
export function withMentions(text) {
  const frag = document.createDocumentFragment();
  for (const part of String(text).split(/(@[a-z][\w-]*)/gi)) {
    if (!part) continue;
    frag.append(/^@/.test(part) ? el('span', { class: 'mention', text: part }) : document.createTextNode(part));
  }
  return frag;
}

export function avatar(agent, small = false, state = null) {
  const initial = agent ? agent.name[0] : '?';
  return el('div', { class: `avatar${small ? ' small' : ''}`, style: `background:${agent?.color ?? '#6b7280'}`, 'aria-hidden': 'true' }, [
    document.createTextNode(initial),
    state ? el('span', { class: `st ${state}` }) : null,
  ]);
}

const STATE_LABEL = { idle: 'idle', thinking: 'thinking…', acting: 'working…' };

export function renderAgents(agents, onPick) {
  $('agents').replaceChildren(
    ...agents.map((a) => {
      const li = el('li', { title: `Mention @${a.id}` }, [
        avatar(a, false, a.state),
        el('div', { class: 'who' }, [el('b', { text: a.name }), el('span', { text: `${a.role} · @${a.id} · ${STATE_LABEL[a.state] ?? a.state}` })]),
      ]);
      li.addEventListener('click', () => onPick(a.id));
      return li;
    }),
  );
}

export function messageNode(m, agents) {
  const byId = (id) => agents.find((a) => a.id === id);
  if (m.kind === 'event' || m.kind === 'error') {
    const agent = byId(m.from);
    const who = m.from === 'concord' ? 'Concord' : agent ? agent.name : m.from;
    const warn = m.text.startsWith('⚠');
    return el('li', { class: `event${m.kind === 'error' ? ' error' : warn ? ' warn' : ''}`, title: m.at }, [
      document.createTextNode(m.kind === 'error' ? m.text : `${who} ${m.text}`),
    ]);
  }
  const me = m.from === 'you';
  const agent = byId(m.from);
  const name = me ? 'You' : agent ? agent.name : m.from;
  const meta = el('div', { class: 'meta' }, [
    el('b', { text: name }),
    document.createTextNode(` · ${clock(m.at)}`),
    m.kind === 'dm' ? el('span', { class: 'tag', text: `direct → @${m.to} via Concord` }) : null,
  ]);
  return el('li', { class: `msg${me ? ' me' : ''}${m.kind === 'dm' ? ' dm' : ''}` }, [
    me ? el('div', { class: 'avatar small', style: 'background:var(--me)', text: 'Y' }) : avatar(agent, true),
    el('div', {}, [meta, el('div', { class: 'bubble' }, [withMentions(m.text)])]),
  ]);
}

export function renderStats(stats, usage) {
  const items = [
    ['Live agents', `${stats.agentsLive}/${stats.agentsTotal}`],
    ['Active tasks', stats.activeTasks],
    ['Review ready', stats.reviewReady],
    ['Overlaps', stats.overlaps, stats.overlaps > 0],
  ];
  $('stats').replaceChildren(...items.map(([label, value, warn]) => el('div', { class: `stat${warn ? ' warn' : ''}` }, [el('b', { text: String(value) }), el('span', { text: label })])));
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  $('usage').textContent = `${tokens.toLocaleString()} tokens · ≈ $${usage.cost.toFixed(2)}`;
}

export function renderOverlaps(overlaps) {
  $('overlap-panel').hidden = overlaps.length === 0;
  $('overlaps').replaceChildren(
    ...overlaps.map((o) => el('li', {}, [el('code', { text: o.a }), document.createTextNode(' ↔ '), el('code', { text: o.b }), document.createTextNode(` — ${[...o.files, ...o.modules].join(', ')}`)])),
  );
}

const GROUPS = [
  ['Active', ['assigned', 'active', 'blocked', 'handoff_offered']],
  ['Review ready', ['review_ready']],
  ['Done', ['complete', 'closed', 'handed_off']],
  ['Released', ['proposed']],
];

export function renderBoard(tasks, overlaps, agents) {
  if (tasks.length === 0) {
    $('board').replaceChildren(el('p', { class: 'none', text: 'No tasks yet. Start the team to see claims appear here.' }));
    return;
  }
  const clashing = new Set(overlaps.flatMap((o) => [o.a, o.b]));
  const color = (id) => agents.find((a) => a.id === id)?.color;
  const groups = GROUPS.map(([label, statuses]) => {
    const list = tasks.filter((t) => statuses.includes(t.status));
    if (list.length === 0) return null;
    return el('div', { class: 'group' }, [
      el('h3', {}, [el('span', { text: label }), el('span', { text: String(list.length) })]),
      ...list.map((t) => el('div', { class: `card${clashing.has(t.taskId) ? ' clash' : ''}`, style: color(t.agentId) ? `--c:${color(t.agentId)}` : null }, [
        el('div', { class: 't', text: t.title }),
        el('div', { class: 'm', text: `${t.taskId} · @${t.agentId ?? 'unowned'} · ${ago(t.updatedAt)}` }),
        t.expectedFiles.length ? el('div', { class: 'f', text: t.expectedFiles.join('  ') }) : null,
      ])),
    ]);
  });
  $('board').replaceChildren(...groups.filter(Boolean));
}
