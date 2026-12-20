import type { ApprovalDecision, Item, ThreadSummary, TokenUsage, UserInput } from "@anvil/protocol";
import {
  RiAddLine, RiArchiveLine, RiAttachmentLine, RiArrowGoBackLine, RiChat3Line, RiDeleteBinLine, RiInboxUnarchiveLine, RiPencilLine, RiArrowRightSLine, RiArrowUpLine, RiCloseLine, RiFileTextLine, RiFolderLine, RiFolderOpenLine,
  RiGitBranchLine, RiGitCommitLine, RiGitMergeLine, RiGitPullRequestLine, RiLayoutRightLine, RiSettings3Line, RiSparkling2Line, RiStopFill,
} from "@remixicon/react";
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { ComposerLoader } from "@/components/application/composer-loader/composer-loader";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Input } from "@/components/base/input/input";
import { IconButton } from "@/components/base/buttons/icon-button";
import { Notification } from "@/components/base/notification/notification";
import { Select, SelectItem } from "@/components/base/select/select";
import { Spinner } from "@/components/base/spinner/spinner";
import { Tab, TabList, Tabs } from "@/components/base/tabs/tabs";
import { TextareaBase } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { Diff, ItemView, shownCommand } from "./items.tsx";
import { HostContext, Rpc, type ApprovalRequest, type Bridge, type EditorContext } from "./rpc.ts";
import { Logo } from "./logo.tsx";
import { UpdateCard, useUpdate } from "./update.tsx";
import { SettingsDialog, type SettingsPageId } from "./settings.tsx";

const MODES = {
  "read-only": { label: "Read only", sandboxMode: "read-only", approvalPolicy: "on-request", hint: "Reads freely; asks before any edit or command" },
  auto: { label: "Auto", sandboxMode: "workspace-write", approvalPolicy: "on-request", hint: "Edits the project freely; asks before unknown commands" },
  full: { label: "Full access", sandboxMode: "full-access", approvalPolicy: "never", hint: "Runs anything without asking. No sandbox." },
} as const;
type Mode = keyof typeof MODES;

type Open = { thread: ThreadSummary; items: Item[]; usage?: TokenUsage };
type Pending = { key: number; req: ApprovalRequest; answer: (d: ApprovalDecision) => void };

const remember = (k: string, v?: string) => {
  try {
    if (v === undefined) return localStorage.getItem(k) ?? undefined;
    localStorage.setItem(k, v);
  } catch { /* storage unavailable: defaults are fine */ }
  return v;
};

export function App({ bridge }: { bridge: Bridge }) {
  const rpc = useMemo(() => new Rpc(bridge), [bridge]);
  const [ready, setReady] = useState<string>();
  const [hasConfig, setHasConfig] = useState(true);
  const [view, setView] = useState<"thread" | "changes">("thread");
  const [settings, setSettings] = useState<{ open: boolean; page: SettingsPageId }>({ open: false, page: "provider" });
  const [engine, setEngine] = useState<{ version: string; configPath: string }>();
  const openSettings = (page: SettingsPageId = "provider") => setSettings({ open: true, page });
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [archivedThreads, setArchivedThreads] = useState<ThreadSummary[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [running, setRunning] = useState<Record<string, string>>({}); // threadId -> turnId
  const [approvals, setApprovals] = useState<Pending[]>([]);
  const [banner, setBanner] = useState<{ status: Status; title: string; text: ReactNode; n: number }>();
  const [isolate, setIsolate] = useState(() => remember("worktree") === "1");
  const [mode, setMode] = useState<Mode>(() => (remember("mode") as Mode) in MODES ? remember("mode") as Mode : "auto");
  const [editor, setEditor] = useState<EditorContext>();
  const [prefill, setPrefill] = useState<{ text: string; n: number }>();
  const wide = useMedia("(min-width: 1180px)");
  const [panelOpen, setPanelOpen] = useState(() => remember("panel") !== "0");
  useEffect(() => { remember("panel", panelOpen ? "1" : "0"); }, [panelOpen]);
  const openId = useRef<string | undefined>(undefined);
  openId.current = open?.thread.id;
  const notify = (status: Status, title: string, text: ReactNode) => setBanner((b) => ({ status, title, text, n: (b?.n ?? 0) + 1 }));
  const say = (err: boolean, text: string, title = err ? "Something went wrong" : "Retrying") => notify(err ? "error" : "information", title, text);

  const refreshThreads = () => (void rpc.request("thread/list", { archived: true }).then((r) => setArchivedThreads(r.threads), () => {}),
    rpc.request("thread/list", {}).then((r) => {
    setThreads(r.threads);
    // The core names a thread from its first message; keep the open header in step.
    setOpen((o) => o && { ...o, thread: r.threads.find((t) => t.id === o.thread.id) ?? o.thread });
  }, () => {}));

  /** Rename, archive/restore and delete from the sidebar; the open thread closes when it goes away. */
  async function manage(id: string, action: () => Promise<unknown>, closes = false) {
    try {
      await action();
      if (closes && openId.current === id) setOpen(null);
    } catch (e) {
      say(true, (e as Error).message);
    }
    void refreshThreads();
  }

  useEffect(() => {
    let key = 0;
    rpc.onApproval = (req) => new Promise((answer) => {
      const k = ++key;
      setApprovals((a) => [...a, { key: k, req, answer: (d) => {
        setApprovals((x) => x.filter((p) => p.key !== k));
        answer(d);
      } }]);
    });
    const off = rpc.listen((n) => {
      const p = n.params as { threadId?: string };
      if (n.method === "turn/completed") {
        setRunning(({ [n.params.threadId]: _, ...rest }) => rest);
        setApprovals((a) => a.filter((x) => x.req.params.threadId !== n.params.threadId));
        if (n.params.status === "failed") say(true, n.params.error ?? "The turn failed.");
        void refreshThreads();
        return;
      }
      if (n.method === "error") {
        say(!n.params.retrying, n.params.message);
        return;
      }
      if (p.threadId !== openId.current) return;
      setOpen((o) => {
        if (!o) return o;
        if (n.method === "thread/tokenUsage") return { ...o, usage: n.params.usage };
        if (n.method === "item/started" || n.method === "item/completed") {
          const i = o.items.findIndex((x) => x.id === n.params.item.id);
          const items = [...o.items];
          if (i >= 0) items[i] = n.params.item; else items.push(n.params.item);
          return { ...o, items };
        }
        if (n.method === "item/delta") {
          return { ...o, items: o.items.map((x) => x.id !== n.params.itemId ? x
            : x.type === "agentMessage" || x.type === "reasoning" ? { ...x, text: x.text + n.params.delta }
              : x.type === "commandExecution" ? { ...x, output: x.output + n.params.delta } : x) };
        }
        return o;
      });
    });
    bridge.onContext?.(setEditor);
    bridge.onPrefill?.((text) => {
      setSettings((x) => ({ ...x, open: false }));
      setPrefill((p) => ({ text, n: (p?.n ?? 0) + 1 }));
    });
    rpc.request("initialize", { clientName: "anvil-ui", clientVersion: "0.1.0", protocolVersion: 1 })
      .then((init) => (setEngine({ version: init.serverVersion, configPath: init.configPath }), rpc.request("config/read", {})))
      .then((r) => {
        setHasConfig(!!r.config);
        if (!r.config) openSettings("provider"); // first run: straight to the provider
        setReady("ok");
        void refreshThreads();
      })
      .catch((e: Error) => setReady(`error: ${e.message}`));
    return off;
  }, [rpc]);

  /** `project`: true picks a folder first, a path starts in that folder, false is a chat with no project (the core makes it a private folder). */
  async function newThread(project: boolean | string = true) {
    const cwd = typeof project === "string" ? project : project ? await bridge.pickFolder() : undefined;
    if (project && !cwd) return;
    try {
      const { thread } = await rpc.request("thread/start", { ...(cwd ? { cwd } : {}), worktree: isolate && !!cwd });
      setOpen({ thread, items: [] });
      setView("thread");
      setBanner(undefined);
      void refreshThreads();
    } catch (e) {
      say(true, (e as Error).message);
    }
  }

  async function openThread(id: string) {
    const r = await rpc.request("thread/resume", { threadId: id });
    setOpen({ thread: r.thread, items: r.items });
    setView("thread");
    setBanner(undefined);
  }

  async function send(text: string, withEditor: boolean, attached: Attached[] = []) {
    if (!open) return;
    // "@path" tokens attach files; the active editor (VS Code) attaches its file and selection.
    const files: UserInput[] = [...text.matchAll(/(?:^|\s)@([^\s]+)/g)].map((m) => ({ type: "file", path: m[1]! }));
    files.push(...attached.map((f): UserInput => ({ type: f.kind, path: f.path })));
    if (withEditor && editor) {
      const s = editor.selection;
      if (s) text += `\n\nSelected lines ${s.startLine}-${s.endLine} of ${editor.label}:\n\`\`\`\n${s.text}\n\`\`\``;
      else files.push({ type: "file", path: editor.path });
    }
    const m = MODES[mode];
    setBanner(undefined);
    try {
      const { turnId } = await rpc.request("turn/start", { threadId: open.thread.id,
        input: [{ type: "text", text }, ...files], sandboxMode: m.sandboxMode, approvalPolicy: m.approvalPolicy });
      setRunning((r) => ({ ...r, [open.thread.id]: turnId }));
      if (!open.thread.title) void refreshThreads();
      return true;
    } catch (e) {
      say(true, (e as Error).message);
      return false;
    }
  }

  async function applyWorktree() {
    if (!open?.thread.worktree) return;
    try {
      const r = await rpc.request("worktree/apply", { threadId: open.thread.id });
      if (!r.files.length) say(false, "This thread has no changes to apply.", "Nothing to apply");
      else if (r.conflicts.length) say(true, `Applied with conflicts in: ${r.conflicts.join(", ")}. Resolve them in ${open.thread.worktree.repoRoot}.`, "Conflicts");
      else setBanner((b) => ({ status: "success", title: `Applied ${r.files.length} file${r.files.length > 1 ? "s" : ""}`,
        text: `${r.files.join(", ")} → ${open.thread.worktree!.repoRoot}`, n: (b?.n ?? 0) + 1 }));
    } catch (e) {
      say(true, (e as Error).message);
    }
  }

  const stop = () => open && running[open.thread.id] &&
    rpc.request("turn/interrupt", { threadId: open.thread.id, turnId: running[open.thread.id]! });

  if (!ready) return <Center><Spinner size="lg" aria-label="Starting" /></Center>;
  if (ready.startsWith("error")) return <Center><p className="text-body-regular text-text-error-primary">Could not start the engine. {ready}</p></Center>;

  const busy = !!(open && running[open.thread.id]);
  const mine = approvals.filter((a) => a.req.params.threadId === open?.thread.id);
  const ctx = open?.usage?.contextWindow && open.usage.contextUsed !== undefined
    ? Math.round((open.usage.contextUsed / open.usage.contextWindow) * 100) : undefined;
  const toggleSettings = () => openSettings(settings.page);
  const nChanges = open ? changeCount(open.items) : 0;
  // Wide windows show Changes beside the conversation (like an IDE); narrow ones switch with tabs.
  const sidePanel = wide && panelOpen && !!open;
  const asking = new Set(approvals.map((a) => a.req.params.threadId));

  return (
    <HostContext.Provider value={{ bridge, rpc, cwd: open?.thread.cwd, sidePanel }}>
      <div className="flex h-full flex-col bg-background-full text-text-primary md:flex-row">
        {/* Narrow hosts (the VS Code side panel): threads and settings live in a top bar. */}
        <div className="flex items-center gap-2 border-b border-separator-border p-2 md:hidden">
          <Logo className="size-7 shrink-0" />
          <Select aria-label="Thread" size="sm" className="min-w-0 flex-1" selectedKey={open?.thread.id ?? null}
            onSelectionChange={(k) => k && void openThread(String(k))}
            renderValue={() => open ? open.thread.title || "New thread" : threads.length ? "Threads" : "No threads yet"}>
            {threads.map((t) => <SelectItem key={t.id} id={t.id} textValue={t.title || "Untitled"}>{running[t.id] ? "● " : ""}{t.title || "Untitled"}</SelectItem>)}
          </Select>
          <IconButton icon={RiAddLine} size="small" aria-label="New thread" onClick={() => void newThread()} disabled={!hasConfig} />
          <IconButton icon={RiSettings3Line} size="small" aria-label="Settings" onClick={toggleSettings} />
        </div>

        <Sidebar bridge={bridge} archived={archivedThreads}
          onRename={(id, title) => void manage(id, () => rpc.request("thread/rename", { threadId: id, title }))}
          onArchive={(id, archived) => void manage(id, () => rpc.request("thread/archive", { threadId: id, archived }), archived)}
          onDelete={(id) => void manage(id, () => rpc.request("thread/delete", { threadId: id }), true)} threads={threads} openId={open?.thread.id} running={running} asking={asking} settingsOpen={settings.open} hasConfig={hasConfig}
          onNew={() => void newThread()} onNewIn={(dir) => void newThread(dir === CHATS ? false : dir)} onOpen={(id) => void openThread(id)} onSettings={toggleSettings} />

        <main className="flex min-h-0 min-w-0 flex-1 gap-2 md:py-2 md:pe-2">
          <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background-primary-default md:rounded-3xl md:border md:border-border-button-default">
            {!open ? (
              <Center>
                <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                  <Logo className="size-14" />
                  <h1 className="text-title-3-semibold">{hasConfig ? "Start a thread" : "Add a model provider first"}</h1>
                  <p className="text-body-regular text-text-secondary">{hasConfig
                    ? "Pick a project folder, or just chat: without a project the agent answers, searches and uses your skills, but has no files of yours to work on."
                    : "Anvil works with any OpenAI-compatible, Responses or Anthropic endpoint."}</p>
                  <Button variant="primary" leadingIcon={hasConfig ? RiFolderOpenLine : RiSettings3Line}
                    onClick={() => (hasConfig ? void newThread() : openSettings("provider"))}>{hasConfig ? "Open folder…" : "Open settings"}</Button>
                  {hasConfig && <Button variant="secondary" leadingIcon={RiChat3Line} onClick={() => void newThread(false)}>Chat without a project</Button>}
                  {hasConfig && (
                    <Checkbox isSelected={isolate} onChange={(v) => (setIsolate(v), remember("worktree", v ? "1" : "0"))}>
                      Work in a separate git worktree
                    </Checkbox>
                  )}
                  {banner && <Notification key={banner.n} status={banner.status} title={banner.title} description={banner.text}
                    dismissible onDismiss={() => setBanner(undefined)} className="max-w-none text-start" />}
                </div>
              </Center>
            ) : (
              <>
                <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-separator-border px-4 py-2.5">
                  <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 basis-48 items-center gap-1.5 text-body-2-regular">
                    <RiFolderLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
                    <span className="shrink-0 text-text-tertiary" title={isChat(open.thread.cwd) ? "No project" : open.thread.worktree?.repoRoot ?? open.thread.cwd}>{isChat(open.thread.cwd) ? "Chat" : folderName(open.thread.worktree?.repoRoot ?? open.thread.cwd)}</span>
                    <RiArrowRightSLine className="size-4 shrink-0 text-foreground-icon-quaternary" aria-hidden />
                    <h2 className="truncate text-body-medium text-text-primary" dir="auto">{open.thread.title || "New thread"}</h2>
                  </nav>
                  {open.thread.worktree && (
                    <div className="flex items-center gap-2">
                      <Chip color="purple" variant="subtle" className="gap-1 font-mono" title={open.thread.cwd}>
                        <RiGitBranchLine className="size-3.5" aria-hidden />{open.thread.worktree.branch}
                      </Chip>
                      <Button variant="secondary" size="small" leadingIcon={RiGitMergeLine} disabled={busy} onClick={() => void applyWorktree()}>Apply to repo</Button>
                    </div>
                  )}
                  {wide ? (
                    <IconButton icon={RiLayoutRightLine} size="small" aria-label={panelOpen ? "Hide changes" : "Show changes"} aria-pressed={panelOpen}
                      onClick={() => setPanelOpen(!panelOpen)} />
                  ) : (
                    <Tabs selectedKey={view} onSelectionChange={(k) => setView(k as "thread" | "changes")}>
                      <TabList aria-label="View">
                        <Tab id="thread">Conversation</Tab>
                        <Tab id="changes" count={nChanges || undefined}>Changes</Tab>
                      </TabList>
                    </Tabs>
                  )}
                </header>
                {!wide && view === "changes" ? <Changes items={open.items} thread={open.thread} rpc={rpc} busy={busy} notify={notify} /> : (
                  <Timeline items={open.items} busy={busy}>
                    {mine.map((a) => <ApprovalCard key={a.key} p={a} />)}
                  </Timeline>
                )}
                {banner && (
                  <div className="mx-auto w-full max-w-3xl px-4 pb-2">
                    <Notification key={banner.n} status={banner.status} title={banner.title}
                      description={banner.text} dismissible onDismiss={() => setBanner(undefined)} className="max-w-none" />
                  </div>
                )}
                <Composer busy={busy} onSend={send} onStop={() => void stop()} mode={mode}
                  setMode={(m) => (setMode(m), remember("mode", m))} ctx={ctx} editor={editor} prefill={prefill}
                  model={open.thread.model} folder={isChat(open.thread.cwd) ? "No project" : folderName(open.thread.worktree?.repoRoot ?? open.thread.cwd)}
                  branch={open.thread.worktree?.branch} />
              </>
            )}
          </section>

          {sidePanel && open && (
            <aside aria-label="Changes" className="hidden min-h-0 w-[clamp(360px,38%,640px)] shrink-0 flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default lg:flex">
              <div className="flex items-center gap-2 border-b border-separator-border px-4 py-2.5">
                <RiGitCommitLine className="size-4 text-foreground-icon-secondary" aria-hidden />
                <h2 className="text-body-medium">Changes</h2>
                <DiffStat items={open.items} />
              </div>
              <Changes items={open.items} thread={open.thread} rpc={rpc} busy={busy} notify={notify} compact />
            </aside>
          )}
        </main>
      </div>
      <SettingsDialog isOpen={settings.open} onClose={() => setSettings((x) => ({ ...x, open: false }))}
        page={settings.page} onPageChange={(page) => setSettings((x) => ({ ...x, page }))}
        rpc={rpc} bridge={bridge} onSaved={() => setHasConfig(true)} info={engine} />
    </HostContext.Provider>
  );
}

const CHATS = "\0chats";
/** A thread started without a project lives in the app's own chats folder. */
const isChat = (cwd: string) => /[\\/]chats[\\/]th_[^\\/]+$/.test(cwd);

/** Threads grouped by project folder, newest first, like an editor's explorer. */
function Sidebar({ bridge, archived, onRename, onArchive, onDelete, threads, openId, running, asking, settingsOpen, hasConfig, onNew, onNewIn, onOpen, onSettings }: {
  bridge: Bridge; archived: ThreadSummary[]; onRename: (id: string, title: string) => void;
  onArchive: (id: string, archived: boolean) => void; onDelete: (id: string) => void; threads: ThreadSummary[]; openId?: string; running: Record<string, string>; asking: Set<string>; settingsOpen: boolean; hasConfig: boolean;
  onNew: () => void; onNewIn: (dir: string) => void; onOpen: (id: string) => void; onSettings: () => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const upd = useUpdate(bridge);
  const [showArchived, setShowArchived] = useState(false);
  const groups = new Map<string, ThreadSummary[]>();
  for (const t of threads) {
    const key = isChat(t.cwd) ? CHATS : t.worktree?.repoRoot ?? t.cwd;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const row = "flex min-h-9 w-full items-center gap-2 rounded-xl px-3 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring";
  return (
    <aside className="hidden w-60 shrink-0 flex-col gap-0.5 px-2 py-2 md:flex lg:w-72" aria-label="Threads">
      <div className="flex items-center gap-2 px-2 pb-3 pt-1">
        <Logo className="size-7" />
        <span className="text-headline-semibold">Anvil</span>
      </div>
      <button type="button" className={cx(row, "text-body-medium text-text-secondary hover:bg-background-secondary-hover disabled:opacity-50")} onClick={onNew} disabled={!hasConfig}>
        <RiAddLine className="size-4 text-foreground-icon-secondary" aria-hidden />New thread
      </button>
      <button type="button" aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={onSettings}
        className={cx(row, "text-body-medium", settingsOpen ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover")}>
        <RiSettings3Line className="size-4 text-foreground-icon-secondary" aria-hidden />Settings
      </button>

      <p className="px-3 pb-1 pt-5 text-caption-1-medium text-text-tertiary">Projects</p>
      <nav className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
        {[...groups].map(([dir, list]) => {
          const shut = collapsed.has(dir);
          return (
            <div key={dir} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1">
              <button type="button" aria-expanded={!shut} title={dir}
                onClick={() => setCollapsed((c) => { const n = new Set(c); if (shut) n.delete(dir); else n.add(dir); return n; })}
                className={cx(row, "min-w-0 flex-1 text-body-medium text-text-primary hover:bg-background-secondary-hover")}>
                {shut ? <RiFolderLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
                  : <RiFolderOpenLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />}
                <span className="truncate">{dir === CHATS ? "Chats" : folderName(dir)}</span>
              </button>
              <IconButton icon={RiAddLine} size="small" className="shrink-0" disabled={!hasConfig}
                aria-label={`New thread in ${dir === CHATS ? "Chats" : folderName(dir)}`} onClick={() => onNewIn(dir)} />
              </div>
              {!shut && list.map((t) => (
                <ThreadRow key={t.id} t={t} row={row} active={t.id === openId} busy={!!running[t.id]} asking={asking.has(t.id)}
                  onOpen={() => onOpen(t.id)} onRename={(title) => onRename(t.id, title)} onArchive={() => onArchive(t.id, true)} onDelete={() => onDelete(t.id)} />
              ))}
            </div>
          );
        })}
        {!threads.length && !archived.length && <p className="px-3 text-body-2-regular text-text-tertiary">No threads yet.</p>}
        {archived.length > 0 && (
          <div className="flex flex-col gap-0.5">
            <button type="button" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}
              className={cx(row, "text-body-medium text-text-secondary hover:bg-background-secondary-hover")}>
              <RiArchiveLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
              <span className="truncate">Archived ({archived.length})</span>
            </button>
            {showArchived && archived.map((t) => (
              <ThreadRow key={t.id} t={t} row={row} archived active={t.id === openId} busy={false} asking={false}
                onOpen={() => onOpen(t.id)} onRename={(title) => onRename(t.id, title)} onArchive={() => onArchive(t.id, false)} onDelete={() => onDelete(t.id)} />
            ))}
          </div>
        )}
      </nav>
      <UpdateCard bridge={bridge} u={upd} quiet />
    </aside>
  );
}

/** One thread in the sidebar: open it; on hover rename, archive (or restore) and delete (asks first). */
function ThreadRow({ t, row, active, busy, asking, archived, onOpen, onRename, onArchive, onDelete }: {
  t: ThreadSummary; row: string; active: boolean; busy: boolean; asking: boolean; archived?: boolean;
  onOpen: () => void; onRename: (title: string) => void; onArchive: () => void; onDelete: () => void;
}) {
  const [mode, setMode] = useState<"idle" | "rename" | "delete">("idle");
  const label = t.title || "Untitled";
  if (mode === "rename") {
    return (
      <div className={cx(row, "ps-9 text-body-2-regular")}>
        <input autoFocus defaultValue={label} aria-label="Thread name" dir="auto" onBlur={() => setMode("idle")}
          className="min-w-0 flex-1 bg-transparent text-text-primary outline-none"
          onKeyDown={(e) => {
            if (e.key === "Escape") setMode("idle");
            if (e.key !== "Enter") return;
            const v = e.currentTarget.value.trim();
            setMode("idle");
            if (v && v !== label) onRename(v);
          }} />
      </div>
    );
  }
  if (mode === "delete") {
    return (
      <div role="group" aria-label="Delete thread?" className={cx(row, "ps-9 text-body-2-regular text-text-primary")}>
        <span className="min-w-0 flex-1 truncate" dir="auto">Delete “{label}”?</span>
        <button type="button" autoFocus className="shrink-0 rounded-md px-1.5 text-text-error-primary hover:bg-background-secondary-hover" onClick={onDelete}>Delete</button>
        <button type="button" className="shrink-0 rounded-md px-1.5 hover:bg-background-secondary-hover" onClick={() => setMode("idle")}>Keep</button>
      </div>
    );
  }
  return (
    <div className="group relative flex items-center">
      <button type="button" onClick={onOpen} title={t.cwd}
        className={cx(row, "ps-9 text-body-2-regular", active
          ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover")}>
        <span className="min-w-0 flex-1 truncate" dir="auto">{label}</span>
        {busy || asking
          ? <StatusDot color={asking ? "yellow" : "green"} aria-label={asking ? "Needs approval" : "Running"} />
          : <span className="shrink-0 text-caption-1-regular text-text-tertiary group-focus-within:hidden group-hover:hidden">{ago(t.updatedAt)}</span>}
      </button>
      <span className="absolute end-1 hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
        <IconButton icon={RiPencilLine} size="small" aria-label={`Rename ${label}`} onClick={() => setMode("rename")} />
        <IconButton icon={archived ? RiInboxUnarchiveLine : RiArchiveLine} size="small" aria-label={`${archived ? "Restore" : "Archive"} ${label}`} onClick={onArchive} />
        <IconButton icon={RiDeleteBinLine} size="small" aria-label={`Delete ${label}`} onClick={() => setMode("delete")} />
      </span>
    </div>
  );
}

/** "now", "5m", "3h", "2d": compact like a file explorer. */
function ago(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`;
}

function DiffStat({ items }: { items: Item[] }) {
  const changes = items.flatMap((i) => (i.type === "fileChange" && i.status === "applied" ? i.changes : []));
  const lines = changes.flatMap((c) => c.unifiedDiff.split("\n"));
  const add = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  const del = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  if (!changes.length) return null;
  return (
    <span className="ms-auto flex items-center gap-2 text-caption-1-medium">
      <span className="text-text-tertiary">{new Set(changes.map((c) => c.path)).size} files</span>
      <span className="text-status-lime-text">+{add}</span>
      <span className="text-status-rose-text">−{del}</span>
    </span>
  );
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const f = () => setOn(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, [query]);
  return on;
}

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const changeCount = (items: Item[]) => items.reduce((n, i) => n + (i.type === "fileChange" && i.status === "applied" ? i.changes.length : 0), 0);

function Center({ children }: { children: ReactNode }) {
  return <div className="flex h-full flex-1 items-center justify-center p-6">{children}</div>;
}

/** The scrolling conversation: sticks to the bottom while streaming unless the user scrolled up. */
function Timeline({ items, busy, children }: { items: Item[]; busy: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const fade = useScrollFade();
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const lastLive = busy ? items.at(-1)?.id : undefined;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollFade progress={fade.progress} />
      <div ref={ref} className="flex min-h-0 flex-1 flex-col overflow-y-auto" onScroll={(e) => {
        fade.onScroll(e);
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-5">
          {items.map((i) => <ItemView key={i.id} item={i} live={i.id === lastLive} />)}
          {children}
          {busy && <AgentThinking variant="wave" label="Working" showTimer />}
        </div>
      </div>
    </div>
  );
}

type Status = "error" | "information" | "success";

/** Everything the thread changed, with the git actions: revert, undo, commit, pull request. */
function Changes({ items, thread, rpc, busy, notify, compact = false }: {
  items: Item[]; thread: ThreadSummary; rpc: Rpc; busy: boolean; notify: (s: Status, title: string, text: ReactNode) => void;
  /** In the side panel: full width, tighter padding. */
  compact?: boolean;
}) {
  const changes = items.flatMap((i) => (i.type === "fileChange" && i.status === "applied" ? i.changes : []));
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState<string>();
  const threadId = thread.id;
  const act = async (name: string, fn: () => Promise<void>) => {
    setWorking(name);
    try {
      await fn();
    } catch (e) {
      notify("error", `Could not ${name}`, (e as Error).message);
    } finally {
      setWorking(undefined);
    }
  };
  const blocked = busy || !!working;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={cx("flex w-full flex-col gap-3", compact ? "p-3" : "mx-auto max-w-3xl px-4 py-5")}>
        {changes.length > 0 && (
          <form className="flex flex-col gap-3 rounded-3xl border border-border-button-default p-4" aria-label="Git"
            onSubmit={(e) => {
              e.preventDefault();
              void act("commit", async () => {
                const r = await rpc.request("git/commit", { threadId, ...(message.trim() ? { message } : {}) });
                setMessage("");
                notify("success", `Committed ${r.sha.slice(0, 7)}`, r.message.split("\n")[0]);
              });
            }}>
            <div className="flex flex-wrap items-end gap-2">
              <Input aria-label="Commit message" className="min-w-0 flex-1 basis-60" value={message} onChange={setMessage}
                placeholder="Commit message (leave empty and the model writes it)" />
              <Button type="submit" variant="primary" leadingIcon={RiGitCommitLine} disabled={blocked}>{working === "commit" ? "Committing…" : "Commit"}</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" size="small" leadingIcon={RiArrowGoBackLine} disabled={blocked}
                onClick={() => void act("undo", async () => {
                  const r = await rpc.request("turn/undo", { threadId });
                  notify(r.skipped.length ? "information" : "success", r.restored.length ? `Undid ${r.restored.length} file${r.restored.length > 1 ? "s" : ""}` : "Nothing undone",
                    [r.restored.join(", "), r.skipped.length ? `Changed since, left as is: ${r.skipped.join(", ")}` : ""].filter(Boolean).join(". "));
                })}>Undo last turn</Button>
              {thread.worktree && (
                <Button type="button" variant="secondary" size="small" leadingIcon={RiGitPullRequestLine} disabled={blocked}
                  onClick={() => void act("create the pull request", async () => {
                    const r = await rpc.request("git/pr", { threadId });
                    notify("success", "Draft pull request created", <a href={r.url} target="_blank" rel="noreferrer" className="underline">{r.url}</a>);
                  })}>{working === "create the pull request" ? "Pushing…" : "Create draft PR"}</Button>
              )}
            </div>
            <p className="text-caption-1-regular text-text-tertiary">Commits only the files this thread changed. Your other edits stay uncommitted.</p>
          </form>
        )}
        {changes.length ? changes.map((c, i) => (
          <Diff key={i} change={c} applied onRevert={blocked ? undefined : (hunk) => void act("revert", async () => {
            const path = c.movePath ?? c.path;
            await rpc.request("diff/revert", { threadId, path, ...(hunk !== undefined ? { hunk } : {}) });
            notify("success", hunk === undefined ? `Reverted ${path}` : `Reverted hunk ${hunk + 1} of ${path}`, "The agent has been told.");
          })} />
        )) : <p className="text-body-regular text-text-tertiary">No files changed in this thread yet.</p>}
      </div>
    </div>
  );
}

function ApprovalCard({ p }: { p: Pending }) {
  const r = p.req;
  const exec = r.method === "approval/exec";
  return (
    <section aria-label="Approval needed" className="flex flex-col gap-3 rounded-3xl border border-accent-400 bg-background-primary-default p-4 shadow-md">
      <div className="flex flex-col gap-1">
        <h3 className="text-headline-semibold">{exec ? "Run this command?" : r.method === "approval/mcp" ? `Use ${r.params.server} · ${r.params.tool}?` : "Apply these changes?"}</h3>
        {r.params.reason && <p className="text-body-regular text-text-secondary" dir="auto">{r.params.reason}</p>}
      </div>
      {exec ? (
        <div className="flex flex-col gap-1">
          <pre dir="ltr" className="overflow-x-auto rounded-xl border border-separator-border bg-background-secondary-default p-3 font-mono text-body-2-regular">{shownCommand(r.params.command)}</pre>
          <p className="truncate text-caption-1-regular text-text-tertiary">in <bdi dir="ltr">{r.params.cwd}</bdi></p>
        </div>
      ) : r.method === "approval/mcp" ? (
        <pre dir="ltr" className="max-h-60 overflow-auto rounded-xl border border-separator-border bg-background-secondary-default p-3 font-mono text-body-2-regular">{JSON.stringify(r.params.arguments, null, 2)}</pre>
      ) : r.params.changes.map((c, i) => <Diff key={i} change={c} applied={false} />)}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="small" autoFocus onClick={() => p.answer("approve")}>Allow</Button>
        <Button variant="secondary" size="small" onClick={() => p.answer("approve_for_session")}>{exec ? "Always allow this command"
          : r.method === "approval/mcp" ? "Always allow this tool" : "Allow these files for this thread"}</Button>
        <Button variant="secondary" size="small" onClick={() => p.answer("deny")}>Deny</Button>
        <Button variant="ghost" size="small" onClick={() => p.answer("abort")}>Stop turn</Button>
      </div>
    </section>
  );
}

type Attached = { path: string; kind: "image" | "file"; name: string; size: number; preview?: string };
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function Composer({ busy, onSend, onStop, mode, setMode, ctx, editor, prefill, model, folder, branch }: {
  busy: boolean; onSend: (t: string, withEditor: boolean, attached: Attached[]) => Promise<boolean | undefined>; onStop: () => void;
  mode: Mode; setMode: (m: Mode) => void; ctx?: number; editor?: EditorContext; prefill?: { text: string; n: number };
  model: string; folder: string; branch?: string;
}) {
  const [text, setText] = useState(() => remember("draft") ?? "");
  const [skipEditor, setSkipEditor] = useState<EditorContext>(); // the context the user removed, until it changes
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    box.current?.focus();
  }, [prefill]);
  const withEditor = !!editor && skipEditor !== editor;
  const [attached, setAttached] = useState<Attached[]>([]);
  const [problem, setProblem] = useState("");
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const { rpc } = useContext(HostContext);
  const canSend = !!(text.trim() || attached.length);
  const submit = async () => {
    if (!canSend || busy) return;
    if (await onSend(text.trim() || "See the attached file.", withEditor, attached)) {
      setText("");
      setAttached([]);
      remember("draft", "");
    }
  };
  /** Files from the picker, a drop or a paste: saved by the core, shown as a preview until the message is sent. */
  const attach = async (files: File[]) => {
    setProblem("");
    for (const f of files) {
      try {
        const url = await new Promise<string>((ok, no) => {
          const r = new FileReader();
          r.onload = () => ok(String(r.result));
          r.onerror = () => no(new Error(`cannot read ${f.name}`));
          r.readAsDataURL(f);
        });
        const saved = await rpc!.request("attachment/save", { name: f.name || "pasted-image.png", data: url.slice(url.indexOf(",") + 1) });
        setAttached((a) => [...a, { ...saved, name: f.name || "pasted-image.png", size: f.size, preview: saved.kind === "image" ? url : undefined }]);
      } catch (e) {
        setProblem((e as Error).message);
      }
    }
  };
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-3">
      <ComposerLoader active={busy} radius={24}>
        <div className={cx("flex flex-col rounded-3xl border shadow-xs transition-colors focus-within:border-border-button-active",
          over ? "border-border-button-active bg-background-secondary-hover" : "border-border-button-default")}
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) (e.preventDefault(), setOver(true)); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) (e.preventDefault(), void attach([...e.dataTransfer.files])); }}>
          {editor && (
            <div className="flex px-3 pt-2">
              {withEditor ? (
                <Chip color="soft" variant="subtle" className="h-6 gap-1 pe-0.5 font-mono" title={editor.path} data-context>
                  <RiFileTextLine className="size-3.5" aria-hidden />
                  {editor.label}{editor.selection ? `:${editor.selection.startLine}-${editor.selection.endLine}` : ""}
                  <IconButton icon={RiCloseLine} size="small" className="size-5" aria-label="Don't attach the current file" onClick={() => setSkipEditor(editor)} />
                </Chip>
              ) : (
                <Button variant="ghost" size="xs" leadingIcon={RiAddLine} onClick={() => setSkipEditor(undefined)}>Attach {editor.label}</Button>
              )}
            </div>
          )}
          {(attached.length > 0 || problem) && (
            <div className="flex flex-wrap items-center gap-2 px-3 pt-2" aria-label="Attachments">
              {attached.map((f, i) => (
                <span key={f.path} title={`${f.name} (${fmtSize(f.size)})`}
                  className="group relative flex h-12 items-center gap-2 overflow-hidden rounded-xl border border-border-button-default bg-background-secondary-default pe-7 text-caption-1-medium text-text-secondary">
                  {f.preview ? <img src={f.preview} alt={f.name} className="size-12 object-cover" />
                    : <RiFileTextLine className="ms-3 size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />}
                  <span className={cx("max-w-32 truncate", !f.preview && "pe-1")}>{f.name}</span>
                  <IconButton icon={RiCloseLine} size="small" className="absolute end-0.5 top-0.5 size-5" aria-label={`Remove ${f.name}`}
                    onClick={() => setAttached((a) => a.filter((_, k) => k !== i))} />
                </span>
              ))}
              {problem && <span role="alert" className="text-caption-1-medium text-text-error-primary">{problem}</span>}
            </div>
          )}
          {/* One slim row: the text grows the bar taller; the model and send button stay at its bottom right. */}
          <div className="@container flex items-end gap-2 px-2 py-1.5">
            <input ref={picker} type="file" multiple hidden aria-label="Attach files" onChange={(e) => { void attach([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <div className="flex h-8 shrink-0 items-center">
              <IconButton icon={RiAttachmentLine} size="small" aria-label="Attach files" onClick={() => picker.current?.click()} />
            </div>
            <div className="min-w-0 flex-1">
              <TextareaBase ref={box} aria-label="Message" dir="auto" value={text} rows={1} autoResize maxRows={10}
                fieldClassName="bg-transparent shadow-none ring-0 p-0 ps-2 py-1.5"
                placeholder={busy ? "Working… (Esc to stop)" : "Ask for a change…"}
                onChange={(e) => (setText(e.target.value), remember("draft", e.target.value))}
                onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) (e.preventDefault(), void attach(f)); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), void submit());
                  if (e.key === "Escape" && busy) onStop();
                }} />
            </div>
            <div className="flex h-8 shrink-0 items-center gap-2">
              {ctx !== undefined && <Chip color={ctx > 85 ? "orange" : "soft"} variant="subtle" title="How full the model's context is">{ctx}%</Chip>}
              <Chip color="soft" variant="subtle" className="h-6 min-w-0 max-w-40 gap-1" title={`Model: ${model}`}>
                <RiSparkling2Line className="size-3.5 shrink-0" aria-hidden /><span className="hidden truncate @sm:inline">{model}</span>
              </Chip>
              {busy ? <Button variant="secondary" size="small" iconOnly leadingIcon={RiStopFill} aria-label="Stop" className="rounded-full" onClick={onStop} />
                : <Button variant="primary" size="small" iconOnly leadingIcon={RiArrowUpLine} aria-label="Send" className="rounded-full"
                  onClick={() => void submit()} disabled={!canSend} />}
            </div>
          </div>
        </div>
      </ComposerLoader>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 text-caption-1-medium text-text-tertiary">
        <span className="flex items-center gap-1" title={branch ? "This thread's worktree branch" : "Working directly in the folder"}>
          <RiGitBranchLine className="size-3.5" aria-hidden />{branch ?? "local"}
        </span>
        <span className="flex min-w-0 items-center gap-1"><RiFolderLine className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{folder}</span></span>
        <span className="flex-1" />
        <span title={MODES[mode].hint}>
          <Select aria-label="Permissions" size="sm" className="w-36" selectedKey={mode} onSelectionChange={(k) => k && setMode(k as Mode)}>
            {Object.entries(MODES).map(([k, m]) => <SelectItem key={k} id={k} textValue={m.label}>{m.label}</SelectItem>)}
          </Select>
        </span>
      </div>
    </div>
  );
}
