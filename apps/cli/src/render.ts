// Turns protocol items into ANSI text for the terminal: markdown replies (with clickable file paths and links where
// the terminal supports OSC 8 hyperlinks), highlighted code, coloured diffs, commands and plans. Pure, so testable.
import type { Item } from "@anvil/protocol";
import { codeTarget, linkTarget, resolveIn } from "@anvil/ui/links";
import hljs from "highlight.js/lib/common";
import { marked, type Token, type Tokens } from "marked";
import { pathToFileURL } from "node:url";

export type Style = { color: boolean; links: boolean };

/** Colour unless NO_COLOR; hyperlinks only where the terminal is known to show them (others may print the codes). */
export function detectStyle(env = process.env): Style {
  const color = !env.NO_COLOR && env.TERM !== "dumb";
  const links = color && !env.ANVIL_NO_HYPERLINKS && !!(env.WT_SESSION || env.KITTY_WINDOW_ID || env.WEZTERM_PANE || env.GHOSTTY_RESOURCES_DIR
    || ["iTerm.app", "vscode", "WezTerm", "ghostty", "Hyper", "Tabby"].includes(env.TERM_PROGRAM ?? "")
    || Number(env.VTE_VERSION ?? 0) >= 5000 || env.TERM === "xterm-kitty");
  return { color, links };
}

// SGR codes with their own resets, so styles nest (bold inside a link inside a list item).
const SGR = {
  bold: [1, 22], dim: [2, 22], italic: [3, 23], underline: [4, 24], strike: [9, 29],
  red: [31, 39], green: [32, 39], yellow: [33, 39], blue: [34, 39], magenta: [35, 39], cyan: [36, 39], gray: [90, 39],
} as const;
export type Paint = Record<keyof typeof SGR, (s: string) => string>;
export function painter(st: Style): Paint {
  return Object.fromEntries(Object.entries(SGR).map(([k, [on, off]]) =>
    [k, (s: string) => (st.color && s ? `\x1b[${on}m${s}\x1b[${off}m` : s)])) as Paint;
}

/** Visible width: without ANSI codes and OSC 8 hyperlinks. shortcut: counts code units, so wide CJK cells are off. */
export const visible = (s: string) => s.replace(/\x1b\]8;;[^\x1b\x07]*(?:\x1b\\|\x07)/g, "").replace(/\x1b\[[0-9;]*m/g, "").length;
const pad = (s: string, w: number, align?: string | null) => {
  const gap = Math.max(0, w - visible(s));
  return align === "right" ? " ".repeat(gap) + s : align === "center" ? " ".repeat(gap >> 1) + s + " ".repeat(gap - (gap >> 1)) : s + " ".repeat(gap);
};

const hyperlink = (st: Style, url: string, text: string) => (st.links ? `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\` : text);

// highlight.js scopes -> colours; everything else stays the default colour.
const SCOPE: Record<string, keyof typeof SGR> = {
  keyword: "magenta", built_in: "cyan", type: "cyan", literal: "blue", number: "blue", string: "green", regexp: "green",
  comment: "gray", doctag: "gray", meta: "gray", title: "yellow", "title.function_": "yellow", "title.class_": "cyan",
  attr: "cyan", attribute: "cyan", tag: "blue", name: "blue", "selector-tag": "blue", addition: "green", deletion: "red",
  section: "bold", symbol: "blue", variable: "red", "template-variable": "red", params: "red",
};
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

export function highlight(code: string, lang: string | undefined, p: Paint): string {
  if (!lang || !hljs.getLanguage(lang)) return code;
  const html = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  // hljs nests spans; colour each text run by its innermost known scope.
  let out = "";
  const stack: (keyof typeof SGR | undefined)[] = [];
  for (const m of html.matchAll(/<span class="hljs-([^"]+)">|<\/span>|[^<]+/g)) {
    if (m[1] !== undefined) stack.push(SCOPE[m[1].replace(/ .*$/, "")] ?? SCOPE[m[1].split(" ")[0]!.split(".")[0]!] ?? stack.at(-1));
    else if (m[0] === "</span>") stack.pop();
    else {
      const c = stack.at(-1);
      out += c ? unescape(m[0]).split("\n").map(p[c]).join("\n") : unescape(m[0]);
    }
  }
  return out;
}

export type MdOptions = { cwd?: string; width: number; style: Style };

export function markdown(text: string, o: MdOptions): string {
  const p = painter(o.style);
  const file = (path: string, line: number | undefined, label: string) =>
    hyperlink(o.style, pathToFileURL(resolveIn(o.cwd, path)).href + (line ? `#L${line}` : ""), label);

  const inline = (tokens: Token[] | undefined): string => (tokens ?? []).map((t) => {
    switch (t.type) {
      case "strong": return p.bold(inline((t as Tokens.Strong).tokens));
      case "em": return p.italic(inline((t as Tokens.Em).tokens));
      case "del": return p.strike(inline((t as Tokens.Del).tokens));
      case "br": return "\n";
      case "codespan": {
        const code = unescape((t as Tokens.Codespan).text);
        const f = codeTarget(code);
        return f ? p.cyan(p.underline(file(f.path, f.line, code))) : p.cyan(code);
      }
      case "link": {
        const l = t as Tokens.Link;
        const label = inline(l.tokens) || l.href;
        const f = linkTarget(l.href);
        if (f) return p.cyan(p.underline(file(f.path, f.line, label)));
        if (!/^(https?|mailto):/i.test(l.href)) return label;
        // Without hyperlinks the address is shown, unless the label already is it.
        return o.style.links ? p.blue(p.underline(hyperlink(o.style, l.href, label))) : visible(label) && label !== l.href ? `${p.blue(label)} ${p.gray(`(${l.href})`)}` : p.blue(l.href);
      }
      case "image": return p.gray(`[image: ${(t as Tokens.Image).text || (t as Tokens.Image).href}]`);
      case "text": return "tokens" in t && t.tokens ? inline(t.tokens) : unescape((t as Tokens.Text).text);
      case "escape": return (t as Tokens.Escape).text;
      default: return "raw" in t ? String(t.raw) : "";
    }
  }).join("");

  const block = (tokens: Token[], indent: string): string[] => {
    const out: string[] = [];
    const push = (s: string) => out.push(...s.split("\n").map((l) => indent + l));
    for (const t of tokens) {
      switch (t.type) {
        case "space": break;
        case "heading": {
          const h = t as Tokens.Heading;
          push(h.depth <= 2 ? p.bold(p.underline(inline(h.tokens))) : p.bold(inline(h.tokens)));
          break;
        }
        case "paragraph": push(inline((t as Tokens.Paragraph).tokens)); break;
        case "text": push("tokens" in t && t.tokens ? inline(t.tokens) : (t as Tokens.Text).text); break;
        case "code": {
          const c = t as Tokens.Code;
          const lang = c.lang?.split(/\s/)[0]?.toLowerCase();
          if (lang) push(p.gray(lang));
          push(highlight(c.text, lang, p).split("\n").map((l) => "  " + l).join("\n"));
          break;
        }
        case "blockquote": {
          for (const l of block((t as Tokens.Blockquote).tokens, "")) out.push(indent + p.gray("│ ") + p.dim(l));
          break;
        }
        case "list": {
          const list = t as Tokens.List;
          list.items.forEach((item, i) => {
            const bullet = item.task ? (item.checked ? p.green("[x]") : "[ ]") : list.ordered ? `${Number(list.start || 1) + i}.` : "•";
            const lines = block(item.tokens, "").filter((l) => list.loose || l !== ""); // tight lists: no blank lines
            const w = visible(bullet) + 1;
            lines.forEach((l, k) => out.push(indent + (k === 0 ? `${bullet} ` : " ".repeat(w)) + l));
          });
          break;
        }
        case "table": {
          const tb = t as Tokens.Table;
          const head = tb.header.map((c) => p.bold(inline(c.tokens)));
          const rows = tb.rows.map((r) => r.map((c) => inline(c.tokens)));
          const widths = head.map((h, i) => Math.max(visible(h), ...rows.map((r) => visible(r[i] ?? ""))));
          const line = (cells: string[]) => cells.map((c, i) => pad(c, widths[i]!, tb.align[i])).join("  ");
          push(line(head));
          push(p.gray(widths.map((w) => "─".repeat(w)).join("  ")));
          for (const r of rows) push(line(r));
          break;
        }
        case "hr": push(p.gray("─".repeat(Math.min(o.width, 40)))); break;
        case "html": push((t as Tokens.HTML).text.trimEnd()); break;
        default: if ("raw" in t) push(String(t.raw).trimEnd());
      }
      if (t.type !== "space") out.push("");
    }
    while (out.at(-1) === "") out.pop();
    return out;
  };

  return block(marked.lexer(text, { gfm: true }), "").join("\n");
}

/** The fenced code blocks of a markdown text, in order, as the model wrote them. */
export function codeBlocks(text: string): string[] {
  return marked.lexer(text, { gfm: true }).flatMap((t) => (t.type === "code" ? [(t as Tokens.Code).text] : []));
}

/** A unified diff, coloured: additions green, removals red, hunk headers cyan. At most `max` lines. */
export function diff(unified: string, p: Paint, max = 40): string {
  const lines = unified.replace(/\n$/, "").split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l));
  const shown = lines.slice(0, max).map((l) => l.startsWith("+") ? p.green(l) : l.startsWith("-") ? p.red(l) : l.startsWith("@@") ? p.cyan(l) : p.dim(l));
  if (lines.length > max) shown.push(p.gray(`… ${lines.length - max} more lines (/diff shows the whole change)`));
  return shown.join("\n");
}

/** What the user typed, without the PowerShell preamble the shell tool adds. */
export function shownCommand(argv: string[]): string {
  return (argv.at(-1) ?? "").replace(/^\[Console\]::OutputEncoding=\[Text\.Encoding\]::UTF8; /, "");
}

const tail = (s: string, n: number) => {
  const lines = s.replace(/\s+$/, "").split("\n");
  return lines.length > n ? [`… ${lines.length - n} earlier lines`, ...lines.slice(-n)] : lines;
};

/** One timeline item as terminal text. `live`: still running (shows partial output). */
export function renderItem(item: Item, o: MdOptions & { live?: boolean }): string {
  const p = painter(o.style);
  switch (item.type) {
    case "userMessage": {
      const typed = item.input.map((i) => (i.type === "text" ? i.text : "")).join(" ");
      // Files typed as @path are already in the text; list only the ones attached otherwise.
      const text = [typed, ...item.input.flatMap((i) => (i.type !== "text" && !typed.includes(`@${i.path}`) ? [p.cyan(`@${i.path}`)] : []))].filter(Boolean).join(" ");
      return text.split("\n").map((l, i) => (i ? "  " : p.bold(p.cyan("› "))) + p.bold(l)).join("\n");
    }
    case "agentMessage":
      return markdown(item.text, o);
    case "reasoning": {
      const lines = item.text.trim().split("\n").filter(Boolean);
      if (!lines.length) return p.gray("thinking…");
      return p.gray(p.italic(o.live ? `thinking… ${lines.at(-1)}` : lines.slice(0, 3).join("\n") + (lines.length > 3 ? " …" : "")));
    }
    case "plan": {
      const done = item.steps.filter((s) => s.status === "completed").length;
      return [p.bold(`Plan ${p.gray(`${done}/${item.steps.length}`)}`), ...item.steps.map((s) =>
        s.status === "completed" ? `  ${p.green("✔")} ${p.gray(p.strike(s.step))}`
          : s.status === "in_progress" ? `  ${p.cyan("▸")} ${p.bold(s.step)}` : `  ${p.gray("□")} ${s.step}`)].join("\n");
    }
    case "commandExecution": {
      const head = `${p.bold("$")} ${p.bold(shownCommand(item.command))}`;
      const status = item.status === "running" ? p.yellow("running…")
        : item.status === "declined" ? p.yellow("declined")
          : item.exitCode === 0 ? p.green("✔ exit 0") : p.red(`✘ exit ${item.exitCode ?? "?"}`);
      const out = item.output.trim() ? tail(item.output, o.live ? 6 : 4).map((l) => p.dim(`  ${l}`)) : [];
      return [`${head}  ${status}`, ...out].join("\n");
    }
    case "fileChange": {
      const verb = { add: "Added", modify: "Edited", delete: "Deleted", rename: "Renamed" } as const;
      return item.changes.map((c) => {
        const adds = (c.unifiedDiff.match(/^\+(?!\+\+)/gm) ?? []).length;
        const dels = (c.unifiedDiff.match(/^-(?!--)/gm) ?? []).length;
        const head = `${p.bold(verb[c.kind])} ${c.path} ${p.green(`+${adds}`)} ${p.red(`-${dels}`)}`
          + (item.status === "applied" ? "" : `  ${p.yellow(`patch ${item.status}`)}`);
        return [head, diff(c.unifiedDiff, p, 24).split("\n").map((l) => `  ${l}`).join("\n")].join("\n");
      }).join("\n\n");
    }
    case "mcpToolCall": {
      const st = item.status === "running" ? p.yellow("running…") : item.status === "completed" ? p.green("✔ done") : p.red("✘ failed");
      return `${p.bold("⚙")} ${item.server}${p.gray(".")}${item.tool}  ${st}`;
    }
    case "webSearch":
      return `${p.bold("⌕")} ${p.gray("searched")} ${item.query}`;
    case "contextCompaction":
      return p.gray(item.auto ? "— context compacted automatically —" : "— context compacted —");
    default:
      return "";
  }
}
