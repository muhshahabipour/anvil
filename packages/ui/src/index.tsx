import { createRoot } from "react-dom/client";
import { DirectionProvider } from "@/components/foundations/direction/direction";
import { App } from "./app.tsx";
import { syncTheme } from "./theme.ts";
import type { Bridge } from "./rpc.ts";

export type { Bridge, EditorContext } from "./rpc.ts";

export function mount(el: HTMLElement, bridge: Bridge) {
  syncTheme();
  createRoot(el).render(
    <DirectionProvider locale="en-US" className="h-full">
      <App bridge={bridge} />
    </DirectionProvider>,
  );
}
