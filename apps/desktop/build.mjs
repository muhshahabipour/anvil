// One esbuild pass for everything the app ships: main, preload, renderer (+css) and the core server.
import { build } from "esbuild";
import { buildCss } from "../../packages/ui/build-css.mjs";
import { copyFileSync, mkdirSync } from "node:fs";

const prod = process.argv.includes("--prod");
const common = { bundle: true, sourcemap: !prod, minify: prod, logLevel: "warning" };
mkdirSync("dist", { recursive: true });

await Promise.all([
  build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs", platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
  build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs", platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
  build({ ...common, entryPoints: ["src/renderer.tsx"], outfile: "dist/renderer.js", platform: "browser", format: "esm", target: "chrome130",
    jsx: "automatic", define: { "process.env.NODE_ENV": JSON.stringify(prod ? "production" : "development") } }),
  // The same entry as the `anvil` CLI; the app runs it as `server.mjs app-server` under ELECTRON_RUN_AS_NODE.
  build({ ...common, entryPoints: ["../cli/src/main.ts"], outfile: "dist/server.mjs", platform: "node", format: "esm", target: "node22",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } }),
]);
copyFileSync("src/index.html", "dist/index.html");
// Icons come from /brand (single source): the window icon, and the one electron-builder turns into .ico.
copyFileSync("../../brand/icon-256.png", "dist/icon.png");
mkdirSync("build", { recursive: true });
copyFileSync("../../brand/icon.png", "build/icon.png");
buildCss("dist/renderer.css", { minify: prod });
console.log(`built dist/ (${prod ? "production" : "development"})`);
