// One append-only JSONL file per thread: sessions/YYYY/MM/<threadId>.jsonl. Written before the UI hears of it.
import type { Item, ThreadSummary, TokenUsage } from "@anvil/protocol";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JournalEntry } from "./tools/patch.ts";
import type { Msg } from "./types.ts";

export type Rec =
  | { t: "thread"; thread: ThreadSummary } // latest one wins (title, archived, updatedAt change)
  | { t: "item"; turnId: string; item: Item }
  | { t: "msg"; msg: Msg }
  | { t: "turn"; turnId: string; status: "completed" | "interrupted" | "failed"; error?: string }
  | { t: "usage"; usage: TokenUsage }
  | { t: "undo"; turnId: string; entries: JournalEntry[] } // what apply_patch changed, for undo/revert
  | { t: "undone"; turnId: string }
  | { t: "compact"; messages: Msg[] }; // replaces the model-facing history from here on

export type Loaded = { thread: ThreadSummary; items: Item[]; messages: Msg[]; usage?: TokenUsage;
  journal: { turnId: string; entries: JournalEntry[]; undone: boolean }[] };

/** Sortable ids that also encode their creation month, so a thread's file is found without an index. */
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;

export class Store {
  readonly dir: string;
  constructor(dataDir: string) {
    this.dir = join(dataDir, "sessions");
  }

  file(threadId: string): string {
    const ts = parseInt(threadId.split("_")[1] ?? "", 36);
    if (!/^th_[0-9a-z]+_[0-9a-f]+$/.test(threadId) || !Number.isFinite(ts)) throw new Error(`invalid thread id: ${threadId}`);
    const d = new Date(ts);
    return join(this.dir, String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, "0"), `${threadId}.jsonl`);
  }

  append(threadId: string, rec: Rec) {
    const f = this.file(threadId);
    mkdirSync(dirname(f), { recursive: true });
    // Sync on purpose: records stay in order and are on disk before the event reaches a client.
    appendFileSync(f, JSON.stringify(rec) + "\n");
  }

  remove(threadId: string) {
    rmSync(this.file(threadId), { force: true });
  }

  load(threadId: string): Loaded {
    const f = this.file(threadId);
    if (!existsSync(f)) throw new Error(`no such thread: ${threadId}`);
    let thread: ThreadSummary | undefined;
    let usage: TokenUsage | undefined;
    const items: Item[] = [];
    const messages: Msg[] = [];
    const journal: Loaded["journal"] = [];
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let r: Rec;
      try {
        r = JSON.parse(line);
      } catch {
        continue; // a torn last line from a crash mid-write
      }
      if (r.t === "thread") thread = r.thread;
      else if (r.t === "item") {
        const i = items.findIndex((x) => x.id === r.item.id);
        if (i >= 0) items[i] = r.item; else items.push(r.item);
      }
      else if (r.t === "msg") messages.push(r.msg);
      else if (r.t === "compact") messages.splice(0, messages.length, ...r.messages);
      else if (r.t === "usage") usage = r.usage;
      else if (r.t === "undo") journal.push({ turnId: r.turnId, entries: r.entries, undone: false });
      else if (r.t === "undone") journal.filter((j) => j.turnId === r.turnId).forEach((j) => (j.undone = true));
    }
    if (!thread) throw new Error(`thread file has no header: ${f}`);
    return { thread, items, messages, usage, journal };
  }

  // shortcut: scans and parses every file; add the SQLite index from the spec once lists get slow (~1000s of threads).
  list(o: { archived?: boolean; query?: string; limit?: number } = {}): ThreadSummary[] {
    if (!existsSync(this.dir)) return [];
    const q = o.query?.toLowerCase();
    return readdirSync(this.dir, { recursive: true, encoding: "utf8" })
      .filter((p) => p.endsWith(".jsonl"))
      .flatMap((p) => {
        try {
          return [this.load(p.split(/[\\/]/).pop()!.replace(/\.jsonl$/, "")).thread];
        } catch {
          return [];
        }
      })
      .filter((t) => t.archived === (o.archived ?? false) && (!q || t.title.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, o.limit ?? 50);
  }
}
