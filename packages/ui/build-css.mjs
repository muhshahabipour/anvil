// Shared by both hosts' builds: compile the Tailwind v4 / BoardUI stylesheet and put the Inter font next to it.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const here = import.meta.dirname;
const require = createRequire(import.meta.url);

export function buildCss(out, { minify = false } = {}) {
  const outFile = resolve(out); // relative to the calling app, not to this package
  mkdirSync(dirname(outFile), { recursive: true });
  const cli = join(dirname(require.resolve("@tailwindcss/cli/package.json")), "dist/index.mjs");
  const r = spawnSync(process.execPath, [cli, "-i", join(here, "src/styles.css"), "-o", outFile, ...(minify ? ["--minify"] : [])],
    { cwd: here, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`tailwind failed:\n${r.stderr}`);
  const font = join(dirname(require.resolve("@fontsource-variable/inter/package.json")), "files/inter-latin-wght-normal.woff2");
  copyFileSync(font, join(dirname(outFile), "inter.woff2"));
}
