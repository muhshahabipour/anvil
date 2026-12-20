# Anvil user guide

Anvil is a coding agent for Windows, macOS, Linux and VS Code that works with **your** model provider: any OpenAI-compatible
endpoint (Ollama, vLLM, LM Studio, OpenRouter, a company gateway), the OpenAI Responses API, or the Anthropic API.

## 1. Install

If an older version is installed, **uninstall it first, then install the new one** (your settings and history stay):
Windows: Settings → Apps → Anvil → Uninstall. macOS: drag Anvil from Applications to the Trash. Linux: delete the AppImage,
or remove the package (`dpkg -l | grep -i anvil` shows its name, then `sudo apt remove <name>`). VS Code: uninstall the Anvil extension. Terminal: `npm uninstall -g anvil-cli anvil-coding-agent`.

- **Windows**: run `Anvil-Setup-<version>-x64.exe` (`-arm64` on ARM PCs). It is not signed yet, so SmartScreen asks:
  **More info** → **Run anyway**.
- **macOS**: open `Anvil-<version>-mac-arm64.dmg` (`-mac-x64` on Intel Macs) and drag Anvil to Applications. It is
  not notarized by Apple yet, so the first launch is blocked: open **System Settings → Privacy & Security**, scroll
  down to the message about Anvil and click **Open Anyway** (on macOS 14 and earlier, right-click Anvil → **Open** also works).
  Version 0.1.0 shows "Anvil is damaged" instead, because its signature was broken; run this once, then open it normally:
  ```bash
  xattr -cr /Applications/Anvil.app
  ```
- **Linux**: `Anvil-<version>-linux-x86_64.AppImage` (`chmod +x`, then run it) or `sudo apt install ./Anvil-<version>-linux-amd64.deb`.
  ARM machines use the `-arm64` files.
- The desktop app updates itself from GitHub Releases.
- **VS Code**: install `anvil-vscode-<version>.vsix` (Extensions → `...` → Install from VSIX), or from the Marketplace.
- **Terminal**: with Node 22 or newer, `npm install -g <link to anvil-coding-agent-<version>.tgz>`, then run `anvil` in your
  project folder. Type `/help` there for the commands; `/copy` puts the last reply on the clipboard. It needs the API key as an environment variable
  (`api_key_ref = "env:NAME"` in `config.toml`): keys saved in the desktop app can only be read by the app.

Both use the same settings and history, so a thread started in one can be continued in the other.

## 2. Connect a provider

Open **Settings** and fill in:

| Field | What to enter |
|---|---|
| Id | A short name, e.g. `mygateway` |
| Base URL | The endpoint, usually ending in `/v1` |
| API | Chat Completions for most servers; Responses or Anthropic if your provider speaks those |
| API key | Stored encrypted on this machine (the OS keychain in the app, VS Code's secret storage in the extension). Leave empty for local servers. |
| Model | The model id; **Fetch models** lists what the server offers |
| Context window | Optional; enables the context meter and automatic compaction |

Press **Save**, then **Test connection**. It must say *tool calling yes*: models without function calling cannot act as an agent.

## 3. Work with the agent

1. **New thread** → pick the project folder. Tick *Work in a separate git worktree* to give the thread its own branch.
2. Describe the change. `@path/to/file` attaches a file; the paperclip (or drag a file onto the box, or paste a screenshot) attaches an image or a text file up to 10 MB and shows a preview first; in VS Code the open file (and selection) is attached automatically.
3. Watch the plan, commands and file diffs appear. **Stop** (or Esc) interrupts at any time.
4. Under each finished reply is a **Copy** button (the reply as markdown); every code block has its own. File paths like
   `src/app.ts:42` in a reply open that file, and web links open in the browser.

### Permissions (under the composer)

| Mode | Files | Commands |
|---|---|---|
| Read only | asks before any edit | runs read-only commands (`git status`, `rg`, `dir`…), asks for the rest |
| Auto (default) | edits inside the project freely | asks before any command it does not know to be read-only |
| Full access | anything | anything, never asks |

Approval cards offer **Allow**, **Always allow** (this command or tool, for this thread), **Deny**, and **Stop turn**.

### Review and keep the changes

The **Changes** panel (right side on wide windows, a tab on narrow ones) lists every file the thread changed:

- **Revert file** / **Revert hunk** undo part of the work; **Undo last turn** puts back everything the last turn
  edited. Files you changed since are left alone and listed.
- **Commit** commits only this thread's files; leave the message empty and the model writes it.
- Worktree threads: **Apply to repo** brings the changes into your working copy; **Create draft PR** pushes the
  branch and opens a pull request (needs the GitHub CLI, `gh auth login`).

### Slash commands

| Command | What it does |
|---|---|
| `/review` | Reviews uncommitted changes and reports problems by severity, without editing |
| `/review <branch>` | Reviews a branch against where it forked |
| `/init` | Writes an `AGENTS.md` describing the project for future agents |
| `/compact` | Summarizes the conversation to free context (also happens automatically when it fills up) |

## 4. Teach it your project

- **AGENTS.md**: put conventions, commands and rules in `AGENTS.md` at the repo root (and in sub-folders for
  local rules). A global one lives in the data folder (below).
- **Skills**: a folder with a `SKILL.md` in `.anvil/skills/` (or `.claude/skills/`) of the repo, or in the data
  folder's `skills/`. Front matter needs `name` and `description`; the agent reads the file when a task matches.
- **MCP servers** and **web search** are set in `config.toml` (Settings shows MCP status):

```toml
[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env_ref = { GITHUB_TOKEN = "env:GITHUB_TOKEN" }

[web_search]
provider = "brave"             # brave | tavily | searxng
api_key_ref = "env:BRAVE_KEY"
```

## 5. Where things are

| What | Windows | macOS / Linux |
|---|---|---|
| Settings | `%APPDATA%\Anvil\config.toml` | `~/.anvil/config.toml` |
| Threads, worktrees, logs | `%LOCALAPPDATA%\Anvil\` (`sessions\`, `worktrees\`, `logs\core.log`) | `~/.anvil/` |

`ANVIL_HOME=<folder>` puts everything in one folder (a portable profile).

## 6. Known limits

- Windows: in Read only and Auto, commands run in a sandbox that can write only to the project folder (nothing in Read only).
  It does not limit reading files or the network. The first command in a project adds a permission entry for the
  sandbox to that folder (shown as an unknown account `S-1-9-…` in Properties → Security). Full access runs everything unchecked.
- macOS and Linux have no OS sandbox yet: in Auto mode commands are gated by approval, not isolated.
- Undo covers edits made with the agent's patch tool, not changes made by shell commands (formatters, installers).
- MCP servers that need an OAuth sign-in are not supported yet; token-based ones are (`bearer_token_ref`).
- Models must support function calling.
