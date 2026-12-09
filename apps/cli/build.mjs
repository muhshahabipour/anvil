// Bundles the `anvil` command into dist/pkg: one file plus a package.json, packed as dist/anvil-coding-agent-<version>.tgz.
// Install it anywhere with Node 22+: npm install -g ./anvil-coding-agent-<version>.tgz
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

process.chdir(import.meta.dirname);
const VERSION = /export const VERSION = "([^"]+)"/.exec(readFileSync("src/commands.ts", "utf8"))[1];
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/pkg", { recursive: true });
await build({
  absWorkingDir: import.meta.dirname, entryPoints: ["src/cli.ts"], outfile: "dist/pkg/anvil.mjs", bundle: true, minify: true, platform: "node", format: "esm", target: "node22",
  logLevel: "warning", define: { "process.env.NODE_ENV": '"production"' },
  // Ink imports the React devtools, but uses them only when DEV is set: bundle an empty stand-in.
  plugins: [{ name: "no-devtools", setup(b) {
    b.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: "devtools", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export default { initialize() {}, connectToDevTools() {} };" }));
  } }],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
copyFileSync("../../LICENSE", "dist/pkg/LICENSE");
writeFileSync("dist/pkg/README.md", "# Anvil (terminal)\n\nA coding agent for any model provider. Needs Node 22+.\n\n```\nnpm install -g anvil-coding-agent\nanvil\n```\n\nSet your API key in an environment variable and reference it from `config.toml` (`api_key_ref = \"env:NAME\"`). Docs, desktop app and VS Code extension: https://github.com/muhshahabipour/anvil\n");
writeFileSync("dist/pkg/package.json", JSON.stringify({
  name: "anvil-coding-agent", version: VERSION, description: "Anvil: a coding agent for any model provider, in your terminal",
  keywords: ["coding-agent", "ai", "cli", "llm"], homepage: "https://github.com/muhshahabipour/anvil",
  type: "module", bin: { anvil: "anvil.mjs" }, files: ["anvil.mjs", "README.md", "LICENSE"], engines: { node: ">=22" }, license: "MIT",
  repository: { type: "git", url: "git+https://github.com/muhshahabipour/anvil.git" },
}, null, 2) + "\n");
execFileSync("npm", ["pack", "--silent", "--pack-destination", ".."], { cwd: "dist/pkg", stdio: "inherit", shell: process.platform === "win32" });
console.log(`built dist/anvil-coding-agent-${VERSION}.tgz`);
