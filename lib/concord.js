// Thin wrapper around the `concord` CLI. Every agent action is a REAL Concord
// tool call (start_work, update_work, transfer_work, finish_work) made as that agent.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// Strip the variables a host agent (Claude Code, Codex, Cursor…) sets, otherwise
// Concord binds every call to that session instead of the agent we act as.
function cleanEnv() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(CLAUDE|CODEX|CURSOR|GEMINI|COPILOT|AI_AGENT|CONCORD_AGENT)/i.test(k),
    ),
  );
  env.CONCORD_NO_UPDATE_CHECK = '1';
  env.CONCORD_TELEMETRY_DISABLED ??= '1';
  return env;
}

// Run Concord's JS entry with node directly: going through a shell (needed for
// concord.cmd on Windows) would split arguments that contain spaces.
export function findConcordCli() {
  if (process.env.CONCORD_CLI) return process.env.CONCORD_CLI;
  const root = spawnSync('npm root -g', { encoding: 'utf8', shell: true });
  const candidate = join(root.stdout.trim(), '@concord-ai', 'concord-mcp', 'dist', 'cli', 'index.js');
  return existsSync(candidate) ? candidate : null;
}

export class Concord {
  constructor(repo, cli = findConcordCli()) {
    if (!cli) throw new Error('Concord is not installed. Run: npm install -g @concord-ai/concord-mcp');
    this.repo = repo;
    this.cli = cli;
    this.env = cleanEnv();
    this.versions = new Map(); // task id -> last version seen (optimistic concurrency)
  }

  run(args, stdin) {
    return new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [this.cli, ...args], { cwd: this.repo, env: this.env });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => {
        let json = null;
        try {
          json = JSON.parse(out);
        } catch {
          // setup and some commands print text
        }
        if (json?.task_id && typeof json.version === 'number') this.versions.set(json.task_id, json.version);
        resolvePromise({ ok: code === 0, json, error: json?.error ?? err.trim() });
      });
      if (stdin !== undefined) child.stdin.end(stdin);
      else child.stdin.end();
    });
  }

  async setup() {
    if (!existsSync(this.repo)) mkdirSync(this.repo, { recursive: true });
    if (!existsSync(join(this.repo, '.git'))) spawnSync('git', ['init', '-q'], { cwd: this.repo });
    const r = await this.run(['setup', '--no-adapters', '--no-mcp']);
    if (!r.ok) throw new Error(`concord setup failed: ${r.error}`);
  }

  /** Call a workflow tool as an agent with a JSON argument object. */
  work(action, agent, args) {
    const extra = { ...args };
    if ((action === 'finish' || action === 'transfer') && extra.task_id && extra.expected_version === undefined) {
      const v = this.versions.get(extra.task_id);
      if (v !== undefined) extra.expected_version = v;
    }
    return this.run(['work', action, '--agent', agent.id, '--kind', agent.kind, '--json', '-'], JSON.stringify(extra));
  }

  start(agent, taskId, title, files) {
    return this.work('start', agent, { task_id: taskId, title, expected_files: files });
  }

  record(agent, taskId, kind, content) {
    return this.work('update', agent, { task_id: taskId, kind, content });
  }

  /** Direct agent-to-agent message through Concord's own messaging (with receipts). */
  message(agent, to, content, taskId) {
    const args = { operation: 'prompt', to_agent_id: to, content, idempotency_key: `${agent.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
    if (taskId) args.task_id = taskId;
    return this.work('update', agent, args);
  }

  release(agent, taskId) {
    return this.work('transfer', agent, { task_id: taskId, action: 'release' });
  }

  finish(agent, taskId, summary) {
    return this.work('finish', agent, { task_id: taskId, outcome: 'review_ready', what_changed: summary });
  }
}
