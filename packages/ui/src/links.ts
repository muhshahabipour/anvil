// Which parts of a reply point at files: markdown links with a path as target, and `inline code` that looks like a path.
// Pure functions (no React) so they can be tested with node --test.

export type FileTarget = { path: string; line?: number };

/** A URL scheme (http:, mailto:, vscode:), but not a Windows drive letter (C:) or `app.ts:42`. */
const isUrl = (s: string) => /^[a-z][a-z0-9+.-]+:/i.test(s) && !/^[^:]+:\d+(:\d+)?$/.test(s);
/** `:12`, `:12:5`, `#L12`, `#L12-L20`, `#L12C5` at the end of a path. */
const LINE = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/;
/** Extensions common enough that `name.ext` in inline code is almost surely a file, not `user.name`. */
const EXT = new Set(("ts tsx js jsx mjs cjs json jsonc md mdx txt toml yaml yml ini env lock css scss less html htm vue svelte "
  + "py rs go java kt kts swift c h cc cpp hpp cs fs rb php sh bash zsh ps1 psm1 bat cmd sql graphql proto xml gradle "
  + "csproj sln dockerfile tf lua dart ex exs r scala zig nix").split(" "));

function split(s: string): FileTarget {
  const m = LINE.exec(s);
  const line = m ? Number(m[1] ?? m[2]) : undefined;
  return { path: m ? s.slice(0, m.index) : s, ...(line ? { line } : {}) };
}

/** The target of a markdown link, when it is a file rather than a web address. */
export function linkTarget(href: string): FileTarget | undefined {
  let h = href.trim();
  if (!h || h.startsWith("#")) return undefined;
  if (/^file:\/\//i.test(h)) h = decodeURIComponent(h.replace(/^file:\/\/(localhost)?/i, "")).replace(/^\/([a-z]:)/i, "$1");
  else if (isUrl(h)) return undefined;
  else h = safeDecode(h);
  const t = split(h);
  return t.path ? t : undefined;
}

/** The file an inline code span names, if it plainly is one: `src/app.ts:42`, `package.json`, `C:\x\y.cs`. */
export function codeTarget(code: string): FileTarget | undefined {
  const s = code.trim();
  if (!s || s.length > 300 || /[\s()[\]{}<>=;,'"`*|?!$]/.test(s) || isUrl(s) || s.startsWith("-")) return undefined;
  const t = split(s);
  const base = t.path.split(/[\\/]/).pop() ?? "";
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1).toLowerCase() : "";
  const hasDir = /[\\/]/.test(t.path) && !t.path.endsWith("/") && !t.path.endsWith("\\");
  // A directory part, a line number or a known extension; a bare `foo.bar` is too often code.
  if (!base || (!EXT.has(ext) && !(hasDir && ext) && !(t.line && ext))) return undefined;
  return t;
}

/** Absolute path for a target, relative ones against the thread's folder. Keeps the separator style of `cwd`. */
export function resolveIn(cwd: string | undefined, path: string): string {
  if (/^([a-z]:[\\/]|[\\/])/i.test(path) || !cwd) return path;
  const sep = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
  const rel = path.replace(/^\.[\\/]/, "").replace(/[\\/]/g, sep);
  return cwd.replace(/[\\/]+$/, "") + sep + rel;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
