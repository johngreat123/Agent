// Runs the agent team: decides whose turn it is, runs that agent (a Claude tool
// loop, or the scripted demo), and tracks status and token cost for the UI.
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

import { TEAM, agentById, systemPrompt } from './agents.js';
import { DEMO_STEPS, demoReply } from './demo.js';
import { ACTIVE_STATUSES, loadView } from './state.js';
import { TOOL_DEFS, runTool } from './tools.js';

// $ per million tokens: [input, output, cache read]. Cache writes cost 1.25x input.
const PRICES = {
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
};
const MAX_STEPS_PER_TURN = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True when the Anthropic SDK can find credentials (key, token, or `ant auth login` profile). */
export function hasCredentials(env = process.env) {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE) return true;
  const base = env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return existsSync(join(base, 'anthropic'));
}

function boardText(view) {
  if (view.tasks.length === 0) return '(no tasks yet)';
  const lines = view.tasks.map((t) => `- ${t.taskId} [${t.status}] owner=@${t.agentId ?? '-'} files=${t.expectedFiles.join(', ') || '-'} — ${t.title}`);
  for (const o of view.overlaps) lines.push(`⚠ OVERLAP ${o.a} ↔ ${o.b}: ${[...o.files, ...o.modules].join(', ')}`);
  return lines.join('\n');
}

function chatText(messages) {
  return messages.map((m) => {
    const who = m.from === 'you' ? '@you (human)' : `@${m.from}`;
    if (m.kind === 'dm') return `${who} → @${m.to} (direct): ${m.text}`;
    if (m.kind === 'event') return `  · ${who} ${m.text}`;
    return `${who}: ${m.text}`;
  }).join('\n') || '(nothing yet)';
}

export class Team extends EventEmitter {
  constructor({ repo, concord, chat, client = null, model = 'claude-opus-5-5', effort = 'medium', maxTurns = 20, demoDelayMs = 1800 }) {
    super();
    Object.assign(this, { repo, concord, chat, client, model, effort, maxTurns, demoDelayMs });
    this.concordDir = join(repo, '.concord');
    this.status = 'idle';
    this.mode = null;
    this.goal = '';
    this.turns = 0;
    this.stopRequested = false;
    this.agentState = Object.fromEntries(TEAM.map((a) => [a.id, 'idle']));
    this.lastRead = Object.fromEntries(TEAM.map((a) => [a.id, 0]));
    this.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
  }

  snapshot() {
    const [pi, po, pc] = PRICES[this.model] ?? [0, 0, 0];
    const u = this.usage;
    const cost = (u.input * pi + u.cacheWrite * pi * 1.25 + u.cacheRead * pc + u.output * po) / 1e6;
    return { status: this.status, mode: this.mode, goal: this.goal, turns: this.turns, maxTurns: this.maxTurns, model: this.model,
      agents: TEAM.map((a) => ({ ...a, state: this.agentState[a.id] })), usage: { ...u, cost: Math.round(cost * 10000) / 10000 } };
  }

  setAgent(id, state) {
    this.agentState[id] = state;
    this.emit('change');
  }

  /** Start the team on a goal. mode: 'ai' (Claude agents) or 'demo' (scripted). */
  start(goal, mode) {
    if (this.status !== 'idle') throw new Error('The team is already working. Stop it first.');
    const clean = String(goal ?? '').trim().slice(0, 1000);
    if (!clean) throw new Error('Describe what the team should build.');
    if (mode === 'ai' && !this.client) throw new Error('No Claude credentials found. Run "ant auth login" or set ANTHROPIC_API_KEY, then restart.');
    this.goal = clean;
    this.mode = mode;
    this.turns = 0;
    this.chat.post({ from: 'you', text: `Goal: ${clean}` });
    this.loop(mode === 'demo' ? () => this.runDemo() : () => this.runAi(this.maxTurns));
  }

  stop() {
    if (this.status === 'running') {
      this.stopRequested = true;
      this.status = 'stopping';
      this.emit('change');
    }
  }

  /** The human typed in chat. Agents read it on their next turn; an idle AI team wakes up to answer. */
  humanSays(text) {
    const msg = this.chat.post({ from: 'you', text });
    if (!msg) throw new Error('Type a message first.');
    if (this.status !== 'idle') return msg;
    if (this.mode === 'demo' || !this.client) {
      const reply = demoReply(text);
      setTimeout(() => this.chat.post({ from: reply.from, text: reply.text }), 600);
    } else {
      this.loop(() => this.runAi(Math.min(6, this.maxTurns)));
    }
    return msg;
  }

  loop(fn) {
    this.status = 'running';
    this.stopRequested = false;
    this.emit('change');
    fn()
      .catch((err) => this.chat.post({ from: 'system', kind: 'error', text: err.message }))
      .finally(() => {
        for (const a of TEAM) this.agentState[a.id] = 'idle';
        this.status = 'idle';
        this.emit('change');
      });
  }

  async runDemo() {
    await this.concord.setup();
    for (const step of DEMO_STEPS) {
      if (this.stopRequested) break;
      const agent = agentById(step.agent);
      this.setAgent(agent.id, 'thinking');
      await sleep(this.demoDelayMs);
      this.setAgent(agent.id, 'acting');
      await runTool(this, agent, step.tool, step.input);
      this.turns += 1;
      this.setAgent(agent.id, 'idle');
    }
  }

  /** Whose turn next: anyone @mentioned or DMed first, then whoever has unread chat or open work. */
  async pickNext(order) {
    const view = await loadView(this.concordDir);
    const open = new Set(view.tasks.filter((t) => ACTIVE_STATUSES.has(t.status)).map((t) => t.agentId));
    const mentioned = order.find((a) => this.chat.mentions(a.id, this.lastRead[a.id]));
    if (mentioned) return mentioned;
    return order.find((a) => this.chat.inboxFor(a.id, this.lastRead[a.id]).length > 0 || open.has(a.id)) ?? null;
  }

  async runAi(budget) {
    await this.concord.setup();
    let order = [...TEAM];
    let quiet = 0;
    for (let n = 0; n < budget && !this.stopRequested; n += 1) {
      const agent = await this.pickNext(order);
      if (!agent) break;
      order = [...order.filter((a) => a !== agent), agent]; // round-robin fairness
      const acted = await this.aiTurn(agent);
      this.turns += 1;
      quiet = acted ? 0 : quiet + 1;
      if (quiet >= TEAM.length) break; // a full round with nobody doing anything
    }
  }

  /** One agent turn: a Claude tool loop with that agent's tools. Returns how many tools it used. */
  async aiTurn(agent) {
    const view = await loadView(this.concordDir);
    const fresh = this.chat.inboxFor(agent.id, this.lastRead[agent.id]);
    this.lastRead[agent.id] = this.chat.seq;
    const prompt = `Project goal: ${this.goal || '(no goal yet — ask @you)'}\n\nConcord work board:\n${boardText(view)}\n\n` +
      `Recent team chat (oldest first):\n${chatText(this.chat.recent(40))}\n\n` +
      `New since your last turn: ${fresh.length ? fresh.length + ' message(s) above are new to you.' : 'nothing new.'}\n\n` +
      `It is your turn, @${agent.id}. Take the next useful steps for your role, then stop.`;
    const messages = [{ role: 'user', content: prompt }];
    const system = [{ type: 'text', text: systemPrompt(agent), cache_control: { type: 'ephemeral' } }];
    let used = 0;
    this.setAgent(agent.id, 'thinking');
    try {
      for (let step = 0; step < MAX_STEPS_PER_TURN && !this.stopRequested; step += 1) {
        const res = await this.client.beta.messages.create({
          model: this.model, max_tokens: 16000, system, tools: TOOL_DEFS, messages,
          output_config: { effort: this.effort }, cache_control: { type: 'ephemeral' },
          betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        });
        this.addUsage(res.usage);
        if (res.stop_reason === 'refusal') {
          this.chat.post({ from: 'system', kind: 'error', text: `@${agent.id}'s request was declined by the model's safety checks.` });
          break;
        }
        messages.push({ role: 'assistant', content: res.content });
        if (res.stop_reason === 'pause_turn') continue;
        const calls = res.content.filter((b) => b.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || calls.length === 0) break;
        this.setAgent(agent.id, 'acting');
        const results = [];
        for (const call of calls) {
          const r = await runTool(this, agent, call.name, call.input);
          used += 1;
          results.push({ type: 'tool_result', tool_use_id: call.id, content: r.text, is_error: r.isError });
        }
        messages.push({ role: 'user', content: results });
        this.setAgent(agent.id, 'thinking');
      }
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new Error('Claude rejected the credentials. Run "ant auth login" or check ANTHROPIC_API_KEY.');
      if (err instanceof Anthropic.RateLimitError) throw new Error('Rate limited by the Claude API. Wait a minute and try again.');
      if (err instanceof Anthropic.APIError) throw new Error(`Claude API error ${err.status ?? ''}: ${err.message}`);
      throw err;
    } finally {
      this.lastRead[agent.id] = this.chat.seq; // don't re-trigger on our own messages
      this.setAgent(agent.id, 'idle');
    }
    return used;
  }

  addUsage(u) {
    if (!u) return;
    this.usage.input += u.input_tokens ?? 0;
    this.usage.output += u.output_tokens ?? 0;
    this.usage.cacheRead += u.cache_read_input_tokens ?? 0;
    this.usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
    this.usage.calls += 1;
    this.emit('change');
  }
}
