// Provider settings: the one screen that makes this product different. Keys go to the host's secret store, never the core.
import { Config, type Result } from "@anvil/protocol";
import { RiBookOpenLine, RiInformationLine, RiListCheck2, RiPaletteLine, RiPlugLine, RiRobot2Line } from "@remixicon/react";
import { useEffect, useState, type ReactNode } from "react";
import { SettingsModal } from "@/components/application/settings/settings-modal";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Logo } from "./logo.tsx";
import { setThemeChoice, themeChoice, type ThemeChoice } from "./theme.ts";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Input } from "@/components/base/input/input";
import { Notification } from "@/components/base/notification/notification";
import { Select, SelectItem } from "@/components/base/select/select";
import type { Bridge, Rpc } from "./rpc.ts";
import { UpdateCard, useUpdate } from "./update.tsx";

type Cfg = NonNullable<Result<"config/read">["config"]>;
type Test = Result<"provider/test">;
type Wire = "chat" | "responses" | "anthropic";

const EMPTY = { id: "", name: "", baseUrl: "", wireApi: "chat" as Wire, model: "", contextWindow: "", images: false };
const WIRES: { id: Wire; label: string }[] = [
  { id: "chat", label: "OpenAI Chat Completions (Ollama, vLLM, OpenRouter, …)" },
  { id: "responses", label: "OpenAI Responses" },
  { id: "anthropic", label: "Anthropic Messages" },
];
const NEW = "__new__";

function ProviderSettings({ rpc, bridge, onSaved }: { rpc: Rpc; bridge: Bridge; onSaved: () => void }) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [path, setPath] = useState("");
  const [fileError, setFileError] = useState<string>();
  const [editing, setEditing] = useState<string>("");
  const [f, setF] = useState(EMPTY);
  const [key, setKey] = useState("");
  const [makeDefault, setMakeDefault] = useState(true);
  const [busy, setBusy] = useState<string>();
  const [msg, setMsg] = useState<{ ok: boolean; text: string; n: number }>();
  const [models, setModels] = useState<string[]>([]);
  const [test, setTest] = useState<Test & { n: number }>();
  const note = (ok: boolean, text: string) => setMsg((m) => ({ ok, text, n: (m?.n ?? 0) + 1 }));

  const load = async () => {
    const r = await rpc.request("config/read", {});
    setCfg(r.config);
    setPath(r.path);
    setFileError(r.error);
    pick(r.config, r.config?.modelProvider ?? "");
  };
  useEffect(() => { void load(); }, []);

  function pick(c: Cfg | null, id: string) {
    setEditing(id);
    setKey("");
    setTest(undefined);
    setModels([]);
    setMsg(undefined);
    const p = c?.providers[id];
    if (!p) return setF({ ...EMPTY }), setMakeDefault(!c);
    const model = c.modelProvider === id ? c.model : Object.keys(p.models)[0] ?? "";
    const info = p.models[model];
    setF({ id, name: p.name, baseUrl: p.baseUrl, wireApi: p.wireApi, model,
      contextWindow: info?.contextWindow ? String(info.contextWindow) : "", images: info?.supportsImages ?? false });
    setMakeDefault(c.modelProvider === id);
  }

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const saved = cfg?.providers[editing];

  async function save() {
    setMsg(undefined);
    const id = editing || f.id.trim();
    if (!/^[\w-]+$/.test(id)) return note(false, "Provider id: letters, digits, - and _ only.");
    const prev = cfg?.providers[id];
    const info = { ...prev?.models[f.model], supportsImages: f.images,
      ...(f.contextWindow ? { contextWindow: Number(f.contextWindow) } : {}) };
    const draft = {
      ...(cfg ?? {}),
      modelProvider: makeDefault || !cfg ? id : cfg.modelProvider,
      model: makeDefault || !cfg ? f.model.trim() : cfg.model,
      providers: {
        ...(cfg?.providers ?? {}),
        [id]: { ...prev, name: f.name.trim() || id, baseUrl: f.baseUrl.trim(), wireApi: f.wireApi,
          ...(key || prev?.apiKeyRef ? { apiKeyRef: key ? `app:${id}` : prev?.apiKeyRef } : {}),
          models: { ...(prev?.models ?? {}), ...(f.model.trim() ? { [f.model.trim()]: info } : {}) } },
      },
    };
    const parsed = Config.safeParse(draft);
    if (!parsed.success) return note(false, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"));
    setBusy("save");
    try {
      await rpc.request("config/write", { config: parsed.data });
      if (key) {
        note(true, "Saved. Restarting the engine to load the new key…");
        await bridge.setSecret(id, key); // the host restarts the core and reloads this window
        return;
      }
      note(true, "Saved.");
      await load();
      pick(parsed.data, id);
      onSaved();
    } catch (e) {
      note(false, (e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  async function run(kind: "test" | "models") {
    setBusy(kind);
    setMsg(undefined);
    try {
      if (kind === "test") setTest({ ...(await rpc.request("provider/test", { provider: editing })), n: Date.now() });
      else {
        const m = (await rpc.request("provider/listModels", { provider: editing })).models;
        setModels(m);
        note(true, `${m.length} models available. Pick one under Model.`);
      }
    } catch (e) {
      note(false, (e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  const keyHint = saved?.apiKeyRef?.startsWith("app:") ? "A key is saved. Leave empty to keep it."
    : saved?.apiKeyRef ? `Read from ${saved.apiKeyRef}.` : "Leave empty for local servers. Stored encrypted on this machine.";

  return (
    <div className="flex w-full max-w-xl flex-col gap-6">
        <p className="text-body-regular text-text-secondary">
          Any OpenAI-compatible, OpenAI Responses or Anthropic endpoint. Saved to <bdi dir="ltr" className="font-mono text-body-2-regular wrap-anywhere">{path}</bdi>.
        </p>
        {fileError && <Notification status="error" title="config.toml was not loaded" description={fileError} className="max-w-none" />}

        <Select label="Provider" selectedKey={editing || NEW} onSelectionChange={(k) => pick(cfg, k === NEW ? "" : String(k))}>
          {[...Object.entries(cfg?.providers ?? {}).map(([id, p]) => <SelectItem key={id} id={id} textValue={p.name}>{p.name} ({id})</SelectItem>),
            <SelectItem key={NEW} id={NEW} textValue="New provider">+ New provider</SelectItem>]}
        </Select>

        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {!editing && <Input label="Id" hint="Short name used in config, e.g. mygateway" placeholder="mygateway" isRequired value={f.id} onChange={(v) => set("id", v)} />}
          <Input label="Display name" placeholder="My Gateway" value={f.name} onChange={(v) => set("name", v)} />
          <Input label="Base URL" hint="Usually ends in /v1" type="url" placeholder="https://llm.example.com/v1" isRequired value={f.baseUrl} onChange={(v) => set("baseUrl", v)} />
          <Select label="API" selectedKey={f.wireApi} onSelectionChange={(k) => set("wireApi", k as Wire)}>
            {WIRES.map((w) => <SelectItem key={w.id} id={w.id} textValue={w.label}>{w.label}</SelectItem>)}
          </Select>
          <Input label="API key" hint={keyHint} type="password" autoComplete="off" placeholder={saved?.apiKeyRef ? "••••••••" : ""} value={key} onChange={setKey} />
          {models.length > 0 ? (
            <Select label="Model" selectedKey={f.model || null} onSelectionChange={(k) => set("model", String(k))}>
              {models.map((m) => <SelectItem key={m} id={m} textValue={m}>{m}</SelectItem>)}
            </Select>
          ) : (
            <Input label="Model" placeholder="model id" isRequired value={f.model} onChange={(v) => set("model", v)} />
          )}
          <Input label="Context window" hint="Tokens. Shows how full the conversation is." inputMode="numeric" placeholder="128000"
            value={f.contextWindow} onChange={(v) => set("contextWindow", v.replace(/\D/g, ""))} />
          <div className="flex flex-col gap-2">
            <Checkbox isSelected={f.images} onChange={(v) => set("images", v)}>Model accepts images</Checkbox>
            <Checkbox isSelected={makeDefault} isDisabled={!cfg} onChange={setMakeDefault}>Use for new threads</Checkbox>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={!!busy}>{busy === "save" ? "Saving…" : "Save"}</Button>
            <Button type="button" variant="secondary" leadingIcon={RiPlugLine} disabled={!saved || !!busy} onClick={() => void run("test")}>
              {busy === "test" ? "Testing…" : "Test connection"}</Button>
            <Button type="button" variant="secondary" leadingIcon={RiListCheck2} disabled={!saved || !!busy} onClick={() => void run("models")}>
              {busy === "models" ? "Loading…" : "Fetch models"}</Button>
          </div>
        </form>

        {msg && <Notification key={msg.n} status={msg.ok ? "success" : "error"} title={msg.ok ? "Done" : "Not saved"} description={msg.text}
          dismissible onDismiss={() => setMsg(undefined)} className="max-w-none" />}
        {test && (test.ok ? (
          <Notification key={test.n} status={test.tools ? "success" : "error"} title={`Connected in ${test.latencyMs} ms`}
            description={test.tools ? `Streaming ${test.streaming ? "yes" : "no"} · tool calling yes`
              : "Tool calling: no. This model cannot use tools, so the agent cannot work with it."} className="max-w-none" />
        ) : <Notification key={test.n} status="error" title="Connection failed" description={test.error} className="max-w-none" />)}
    </div>
  );
}

/** Read-only status of the MCP servers in config.toml ([mcp_servers.<name>]). */
function McpServers({ rpc }: { rpc: Rpc }) {
  const [servers, setServers] = useState<Result<"mcp/list">["servers"]>();
  useEffect(() => { rpc.request("mcp/list", {}).then((r) => setServers(r.servers), () => setServers([])); }, []);
  if (!servers) return <p className="text-body-regular text-text-tertiary">Connecting…</p>;
  return (
    <section className="flex max-w-xl flex-col gap-3" aria-label="MCP servers">
      <p className="text-body-regular text-text-secondary">Tools from these servers are offered to the agent. Read-only tools run without asking; others need approval.</p>
      {!servers.length && (
        <pre dir="ltr" className="overflow-x-auto rounded-xl border border-separator-border bg-background-secondary-default p-3 font-mono text-body-2-regular">{`# config.toml
[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env_ref = { GITHUB_TOKEN = "env:GITHUB_TOKEN" }`}</pre>
      )}
      {servers.length > 0 && <ul className="flex flex-col divide-y divide-separator-border rounded-2xl border border-border-button-default">
        {servers.map((s) => (
          <li key={s.name} className="flex flex-col gap-1 px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-body-medium">{s.name}</span>
              <Chip color={s.status === "ready" ? "lime" : s.status === "starting" ? "blue" : "rose"} variant="subtle">
                {s.status === "ready" ? `${s.tools.length} tools` : s.status.replace("_", " ")}</Chip>
            </div>
            {s.error && <p className="text-caption-1-regular text-text-error-primary">{s.error}</p>}
          </li>
        ))}
      </ul>}
    </section>
  );
}

function Appearance() {
  const [choice, setChoice] = useState<ThemeChoice>(themeChoice);
  const options: { id: ThemeChoice; label: string; hint: string }[] = [
    { id: "system", label: "System", hint: "Follow Windows, or VS Code's theme in the extension" },
    { id: "light", label: "Light", hint: "Always light" },
    { id: "dark", label: "Dark", hint: "Always dark" },
  ];
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <p className="text-body-medium text-text-primary">Theme</p>
      <SegmentedControl aria-label="Theme" selectedKeys={new Set([choice])}
        onSelectionChange={(keys) => {
          const k = [...keys][0] as ThemeChoice | undefined;
          if (k) (setChoice(k), setThemeChoice(k));
        }}>
        {options.map((o) => <SegmentedControlItem key={o.id} id={o.id}>{o.label}</SegmentedControlItem>)}
      </SegmentedControl>
      <p className="text-body-2-regular text-text-tertiary">{options.find((o) => o.id === choice)?.hint}</p>
    </div>
  );
}

function Skills({ rpc, info }: { rpc: Rpc; info?: { version: string; configPath: string } }) {
  const [skills, setSkills] = useState<Result<"skills/list">["skills"]>();
  useEffect(() => { rpc.request("skills/list", {}).then((r) => setSkills(r.skills), () => setSkills([])); }, []);
  const dir = info ? `${info.configPath.replace(/[\\/][^\\/]*$/, "")}/skills` : "the app's skills folder";
  return (
    <section className="flex max-w-xl flex-col gap-3" aria-label="Skills">
      <p className="text-body-regular text-text-secondary">A skill is a folder with a SKILL.md (name and description at the top, then instructions). The agent reads one when a task matches it. These work in every thread, with or without a project; a project's own .anvil/skills adds more.</p>
      <p className="text-body-2-regular text-text-tertiary">Put them in <bdi dir="ltr" className="font-mono wrap-anywhere">{dir}</bdi></p>
      {!skills ? <p className="text-body-regular text-text-tertiary">Loading…</p>
        : !skills.length ? <p className="text-body-regular text-text-tertiary">No skills yet.</p>
        : (
          <ul className="flex flex-col divide-y divide-separator-border">
            {skills.map((k) => (
              <li key={k.path} className="flex flex-col gap-0.5 py-2.5" title={k.path}>
                <span className="font-mono text-body-medium">{k.name}</span>
                <span className="text-body-2-regular text-text-secondary">{k.description}</span>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

function About({ info, bridge }: { info?: { version: string; configPath: string }; bridge: Bridge }) {
  const upd = useUpdate(bridge);
  const row = (label: string, value: ReactNode) => (
    <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:gap-4">
      <span className="w-40 shrink-0 text-body-medium text-text-secondary">{label}</span>
      <span className="min-w-0 text-body-regular text-text-primary">{value}</span>
    </div>
  );
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <div className="flex items-center gap-3">
        <Logo className="size-12" />
        <div>
          <p className="text-headline-semibold">Anvil</p>
          <p className="text-body-2-regular text-text-tertiary">Coding agent for any model provider</p>
        </div>
      </div>
      <div className="flex flex-col divide-y divide-separator-border">
        {row("Engine version", info?.version ?? "…")}
        {row("Settings file", <bdi dir="ltr" className="font-mono text-body-2-regular wrap-anywhere">{info?.configPath ?? "…"}</bdi>)}
        {bridge.update && row("Updates", <UpdateCard bridge={bridge} u={upd} />)}
        {row("Keyboard", "Enter sends · Shift+Enter new line · Esc stops the agent")}
        {row("Commands", <span className="font-mono text-body-2-regular">/review /init /compact</span>)}
      </div>
    </div>
  );
}

export type SettingsPageId = "provider" | "mcp" | "skills" | "appearance" | "about";

/** Settings as a modal (BoardUI's settings shell) with Anvil's own pages. */
export function SettingsDialog({ isOpen, onClose, page, onPageChange, rpc, bridge, onSaved, info }: {
  isOpen: boolean; onClose: () => void; page: SettingsPageId; onPageChange: (p: SettingsPageId) => void;
  rpc: Rpc; bridge: Bridge; onSaved: () => void; info?: { version: string; configPath: string };
}) {
  return (
    <SettingsModal isOpen={isOpen} onClose={onClose} page={page} onPageChange={(p) => onPageChange(p as SettingsPageId)}
      groups={[
        { label: "Agent", sections: [
          { id: "provider", label: "Model provider", icon: RiRobot2Line, body: <ProviderSettings rpc={rpc} bridge={bridge} onSaved={onSaved} /> },
          { id: "skills", label: "Skills", icon: RiBookOpenLine, body: <Skills rpc={rpc} info={info} /> },
          { id: "mcp", label: "MCP servers", icon: RiPlugLine, body: <McpServers rpc={rpc} /> },
        ] },
        { label: "App", sections: [
          { id: "appearance", label: "Appearance", icon: RiPaletteLine, body: <Appearance /> },
          { id: "about", label: "About", icon: RiInformationLine, body: <About info={info} bridge={bridge} /> },
        ] },
      ]} />
  );
}
