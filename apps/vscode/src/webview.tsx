// Runs inside the VS Code webview: the shared UI with a postMessage bridge to the extension host.
import { mount, type Bridge, type EditorContext } from "@anvil/ui";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vs = acquireVsCodeApi();

let onLine: (l: string) => void = () => {};
let onCtx: ((c: EditorContext | undefined) => void) | undefined;
let onPrefill: ((t: string) => void) | undefined;
let lastCtx: EditorContext | undefined;
let pendingPrefill: string | undefined;
const waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
let n = 0;

window.addEventListener("message", (e: MessageEvent) => {
  const m = e.data;
  if (m?.type === "rpc" && typeof m.line === "string") onLine(m.line);
  else if (m?.type === "reply") {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.fail(new Error(m.error));
    else w?.ok(m.value);
  } else if (m?.type === "context") {
    lastCtx = m.ctx ?? undefined;
    onCtx?.(lastCtx);
  } else if (m?.type === "prefill" && typeof m.text === "string") {
    if (onPrefill) onPrefill(m.text);
    else pendingPrefill = m.text;
  }
});

const call = <T,>(type: string, extra: object = {}) => new Promise<T>((ok, fail) => {
  const id = ++n;
  waiting.set(id, { ok, fail });
  vs.postMessage({ type, id, ...extra });
});

const bridge: Bridge = {
  send: (line) => vs.postMessage({ type: "rpc", line }),
  onLine: (cb) => (onLine = cb),
  pickFolder: () => call<string | undefined>("pickFolder"),
  setSecret: (name, value) => call<void>("setSecret", { name, value }),
  openDiff: (change, cwd, applied) => vs.postMessage({ type: "openDiff", change, cwd, applied }),
  openFile: (path, line) => call<boolean>("openFile", { path, line }),
  onContext: (cb) => {
    onCtx = cb;
    cb(lastCtx);
  },
  onPrefill: (cb) => {
    onPrefill = cb;
    if (pendingPrefill !== undefined) cb(pendingPrefill), (pendingPrefill = undefined);
  },
};

mount(document.getElementById("root")!, bridge);
vs.postMessage({ type: "ready" });
