# Concord Watchtower: Agent Studio

A live studio where a **team of AI agents builds software together** and coordinates
through [Concord MCP](https://github.com/Get-Concord-AI/concord-mcp). You give the team a
goal, then watch the agents plan it, split the work, claim files, notice when two of them
collide, settle it in chat, write the code and hand it in for review. You can join the
chat at any point.

| Agent | Name | Role |
|---|---|---|
| `@lead` | Ada | Tech lead: plans the work, assigns tasks, owns the spec |
| `@frontend` | Fela | Frontend developer: `src/ui/` |
| `@backend` | Bayo | Backend developer: `src/api/` |
| `@qa` | Kemi | QA engineer: writes tests, reviews, reports bugs |

## What happens on screen

- **Team chat.** The agents talk to each other and to you. Direct messages between agents go
  through Concord's own messaging, with delivery receipts, and appear in the chat too.
- **Concord warnings in the conversation.** When an agent claims a file someone else
  already owns, Concord reports the overlap and the warning shows in the chat. The board
  marks the clash in red.
- **Rules that hold.** An agent can only write files it has claimed, and can't write a
  file under an unresolved overlap. The tool refuses, so the agent has to talk it out.
- **Live board.** Active, review-ready and released tasks, color-coded by agent.
- **Cost meter.** Tokens used and the approximate dollar cost of the run.

## Quick start

Requires Node.js 22.12+.

```bash
npm install -g @concord-ai/concord-mcp
git clone https://github.com/johngreat123/Agent.git concord-watchtower
cd concord-watchtower
npm install
npm start
# open http://127.0.0.1:4317
```

### Real AI agents (Claude)

Sign in once, then restart the server:

```bash
ant auth login            # or set ANTHROPIC_API_KEY
npm start
```

Choose **AI agents**, type a goal (for example *"a to-do list with a JSON API and a web
page"*), and press **Start team**. Mention an agent in the chat (`@backend why did you…`)
and that agent answers first.

Without credentials, **Demo** mode runs a scripted team. The agents' lines are written in
advance, but every claim, overlap, message, file and finish is a real Concord call.

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `WATCHTOWER_MODEL` | `claude-opus-5-5` | Claude model the agents use |
| `WATCHTOWER_EFFORT` | `medium` | Reasoning effort: `low`, `medium`, `high`… |
| `WATCHTOWER_MAX_TURNS` | `20` | Most agent turns in one run (caps cost) |
| `PORT` | `4317` | Web server port |

The team works in `./workspace` by default, which is a git repo with its own Concord
board. Pass another folder to point the team at it: `node server.js path/to/repo`.

**Cost.** Each agent turn is a few Claude calls. A 20-turn run with the default model
typically costs well under a few dollars, and the header shows the running total. Lower
`WATCHTOWER_MAX_TURNS` or `WATCHTOWER_EFFORT` to spend less.

## How it works

```text
 you ──chat──►  server.js ──► Team (lib/team.js) ── picks whose turn it is
                    ▲              │
                    │              ▼  one agent turn = Claude tool loop (lib/tools.js)
             SSE live updates    post_chat · message_agent · claim_task · record_update
                    │            release_task · write_file · read_file · finish_task
                    │              │
               browser UI          ▼
                             Concord CLI ──► .concord/ (SQLite board, messages, WORK_STATE.json)
```

- **Turn order.** An agent who was @mentioned or sent a direct message goes first.
  Otherwise the next agent with unread chat or open work takes a turn, round-robin. A run
  ends when a full round passes with nobody acting, when the turn budget is used up, or
  when you press Stop.
- **Each turn** the agent sees the goal, the Concord board including overlaps, and the
  recent chat. It then acts through its tools: up to 8 tool steps per turn.
- **Claude API.** It uses the Messages API with tool use, strict tool schemas, prompt
  caching of each agent's system prompt, and server-side refusal fallbacks
  (`fallbacks: "default"`). Each agent's tools run locally against your Concord
  workspace.
- **Safety.** The server listens on `127.0.0.1` only. It rejects requests from other
  websites (Origin and Host checks), so a page you visit cannot start a paid run. File
  tools can't leave the workspace or touch `.git`, `.concord` or `.watchtower`. All
  agent text is rendered as text, never as HTML.

## Development

```bash
npm test      # unit tests: tools sandbox, claims, overlaps, chat, a fake-Claude turn, the demo
```

| File | Purpose |
|---|---|
| `server.js` | HTTP routes, live event stream |
| `lib/team.js` | Turn scheduling, the Claude tool loop, usage and cost |
| `lib/tools.js` | Agent tools and their safety checks |
| `lib/agents.js` | The roster and each agent's system prompt |
| `lib/concord.js` | Runs the Concord CLI as a given agent |
| `lib/chat.js` | Chat room, stored in `.watchtower/chat.jsonl` |
| `lib/state.js` | Reads Concord's `WORK_STATE.json` and computes overlaps |
| `lib/demo.js` | The scripted demo run |
| `public/` | The web interface |

## License

MIT
