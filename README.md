# Concord Watchtower

A web app where a team of four AI agents builds software together, coordinating through
[Concord MCP](https://github.com/Get-Concord-AI/concord-mcp). You give them a goal and they
plan it, claim files, sort out clashes in a live chat, and write the code. You can join the
chat at any time.

**The team:** Ada (lead), Fela (frontend), Bayo (backend), Kemi (QA).

## Run it

Needs Node.js 22.12+.

```bash
npm install -g @concord-ai/concord-mcp
npm install
npm start
```

Open http://127.0.0.1:4317.

- **Demo** mode works right away, with no key needed.
- **AI agents** mode uses Claude. Run `ant auth login` (or set `ANTHROPIC_API_KEY`) first.

## Tests

```bash
npm test
```

MIT License
