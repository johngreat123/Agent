// Pure functions that turn Concord's on-disk artifacts into a dashboard view.
// Read-only: we never touch concord.db and never register as an agent.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const ACTIVE_STATUSES = new Set(['assigned', 'active', 'blocked', 'handoff_offered']);
export const STATUS_ORDER = [
  'proposed',
  'assigned',
  'active',
  'blocked',
  'handoff_offered',
  'handed_off',
  'review_ready',
  'complete',
  'closed',
];
const MAX_EVENTS = 100;

const str = (v, fallback = null) => (typeof v === 'string' ? v : fallback);
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

function normalizeTask(raw) {
  return {
    taskId: str(raw.task_id, '?'),
    title: str(raw.title, '(untitled)'),
    status: str(raw.status, 'unknown'),
    agentKind: str(raw.agent),
    agentId: str(raw.agent_id),
    assignedAgentId: str(raw.assigned_agent_id),
    version: typeof raw.version === 'number' ? raw.version : 0,
    updatedAt: str(raw.updated_at),
    branch: str(raw.branch),
    parentTaskId: str(raw.parent_task_id),
    modules: strList(raw.modules),
    expectedFiles: strList(raw.expected_files),
  };
}

function normalizeAgent(raw) {
  return {
    agentId: str(raw.agent_id, '?'),
    kind: str(raw.kind, 'unknown'),
    summary: str(raw.summary),
    status: str(raw.status, 'unknown'),
    liveness: str(raw.liveness, 'unknown'),
    lastSeen: str(raw.last_seen),
  };
}

/** Parse WORK_STATE.json text. Bad or missing input yields an empty state. */
export function parseWorkState(text) {
  if (!text) return { generatedAt: null, agents: [], tasks: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { generatedAt: null, agents: [], tasks: [], error: 'WORK_STATE.json is not valid JSON' };
  }
  if (data === null || typeof data !== 'object') return { generatedAt: null, agents: [], tasks: [] };
  const objects = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  return {
    generatedAt: str(data.generated_at),
    agents: objects(data.presence).map(normalizeAgent),
    tasks: objects(data.tasks).map(normalizeTask),
  };
}

/** Parse events.jsonl, newest first, skipping malformed lines. */
export function parseEvents(text, limit = MAX_EVENTS) {
  if (!text) return [];
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      events.push({
        taskId: str(e.task_id),
        tool: str(e.tool, '?'),
        status: str(e.status, '?'),
        detail: str(e.detail),
        createdAt: str(e.created_at),
      });
    } catch {
      // ignore a partially written last line
    }
  }
  return events.reverse().slice(0, limit);
}

const normPath = (p, caseInsensitive) => {
  const n = p.replace(/\\/g, '/').replace(/^\.\//, '');
  return caseInsensitive ? n.toLowerCase() : n;
};

/** Find pairs of active tasks that claim the same file or module. */
export function computeOverlaps(tasks, { caseInsensitive = process.platform === 'win32' } = {}) {
  const active = tasks.filter((t) => ACTIVE_STATUSES.has(t.status));
  const overlaps = [];
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      // A subtask and its parent are expected to share scope.
      if (a.parentTaskId === b.taskId || b.parentTaskId === a.taskId) continue;
      const bFiles = new Set(b.expectedFiles.map((f) => normPath(f, caseInsensitive)));
      const files = a.expectedFiles.filter((f) => bFiles.has(normPath(f, caseInsensitive)));
      const bModules = new Set(b.modules);
      const modules = a.modules.filter((m) => bModules.has(m));
      if (files.length === 0 && modules.length === 0) continue;
      overlaps.push({ a: a.taskId, b: b.taskId, files, modules });
    }
  }
  return overlaps;
}

/** Build the full view the browser renders. */
export function buildView(workStateText, eventsText) {
  const state = parseWorkState(workStateText);
  const byStatus = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0]));
  for (const t of state.tasks) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
  const overlaps = computeOverlaps(state.tasks);
  return {
    ...state,
    events: parseEvents(eventsText),
    overlaps,
    stats: {
      agentsLive: state.agents.filter((a) => a.liveness === 'live').length,
      agentsTotal: state.agents.length,
      activeTasks: state.tasks.filter((t) => ACTIVE_STATUSES.has(t.status)).length,
      reviewReady: byStatus.review_ready ?? 0,
      overlaps: overlaps.length,
      byStatus,
    },
  };
}

async function readOptional(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

export async function loadView(concordDir) {
  const [ws, ev] = await Promise.all([
    readOptional(join(concordDir, 'WORK_STATE.json')),
    readOptional(join(concordDir, 'events.jsonl')),
  ]);
  return { ...buildView(ws, ev), concordDir, found: ws !== '' };
}
