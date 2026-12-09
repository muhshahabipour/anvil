// The interactive CLI talks to an AppServer in this same process over the JSON-RPC protocol the desktop app and the
// VS Code extension use, so threads, resume, diffs, approvals and /review behave the same everywhere.
import { AppServer, paths } from "@anvil/core";
import {
  PROTOCOL_VERSION, clientSide, decode, encodeRequest, encodeResult, parseResult,
  type ApprovalDecision, type ClientMethod, type Notification, type NotificationMethod, type ParamsIn, type Result, type ServerParams,
} from "@anvil/protocol";

export type Approval =
  | { method: "approval/exec"; params: ServerParams<"approval/exec"> }
  | { method: "approval/mcp"; params: ServerParams<"approval/mcp"> }
  | { method: "approval/patch"; params: ServerParams<"approval/patch"> };
export type Note = { [M in NotificationMethod]: { method: M; params: Notification<M> } }[NotificationMethod];

export class Client {
  private id = 0;
  private readonly waiting = new Map<number, { method: ClientMethod; ok: (r: unknown) => void; fail: (e: Error) => void }>();
  private readonly server: AppServer;
  onNote: (n: Note) => void = () => {};
  onApproval: (a: Approval) => Promise<ApprovalDecision> = async () => "deny";

  constructor(configPath = paths().config, dataDir = paths().data, version = "0.0.0") {
    // The server answers asynchronously, so a reply never re-enters the caller's stack.
    this.server = new AppServer((line) => queueMicrotask(() => this.receive(line)), { configPath, dataDir, version });
  }

  async start(version: string) {
    await this.request("initialize", { clientName: "anvil-cli", clientVersion: version, protocolVersion: PROTOCOL_VERSION });
  }

  request<M extends ClientMethod>(method: M, params: ParamsIn<M>): Promise<Result<M>> {
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.waiting.set(id, { method, ok: ok as (r: unknown) => void, fail });
      this.server.handleLine(encodeRequest(id, method, params).replace(/\n$/, ""));
    });
  }

  shutdown() {
    return this.server.shutdown();
  }

  private receive(text: string) {
    for (const line of text.split("\n")) {
      if (!line) continue;
      const m = decode(line, clientSide);
      if (m.kind === "notification") this.onNote({ method: m.method, params: m.params } as Note);
      else if (m.kind === "request") {
        const id = m.id;
        this.onApproval({ method: m.method, params: m.params } as Approval)
          .catch((): ApprovalDecision => "deny")
          .then((decision) => this.server.handleLine(encodeResult(id, { decision }).replace(/\n$/, "")));
      } else {
        const w = typeof m.id === "number" ? this.waiting.get(m.id) : undefined;
        if (!w) continue;
        this.waiting.delete(m.id as number);
        if (m.kind === "response") w.ok(parseResult(w.method, m.result));
        else w.fail(new Error(m.error.message));
      }
    }
  }
}
