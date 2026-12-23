<p align="center">
  <img src="brand/icon-256.png" width="104" height="104" alt="Anvil logo">
</p>

<h1 align="center">Anvil</h1>

<p align="center">
  A coding agent for <b>Windows</b>, <b>macOS</b>, <b>Linux</b>, <b>VS Code</b> and the <b>terminal</b> that works with <b>your</b> model provider:<br>
  any OpenAI-compatible endpoint, the OpenAI Responses API, or Anthropic.
</p>

<p align="center">
  <a href="https://github.com/muhshahabipour/anvil/actions/workflows/ci.yml"><img src="https://github.com/muhshahabipour/anvil/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/muhshahabipour/anvil/releases/latest"><img src="https://img.shields.io/github/v/release/muhshahabipour/anvil?label=release&color=2552E8" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-x64%20%7C%20ARM64-0078D4?logo=windows&logoColor=white" alt="Windows x64 and ARM64">
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-000000?logo=apple&logoColor=white" alt="macOS Apple Silicon and Intel">
  <img src="https://img.shields.io/badge/Linux-AppImage%20%7C%20deb-FCC624?logo=linux&logoColor=black" alt="Linux AppImage and deb">
  <img src="https://img.shields.io/badge/VS%20Code-extension-007ACC?logo=visualstudiocode&logoColor=white" alt="VS Code extension">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white" alt="Electron 45">
  <img src="https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/MCP-client-6E56CF" alt="MCP client">
  <img src="https://img.shields.io/badge/UI-BoardUI-2552E8" alt="BoardUI">
</p>

<p align="center">
  <a href="https://github.com/muhshahabipour/anvil/releases/latest"><b>Download</b></a> ·
  <a href="docs/USER_GUIDE.md"><b>User guide</b></a> ·
  <a href="docs/design.html">Design, spec &amp; plan</a> ·
  <a href="#develop">Develop</a> ·
  <a href="#releasing">Release</a>
</p>

<p align="center">
  <img src="docs/screenshots/app-light.png" alt="Anvil: a thread that added dark mode tokens, with its plan, file changes, a lint run, and the Changes panel with the diff" width="100%">
</p>

## Download

Get the latest version from [Releases](https://github.com/muhshahabipour/anvil/releases/latest):

| Platform | File | Notes |
|---|---|---|
| Windows 10/11 | `Anvil-Setup-<version>-x64.exe` (ARM PCs: `-arm64.exe`) | Unsigned for now: SmartScreen → **More info** → **Run anyway** |
| macOS 12+ | `Anvil-<version>-mac-arm64.dmg` (Intel: `-mac-x64.dmg`) | Not notarized: the first time, **System Settings → Privacy & Security → Open Anyway** ([details](docs/USER_GUIDE.md#1-install)) |
| Linux | `Anvil-<version>-linux-x86_64.AppImage` or `-amd64.deb` (ARM: `-arm64`) | AppImage: `chmod +x` and run; deb: `sudo apt install ./Anvil-*.deb` |
| VS Code | `anvil-vscode-<version>.vsix` | Extensions → `...` → **Install from VSIX** |
| Terminal | `npm install -g anvil-coding-agent` (or the `anvil-coding-agent-<version>.tgz` file) | Node 22+; then run `anvil` ([details](#terminal)) |

**Already have an older version? Remove it first, then install the new one.** Windows: Settings → Apps → Anvil → Uninstall.
macOS: drag Anvil from Applications to the Trash. Linux: delete the AppImage, or remove the package (`dpkg -l | grep -i anvil` shows its name, then `sudo apt remove <name>`). VS Code: uninstall
the Anvil extension, then install the new `.vsix`. Terminal: `npm uninstall -g anvil-cli anvil-coding-agent` (the first name is the
old `.tgz` install). Your settings and history are kept; they are not part of the app.

The desktop app updates itself from Releases. All of them use the same settings and history.

**New in [v0.1.11](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.11)**: closing the window now quits the app (on Windows it
stayed running invisibly, so the next launch opened nothing).

**In [v0.1.10](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.10)**: attach images and text files in the composer
(paperclip, drag and drop, paste) with a preview before sending.

**In [v0.1.9](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.9)**: rename, archive and delete threads from the
sidebar; the desktop app checks for updates by itself and shows a notification; "Restart to update" now closes everything
first and reopens Anvil (it did not come back on Windows).

**In [v0.1.8](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.8)**: a **+** on each project in the sidebar
starts a new thread in that project; the install notes say to uninstall an older version first.

**In [v0.1.7](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.7)**: the terminal app says why it cannot
start (for example, no settings yet) instead of just closing.

**In [v0.1.6](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.6)**: the browser starts reliably on
Windows.

**In [v0.1.5](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.5)**: the terminal app is on npm
(`npm install -g anvil-coding-agent`); the code is now MIT licensed.

**In [v0.1.4](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.4)**

- **Browser**: the agent can open pages, read them, click, fill fields and take screenshots, in Anvil's own browser window
  (desktop) or an installed Chrome/Edge. Every open, click and typed text asks first.
- **Chat without a project**, and a **Skills** page in Settings.
- **Update from inside the app**: a card appears when a new version exists; Update, then Restart.
- A slimmer message box that grows with your text.

In [v0.1.3](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.3): Copy buttons and the terminal `/copy`.
In [v0.1.2](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.2): the interactive terminal app (`anvil`) and
full markdown replies with clickable file paths and links. In
[v0.1.1](https://github.com/muhshahabipour/anvil/releases/tag/v0.1.1): the Windows sandbox, and macOS no longer says
the app is damaged (on 0.1.0, run `xattr -cr /Applications/Anvil.app` once).

## What it does

- **Bring your own model**: Ollama, vLLM, LM Studio, OpenRouter, a company gateway, OpenAI or Anthropic. Test the
  connection and list models from Settings; keys stay encrypted on your machine.
- **Works on your code**: reads, searches, edits with reviewable patches and runs commands, with a plan you can follow.
- **You stay in control**: Read only, Auto or Full access; every command or edit outside the rules waits for your
  approval. On Windows, commands run in a sandbox that can only write inside the project.
- **Replies you can act on**: full markdown (tables, lists, highlighted code with a Copy button). File paths like
  `src/app.ts:42` open the file at that line; web links open in the browser. Every reply and code block has a Copy button.
- **Review like a pull request**: a Changes panel with per-file and per-hunk revert, undo per turn, and commits that
  include only the agent's files.
- **Parallel and isolated**: each thread can work in its own git worktree, then apply back or open a draft PR.
- **Knows your project**: `AGENTS.md`, skills, MCP servers and web search; `/review`, `/init` and `/compact`.
- **Desktop, editor and terminal**: the same agent in a desktop app for Windows, macOS and Linux, in a VS Code
  extension (native diff editor, open file and selection as context, "Ask Anvil to fix" quick fixes) and in the
  terminal (`anvil`). Threads continue across all three.

## Screenshots

| Dark mode | Approvals |
|---|---|
| <img src="docs/screenshots/app-dark.png" alt="The same thread in dark mode"> | <img src="docs/screenshots/approval.png" alt="An approval card asking to run npm run lint, with Allow, Always allow, Deny and Stop turn"> |
| **Settings: model provider** | **Settings: MCP servers** |
| <img src="docs/screenshots/settings.png" alt="The settings modal on the Model provider page: provider, display name, base URL, API and key"> | <img src="docs/screenshots/settings-mcp.png" alt="The settings modal on the MCP servers page, with one server ready and its tool count"> |

**VS Code**: the same agent beside the editor, with the native diff of its change

<img src="docs/screenshots/vscode.png" alt="The VS Code extension beside the editor's native side-by-side diff of the agent's change" width="100%">

**Terminal**: a finished turn (plan, diff, command, reply with clickable paths and links), and an approval

| | |
|---|---|
| <img src="docs/screenshots/cli-done.png" alt="anvil in a terminal: the plan, a coloured diff, a command with its output, and a markdown reply with a table and highlighted code"> | <img src="docs/screenshots/cli-approval.png" alt="anvil in a terminal asking whether to run a command, with y, a, n and q keys"> |

Screenshots come from the real app against a scripted model: `pnpm --filter @anvil/desktop screenshots`. The terminal
ones are the installed `anvil` package, run in a pseudo-terminal against the same scripted model.

## Layout

| Path | What |
|---|---|
| `packages/protocol` | JSON-RPC 2.0 contract between clients and `anvil-core`: zod schemas for config, items, every method and notification. Both clients and the core import types from here. |
| `packages/core` | Agent loop, Provider Gateway (`chat`, `responses`, `anthropic` wire APIs), config loader, JSONL thread store. |
| `packages/fake-provider` | Scripted model server speaking all three wire APIs (streaming, reasoning, tool calls, HTTP errors, delays) for tests. |
| `apps/cli` | `anvil` (interactive terminal UI, Ink), `anvil exec` (headless turn), `anvil providers test/models`, `anvil app-server` (JSON-RPC over stdio). |
| `packages/sandbox-win` | Windows sandbox helper (Rust): runs a command with a write-restricted token inside a Job Object. Shipped with the desktop app and the extension. |
| `packages/ui` | React UI shared by the desktop app and the VS Code webview, built on [BoardUI](https://www.boardui.com) (React Aria + Tailwind v4). Talks to the core only through a `Bridge`. |
| `apps/desktop` | Electron shell: spawns `app-server`, pipes JSON-RPC, stores API keys with the OS keychain (`safeStorage`), installers for Windows, macOS and Linux. |
| `apps/vscode` | VS Code extension: same core and UI in a webview, plus native diff editor, active file/selection as context, "Ask Anvil to fix" quick fix, keys in SecretStorage. |

## Develop

Requires Node 22.18+ and pnpm. There is no build step yet: Node runs the TypeScript sources directly and `tsc` only type-checks.

```bash
pnpm install
pnpm check      # typecheck + tests
```

## Try it against your provider

Create `~/.anvil/config.toml` on macOS and Linux (Windows: `%APPDATA%\Anvil\config.toml`; or set `ANVIL_HOME`):

```toml
model_provider = "mygateway"
model = "your-model-id"

[model_providers.mygateway]
name = "My Gateway"
base_url = "https://llm.example.com/v1"
wire_api = "chat"                 # chat | responses | anthropic
api_key_ref = "env:MYGATEWAY_KEY" # the key itself stays in the environment
```

```bash
node apps/cli/src/main.ts providers test mygateway
node apps/cli/src/main.ts exec "explain what this repo does"
```

The agent has `shell`, `apply_patch`, `update_plan`, `read_file`, `list_dir` (and `view_image` when the model's
`supports_images = true`). Approvals are asked on the terminal: `-s read-only|workspace-write|full-access`,
`-a untrusted|on-request|never`.

**Sandbox:** on Windows, shell commands run through `anvil-sandbox.exe` ([packages/sandbox-win](packages/sandbox-win)):
a write-restricted token whose own SID may write only to the workspace and `%TEMP%\anvil-sandbox`
(none at all in `read-only`), inside a Job Object that ends whatever the command started. Reads are not restricted,
and neither is the network. The first command in a project grants that SID Modify on the folder once, which takes a
moment on a big tree. When the sandbox blocks something, the agent can ask to run that command outside it
(`escalate`), which always needs your approval. On macOS and Linux there is no OS sandbox yet: only known read-only
commands run unasked; everything else asks (or is denied under `never`). Patches inside the workspace apply without
asking in `workspace-write` everywhere.

Build the helper on Windows (Rust + MSVC) with `node packages/sandbox-win/build.mjs`; the core finds it through
`ANVIL_SANDBOX_HELPER`, which the desktop app and the extension set.

## Context and extensions

- **AGENTS.md**: `<data>/AGENTS.md` (global), then every `AGENTS.md` from the repo root down to the thread's folder, re-read
  each turn (32 KB budget; deeper files win). Type `/init` to have the agent write one for the project.
- **Skills**: folders with a `SKILL.md` (`name` and `description` in frontmatter) in `<data>/skills`, `<repo>/.anvil/skills`
  or `<repo>/.claude/skills`. Only the list goes into context; the agent reads a skill's file when it needs it.
- **MCP servers**: `[mcp_servers.<name>]` in config.toml, either `command`/`args`/`env_ref` (stdio) or `url`/`bearer_token_ref`
  (Streamable HTTP). Tools appear as `mcp__<server>__<tool>`; tools the server marks read-only run unasked, others need approval.
  OAuth sign-in is not supported yet.
- **Worktrees**: tick "Work in a separate git worktree" (or `thread/start` with `worktree: true`). The thread gets
  `<data>/worktrees/<thread>` on branch `anvil/<thread>`, starting from the repo's last commit; "Apply to repo" brings its
  changes back with a three-way merge and reports conflicts. Worktrees are not deleted automatically.

```toml
[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env_ref = { GITHUB_TOKEN = "env:GITHUB_TOKEN" }
```

## Git, review and search

- **Undo / revert**: every `apply_patch` records each file's content before and after. "Undo last turn" restores those
  files, skipping (and listing) any that changed again since. "Revert file" / "Revert hunk" work per change. The agent
  is told what was undone. Changes made by shell commands (formatters, installs) are not journaled.
- **Commit**: commits only the files this thread changed; leave the message empty and the model writes it.
- **Pull request**: for worktree threads, pushes `anvil/<thread>` and runs `gh pr create --draft` (needs the GitHub CLI, logged in).
- **/review** reviews uncommitted changes; `/review <branch>` reviews a branch against where it forked. Read-only by instruction.
- **web_search** is enabled by a `[web_search]` section:

```toml
[web_search]
provider = "brave"            # brave | tavily | searxng
api_key_ref = "env:BRAVE_KEY" # searxng: url = "https://search.example.com" instead
```

- **browser**: the agent can open pages, read them,
  click, fill fields and take screenshots in a real browser window you can watch. Opening a site, clicking and typing each ask
  first (you can allow a site or an action for the session); reading and screenshots do not. Only http(s) pages open, and page
  text is handed to the model as untrusted data.
  In the desktop app this is Anvil's own browser window (hidden until the agent first opens a page; it listens for the
  DevTools protocol on 127.0.0.1 only, on a random port; `ANVIL_NO_BUILTIN_BROWSER=1` turns it off). In the CLI and VS Code
  it uses an installed Chrome or Edge (`ANVIL_BROWSER` points at another one).
- **Notifications**: a system notification when a turn ends or needs approval while the app is in the background;
  in VS Code, a message with "Open" when the panel is hidden.

## UI: BoardUI

The UI uses BoardUI components, copied as source into `packages/ui/components` (their code, MIT). `packages/ui/AGENTS.md`
holds BoardUI's design rules (semantic color tokens, composite type scale, `@/` imports); follow them when editing UI.

```bash
cd packages/ui && BOARDUI_TELEMETRY_DISABLED=1 npx boardui@0.5.12 add <component> --yes   # then: pnpm add <its npm deps>
```

The BoardUI MCP server is registered for Claude Code in `.mcp.json` (approve it once when Claude Code asks). Its CLI
installs deps with npm, which fails on this pnpm workspace: add the deps it prints with `pnpm add` instead.
Tailwind is compiled by `packages/ui/build-css.mjs`, which both hosts' builds call.

## Brand

`brand/logo.svg` (app icon) and `brand/mark.svg` (one-colour glyph) are the sources; `packages/ui/src/logo.tsx` holds
the same paths for the UI. After editing the SVG, regenerate the PNGs (installer, window, Marketplace):

```bash
cd apps/desktop && ./node_modules/.bin/electron ../../brand/render.cjs
```

The GitHub social preview (`brand/social-preview.png`, 1280×640) is `brand/social.html` with the logo and a real
screenshot; regenerate it with `./node_modules/.bin/electron ../../brand/render-social.cjs` from `apps/desktop`, then
upload it under the repository's **Settings → General → Social preview**.

## Desktop app

```bash
pnpm --filter @anvil/desktop start      # build + run (macOS/Linux work too, for development)
pnpm --filter @anvil/desktop e2e        # real Electron app driven by Playwright against the fake provider
pnpm --filter @anvil/desktop dist:win    # NSIS installers, x64 + arm64 (run on Windows)
pnpm --filter @anvil/desktop dist:mac    # dmg + zip, arm64 + x64 (run on macOS)
pnpm --filter @anvil/desktop dist:linux  # AppImage + deb, x64 + arm64 (run on Linux)
```

API keys typed in Settings are encrypted with the OS keychain (DPAPI on Windows, Keychain on macOS, libsecret on
Linux) into `secrets.json` and passed to the core process at start (`api_key_ref = "app:<provider>"`); saving a key
restarts the core. On a Linux desktop without a keyring, use `api_key_ref = "env:VAR"` instead.
The Windows installers are unsigned until a certificate is added to CI. The macOS app is ad-hoc signed but not
notarized, so the first launch needs **Open Anyway**; notarization needs an Apple Developer ID.

## VS Code extension

```bash
pnpm --filter anvil-vscode build     # then F5 with apps/vscode open, or:
pnpm --filter anvil-vscode e2e       # downloads VS Code once into .vscode-test/ and drives the real webview
pnpm --filter anvil-vscode package   # anvil-vscode-<version>.vsix; on Windows, build the sandbox helper first to include it
```

The extension reads the same `config.toml` and session history as the desktop app, so a thread started in one can be
resumed in the other. API keys are not shared: the desktop app keeps them in the OS keychain, the extension in VS Code's
SecretStorage, so a key entered in one has to be entered once in the other (`env:` keys work in both).

## Terminal

```bash
npm install -g anvil-coding-agent
cd my-project && anvil                  # or: anvil "fix the failing test"
```

The same agent as the desktop app, in the terminal: replies with markdown, tables and highlighted code; file paths
and links you can Cmd/Ctrl+click (in terminals that support links: iTerm2, VS Code, Windows Terminal, WezTerm, kitty,
Ghostty, GNOME); coloured diffs, commands with their output, the plan, and approvals you answer with `y`/`a`/`n`.

- `@path` attaches a file (Tab completes it). Typing while it works adds to the running request. Esc stops it.
- `/help`, `/new`, `/resume [id]`, `/model <id>`, `/mode read-only|auto|full`, `/copy` (the last reply as markdown;
  `/copy code` its last code block), `/diff`, `/undo`, `/review [branch]`, `/init`, `/compact`, `/status`, `/quit`. Ctrl+C twice exits; `anvil --resume <id>` continues a conversation.
- It reads the same `config.toml` and history as the desktop app and VS Code. Keys saved in the desktop app are
  encrypted for that app only, so give the CLI its key as `api_key_ref = "env:NAME"`.
- From this repo: `node apps/cli/src/cli.ts`. `node apps/cli/build.mjs` makes the `.tgz` (one file, no dependencies).

## Releasing

Push a tag (`git tag v0.2.0 && git push --tags`). `.github/workflows/release.yml` runs the tests, creates a draft
release, builds every platform into it in parallel, and publishes it only when all of them succeeded:

| Output | Needs (repository secrets) |
|---|---|
| Windows installers x64 + arm64, with the sandbox helper | nothing; add `CSC_LINK` (base64 .pfx) + `CSC_KEY_PASSWORD` to sign |
| macOS dmg + zip, arm64 + x64 | nothing (ad-hoc signed; Developer ID signing and notarization are not set up) |
| Linux AppImage + deb, x64 + arm64 | nothing |
| `.vsix` on the GitHub Release, with the sandbox helper | nothing (packaged on Windows to build the helper) |
| VS Code Marketplace | `VSCE_PAT` (publisher id: `anvil-coding-agent`) |
| Open VSX | `OVSX_PAT` |
| npm (`anvil-coding-agent`) | no secret: a Trusted Publisher on npmjs.com (this repo, `release.yml`) |

Installed desktop builds check for updates at start, every 3 hours and when you come back to the window, show a notification and a card in the sidebar, and download only when you press Update.
Logs for support: `<data>/logs/core.log`.

Local packaging: `pnpm --filter @anvil/desktop dist:dir` (unpacked app for this OS), `pnpm --filter anvil-vscode package` (.vsix).

## Protocol rules

- Newline-delimited JSON-RPC 2.0 over stdio. Use `lineSplitter` to frame and `decode(line, coreSide | clientSide)` to validate; it throws `ProtocolError` carrying the JSON-RPC error code to send back.
- API keys never cross the protocol: config holds `apiKeyRef` (an OS secret-store reference) only.
- Changing a schema in a way old clients cannot read means bumping `PROTOCOL_VERSION`.
