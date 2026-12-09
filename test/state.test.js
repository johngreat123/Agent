import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildView, computeOverlaps, parseEvents, parseWorkState } from '../lib/state.js';

const task = (id, status, files, extra = {}) => ({
  taskId: id,
  status,
  expectedFiles: files,
  modules: [],
  parentTaskId: null,
  ...extra,
});

test('detects two active tasks claiming the same file', () => {
  const overlaps = computeOverlaps([
    task('ui', 'active', ['src/ui/checkout.tsx']),
    task('api', 'active', ['src/api/x.ts', 'src/ui/checkout.tsx']),
  ]);
  assert.deepEqual(overlaps, [{ a: 'ui', b: 'api', files: ['src/ui/checkout.tsx'], modules: [] }]);
});

test('ignores finished tasks and parent/child pairs', () => {
  assert.equal(
    computeOverlaps([task('a', 'active', ['f.ts']), task('b', 'review_ready', ['f.ts'])]).length,
    0,
  );
  assert.equal(
    computeOverlaps([task('p', 'active', ['f.ts']), task('c', 'active', ['f.ts'], { parentTaskId: 'p' })]).length,
    0,
  );
});

test('matches Windows-style paths case-insensitively when asked', () => {
  const overlaps = computeOverlaps(
    [task('a', 'active', ['src\\UI\\A.ts']), task('b', 'active', ['./src/ui/a.ts'])],
    { caseInsensitive: true },
  );
  assert.equal(overlaps.length, 1);
});

test('tolerates missing or broken WORK_STATE.json', () => {
  assert.deepEqual(parseWorkState('').tasks, []);
  assert.ok(parseWorkState('{nope').error);
});

test('parses events newest first and skips a half-written line', () => {
  const text = '{"task_id":"a","tool":"claim_work","status":"success"}\n{"task_id":"b","tool":"fin';
  const events = parseEvents(text);
  assert.equal(events.length, 1);
  assert.equal(events[0].taskId, 'a');
});

test('buildView counts stats from real Concord field names', () => {
  const ws = JSON.stringify({
    generated_at: '2026-01-01T00:00:00Z',
    presence: [{ agent_id: 'x', kind: 'claude-code', liveness: 'live' }],
    tasks: [
      { task_id: 't1', title: 'A', status: 'active', expected_files: ['a.ts'], modules: [] },
      { task_id: 't2', title: 'B', status: 'review_ready', expected_files: [], modules: [] },
    ],
  });
  const view = buildView(ws, '');
  assert.equal(view.stats.agentsLive, 1);
  assert.equal(view.stats.activeTasks, 1);
  assert.equal(view.stats.reviewReady, 1);
});
