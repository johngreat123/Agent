// The team chat room: everything agents and the human say, plus short event
// lines ("claimed src/api/cart.ts"). Kept in memory and appended to
// <repo>/.watchtower/chat.jsonl so it survives a restart.
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_KEEP = 500;
export const KINDS = new Set(['chat', 'dm', 'event', 'error']);

export class ChatRoom extends EventEmitter {
  constructor(repo) {
    super();
    this.dir = repo ? join(repo, '.watchtower') : null;
    this.file = this.dir ? join(this.dir, 'chat.jsonl') : null;
    this.messages = [];
    this.seq = 0;
    if (this.file && existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        try {
          const m = JSON.parse(line);
          if (m && typeof m.text === 'string') this.messages.push(m);
        } catch {
          // skip a partial line
        }
      }
      this.messages = this.messages.slice(-MAX_KEEP);
      this.seq = this.messages.reduce((n, m) => Math.max(n, Number(m.id) || 0), 0);
    }
  }

  post({ from, text, to = null, kind = 'chat', taskId = null }) {
    const clean = String(text ?? '').trim().slice(0, 4000);
    if (!clean) return null;
    const msg = {
      id: ++this.seq,
      at: new Date().toISOString(),
      from: String(from),
      to: to ? String(to) : null,
      kind: KINDS.has(kind) ? kind : 'chat',
      taskId,
      text: clean,
    };
    this.messages.push(msg);
    if (this.messages.length > MAX_KEEP) this.messages.shift();
    if (this.file) {
      if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
      appendFileSync(this.file, `${JSON.stringify(msg)}\n`);
    }
    this.emit('message', msg);
    return msg;
  }

  recent(n = 40) {
    return this.messages.slice(-n);
  }

  /** Messages after `sinceId` that an agent should read: chat, its DMs, and mentions. */
  inboxFor(agentId, sinceId) {
    return this.messages.filter(
      (m) => m.id > sinceId && m.from !== agentId && (m.kind === 'chat' || (m.kind === 'dm' && m.to === agentId)),
    );
  }

  /** Does anything after `sinceId` mention @agentId or DM them? */
  mentions(agentId, sinceId) {
    const tag = new RegExp(`@${agentId}\\b`, 'i');
    return this.messages.some((m) => m.id > sinceId && m.from !== agentId && (tag.test(m.text) || (m.kind === 'dm' && m.to === agentId)));
  }
}
