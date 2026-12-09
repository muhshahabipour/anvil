// Builds anvil-sandbox.exe for x64 and arm64 into dist/<arch>/, where the desktop installer and the VS Code
// extension pick it up. Windows only (MSVC). Run: node packages/sandbox-win/build.mjs [--test]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: here, stdio: "inherit" });
if (process.argv.includes("--test")) run("cargo", ["test", "--release"]);
for (const [arch, triple] of [["x64", "x86_64-pc-windows-msvc"], ["arm64", "aarch64-pc-windows-msvc"]]) {
  run("rustup", ["target", "add", triple]);
  run("cargo", ["build", "--release", "--target", triple]);
  mkdirSync(join(here, "dist", arch), { recursive: true });
  copyFileSync(join(here, "target", triple, "release", "anvil-sandbox.exe"), join(here, "dist", arch, "anvil-sandbox.exe"));
}
console.log("built packages/sandbox-win/dist/{x64,arm64}/anvil-sandbox.exe");
