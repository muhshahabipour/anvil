// JSON-RPC 2.0 framing over newline-delimited JSON (stdio), with every message validated at the boundary.
import { z } from "zod";
import {
  clientRequests, serverNotifications, serverRequests,
  type ClientMethod, type NotificationMethod, type ServerMethod,
} from "./methods.ts";

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

export class ProtocolError extends Error {
  readonly code: number;
  readonly id: string | number | null;
  constructor(code: number, message: string, id: string | number | null = null) {
    super(message);
    this.code = code;
    this.id = id;
  }
}

const Id = z.union([z.string(), z.number().int()]);
const Envelope = z.union([
  z.object({ jsonrpc: z.literal("2.0"), id: Id, method: z.string(), params: z.unknown().optional() }).strict(),
  z.object({ jsonrpc: z.literal("2.0"), method: z.string(), params: z.unknown().optional() }).strict(),
  z.object({ jsonrpc: z.literal("2.0"), id: Id, result: z.unknown() }).strict(),
  z.object({
    jsonrpc: z.literal("2.0"),
    id: Id.nullable(),
    error: z.object({ code: z.number().int(), message: z.string(), data: z.unknown().optional() }),
  }).strict(),
]);

export type Incoming =
  | { kind: "request"; id: string | number; method: string; params: unknown }
  | { kind: "notification"; method: string; params: unknown }
  | { kind: "response"; id: string | number; result: unknown }
  | { kind: "error"; id: string | number | null; error: { code: number; message: string; data?: unknown } };

type Tables = {
  requests: Record<string, { params: z.ZodType }>;
  notifications: Record<string, z.ZodType>;
};

/** What the core accepts from a client. */
export const coreSide: Tables = { requests: clientRequests, notifications: {} };
/** What a client accepts from the core. */
export const clientSide: Tables = {
  requests: serverRequests,
  notifications: serverNotifications,
};

/** Parse one line and validate envelope + params. Throws ProtocolError with the right JSON-RPC code. */
export function decode(line: string, side: Tables): Incoming {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new ProtocolError(ErrorCode.ParseError, "invalid JSON");
  }
  const env = Envelope.safeParse(raw);
  if (!env.success) {
    const id = (raw as { id?: unknown })?.id;
    throw new ProtocolError(ErrorCode.InvalidRequest, "invalid JSON-RPC envelope",
      typeof id === "string" || typeof id === "number" ? id : null);
  }
  const m = env.data;
  if ("error" in m) return { kind: "error", id: m.id, error: m.error };
  if ("result" in m) return { kind: "response", id: m.id, result: m.result };

  const id = "id" in m ? m.id : null;
  const schema = id === null ? side.notifications[m.method] : side.requests[m.method]?.params;
  if (!schema) throw new ProtocolError(ErrorCode.MethodNotFound, `unknown method: ${m.method}`, id);
  const params = schema.safeParse(m.params ?? {});
  if (!params.success) {
    throw new ProtocolError(ErrorCode.InvalidParams, z.prettifyError(params.error), id);
  }
  return id === null
    ? { kind: "notification", method: m.method, params: params.data }
    : { kind: "request", id, method: m.method, params: params.data };
}

/** Validate a response's result against the method that was called. */
export function parseResult<M extends ClientMethod>(method: M, result: unknown) {
  return clientRequests[method].result.parse(result) as z.output<(typeof clientRequests)[M]["result"]>;
}
export function parseServerResult<M extends ServerMethod>(method: M, result: unknown) {
  return serverRequests[method].result.parse(result) as z.output<(typeof serverRequests)[M]["result"]>;
}

export const encodeRequest = (id: string | number, method: ClientMethod | ServerMethod, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
export const encodeNotification = (method: NotificationMethod, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
export const encodeResult = (id: string | number, result: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n";
export const encodeError = (e: ProtocolError) =>
  JSON.stringify({ jsonrpc: "2.0", id: e.id, error: { code: e.code, message: e.message } }) + "\n";

/** Turn arbitrary stream chunks into complete lines. Tolerates \r\n from Windows pipes. */
export function lineSplitter(onLine: (line: string) => void) {
  let buf = "";
  return (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.trim()) onLine(line);
    }
  };
}
