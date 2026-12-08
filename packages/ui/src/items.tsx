// Timeline items, drawn with BoardUI components and tokens. Model text is rendered as React elements, never as HTML.
import type { FileChange, Item } from "@anvil/protocol";
import {
  RiArrowDownSLine, RiCheckboxBlankCircleLine, RiCheckboxCircleFill, RiExternalLinkLine, RiPlugLine, RiTerminalBoxLine,
} from "@remixicon/react";
import { Fragment, useContext, useState, type ReactNode } from "react";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Spinner } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";
import { HostContext } from "./rpc.ts";

const CODE = "rounded-md bg-background-secondary-default px-1 font-mono text-body-2-regular";

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i} className={CODE}>{part.slice(1, -1)}</code>
      : part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i} className="text-body-semibold">{part.slice(2, -2)}</strong>
        : <Fragment key={i}>{part}</Fragment>);
}

/** Small markdown subset: code fences, lists, headings, inline code and bold. */
export function Markdown({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const fence = /```[^\n]*\n?([\s\S]*?)(?:```|$)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const prose = (s: string) => {
    for (const para of s.split(/\n{2,}/)) {
      const t = para.trim();
      if (!t) continue;
      const lines = t.split("\n");
      if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
        out.push(<ul key={out.length} className="flex list-disc flex-col gap-1 ps-5">
          {lines.map((l, i) => <li key={i}>{inline(l.replace(/^\s*([-*]|\d+\.)\s/, ""))}</li>)}</ul>);
      } else if (/^#{1,4}\s/.test(t) && lines.length === 1) {
        out.push(<p key={out.length} className="text-headline-semibold">{inline(t.replace(/^#+\s/, ""))}</p>);
      } else {
        out.push(<p key={out.length} className="whitespace-pre-wrap">{inline(t)}</p>);
      }
    }
  };
  while ((m = fence.exec(text))) {
    prose(text.slice(last, m.index));
    out.push(<pre key={out.length} dir="ltr" className="overflow-x-auto rounded-xl border border-separator-border bg-background-secondary-default p-3 font-mono text-body-2-regular">{m[1]}</pre>);
    last = fence.lastIndex;
  }
  prose(text.slice(last));
  return <div className="flex flex-col gap-3 text-body-regular text-text-primary" dir="auto">{out}</div>;
}

const KIND: Record<FileChange["kind"], { label: string; color: ChipColor }> = {
  add: { label: "Added", color: "lime" },
  modify: { label: "Edited", color: "blue" },
  delete: { label: "Deleted", color: "rose" },
  rename: { label: "Renamed", color: "purple" },
};

/** A collapsible card: header always visible, body toggled. Built on <details> for free keyboard support. */
function Card({ head, children, open, className }: { head: ReactNode; children?: ReactNode; open?: boolean; className?: string }) {
  return (
    <details open={open} className={cx("group overflow-hidden rounded-2xl border border-border-button-default bg-background-primary-default", className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring [&::-webkit-details-marker]:hidden">
        {head}
        {children && <RiArrowDownSLine className="size-4 shrink-0 text-foreground-icon-tertiary transition-transform group-open:rotate-180" aria-hidden />}
      </summary>
      {children && <div className="border-t border-separator-border">{children}</div>}
    </details>
  );
}

/** `onRevert(hunk?)`: when given, the card offers reverting the whole file or a single hunk. */
export function Diff({ change, applied, onRevert }: { change: FileChange; applied: boolean; onRevert?: (hunk?: number) => void }) {
  const { bridge, cwd, sidePanel } = useContext(HostContext);
  const lines = change.unifiedDiff.split("\n").filter((l) => l && !l.startsWith("---") && !l.startsWith("+++"));
  let hunk = -1;
  const k = KIND[change.kind];
  return (
    // With the Changes panel open, the conversation only lists files; the full diff lives in the panel.
    <Card open={lines.length < 60 && (!sidePanel || !!onRevert)} head={<>
      <Chip color={k.color} variant="subtle">{k.label}</Chip>
      <bdi dir="ltr" className="min-w-0 flex-1 truncate font-mono text-body-2-regular text-text-primary" data-path>{change.path}{change.movePath ? ` → ${change.movePath}` : ""}</bdi>
      {bridge?.openDiff && cwd && (
        <LinkButton size="xs" trailingIcon={RiExternalLinkLine} onClick={(e) => (e.preventDefault(), bridge.openDiff!(change, cwd, applied))}>Open diff</LinkButton>
      )}
      {onRevert && <LinkButton size="xs" variant="secondary" onClick={(e) => (e.preventDefault(), onRevert())}>Revert file</LinkButton>}
    </>}>
      <pre dir="ltr" className="max-h-96 overflow-auto py-1 font-mono text-body-2-regular">
        {lines.map((l, i) => {
          if (l.startsWith("@@")) {
            const h = ++hunk;
            return (
              <div key={i} className="flex items-center gap-2 px-3 text-text-tertiary">
                <span className="flex-1">{l}</span>
                {onRevert && change.kind === "modify" && (
                  <LinkButton size="xs" variant="secondary" aria-label={`Revert hunk ${h + 1} of ${change.path}`} onClick={() => onRevert(h)}>Revert hunk</LinkButton>
                )}
              </div>
            );
          }
          return (
            <div key={i} className={cx("px-3", l[0] === "+" ? "bg-status-lime-background text-status-lime-text"
              : l[0] === "-" ? "bg-status-rose-background text-status-rose-text" : "text-text-secondary")}>{l}</div>
          );
        })}
      </pre>
    </Card>
  );
}

export const shownCommand = (argv: string[]) => argv.at(-1)!.replace(/^\[Console\]::OutputEncoding=\[Text\.Encoding\]::UTF8; /, "");
const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

function Command({ item }: { item: Extract<Item, { type: "commandExecution" }> }) {
  const out = item.output.length > 6000 ? "…" + item.output.slice(-6000) : item.output;
  const status = item.status === "running" ? <Chip color="blue" variant="subtle" className="gap-1"><Spinner size="xs" aria-hidden /> running</Chip>
    : item.status === "declined" ? <Chip color="rose" variant="subtle">declined</Chip>
      : <Chip color={item.exitCode === 0 ? "lime" : "rose"} variant="subtle">exit {item.exitCode ?? "?"}</Chip>;
  return (
    <Card open={item.status === "running"} head={<>
      <RiTerminalBoxLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
      <code dir="ltr" className="min-w-0 flex-1 truncate font-mono text-body-2-regular text-text-primary">{shownCommand(item.command)}</code>
      {status}
    </>}>
      {out ? <pre dir="ltr" className="max-h-80 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-body-2-regular text-text-secondary">{out}</pre> : undefined}
    </Card>
  );
}

function Reasoning({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  if (live && !text) return <AgentThinking variant="wave" label="Thinking" showTimer />;
  return (
    <div className="flex flex-col gap-1">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex items-center gap-1 self-start rounded-md text-body-medium text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
        {live ? <AgentThinking variant="wave" label="Thinking" showTimer /> : "Thought"}
        <RiArrowDownSLine className={cx("size-4 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && <p dir="auto" className="whitespace-pre-wrap border-s-2 border-separator-border ps-3 text-body-2-regular text-text-secondary">{text}</p>}
    </div>
  );
}

export function ItemView({ item, live }: { item: Item; live: boolean }) {
  switch (item.type) {
    case "userMessage":
      return (
        <div className="flex max-w-[85%] flex-col gap-2 self-end rounded-2xl rounded-ee-md bg-background-tertiary-default px-4 py-3 text-body-regular text-text-primary" dir="auto">
          {item.input.map((i, k) => i.type === "text"
            ? <p key={k} className="whitespace-pre-wrap">{i.text}</p>
            : <Chip key={k} color="soft" variant="subtle" className="self-start font-mono" title={i.path}>@{fileName(i.path)}</Chip>)}
        </div>
      );
    case "agentMessage":
      return <Markdown text={item.text} />;
    case "reasoning":
      return <Reasoning text={item.text} live={live} />;
    case "plan": {
      const left = item.steps.filter((x) => x.status !== "completed").length;
      return (
        <section className="flex max-w-xl flex-col gap-1 rounded-2xl border border-border-button-default bg-background-primary-default p-2" aria-label="Plan">
          <p className="flex items-center gap-2 px-2 py-1 text-body-medium text-text-primary">
            {left ? <Spinner size="sm" aria-hidden /> : <RiCheckboxCircleFill className="size-4 text-foreground-icon-secondary" aria-hidden />}
            {left ? `${left} step${left > 1 ? "s" : ""} left` : `All ${item.steps.length} steps done`}
          </p>
          <ol className="flex flex-col">
            {item.steps.map((st, i) => (
              <li key={i} className={cx("flex items-center gap-2 rounded-xl px-2 py-1.5 text-body-2-regular",
                st.status === "completed" ? "text-text-tertiary line-through" : st.status === "in_progress" ? "bg-background-secondary-default text-text-primary" : "text-text-secondary")}>
                {st.status === "completed" ? <RiCheckboxCircleFill className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
                  : <RiCheckboxBlankCircleLine className={cx("size-4 shrink-0", st.status === "in_progress" ? "text-foreground-icon-secondary" : "text-foreground-icon-quaternary")} aria-hidden />}
                <span dir="auto">{st.step}</span>
              </li>
            ))}
          </ol>
        </section>
      );
    }
    case "commandExecution":
      return <Command item={item} />;
    case "fileChange":
      return (
        <div className="flex flex-col gap-2">
          {item.status !== "applied" && <p className="text-caption-1-medium text-text-tertiary">Patch {item.status}</p>}
          {item.changes.map((c, i) => <Diff key={i} change={c} applied={item.status === "applied"} />)}
        </div>
      );
    case "mcpToolCall": {
      const status = item.status === "running" ? <Chip color="blue" variant="subtle" className="gap-1"><Spinner size="xs" aria-hidden /> running</Chip>
        : <Chip color={item.status === "completed" ? "lime" : "rose"} variant="subtle">{item.status === "completed" ? "done" : "failed"}</Chip>;
      return (
        <Card head={<>
          <RiPlugLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-body-2-regular text-text-primary"><span className="text-text-tertiary">{item.server} · </span>{item.tool}</span>
          {status}
        </>}>
          <pre dir="ltr" className="max-h-80 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-body-2-regular text-text-secondary">
            {JSON.stringify(item.arguments, null, 2)}{item.result !== undefined ? `\n\n→ ${typeof item.result === "string" ? item.result : JSON.stringify(item.result, null, 2)}` : ""}
          </pre>
        </Card>
      );
    }
    case "contextCompaction":
      return (
        <details className="group flex flex-col gap-2">
          <summary className="flex cursor-pointer list-none items-center gap-3 text-caption-1-medium text-text-tertiary [&::-webkit-details-marker]:hidden">
            <span className="h-px flex-1 bg-separator-border" />
            {item.auto ? "Context was full: earlier messages were summarized" : "Conversation compacted"}
            <RiArrowDownSLine className="size-4 transition-transform group-open:rotate-180" aria-hidden />
            <span className="h-px flex-1 bg-separator-border" />
          </summary>
          <p dir="auto" className="mt-2 whitespace-pre-wrap rounded-2xl bg-background-secondary-default p-3 text-body-2-regular text-text-secondary">{item.summary}</p>
        </details>
      );
    case "webSearch":
      return <p className="text-body-2-regular text-text-tertiary">Searched the web: {item.query}</p>;
  }
}
