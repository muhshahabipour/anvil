// Electron main process: owns the window, spawns anvil-core, pipes JSON-RPC lines, keeps API keys encrypted (DPAPI).
import { app, BrowserWindow, dialog, ipcMain, Notification, safeStorage, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { autoUpdater } from "electron-updater";
import { isAbsolute, join } from "node:path";
import { paths } from "@anvil/core/config";

const DIST = __dirname;
// Packaged apps keep the server outside the asar archive so a plain Node process can load it.
const SERVER = join(DIST, "server.mjs").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
const SECRETS = join(paths().data, "secrets.json");
// The Windows sandbox helper: shipped in resources/ by the installer, built into the repo in development.
const SANDBOX = app.isPackaged ? join(process.resourcesPath, "anvil-sandbox.exe")
  : join(DIST, "..", "..", "..", "packages", "sandbox-win", "dist", process.arch, "anvil-sandbox.exe");
// A custom ANVIL_HOME is a separate profile (portable installs, tests): keep the window's storage with it.
if (process.env.ANVIL_HOME) app.setPath("userData", join(process.env.ANVIL_HOME, "electron"));

/** The core's stderr (and our own notes) go to <data>/logs/core.log, kept under ~5 MB, for support requests. */
const log = (() => {
  const dir = join(paths().data, "logs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "core.log");
  if (existsSync(file) && statSync(file).size > 5_000_000) renameSync(file, file + ".1");
  const out = createWriteStream(file, { flags: "a" });
  return (s: string) => out.write(`${new Date().toISOString()} ${s.endsWith("\n") ? s : s + "\n"}`);
})();
process.on("uncaughtException", (e) => log(`[main] uncaught: ${e.stack ?? e}`));

// The built-in browser: a separate Anvil window the agent's browser tool drives over the DevTools protocol. The debugging
// port listens on 127.0.0.1 only, on a random port per launch. ANVIL_NO_BUILTIN_BROWSER=1 leaves it off.
const CDP_PORT = process.env.ANVIL_NO_BUILTIN_BROWSER ? 0 : 20_000 + Math.floor(Math.random() * 30_000);
if (CDP_PORT) app.commandLine.appendSwitch("remote-debugging-port", String(CDP_PORT));
const ENDPOINT = join(paths().data, "browser-endpoint.json");
let browserWin: BrowserWindow | null = null;

async function setupBrowser() {
  if (!CDP_PORT) return;
  browserWin = new BrowserWindow({ show: false, width: 1100, height: 800, title: "Anvil Browser",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "persist:anvil-browser" } });
  browserWin.on("close", (e) => { if (!stopping) { e.preventDefault(); browserWin?.hide(); } }); // keep it for the next page
  browserWin.webContents.setWindowOpenHandler(({ url }) => (/^https?:/.test(url) && void browserWin?.loadURL(url), { action: "deny" }));
  await browserWin.loadURL("data:text/html,<title>anvil-browser</title><body style='font:14px system-ui;color:#888;padding:2em'>Anvil Browser");
  const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as { id: string; title: string }[];
  const mine = targets.find((t) => t.title === "anvil-browser");
  if (!mine) return log("[browser] could not find its own page target");
  writeFileSync(ENDPOINT, JSON.stringify({ port: CDP_PORT, targetId: mine.id }));
  browserWin.webContents.on("did-start-navigation", (_e, url) => {
    if (/^https?:/.test(url) && browserWin && !browserWin.isVisible()) browserWin.showInactive(); // appears when the agent first uses it
  });
}

let win: BrowserWindow | null = null;
let core: ChildProcess | null = null;
let stopping = false;

function readSecrets(): Record<string, string> {
  try {
    const enc: Record<string, string> = JSON.parse(readFileSync(SECRETS, "utf8"));
    return Object.fromEntries(Object.entries(enc).map(([k, v]) => [k, safeStorage.decryptString(Buffer.from(v, "base64"))]));
  } catch {
    return {}; // none saved yet, or unreadable on this account: Settings will ask again
  }
}

function startCore() {
  const child = spawn(process.execPath, [SERVER, "app-server"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ANVIL_APP_SECRETS: JSON.stringify(readSecrets()), ANVIL_SANDBOX_HELPER: SANDBOX },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  core = child;
  let buf = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line) {
        win?.webContents.send("rpc", line);
        notify(line);
      }
    }
  });
  child.stderr!.on("data", (d) => {
    process.stderr.write(`[core] ${d}`);
    log(`[core] ${d}`);
  });
  child.on("exit", (code) => {
    if (core !== child || stopping) return;
    console.error(`core exited (${code}); restarting`);
    log(`[main] core exited with code ${code}; restarting`);
    startCore();
    win?.webContents.reload(); // the UI re-initializes; history is on disk
  });
}

/** A Windows notification when a turn ends or needs approval while the window is in the background. */
function notify(line: string) {
  if (!win || win.isFocused() || !Notification.isSupported()) return;
  if (!line.includes('"turn/completed"') && !line.includes('"approval/')) return;
  let m: { method?: string; params?: { status?: string; error?: string; command?: string[]; tool?: string } };
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  const p = m.params ?? {};
  const [title, body] = m.method === "turn/completed"
    ? [p.status === "failed" ? "Anvil: the turn failed" : "Anvil finished", p.error ?? "The agent is done. Review its changes."]
    : m.method?.startsWith("approval/") ? ["Anvil needs your approval", p.command?.at(-1) ?? p.tool ?? "Review the proposed changes."]
      : [];
  if (!title) return;
  const n = new Notification({ title, body: String(body).slice(0, 200) });
  n.on("click", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  n.show();
}

function restartCore() {
  const old = core;
  core = null;
  old?.kill();
  startCore();
  win?.webContents.reload();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 720, minHeight: 480,
    title: "Anvil",
    icon: join(DIST, "icon.png"),
    backgroundColor: "#f4f4f5",
    autoHideMenuBar: true,
    webPreferences: { preload: join(DIST, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(join(DIST, "index.html"));
  // Links in model output open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("closed", () => {
    win = null;
    // The hidden browser window keeps "all windows closed" from ever happening, so the app would live on, invisible, and
    // the next launch would hit the single-instance lock and exit at once (Windows: it "opens once, then never again").
    app.quit();
  });
}

ipcMain.on("rpc", (_e, msg: unknown) => {
  if (typeof msg !== "string") return;
  const line = msg.replace(/\r?\n$/, ""); // encoders end lines with \n; any other newline would smuggle a second message
  if (line && !/[\r\n]/.test(line)) core?.stdin?.write(line + "\n");
});

ipcMain.handle("pick-folder", async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory"], title: "Open a project folder" });
  return r.canceled ? undefined : r.filePaths[0];
});

/** Where VS Code is installed, if it is: file links then open in it at the line. */
function vscodeInstalled(): boolean {
  const home = app.getPath("home");
  const candidates = process.platform === "win32"
    ? [join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"), join(process.env.ProgramFiles ?? "", "Microsoft VS Code", "Code.exe")]
    : process.platform === "darwin"
      ? ["/Applications/Visual Studio Code.app", join(home, "Applications", "Visual Studio Code.app")]
      : ["/usr/bin/code", "/usr/share/code/code", "/snap/bin/code", "/var/lib/flatpak/exports/bin/com.visualstudio.code"];
  return candidates.some((p) => existsSync(p));
}

// A path from model output: it is opened in an editor or shown in its folder, never run (shell.openPath could start an .exe).
ipcMain.handle("open-file", async (_e, path: unknown, line: unknown) => {
  if (typeof path !== "string" || !isAbsolute(path) || !existsSync(path)) return false;
  const ln = typeof line === "number" && Number.isInteger(line) && line > 0 ? line : undefined;
  if (statSync(path).isFile() && vscodeInstalled()) {
    const p = path.replace(/\\/g, "/");
    // vscode://file/c:/x/a.ts:12 on Windows, vscode://file/Users/x/a.ts:12 elsewhere.
    const url = `vscode://file${p.startsWith("/") ? "" : "/"}${encodeURI(p).replace(/#/g, "%23").replace(/\?/g, "%3F")}${ln ? `:${ln}` : ""}`;
    try {
      await shell.openExternal(url);
      return true;
    } catch { /* fall back to the folder */ }
  }
  shell.showItemInFolder(path);
  return true;
});

ipcMain.handle("set-secret", async (_e, name: unknown, value: unknown) => {
  if (typeof name !== "string" || !/^[\w-]+$/.test(name) || typeof value !== "string" || !value) throw new Error("invalid key");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is not available on this system; use api_key_ref = \"env:VAR\" in config.toml instead.");
  let enc: Record<string, string> = {};
  try {
    enc = JSON.parse(readFileSync(SECRETS, "utf8"));
  } catch { /* first key */ }
  enc[name] = safeStorage.encryptString(value).toString("base64");
  mkdirSync(paths().data, { recursive: true });
  writeFileSync(SECRETS, JSON.stringify(enc, null, 2), { mode: 0o600 });
  restartCore();
});

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
app.whenReady().then(() => {
  if (!existsSync(SERVER)) throw new Error(`missing ${SERVER}; run the build first`);
  startCore();
  createWindow();
  setupUpdates();
  // After the main window has loaded, so it stays the app's first window.
  win?.webContents.once("did-finish-load", () => setupBrowser().catch((e: Error) => log(`[browser] ${e.message}`)));
});

/**
 * Updates: installed builds look at GitHub Releases, tell the window when a newer version exists, and download it only
 * when the user presses Update; it then installs on restart (or on quit). Dev runs and portable profiles (ANVIL_HOME)
 * skip it; ANVIL_NO_UPDATE=1 turns it off. ANVIL_FAKE_UPDATE=<version> pretends that version is out (for the e2e test).
 */
type UpdateInfo = { state: string; [k: string]: unknown };
let update: UpdateInfo = { state: "idle" };
const FAKE_UPDATE = process.env.ANVIL_FAKE_UPDATE;
const RELEASES = "https://github.com/muhshahabipour/anvil/releases/latest";
const canUpdate = () => !!FAKE_UPDATE || (app.isPackaged && !process.env.ANVIL_HOME && !process.env.ANVIL_NO_UPDATE);
const setUpdate = (u: UpdateInfo) => {
  update = u;
  win?.webContents.send("update", u);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setupUpdates() {
  autoUpdater.autoDownload = false;
  autoUpdater.logger = { info: (m: unknown) => log(`[update] ${m}`), warn: (m: unknown) => log(`[update] ${m}`),
    error: (m: unknown) => log(`[update] ${m}`), debug: () => {} };
  autoUpdater.on("checking-for-update", () => setUpdate({ state: "checking" }));
  autoUpdater.on("update-available", (i) => {
    setUpdate({ state: "available", version: i.version });
    notifyUpdate(i.version);
  });
  autoUpdater.on("update-not-available", () => setUpdate({ state: "uptodate" }));
  autoUpdater.on("download-progress", (p) => setUpdate({ state: "downloading", version: String(update.version ?? ""), percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => setUpdate({ state: "ready", version: i.version }));
  autoUpdater.on("error", (e) => setUpdate({ state: "error", message: e.message, version: update.version }));
  if (!canUpdate()) return;
  // Check at start (a little late, so a slow network at login is not an instant error), then every 3 hours and
  // whenever the window gets focus after an hour. A failed check is retried too (offline at start is common).
  const again = () => { if (update.state === "idle" || update.state === "uptodate" || update.state === "error") void checkUpdate(); };
  setTimeout(again, 5000).unref();
  setInterval(again, 3 * 3600_000).unref();
  app.on("browser-window-focus", () => { if (Date.now() - lastCheck > 3600_000) again(); });
}

let lastCheck = 0;
let notifiedVersion = "";
/** One system notification per new version; clicking it brings the window forward, where the sidebar card offers Update. */
function notifyUpdate(version: string) {
  if (notifiedVersion === version || !Notification.isSupported()) return;
  notifiedVersion = version;
  const n = new Notification({ title: "Anvil: a new version is out", body: `Version ${version} is ready to download. Open Anvil and press Update.` });
  n.on("click", () => {
    if (win?.isMinimized()) win.restore();
    win?.show();
    win?.focus();
  });
  n.show();
}

async function checkUpdate() {
  if (!canUpdate()) return setUpdate({ state: "unavailable" });
  if (FAKE_UPDATE) {
    setUpdate({ state: "checking" });
    await wait(150);
    if (FAKE_UPDATE === "none") return setUpdate({ state: "uptodate" });
    setUpdate({ state: "available", version: FAKE_UPDATE });
    return notifyUpdate(FAKE_UPDATE);
  }
  lastCheck = Date.now();
  try {
    await autoUpdater.checkForUpdates();
  } catch (e) {
    setUpdate({ state: "error", message: (e as Error).message });
  }
}

async function downloadUpdate() {
  const version = String(update.version ?? "");
  if (FAKE_UPDATE) {
    for (const percent of [10, 60, 100]) { setUpdate({ state: "downloading", version, percent }); await wait(150); }
    return setUpdate({ state: "ready", version });
  }
  setUpdate({ state: "downloading", version, percent: 0 });
  try {
    await autoUpdater.downloadUpdate();
  } catch (e) {
    setUpdate({ state: "error", message: (e as Error).message, version });
  }
}

ipcMain.handle("update-get", () => update);
ipcMain.handle("update-check", () => checkUpdate());
ipcMain.handle("update-download", () => downloadUpdate());
ipcMain.handle("update-install", async () => {
  if (FAKE_UPDATE) return void ((globalThis as { installed?: boolean }).installed = true);
  // The installer cannot replace Anvil.exe while any process of it lives: the engine runs from the same exe
  // (ELECTRON_RUN_AS_NODE) and the browser window is hidden rather than closed. Stop both first, then install
  // silently and start the new version ourselves (the default leaves the app closed).
  stopping = true;
  rmSync(ENDPOINT, { force: true });
  browserWin?.destroy();
  const old = core;
  core = null;
  if (old && old.exitCode === null) {
    const gone = new Promise((r) => old.once("exit", r));
    old.stdin?.end();
    await Promise.race([gone, wait(3000)]);
    old.kill();
  }
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
});
ipcMain.handle("update-release", () => shell.openExternal(RELEASES));
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  stopping = true;
  rmSync(ENDPOINT, { force: true });
  core?.stdin?.end(); // the server stops running turns when stdin closes
});
