"use client";

/**
 * Settings modal shell, adapted from BoardUI's settings-modal block: the same panel, nav rail, title row,
 * scroll fade and open/close transition, but the pages are passed in (BoardUI's sample pages are not used).
 *
 *   backdrop  black at 70%, closes on click
 *   panel     871×614 max, radius/3xl, background/full
 *   rail      icon-only below sm, 192px / 240px wider; groups of rows, selected row bg secondary/hover
 *   content   fixed title row with close button, page scrolls under a progressive fade
 */
import { RiCloseLine } from "@remixicon/react";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDirection } from "@/components/foundations/direction/direction";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";

type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

export interface SettingsSection {
  id: string;
  label: string;
  icon: IconComponent;
  /** Rendered in the scrolling content pane when selected. */
  body: ReactNode;
}

export interface SettingsModalProps {
  isOpen: boolean;
  /** Backdrop, close button and Escape. */
  onClose: () => void;
  groups: { label: string; sections: SettingsSection[] }[];
  /** Selected section; controlled so the host can open a specific page (e.g. the provider on first run). */
  page: string;
  onPageChange: (id: string) => void;
}

export function SettingsModal({ isOpen, onClose, groups, page, onPageChange }: SettingsModalProps) {
  const direction = useDirection();
  // Mount/visible two-phase state so both the enter and the exit play the full transition.
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const fade = useScrollFade();
  const resetFade = fade.reset;

  useEffect(() => {
    if (isOpen) {
      if (unmountTimer.current) clearTimeout(unmountTimer.current);
      resetFade();
      setMounted(true);
      // Double rAF: the panel must commit its hidden state before the transition starts.
      requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)));
    } else {
      setVisible(false);
      unmountTimer.current = setTimeout(() => setMounted(false), 320);
    }
    return () => {
      if (unmountTimer.current) clearTimeout(unmountTimer.current);
    };
  }, [isOpen, resetFade]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    panelRef.current?.focus();
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!mounted || typeof document === "undefined") return null;
  const all = groups.flatMap((g) => g.sections);
  const current = all.find((s) => s.id === page) ?? all[0];

  return createPortal(
    <div dir={direction} className="fixed inset-0 z-100 flex items-center justify-center p-4" role="presentation">
      <button
        type="button"
        aria-label="Close settings"
        tabIndex={-1}
        onClick={onClose}
        className={cx("absolute inset-0 cursor-default bg-black/70 transition-opacity duration-300 ease-out", visible ? "opacity-100" : "opacity-0")}
      />
      <div
        className={cx(
          "relative transform-gpu transition-[opacity,transform,filter] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-[opacity,transform,filter]",
          visible ? "scale-100 opacity-100 blur-0" : "scale-[0.85] opacity-0 blur-[4px]",
        )}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          tabIndex={-1}
          className="relative flex h-[614px] max-h-[calc(100dvh-32px)] w-[871px] max-w-[calc(100vw-32px)] overflow-clip rounded-3xl bg-background-full shadow-xs outline-none"
        >
          <nav aria-label="Settings sections"
            className="flex w-14 shrink-0 flex-col gap-5 overflow-y-auto border-e border-separator-border bg-background-secondary-default p-2.5 sm:w-48 lg:w-60">
            {groups.map((group) => (
              <div key={group.label} className="flex w-full flex-col gap-1.5 pt-1">
                <span className="hidden ps-2 text-body-medium text-text-secondary sm:block">{group.label}</span>
                <div className="flex w-full flex-col gap-1">
                  {group.sections.map((s) => {
                    const selected = s.id === current?.id;
                    return (
                      <button key={s.id} type="button" title={s.label} aria-current={selected ? "page" : undefined}
                        onClick={() => (onPageChange(s.id), resetFade())}
                        className={cx(
                          "flex w-full cursor-pointer items-center gap-2 rounded-2lg p-2 text-start outline-none transition-colors duration-150 ease focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                          selected ? "bg-background-secondary-hover" : "hover:bg-background-secondary-hover/60",
                        )}>
                        <s.icon className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
                        <span className={cx("hidden truncate text-body-medium sm:block", selected ? "text-text-primary" : "text-text-secondary")}>{s.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center justify-between px-4 pb-3 pt-8 sm:px-8">
              <h2 className="text-title-3-medium text-text-primary">{current?.label}</h2>
              <button type="button" aria-label="Close settings" onClick={onClose}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-background-tertiary-default text-foreground-icon-secondary outline-none transition-colors duration-150 ease hover:bg-background-tertiary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                <RiCloseLine className="size-4" aria-hidden />
              </button>
            </div>
            <div className="relative min-h-0 flex-1">
              {/* Keyed by page: every switch starts at the top. */}
              <div key={current?.id} className="h-full overflow-y-auto px-4 pb-8 sm:px-8" onScroll={fade.onScroll}>
                {current?.body}
              </div>
              <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
