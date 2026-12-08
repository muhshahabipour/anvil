import { mount, type Bridge } from "@anvil/ui";

declare global {
  interface Window { anvil: Bridge }
}

mount(document.getElementById("root")!, window.anvil);
