import { createRoot } from "react-dom/client";
import { DirectionProvider } from "@/components/foundations/direction/direction";
import { App } from "./app.tsx";
import type { Bridge } from "./rpc.ts";

export type { Bridge, EditorContext } from "./rpc.ts";

/** BoardUI flips its tokens with `.dark` on <html>. Follow VS Code's theme in a webview, the OS otherwise. */
function syncTheme() {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    const vs = document.body.className.match(/vscode-(light|dark|high-contrast-light|high-contrast)/)?.[1];
    const dark = vs ? vs === "dark" || vs === "high-contrast" : media.matches;
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  };
  apply();
  media.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}

export function mount(el: HTMLElement, bridge: Bridge) {
  syncTheme();
  createRoot(el).render(
    <DirectionProvider locale="en-US" className="h-full">
      <App bridge={bridge} />
    </DirectionProvider>,
  );
}
