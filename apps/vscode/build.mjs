// esbuild: extension host (cjs), webview UI (+css) and the core server, all into dist/.
import { build } from "esbuild";
import { buildCss } from "../../packages/ui/build-css.mjs";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";

// Marketplace icon and activity-bar glyph come from /brand.
copyFileSync("../../brand/icon-128.png", "media/icon.png");
copyFileSync("../../brand/mark.svg", "media/icon.svg");

// The Windows sandbox helper, when built (node packages/sandbox-win/build.mjs); without it commands fall back to approvals.
mkdirSync("bin", { recursive: true });
for (const arch of ["x64", "arm64"]) {
  const exe = `../../packages/sandbox-win/dist/${arch}/anvil-sandbox.exe`;
  if (existsSync(exe)) copyFileSync(exe, `bin/anvil-sandbox-${arch}.exe`);
}

const prod = process.argv.includes("--prod");
const common = { bundle: true, sourcemap: !prod, minify: prod, logLevel: "warning" };

await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", platform: "node", format: "cjs", target: "node20", external: ["vscode"] }),
  build({ ...common, entryPoints: ["src/webview.tsx"], outfile: "dist/webview.js", platform: "browser", format: "esm", target: "chrome120",
    jsx: "automatic", define: { "process.env.NODE_ENV": JSON.stringify(prod ? "production" : "development") } }),
  build({ ...common, entryPoints: ["../cli/src/main.ts"], outfile: "dist/server.mjs", platform: "node", format: "esm", target: "node20",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } }),
]);
buildCss("dist/webview.css", { minify: prod });
console.log(`built dist/ (${prod ? "production" : "development"})`);
