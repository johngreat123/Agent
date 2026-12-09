# Concord Watchtower

A live web dashboard for [Concord MCP](https://github.com/Get-Concord-AI/concord-mcp).
When several AI coding agents (Claude Code, Copilot CLI, Codex, Gemini CLI, Cursor…)
work in one repository, Watchtower shows in a browser tab:

- **who is working**: each agent, its harness, and whether it is live, idle, or gone
- **what each agent claimed**: a task board from Open to Done, with the files each task expects to touch
- **where agents collide**: two active tasks that claim the same file or module are flagged in red
- **what just happened**: a feed of claims, updates, handoffs, and review-ready events

It updates by itself within about a second of any agent action. You don't need to refresh.

## Why

Concord already has a terminal dashboard (`concord dashboard`). Watchtower puts the
same shared state in a browser, so a tech lead, reviewer, or teammate who isn't
in the terminal can watch a team of agents. It's also handy on a second monitor.

## Quick start

Requires Node.js 22.12+ and Concord.

```bash
npm install -g @concord-ai/concord-mcp
git clone <this repo> concord-watchtower
cd concord-watchtower

# 1. Generate a demo workspace with four agents (real Concord calls)
npm run simulate

# 2. In a second terminal, open the dashboard on it
npm start -- demo-workspace
# → http://127.0.0.1:4317
```

Run `npm run simulate` while the dashboard is open to watch the board fill in live.
Add `--fast` to skip the pauses between steps.

### Use it on a real project

```bash
cd /path/to/your/repo
concord setup                      # once: registers Concord with your agents
node /path/to/concord-watchtower/server.js .
```

Then start your agents (for example Claude Code in one terminal and Copilot CLI in
another) and give each a task. Each agent calls `start_work` before editing, and
the dashboard shows the claims and any overlaps as they happen.

Options: `PORT=5000` changes the port. `CONCORD_REPO=/path` can replace the path argument.

## The demo scenario (`scripts/simulate.mjs`)

A small online shop needs a "discount codes" feature shipped today. Four agents split it:

| Agent | Harness | Job |
|---|---|---|
| `claude-lead` | Claude Code | Writes the spec, records the API decision, marks it review-ready |
| `claude-ui` | Claude Code | Builds the checkout UI (`src/ui/checkout.tsx`) |
| `copilot-api` | Copilot CLI | Builds the endpoint, but first claims `checkout.tsx` too |
| `gemini-qa` | Gemini CLI | Writes tests, then raises a blocker |

The middle of the story shows why Concord exists. `copilot-api` claims a file that
`claude-ui` already owns, and Concord reports the overlap **before any edit
happens**. The agent asks a question, releases its claim, and reclaims a narrower
scope. The red overlap banner appears, then clears.

Every step is a real Concord tool call (`start_work`, `update_work`,
`transfer_work`, `finish_work`) through the `concord work` CLI, including the
`expected_version` checks that stop a stale agent from overwriting newer work.
Only the agents' decisions are scripted.

## How it works

```text
AI agents ──MCP──► Concord ──► .concord/concord.db (SQLite, source of truth)
                         └──► .concord/WORK_STATE.json + events.jsonl
                                           │ polled every 1s
                                   server.js (Node, zero dependencies)
                                           │ Server-Sent Events
                                   browser (public/app.js)
```

- **Strictly read-only.** Watchtower never opens `concord.db` and never calls an
  MCP tool, so it never appears as an agent and can't change work state.
- **Zero dependencies.** It uses only Node's built-in `http`, `fs`, and `node:test`.
- **Overlap detection** (`lib/state.js`) pairs active tasks that share an expected
  file or module. It skips parent/child tasks, and matches paths case-insensitively
  on Windows.
- **Safe rendering.** Task titles come from agents, so the UI uses `textContent`
  only. The server binds to `127.0.0.1` and blocks path traversal.

## Development

```bash
npm test        # unit tests for parsing and overlap detection
npm start       # dashboard for the current directory's .concord/
```

## License

MIT
