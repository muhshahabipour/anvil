// Replies as GitHub-flavoured markdown: links, file references that open in the editor, tables, and code blocks
// with highlighting and a copy button. Raw HTML in the text is not rendered (react-markdown's default).
import { useContext, useMemo, useState, type ReactElement, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { RiCheckLine, RiFileCopyLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { codeTarget, linkTarget, resolveIn, type FileTarget } from "./links.ts";
import { HostContext } from "./rpc.ts";

for (const [name, lang] of Object.entries({ bash, c, cpp, csharp, css, diff, go, java, javascript, json, markdown, powershell, python, rust, sql, typescript, xml, yaml })) {
  hljs.registerLanguage(name, lang);
}
hljs.registerAliases(["sh", "shell", "zsh", "console"], { languageName: "bash" });
hljs.registerAliases(["ps", "ps1", "pwsh"], { languageName: "powershell" });
hljs.registerAliases(["ts", "tsx", "mts", "cts"], { languageName: "typescript" });
hljs.registerAliases(["js", "jsx", "mjs", "cjs"], { languageName: "javascript" });
hljs.registerAliases(["html", "svg", "xaml", "csproj"], { languageName: "xml" });
hljs.registerAliases(["cs"], { languageName: "csharp" });
hljs.registerAliases(["py"], { languageName: "python" });
hljs.registerAliases(["rs"], { languageName: "rust" });
hljs.registerAliases(["yml"], { languageName: "yaml" });
hljs.registerAliases(["md"], { languageName: "markdown" });
hljs.registerAliases(["jsonc", "json5"], { languageName: "json" });

const INLINE_CODE = "rounded-md bg-background-secondary-default px-1 py-px font-mono text-[0.9em]";
const LINK = "cursor-pointer text-(--reply-link) underline-offset-3 hover:underline active:text-(--reply-link-active) "
  + "outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-border-focus-ring";

export function CopyButton({ text, label = "Copy", className, caption }: { text: string; label?: string; className?: string; caption?: string }) {
  const [done, setDone] = useState(false);
  const Icon = done ? RiCheckLine : RiFileCopyLine;
  return (
    <button type="button" aria-label={done ? "Copied" : label} title={done ? "Copied" : label}
      className={cx("inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-foreground-icon-tertiary",
        caption ? "px-2 text-caption-1-medium" : "size-7",
        "transition-colors duration-150 hover:bg-background-secondary-hover hover:text-foreground-icon-primary",
        "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring", className)}
      onClick={() => void navigator.clipboard.writeText(text).then(() => {
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      })}>
      <Icon className="size-4" aria-hidden />
      {caption && <span>{done ? "Copied" : caption}</span>}
    </button>
  );
}

/** A file reference: opens in the host's editor (VS Code: at the line). Marked when the file does not exist. */
function FileLink({ target, children, code }: { target: FileTarget; children: ReactNode; code?: boolean }) {
  const { bridge, cwd } = useContext(HostContext);
  const [missing, setMissing] = useState(false);
  const path = resolveIn(cwd, target.path);
  const where = target.line ? `${path}:${target.line}` : path;
  if (!bridge?.openFile) return code ? <code className={INLINE_CODE} title={where}>{children}</code> : <span title={where}>{children}</span>;
  return (
    <a href="#" dir="ltr" title={missing ? `Not found: ${where}` : `Open ${where}`}
      className={cx(LINK, code && INLINE_CODE, missing && "line-through opacity-60")}
      onClick={(e) => {
        e.preventDefault();
        void bridge.openFile!(path, target.line).then((ok) => setMissing(!ok));
      }}>
      {children}
    </a>
  );
}

function CodeBlock({ lang, text }: { lang?: string; text: string }) {
  const html = useMemo(() => {
    const l = lang && hljs.getLanguage(lang) ? lang : undefined;
    return l ? hljs.highlight(text, { language: l, ignoreIllegals: true }).value : undefined; // hljs escapes the text
  }, [lang, text]);
  return (
    <div dir="ltr" className="group/code relative overflow-hidden rounded-xl border border-separator-border bg-background-secondary-default">
      <div className="flex h-8 items-center justify-between gap-2 border-b border-separator-border ps-3 pe-0.5">
        <span className="text-caption-1-medium text-text-tertiary">{lang || "text"}</span>
        <CopyButton text={text} label="Copy code" />
      </div>
      <pre className="hljs overflow-x-auto p-3 font-mono text-body-2-regular text-text-primary">
        {html !== undefined ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>}
      </pre>
    </div>
  );
}

const components: Components = {
  p: ({ children }) => <p dir="auto">{children}</p>,
  h1: ({ children }) => <h3 dir="auto" className="text-title-3-semibold">{children}</h3>,
  h2: ({ children }) => <h4 dir="auto" className="text-headline-semibold">{children}</h4>,
  h3: ({ children }) => <h5 dir="auto" className="text-body-semibold">{children}</h5>,
  h4: ({ children }) => <h6 dir="auto" className="text-body-semibold text-text-secondary">{children}</h6>,
  ul: ({ children, className }) => <ul dir="auto" className={cx("flex flex-col gap-1 ps-5", className?.includes("contains-task-list") ? "list-none ps-1" : "list-disc")}>{children}</ul>,
  ol: ({ children, start }) => <ol dir="auto" start={start} className="flex list-decimal flex-col gap-1 ps-5">{children}</ol>,
  li: ({ children }) => <li className="[&>ol]:mt-1 [&>ul]:mt-1">{children}</li>,
  input: ({ checked }) => <input type="checkbox" checked={!!checked} readOnly disabled className="me-1.5 align-middle accent-accent-600" />,
  blockquote: ({ children }) => <blockquote dir="auto" className="flex flex-col gap-2 border-s-2 border-separator-border ps-3 text-text-secondary">{children}</blockquote>,
  hr: () => <hr className="border-separator-border" />,
  strong: ({ children }) => <strong className="text-body-semibold">{children}</strong>,
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-xl border border-separator-border">
      <table className="w-full border-collapse text-body-2-regular">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-background-secondary-default">{children}</thead>,
  th: ({ children, style }) => <th style={style} dir="auto" className="border-b border-separator-border px-3 py-2 text-start text-body-2-medium text-text-primary">{children}</th>,
  td: ({ children, style }) => <td style={style} dir="auto" className="border-t border-separator-border px-3 py-2 align-top">{children}</td>,
  a: ({ href, children }) => {
    const file = href ? linkTarget(href) : undefined;
    if (file) return <FileLink target={file}>{children}</FileLink>;
    // Desktop: opened in the browser by the main process; VS Code: by the webview host.
    return <a href={href} target="_blank" rel="noreferrer noopener" className={LINK}>{children}</a>;
  },
  // Remote images are blocked by both hosts' CSP; show where they point instead.
  img: ({ src, alt }) => (typeof src === "string" && /^https?:/i.test(src)
    ? <a href={src} target="_blank" rel="noreferrer noopener" className={LINK}>{alt || src}</a> : <span>{alt}</span>),
  code: ({ children }) => {
    const text = String(children ?? "");
    const file = codeTarget(text);
    return file ? <FileLink target={file} code>{text}</FileLink> : <code className={INLINE_CODE}>{children}</code>;
  },
  pre: ({ children }) => {
    const code = children as ReactElement<{ className?: string; children?: ReactNode }>;
    const lang = /language-([\w#+.-]+)/.exec(code?.props?.className ?? "")?.[1]?.toLowerCase();
    return <CodeBlock lang={lang} text={String(code?.props?.children ?? "").replace(/\n$/, "")} />;
  },
};

/** Keep file links (`app.ts:42`, `C:\x.cs`, `file:///…`) that the default sanitizer would drop as unknown schemes. */
const urlTransform = (url: string) => (linkTarget(url) ? url : defaultUrlTransform(url));

export function MarkdownText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-3 text-body-regular text-text-primary", className)}>
      <Markdown remarkPlugins={[remarkGfm]} components={components} urlTransform={urlTransform}>{text}</Markdown>
    </div>
  );
}
