// HTTP plumbing shared by every adapter: retries with backoff, readable errors, SSE parsing with an idle timeout.
import { setTimeout as sleep } from "node:timers/promises";

export class ProviderError extends Error {
  readonly status: number | undefined;
  readonly retryable: boolean;
  constructor(message: string, status?: number, retryable = false) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

type RetryOpts = { maxRetries: number; onRetry?: (e: Error, attempt: number, delayMs: number) => void };

/**
 * POST JSON and return the response once it is 2xx. Retries 408/409/429/5xx and network errors.
 * shortcut: a stream that breaks after it started is not retried (the UI already showed its text); the turn fails instead.
 */
export async function post(url: string, headers: Record<string, string>, body: unknown,
  signal: AbortSignal | undefined, opts: RetryOpts): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let err: ProviderError;
    let retryAfterMs: number | undefined;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream, application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      });
      if (res.ok && res.body) return res;
      err = new ProviderError(await errorMessage(res), res.status, [408, 409, 429].includes(res.status) || res.status >= 500);
      retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
    } catch (e) {
      if (signal?.aborted) throw e;
      err = new ProviderError(`cannot reach ${new URL(url).host}: ${(e as Error).cause ?? (e as Error).message}`, undefined, true);
    }
    if (!err.retryable || attempt >= opts.maxRetries) throw err;
    const delay = retryAfterMs ?? Math.min(20_000, 500 * 2 ** attempt) * (0.8 + Math.random() * 0.4);
    opts.onRetry?.(err, attempt + 1, delay);
    await sleep(delay, undefined, { signal });
  }
}

export async function getJson(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, { headers, signal });
  if (!res.ok) throw new ProviderError(await errorMessage(res), res.status);
  return res.json();
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j?.error?.message ?? j?.message ?? text;
  } catch { /* not JSON: keep the text */ }
  return `HTTP ${res.status}${msg ? `: ${String(msg).slice(0, 500)}` : ""}`;
}

function parseRetryAfter(v: string | null): number | undefined {
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.min(60_000, s * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.min(60_000, at - Date.now()));
}

/** Server-sent events from a fetch response. Throws if no bytes arrive for `idleMs`. */
export async function* sse(res: Response, idleMs: number): AsyncGenerator<{ event?: string; data: string }> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  try {
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProviderError(`model stream was idle for ${idleMs / 1000}s`)), idleMs);
      });
      const r = await Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer));
      if (r.done) break;
      buf += r.value;
      let m: RegExpExecArray | null;
      while ((m = /\r?\n\r?\n/.exec(buf))) {
        const block = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        let event: string | undefined;
        const data: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
          else if (line.startsWith("event:")) event = line.slice(6).trim();
        }
        if (data.length) yield { event, data: data.join("\n") };
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

export const trimBase = (url: string) => url.replace(/\/+$/, "");
