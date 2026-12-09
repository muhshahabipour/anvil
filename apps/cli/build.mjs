// Bundles the `anvil` command into dist/pkg: one file plus a package.json, packed as dist/anvil-cli-<version>.tgz.
// Install it anywhere with Node 22+: npm install -g ./anvil-cli-<version>.tgz
import { build } from "esbuild";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
writeFileSync("dist/pkg/package.json", JSON.stringify({
  name: "anvil-cli", version: VERSION, description: "Anvil coding agent in the terminal",
  type: "module", bin: { anvil: "anvil.mjs" }, files: ["anvil.mjs"], engines: { node: ">=22" }, license: "UNLICENSED",
  repository: "github:muhshahabipour/anvil",
}, null, 2) + "\n");
execFileSync("npm", ["pack", "--silent", "--pack-destination", ".."], { cwd: "dist/pkg", stdio: "inherit", shell: process.platform === "win32" });
console.log(`built dist/anvil-cli-${VERSION}.tgz`);
