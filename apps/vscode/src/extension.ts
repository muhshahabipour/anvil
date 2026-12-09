// VS Code extension host: runs anvil-core, hosts the shared UI in a webview, and adds what only an editor can:
// the native diff editor, the active file/selection as context, quick fixes, and SecretStorage for keys.
import * as vscode from "vscode";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { paths } from "@anvil/core/config";
import type { FileChange } from "@anvil/protocol";
import { beforeAfter } from "./diff.ts";

const VIEW = "anvil.chat";
const KEY_NAMES = "anvil.secretNames"; // SecretStorage cannot list its keys, so we keep the names

/** One anvil-core process per window, restarted when a key changes or it crashes. */
class Core {
  onLine: (line: string) => void = () => {};
  onRestart: () => void = () => {};
  private child: ChildProcess | undefined;
  private startedAt = 0;
  private stopping = false;
  private readonly ctx: vscode.ExtensionContext;
  private readonly log: vscode.OutputChannel;

  constructor(ctx: vscode.ExtensionContext, log: vscode.OutputChannel) {
    this.ctx = ctx;
    this.log = log;
  }

  async start() {
    const names: string[] = this.ctx.globalState.get(KEY_NAMES, []);
    const keys: Record<string, string> = {};
    for (const n of names) {
      const v = await this.ctx.secrets.get(`anvil.key.${n}`);
      if (v) keys[n] = v;
    }
    // Inside VS Code process.execPath is the Electron binary; ELECTRON_RUN_AS_NODE makes it plain Node.
    const child = spawn(process.execPath, [join(this.ctx.extensionPath, "dist", "server.mjs"), "app-server"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ANVIL_APP_SECRETS: JSON.stringify(keys),
        ANVIL_SANDBOX_HELPER: join(this.ctx.extensionPath, "bin", `anvil-sandbox-${process.arch}.exe`) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.startedAt = Date.now();
    let buf = "";
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (line) this.onLine(line);
      }
    });
    child.stderr!.on("data", (d) => this.log.append(String(d)));
    child.on("exit", (code) => {
      if (this.child !== child || this.stopping) return;
      this.log.appendLine(`anvil-core exited with code ${code}`);
      if (Date.now() - this.startedAt < 5000) {
        void vscode.window.showErrorMessage("Anvil's engine keeps stopping. See Output → Anvil.", "Show log").then((a) => a && this.log.show());
        return; // no restart loop
      }
      void this.start().then(() => this.onRestart());
    });
  }

  send(line: string) {
    this.child?.stdin?.write(line + "\n");
  }

  async restart() {
    const old = this.child;
    this.child = undefined;
    old?.kill();
    await this.start();
    this.onRestart();
  }

  stop() {
    this.stopping = true;
    this.child?.stdin?.end(); // the server stops its turns when stdin closes
  }
}

/** Read-only documents for the "before"/"proposed" sides of a diff. */
class DiffDocs implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private n = 0;
  provideTextDocumentContent(uri: vscode.Uri) {
    return this.docs.get(uri.toString()) ?? "";
  }
  add(name: string, content: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: "anvil", path: `/${++this.n}/${name}` });
    this.docs.set(uri.toString(), content);
    if (this.docs.size > 200) this.docs.delete(this.docs.keys().next().value!);
    return uri;
  }
}

type EditorCtx = { path: string; label: string; selection?: { text: string; startLine: number; endLine: number } };

function editorContext(): EditorCtx | undefined {
  const e = vscode.window.activeTextEditor;
  if (!e || e.document.uri.scheme !== "file") return undefined;
  const s = e.selection;
  // A selection ending at column 0 doesn't include that line.
  const endLine = s.end.character === 0 && s.end.line > s.start.line ? s.end.line : s.end.line + 1;
  return {
    path: e.document.uri.fsPath,
    label: vscode.workspace.asRelativePath(e.document.uri),
    ...(s.isEmpty ? {} : { selection: { text: e.document.getText(s).slice(0, 20_000), startLine: s.start.line + 1, endLine } }),
  };
}

class ChatView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private queued: unknown[] = [];
  private readonly ctx: vscode.ExtensionContext;
  private readonly core: Core;
  private readonly docs: DiffDocs;

  constructor(ctx: vscode.ExtensionContext, core: Core, docs: DiffDocs) {
    this.ctx = ctx;
    this.core = core;
    this.docs = docs;
    core.onLine = (line) => {
      this.post({ type: "rpc", line });
      this.notify(line);
    };
    core.onRestart = () => this.reload();
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, "dist")] };
    view.webview.onDidReceiveMessage((m) => void this.receive(m));
    view.onDidDispose(() => {
      this.view = undefined;
      this.ready = false;
    });
    this.reload();
  }

  /** Messages that matter later (prefill) wait for the UI; protocol lines are dropped until it exists (it re-initializes). */
  post(msg: { type: string; [k: string]: unknown }, queueUntilReady = false) {
    if (this.view && this.ready) void this.view.webview.postMessage(msg);
    else if (queueUntilReady) this.queued.push(msg);
  }

  /** When the panel is hidden, say so if the agent finished or is waiting for an approval. */
  private notify(line: string) {
    if (this.view?.visible || !(line.includes('"turn/completed"') || line.includes('"approval/'))) return;
    let m: { method?: string; params?: { status?: string } };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    const text = m.method?.startsWith("approval/") ? "Anvil needs your approval."
      : m.method === "turn/completed" ? (m.params?.status === "failed" ? "Anvil: the turn failed." : "Anvil finished.") : undefined;
    if (!text) return;
    const show = m.method?.startsWith("approval/") ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void show(text, "Open").then((a) => a && vscode.commands.executeCommand(`${VIEW}.focus`));
  }

  reload() {
    if (!this.view) return;
    this.ready = false;
    const w = this.view.webview;
    const nonce = randomBytes(16).toString("base64");
    const asset = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, "dist", f));
    w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${w.cspSource} data:; font-src ${w.cspSource}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${asset("webview.css")}"></head>
<body><div id="root"></div><script type="module" nonce="${nonce}" src="${asset("webview.js")}"></script></body></html>`;
  }

  private reply(id: unknown, value?: unknown, error?: string) {
    void this.view?.webview.postMessage({ type: "reply", id, value, error });
  }

  // Everything from the webview is untrusted input: check shapes before acting.
  private async receive(m: any) {
    if (!m || typeof m.type !== "string") return;
    switch (m.type) {
      case "ready":
        this.ready = true;
        this.post({ type: "context", ctx: editorContext() });
        for (const q of this.queued.splice(0)) void this.view?.webview.postMessage(q);
        break;
      case "rpc": {
        if (typeof m.line !== "string") return;
        const line = m.line.replace(/\r?\n$/, "");
        if (line && !/[\r\n]/.test(line)) this.core.send(line);
        break;
      }
      case "pickFolder":
        this.reply(m.id, await pickFolder());
        break;
      case "setSecret": {
        if (typeof m.name !== "string" || !/^[\w-]+$/.test(m.name) || typeof m.value !== "string" || !m.value) {
          return this.reply(m.id, undefined, "invalid key");
        }
        await this.ctx.secrets.store(`anvil.key.${m.name}`, m.value);
        const names = new Set<string>(this.ctx.globalState.get(KEY_NAMES, []));
        await this.ctx.globalState.update(KEY_NAMES, [...names.add(m.name)]);
        this.reply(m.id);
        await this.core.restart(); // reloads the webview too
        break;
      }
      case "openDiff":
        if (m.change && typeof m.change.path === "string" && typeof m.cwd === "string") await this.openDiff(m.change, m.cwd, !!m.applied);
        break;
      case "openFile":
        this.reply(m.id, typeof m.path === "string" && await openFile(m.path, typeof m.line === "number" ? m.line : undefined));
        break;
    }
  }

  private async openDiff(change: FileChange, cwd: string, applied: boolean) {
    const target = resolve(cwd, change.movePath ?? change.path);
    const current = await readFile(applied ? target : resolve(cwd, change.path), "utf8").catch(() => undefined);
    let sides: { before: string; after: string };
    try {
      sides = beforeAfter(change, current, applied);
    } catch (e) {
      void vscode.window.showWarningMessage(`Can't show this diff: ${(e as Error).message}`);
      return;
    }
    const name = basename(change.path);
    const left = this.docs.add(name, sides.before);
    // An applied change opens the real file on the right, so it can be edited in place.
    const right = applied && change.kind !== "delete" ? vscode.Uri.file(target) : this.docs.add(name, sides.after);
    await vscode.commands.executeCommand("vscode.diff", left, right,
      `${change.movePath ?? change.path} (Anvil: ${applied ? "applied" : "proposed"})`, { preview: true });
  }
}

/** A file a reply points at: opened in an editor at the line; a folder is revealed in the Explorer. */
async function openFile(path: string, line?: number): Promise<boolean> {
  const uri = vscode.Uri.file(path);
  let stat: vscode.FileStat;
  try {
    stat = await vscode.workspace.fs.stat(uri);
  } catch {
    return false;
  }
  if (stat.type & vscode.FileType.Directory) {
    await vscode.commands.executeCommand("revealInExplorer", uri);
    return true;
  }
  const at = line && Number.isInteger(line) && line > 0 ? new vscode.Position(line - 1, 0) : undefined;
  await vscode.window.showTextDocument(uri, { preview: true, ...(at ? { selection: new vscode.Range(at, at) } : {}) });
  return true;
}

async function pickFolder(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 1) return folders[0]!.uri.fsPath;
  if (folders.length > 1) {
    const pick = await vscode.window.showQuickPick(folders.map((f) => ({ label: f.name, description: f.uri.fsPath, f })),
      { placeHolder: "Which folder should the agent work in?" });
    return pick?.f.uri.fsPath;
  }
  const r = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: "Use this folder" });
  return r?.[0]?.fsPath;
}

export async function activate(ctx: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel("Anvil");
  const core = new Core(ctx, log);
  const docs = new DiffDocs();
  const view = new ChatView(ctx, core, docs);
  await core.start();

  const focusWith = async (prefill?: string) => {
    await vscode.commands.executeCommand(`${VIEW}.focus`);
    if (prefill !== undefined) view.post({ type: "prefill", text: prefill }, true);
  };

  let timer: NodeJS.Timeout | undefined;
  const pushContext = () => {
    clearTimeout(timer);
    timer = setTimeout(() => view.post({ type: "context", ctx: editorContext() }), 150);
  };

  ctx.subscriptions.push(
    log,
    { dispose: () => core.stop() },
    vscode.workspace.registerTextDocumentContentProvider("anvil", docs),
    vscode.window.registerWebviewViewProvider(VIEW, view, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.onDidChangeActiveTextEditor(pushContext),
    vscode.window.onDidChangeTextEditorSelection(pushContext),
    vscode.commands.registerCommand("anvil.open", () => focusWith()),
    vscode.commands.registerCommand("anvil.askAboutSelection", () => focusWith("About the selected code: ")),
    vscode.commands.registerCommand("anvil.restart", () => core.restart()),
    vscode.commands.registerCommand("anvil.openConfig", async () => {
      const p = paths().config;
      if (!existsSync(p)) return vscode.window.showInformationMessage("No config yet. Add a provider in Anvil's Settings first.");
      await vscode.window.showTextDocument(vscode.Uri.file(p));
    }),
    vscode.commands.registerCommand("anvil.fix", (uri: vscode.Uri, line: number, message: string) =>
      focusWith(`Fix this problem in ${vscode.workspace.asRelativePath(uri)}:${line}:\n${message}`)),
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, {
      provideCodeActions(doc, _range, context) {
        return context.diagnostics
          .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
          .slice(0, 3)
          .map((d) => {
            const a = new vscode.CodeAction(`Ask Anvil to fix: ${d.message.split("\n")[0]!.slice(0, 60)}`, vscode.CodeActionKind.QuickFix);
            a.command = { command: "anvil.fix", title: "Ask Anvil to fix", arguments: [doc.uri, d.range.start.line + 1, d.message] };
            return a;
          });
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
  );
}

export function deactivate() {}
