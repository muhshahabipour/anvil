// The UI's only way to the core: JSON-RPC lines through a host-provided bridge (Electron IPC now, VS Code webview later).
import { createContext } from "react";
import {
  clientSide, decode, encodeRequest, encodeResult, parseResult,
  type ApprovalDecision, type ClientMethod, type FileChange, type NotificationMethod, type Notification, type ParamsIn, type Result,
  type ServerParams,
} from "@anvil/protocol";

/** Where an app update stands (the desktop app; other hosts update through their own store). */
export type UpdateState =
  | { state: "idle" | "checking" | "uptodate" | "unavailable" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "error"; message: string; version?: string };

export interface UpdateApi {
  get(): Promise<UpdateState>;
  on(cb: (u: UpdateState) => void): void;
  check(): Promise<void>;
  download(): Promise<void>;
  /** Quit and install the downloaded update. */
  install(): Promise<void>;
  /** Open the release page, for when the in-app update cannot finish. */
  openRelease(): Promise<void>;
}

export interface Bridge {
  send(line: string): void;
  onLine(cb: (line: string) => void): void;
  /** Native folder picker. */
  pickFolder(): Promise<string | undefined>;
  /** Store an API key in the host's protected storage; the host restarts the core so it can read it. */
  setSecret(name: string, value: string): Promise<void>;
  /** Open a file a reply points at (absolute path), at `line` where the host can. False: it does not exist. */
  openFile?(path: string, line?: number): Promise<boolean>;
  /** In-app updates (desktop app only). */
  update?: UpdateApi;
  // Optional host features (the VS Code extension provides them; the desktop app does not).
  /** Show a change in the host's own diff editor. `applied`: the change is already on disk. */
  openDiff?(change: FileChange, cwd: string, applied: boolean): void;
  /** The active editor's file and selection, pushed whenever they change. */
  onContext?(cb: (ctx: EditorContext | undefined) => void): void;
  /** Text the host wants in the composer, e.g. from a "fix this problem" quick fix. */
  onPrefill?(cb: (text: string) => void): void;
}

export type EditorContext = { path: string; label: string; selection?: { text: string; startLine: number; endLine: number } };

/** Lets deep components (diffs) reach the host and the open thread's folder. */
export const HostContext = createContext<{ bridge?: Bridge; rpc?: Rpc; cwd?: string; sidePanel?: boolean }>({});

export type ApprovalRequest =
  | { method: "approval/exec"; params: ServerParams<"approval/exec"> }
  | { method: "approval/mcp"; params: ServerParams<"approval/mcp"> }
  | { method: "approval/patch"; params: ServerParams<"approval/patch"> };

type AnyNote = { [M in NotificationMethod]: { method: M; params: Notification<M> } }[NotificationMethod];

export class Rpc {
  private id = 0;
  private readonly waiting = new Map<number, { method: ClientMethod; ok: (r: unknown) => void; fail: (e: Error) => void }>();
  private readonly listeners = new Set<(n: AnyNote) => void>();
  onApproval: (req: ApprovalRequest) => Promise<ApprovalDecision> = async () => "deny";
  private readonly bridge: Bridge;

  constructor(bridge: Bridge) {
    this.bridge = bridge;
    bridge.onLine((line) => this.receive(line));
  }

  request<M extends ClientMethod>(method: M, params: ParamsIn<M>): Promise<Result<M>> {
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.waiting.set(id, { method, ok: ok as (r: unknown) => void, fail });
      this.bridge.send(encodeRequest(id, method, params));
    });
  }

  listen(fn: (n: AnyNote) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private receive(line: string) {
    let m;
    try {
      m = decode(line, clientSide);
    } catch (e) {
      console.error("bad message from core", e, line);
      return;
    }
    if (m.kind === "notification") {
      for (const l of this.listeners) l({ method: m.method, params: m.params } as AnyNote);
    } else if (m.kind === "request") {
      const id = m.id;
      this.onApproval({ method: m.method, params: m.params } as ApprovalRequest)
        .catch((): ApprovalDecision => "deny")
        .then((decision) => this.bridge.send(encodeResult(id, { decision })));
    } else {
      const w = typeof m.id === "number" ? this.waiting.get(m.id) : undefined;
      if (!w) return;
      this.waiting.delete(m.id as number);
      if (m.kind === "error") w.fail(new Error(m.error.message));
      else {
        try {
          w.ok(parseResult(w.method, m.result));
        } catch (e) {
          w.fail(e as Error);
        }
      }
    }
  }
}
