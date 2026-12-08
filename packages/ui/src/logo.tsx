// Anvil's mark: an anvil (the name) with a spark struck off its face (the agent at work).
// The same paths feed the app icons in /brand; keep them in sync.
import { useId } from "react";

export const ANVIL_PATH =
  "M9 22.5c4.3-.4 7.6-1.4 9.4-2.5H52a2 2 0 0 1 2 2v4a3 3 0 0 1-3 3h-6.5c-2.2 0-3.5 1.6-3.5 3.7V37h4.5a4.5 4.5 0 0 1 4.5 4.5V45H18v-3.5a4.5 4.5 0 0 1 4.5-4.5H27v-4.3c0-2.1-1.3-3.7-3.5-3.7h-3.2C14.6 29 10.6 26.6 9 22.5Z";
export const SPARK_PATH = "M47 5l1.6 4.4L53 11l-4.4 1.6L47 17l-1.6-4.4L41 11l4.4-1.6Z";

/** The app icon: blue tile, white anvil. `mono` draws just the glyph in currentColor (toolbars, activity bars). */
export function Logo({ className, mono = false, title = "Anvil" }: { className?: string; mono?: boolean; title?: string }) {
  const id = useId();
  if (mono) {
    return (
      <svg viewBox="0 0 64 64" className={className} role="img" aria-label={title} fill="currentColor">
        <path d={ANVIL_PATH} transform="translate(0 4)" />
        <path d={SPARK_PATH} transform="translate(0 4)" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 64 64" className={className} role="img" aria-label={title}>
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--color-accent-400, #5b8cff)" />
          <stop offset="1" stopColor="var(--color-accent-600, #2552e8)" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${id}g)`} />
      <rect x="0.5" y="0.5" width="63" height="63" rx="14.5" fill="none" stroke="#fff" strokeOpacity="0.18" />
      <g transform="translate(0 6)">
        <path d={ANVIL_PATH} fill="#fff" />
        <path d={SPARK_PATH} fill="#ffd66b" />
      </g>
    </svg>
  );
}
