# Anvil

Agentic coding assistant for Windows and VS Code that talks to any model provider you configure.
Design, spec and plan: [docs/design.html](docs/design.html). For users: [docs/USER_GUIDE.md](docs/USER_GUIDE.md).

## Layout

| Path | What |
|---|---|
| `packages/protocol` | JSON-RPC 2.0 contract between clients and `anvil-core`: zod schemas for config, items, every method and notification. Both clients and the core import types from here. |
| `packages/core` | Agent loop, Provider Gateway (`chat`, `responses`, `anthropic` wire APIs), config loader, JSONL thread store. |
| `packages/fake-provider` | Scripted model server speaking all three wire APIs (streaming, reasoning, tool calls, HTTP errors, delays) for tests. |
| `apps/cli` | `anvil exec` (headless turn), `anvil providers test/models`, `anvil app-server` (JSON-RPC over stdio). |
| `packages/ui` | React UI shared by the desktop app and the VS Code webview, built on [BoardUI](https://www.boardui.com) (React Aria + Tailwind v4). Talks to the core only through a `Bridge`. |
| `apps/desktop` | Electron shell: spawns `app-server`, pipes JSON-RPC, stores API keys encrypted with DPAPI (`safeStorage`), Windows installer. |
| `apps/vscode` | VS Code extension: same core and UI in a webview, plus native diff editor, active file/selection as context, "Ask Anvil to fix" quick fix, keys in SecretStorage. |

## Develop

Requires Node 22.18+ and pnpm. There is no build step yet: Node runs the TypeScript sources directly and `tsc` only type-checks.

```bash
pnpm install
pnpm check      # typecheck + tests
```

## Try it against your provider

Create `~/.anvil/config.toml` (Windows: `%APPDATA%\Anvil\config.toml`; or set `ANVIL_HOME`):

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

**Sandbox status:** there is no OS-level sandbox yet (the Windows restricted-token helper needs a Windows build).
Until then only known read-only commands run unasked in `read-only`/`workspace-write`; everything else asks
(or is denied under `never`). Patches inside the workspace and the temp dir apply without asking in `workspace-write`.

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

- **Notifications**: a Windows notification when a turn ends or needs approval while the app is in the background;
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

## Desktop app

```bash
pnpm --filter @anvil/desktop start      # build + run (macOS/Linux work too, for development)
pnpm --filter @anvil/desktop e2e        # real Electron app driven by Playwright against the fake provider
pnpm --filter @anvil/desktop dist:win   # NSIS installer for x64 + arm64 (run on Windows; CI does this)
```

API keys typed in Settings are encrypted with Windows DPAPI into `secrets.json` and passed to the core process at
start (`api_key_ref = "app:<provider>"`); saving a key restarts the core. The installer is unsigned until a code-signing
certificate is added to CI.

## VS Code extension

```bash
pnpm --filter anvil-vscode build     # then F5 with apps/vscode open, or:
pnpm --filter anvil-vscode e2e       # downloads VS Code once into .vscode-test/ and drives the real webview
pnpm --filter anvil-vscode package   # anvil-vscode-0.1.0.vsix
```

The extension reads the same `config.toml` and session history as the desktop app, so a thread started in one can be
resumed in the other. API keys are not shared: the desktop app keeps them with DPAPI, the extension in VS Code's
SecretStorage, so a key entered in one has to be entered once in the other (`env:` keys work in both).

## Releasing

Push a tag (`git tag v0.2.0 && git push --tags`). `.github/workflows/release.yml` runs the tests on Windows, then:

| Output | Needs (repository secrets) |
|---|---|
| Windows installers x64 + arm64 on the GitHub Release (auto-update reads them) | nothing; add `CSC_LINK` (base64 .pfx) + `CSC_KEY_PASSWORD` to sign |
| `.vsix` on the GitHub Release | nothing |
| VS Code Marketplace | `VSCE_PAT`, and set `publisher` in `apps/vscode/package.json` to your publisher id |
| Open VSX | `OVSX_PAT` |

Installed desktop builds check for updates at start and install them on quit (`ANVIL_NO_UPDATE=1` turns that off).
Logs for support: `<data>/logs/core.log`.

Local packaging: `pnpm --filter @anvil/desktop dist:dir` (unpacked app for this OS), `pnpm --filter anvil-vscode package` (.vsix).

## Protocol rules

- Newline-delimited JSON-RPC 2.0 over stdio. Use `lineSplitter` to frame and `decode(line, coreSide | clientSide)` to validate; it throws `ProtocolError` carrying the JSON-RPC error code to send back.
- API keys never cross the protocol: config holds `apiKeyRef` (an OS secret-store reference) only.
- Changing a schema in a way old clients cannot read means bumping `PROTOCOL_VERSION`.
