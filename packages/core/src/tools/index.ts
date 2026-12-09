// The built-in tools. Reads are allowed anywhere (like Codex); writes and commands go through the approval engine.
import type { Config, ModelInfo } from "@anvil/protocol";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { TurnAborted, defineTool, type Tool } from "../agent.ts";
import { decidePatch } from "../policy.ts";
import { newId } from "../store.ts";
import { PATCH_FORMAT, commit, parsePatch, planPatch } from "./patch.ts";
import { shellTool } from "./shell.ts";
import { browserTool } from "./browser.ts";
import { webSearchTool } from "./web-search.ts";

export { shellTool, runProcess, sandboxed, shellArgv, truncateMiddle } from "./shell.ts";
export { parsePatch, planPatch, applyHunks, commit, hunksFromUnified, type JournalEntry } from "./patch.ts";

export const applyPatchTool = defineTool({
  name: "apply_patch",
  description: `Create, edit, move or delete files. ${PATCH_FORMAT}`,
  args: z.object({ patch: z.string().min(1).describe("The full patch text, from *** Begin Patch to *** End Patch.") }),
  async run(a, ctx) {
    const plan = planPatch(parsePatch(a.patch), ctx.cwd); // parse or match errors go back to the model
    const id = newId("it");
    ctx.started({ id, type: "fileChange", changes: plan.changes, status: "pending" });
    const finish = (status: "applied" | "failed" | "declined", msg: string) => {
      ctx.completed({ id, type: "fileChange", changes: plan.changes, status });
      return msg;
    };

    const verdict = decidePatch(plan.files, ctx.policy, ctx.session);
    if (verdict === "deny") {
      return finish("declined", "Not applied: these files are outside the writable roots and approval_policy is \"never\".");
    }
    if (verdict === "ask") {
      const d = await ctx.approvePatch(id, plan.changes);
      if (d === "abort") {
        finish("declined", "");
        throw new TurnAborted("aborted at approval");
      }
      if (d === "deny") return finish("declined", "The user declined this patch.");
      if (d === "approve_for_session") plan.files.forEach((f) => ctx.session.paths.add(f));
    }
    try {
      await commit(plan);
    } catch (e) {
      return finish("failed", `error writing files: ${(e as Error).message}`);
    }
    ctx.journal(plan.journal);
    const mark = { add: "A", modify: "M", delete: "D", rename: "R" } as const;
    return finish("applied", `Success. Updated files:\n${plan.changes.map((c) =>
      `${mark[c.kind]} ${c.path}${c.movePath ? ` -> ${c.movePath}` : ""}`).join("\n")}`);
  },
});

export const updatePlanTool = defineTool({
  name: "update_plan",
  description: "Show the user your step-by-step plan and its progress. Keep exactly one step in_progress while working.",
  args: z.object({
    explanation: z.string().optional(),
    plan: z.array(z.object({ step: z.string().min(1), status: z.enum(["pending", "in_progress", "completed"]) })).min(1),
  }),
  async run(a, ctx) {
    // One plan card per turn, updated in place (the UI and the store replace items by id).
    const item = { id: `plan_${ctx.turnId}`, type: "plan" as const, steps: a.plan };
    ctx.started(item);
    ctx.completed(item);
    return "Plan updated.";
  },
});

const MAX_READ_BYTES = 10 * 1024 * 1024;
export const readFileTool = defineTool({
  name: "read_file",
  description: "Read a text file with line numbers. Use offset/limit for large files.",
  args: z.object({
    path: z.string().min(1),
    offset: z.number().int().min(1).default(1).describe("First line, 1-based."),
    limit: z.number().int().min(1).max(5000).default(2000).describe("Number of lines."),
  }),
  async run(a, ctx) {
    const abs = resolve(ctx.cwd, a.path);
    if ((await stat(abs)).size > MAX_READ_BYTES) throw new Error(`${a.path} is larger than 10 MB; search it with rg instead`);
    const text = await readFile(abs, "utf8");
    if (text.includes("\0")) throw new Error(`${a.path} looks like a binary file`);
    const lines = text.split(/\r?\n/);
    const shown = lines.slice(a.offset - 1, a.offset - 1 + a.limit)
      .map((l, i) => `${String(a.offset + i).padStart(6)}\t${l.length > 2000 ? l.slice(0, 2000) + " [...]" : l}`);
    const more = a.offset - 1 + a.limit < lines.length ? `\n[${lines.length} lines total; continue with offset=${a.offset + a.limit}]` : "";
    return shown.join("\n") + more;
  },
});

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", "dist", "build", "target", "bin", "obj"]);
export const listDirTool = defineTool({
  name: "list_dir",
  description: "List a directory as a tree (directories end with /). Skips .git, node_modules and build output.",
  args: z.object({ path: z.string().default("."), depth: z.number().int().min(1).max(5).default(2) }),
  async run(a, ctx) {
    const root = resolve(ctx.cwd, a.path);
    const out: string[] = [];
    const walk = async (dir: string, depth: number) => {
      const entries = (await readdir(dir, { withFileTypes: true })).sort((x, y) => x.name.localeCompare(y.name));
      for (const e of entries) {
        if (out.length >= 1000) return;
        const indent = "  ".repeat(a.depth - depth);
        if (e.isDirectory()) {
          out.push(`${indent}${e.name}/`);
          if (depth > 1 && !SKIP_DIRS.has(e.name)) await walk(join(dir, e.name), depth - 1);
        } else out.push(`${indent}${e.name}`);
      }
    };
    await walk(root, a.depth);
    return `${relative(ctx.cwd, root) || "."}/\n${out.join("\n")}${out.length >= 1000 ? "\n[truncated at 1000 entries]" : ""}`;
  },
});

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export const viewImageTool = defineTool({
  name: "view_image",
  description: "Look at an image file (png, jpg, gif, webp), e.g. a screenshot.",
  args: z.object({ path: z.string().min(1) }),
  async run(a, ctx) {
    const mime = IMAGE_TYPES[extname(a.path).toLowerCase()];
    if (!mime) throw new Error("unsupported image type (png, jpg, gif, webp)");
    const data = (await readFile(resolve(ctx.cwd, a.path))).toString("base64");
    return { output: `Attached ${a.path}.`, images: [{ type: "image", mime, data }] };
  },
});

/** The default tool set; view_image only when the model accepts images, web_search only when configured. */
export function defaultTools(info?: z.infer<typeof ModelInfo>, webSearch?: Config["webSearch"], dataDir?: string): Tool[] {
  const browser = dataDir ? browserTool(dataDir) : undefined;
  return [shellTool, applyPatchTool, updatePlanTool, readFileTool, listDirTool,
    ...(info?.supportsImages ? [viewImageTool] : []), ...(webSearch ? [webSearchTool(webSearch)] : []), ...(browser ? [browser] : [])];
}
