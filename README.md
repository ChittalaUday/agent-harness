<p align="center"><img src="assets/logo.svg" alt="harness" width="560"></p>

A terminal AI agent for engineering and QA work. You type what you want. A coordinator agent plans the work and runs sub-agents, which use a browser, an Android device, desktop apps, code tools and your databases. It works with any OpenAI-compatible model server: vLLM, Ollama, LM Studio, LiteLLM, OpenRouter and others.

Built by [Uday Chittala](https://github.com/ChittalaUday) with Claude (Anthropic).

## Install

You need **Node.js 22.18 or newer** and **git**. On Windows, use [Git for Windows](https://git-scm.com/download/win), which also provides the bash that harness runs commands in.

### macOS, Linux, WSL

```bash
curl -fsSL https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.ps1 | iex
```

Then open a terminal in a project folder and run:

```bash
harness
```

The first run asks for your model server (URL, optional API key, model) and saves it in `~/.harness/.env`. To change it later, run `harness setup`. Every option is listed in [.env.example](.env.example).

## Updates

Each time harness starts it checks GitHub and updates itself if there is a new version. It skips the update when you have edited the install yourself. Run `harness update` to update right away, or set `HARNESS_NO_UPDATE=1` to turn the check off. Re-running the install command also updates.

## The workspace and the trust prompt

The folder you start `harness` in is its **workspace**. The first time you use a folder, harness asks whether you trust it. After that:

- harness can **read** files anywhere,
- but it can only **create, change or delete** files inside the workspace (and temp folders). Writes anywhere else are refused.

On macOS and on Linux with [bubblewrap](https://github.com/containers/bubblewrap) (`sudo apt install bubblewrap`), an OS sandbox also enforces this for every shell command. Without one, harness checks each command before it runs it.

## Approvals

Most things run without asking: reading, building, testing, editing files in the workspace, git commits, and database reads.

Only risky actions need approval: pushing code, publishing packages, global installs, stopping processes, sending data to servers, connecting to other machines, controlling devices, database writes, and pressing important buttons such as pay, delete or send. By default the model decides whether such an action fits your request, and it asks you only when it is unsure. `Shift+Tab` (or `/mode`) switches between:

| Mode | Who approves risky actions |
| --- | --- |
| `model` (default) | the model, and you when it is unsure |
| `ask` | you, every time |
| `auto` | nobody (the workspace limit and hard blocks still apply) |

Some commands are always blocked, for example `sudo`, `rm -rf ~`, force-pushing and reading secret files.

## Using it

The input line stays at the bottom of the terminal. Above it you can watch the agent think, call tools (`⏺`) and answer. The status bar shows the activity, tokens per second, running agents, the model, the approval mode and how full the context is.

| Key | What it does |
| --- | --- |
| Enter | Send. You can type the next message while the agent works; it runs after the current one. |
| Esc / Ctrl+C | Stop the current turn. Ctrl+C when idle quits. |
| ↑ / ↓ | Previous and next messages, saved between sessions |
| Ctrl+V | Paste an image from the clipboard. You can also drag an image file into the terminal. |
| Shift+Tab | Switch the approval mode |
| Ctrl+L | Clear the screen |
| Tab | Complete a `/command` |
| Ctrl+A / E, Ctrl+U / K / W | Move to start or end of line, delete before or after the cursor, delete a word |

| Command | What it does |
| --- | --- |
| `harness "fix the failing test"` | Start with a first message |
| `/new` | Start a fresh conversation |
| `/mode model\|ask\|auto` | Set the approval mode |
| `/agents` | Show sub-agents and what they are doing |
| `/context` | Context window, cache and session details |
| `/compact` | Summarize the conversation now to free up context |
| `/sessions`, `/resume <id>` | List saved conversations and continue one |
| `/help`, `/exit` | Show all commands, or quit |

To paste images on Linux you need `wl-paste` (Wayland) or `xclip` (X11).

## What it can use

- **Code tools** (always available): bash, reading, writing and editing files, SQL, memory, and past conversations.
- **SQL**: add databases as `DB_<NAME>=postgres://…` or `DB_<NAME>=./file.sqlite` in `~/.harness/.env`. Reads run freely; writes go through approval.
- **Tool groups**, opened only when a task needs them: `browser` (Lightpanda, headless), `headful` (a visible Chrome), `mobile` (Android through adb), `computer` (desktop apps through cua-driver, macOS only). They are defined in `mcp.json`. To change them, copy that file to `~/.harness/mcp.json` and edit the copy. `${SCREENSHOTS}`, `${WORKSPACE}` and `${DATA}` are filled in for you. A group whose program is not installed is skipped.
- **Skills** (`skills/`): playbooks for TDD, debugging, code review, PR writing, UI design and more. The agent picks them itself, or you can say "use the tdd skill".

## Settings

All settings come from the environment or `~/.harness/.env`, so you can change any of them without touching code: model and sampling, context and compaction, step limits, sub-agent count, timeouts, approval mode and more. See [.env.example](.env.example). If you set `HARNESS_CONFIG_URL` to the URL of a `.env`-style file, harness loads it at every start, so you can manage settings for several machines in one place.

## Where things are saved

Everything is in `~/.harness` (or `HARNESS_DATA`):

| Path | What |
| --- | --- |
| `.env` | your settings |
| `trusted.json` | folders you trusted |
| `sessions/` | conversations (`/resume` them) |
| `memory.md` | facts the agent remembers between sessions |
| `history` | your input history |
| `screenshots/`, `pastes/` | images from tools and the ones you pasted |
| `app/` | the installed program |

## Development

```bash
git clone https://github.com/ChittalaUday/agent-harness && cd agent-harness
pnpm install
pnpm start        # runs src/main.ts; a .env in the repo is also read
pnpm typecheck
pnpm check        # safety checks
```

## License

MIT. Skills in `skills/` keep their own licenses (see the files there).
