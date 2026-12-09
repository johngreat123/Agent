#!/usr/bin/env node
// Plays out a multi-agent workflow against a REAL Concord workspace, so the
// dashboard has something to show. Every step is a real Concord tool call
// (start_work, update_work, transfer_work, finish_work) made through the
// `concord work` CLI. Only the agents' decisions are scripted.
//
// Usage: node scripts/simulate.mjs [repoDir] [--fast]
//   CONCORD_CLI=path/to/dist/cli/index.js to use a local Concord build.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
const fast = args.includes('--fast');
const repo = resolve(args.find((a) => !a.startsWith('--')) ?? 'demo-workspace');
const STEP_MS = fast ? 0 : 2500;

// Run each fake agent with a clean identity: strip the variables a host agent
// (Claude Code, Codex, Cursor…) sets, or Concord binds every call to that session.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !/^(CLAUDE|CODEX|CURSOR|GEMINI|COPILOT|AI_AGENT|CONCORD_AGENT)/i.test(k),
  ),
);
env.CONCORD_NO_UPDATE_CHECK = '1';
env.CONCORD_TELEMETRY_DISABLED ??= '1';

// Find Concord's JS entry point so we can run it with node directly. Going
// through a shell (needed for concord.cmd on Windows) splits arguments that
// contain spaces, which breaks task titles and update text.
function findConcordCli() {
  if (process.env.CONCORD_CLI) return process.env.CONCORD_CLI;
  const root = spawnSync('npm root -g', { encoding: 'utf8', shell: true });
  const candidate = join(root.stdout.trim(), '@concord-ai', 'concord-mcp', 'dist', 'cli', 'index.js');
  return existsSync(candidate) ? candidate : null;
}
const CONCORD_CLI = findConcordCli();

function concord(cliArgs) {
  const result = CONCORD_CLI
    ? spawnSync(process.execPath, [CONCORD_CLI, ...cliArgs], { cwd: repo, env, encoding: 'utf8' })
    : spawnSync('concord', cliArgs, { cwd: repo, env, encoding: 'utf8' });
  if (result.error) throw new Error(`Could not run concord: ${result.error.message}. Install it or set CONCORD_CLI.`);
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    // setup prints text, not JSON
  }
  return { ok: result.status === 0, json, stderr: result.stderr.trim() };
}

// Concord uses optimistic concurrency: transfer/finish must name the task
// version the agent last saw, so a stale agent cannot overwrite newer work.
const versions = new Map();

async function step(who, say, cliArgs) {
  const [action] = cliArgs;
  const taskId = cliArgs[cliArgs.indexOf('--task') + 1];
  const extra =
    (action === 'finish' || action === 'transfer') && versions.has(taskId)
      ? ['--expected-version', String(versions.get(taskId))]
      : [];
  const r = concord(['work', ...cliArgs, ...extra, '--agent', who.id, '--kind', who.kind]);
  if (r.json?.task_id && typeof r.json.version === 'number') versions.set(r.json.task_id, r.json.version);
  const mark = r.ok ? '✓' : '✗';
  console.log(`${mark} [${who.id}] ${say}`);
  if (!r.ok) console.log(`    ${r.json?.error ?? r.stderr}`);
  for (const o of r.json?.overlaps ?? []) console.log(`    ⚠ overlap with ${o.task_id}: ${o.reasons.join('; ')}`);
  await sleep(STEP_MS);
  return r.json;
}

const lead = { id: 'claude-lead', kind: 'claude-code' };
const ui = { id: 'claude-ui', kind: 'claude-code' };
const api = { id: 'copilot-api', kind: 'copilot' };
const qa = { id: 'gemini-qa', kind: 'gemini' };

async function main() {
  if (!existsSync(repo)) mkdirSync(repo, { recursive: true });
  if (!existsSync(resolve(repo, '.git'))) spawnSync('git', ['init', '-q'], { cwd: repo });
  const setup = concord(['setup', '--no-adapters', '--no-mcp']);
  if (!setup.ok) throw new Error(`concord setup failed: ${setup.stderr}`);
  console.log(`Workspace: ${repo}\nOpen the dashboard with: npm start -- "${repo}"\n`);
  await sleep(STEP_MS);

  // Real-world scenario: a small shop needs a "discount codes" feature shipped today.
  await step(lead, 'plans the feature and claims the spec', [
    'start', '--task', 'discount-spec', '--title', 'Write discount-code spec',
    '--files', 'docs/discounts.md',
  ]);
  await step(lead, 'records a decision', [
    'update', '--task', 'discount-spec', '--type', 'decision',
    '--content', 'Codes are percent-only, max 50%, one per order. API: POST /api/cart/discount',
  ]);
  await step(lead, 'marks the spec review-ready', [
    'finish', '--task', 'discount-spec', '--outcome', 'review_ready',
    '--summary', 'Spec for percent discount codes',
  ]);

  await step(ui, 'claims the checkout UI', [
    'start', '--task', 'discount-ui', '--title', 'Discount field on checkout page',
    '--files', 'src/ui/checkout.tsx,src/ui/checkout.css',
  ]);
  await step(api, 'claims the API, but also lists checkout.tsx (overlap!)', [
    'start', '--task', 'discount-api', '--title', 'Discount validation endpoint',
    '--files', 'src/api/discount.ts,src/ui/checkout.tsx',
  ]);
  await step(api, 'asks about the overlap instead of editing', [
    'update', '--task', 'discount-api', '--type', 'question',
    '--content', 'claude-ui owns checkout.tsx. I will only touch src/api and expose the contract. OK?',
  ]);
  await step(api, 'releases the over-broad claim', ['transfer', '--task', 'discount-api', '--action', 'release']);
  await step(api, 'reclaims with a narrower scope (overlap resolved)', [
    'start', '--task', 'discount-api-v2', '--title', 'Discount validation endpoint',
    '--files', 'src/api/discount.ts,src/api/cart.ts',
  ]);

  await step(qa, 'claims the tests', [
    'start', '--task', 'discount-tests', '--title', 'Tests for discount codes',
    '--files', 'test/discount.test.ts',
  ]);
  await step(api, 'reports progress', [
    'update', '--task', 'discount-api-v2', '--type', 'progress',
    '--content', 'Endpoint done; rejects codes over 50% and expired codes',
  ]);
  await step(api, 'finishes the API for review', [
    'finish', '--task', 'discount-api-v2', '--outcome', 'review_ready',
    '--summary', 'POST /api/cart/discount with validation',
  ]);
  await step(ui, 'finishes the UI for review', [
    'finish', '--task', 'discount-ui', '--outcome', 'review_ready',
    '--summary', 'Discount input + error states on checkout',
  ]);
  await step(qa, 'flags a blocker', [
    'update', '--task', 'discount-tests', '--type', 'blocker',
    '--content', 'Need a seeded expired code in the test DB',
  ]);

  console.log('\nDone. Keep the dashboard open: agents fade from "live" to "idle" as they go quiet.');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
