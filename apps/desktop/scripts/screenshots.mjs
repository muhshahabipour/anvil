// Regenerates docs/screenshots/*.png from the real app, driven against the scripted fake provider.
// Run: pnpm --filter @anvil/desktop screenshots   (builds first)
import { _electron } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeProvider } from "@anvil/fake-provider";

const OUT = join(import.meta.dirname, "../../../docs/screenshots");
mkdirSync(OUT, { recursive: true });

function repo(name, files) {
  const dir = join(mkdtempSync(join(tmpdir(), "anvil-shots-")), name);
  mkdirSync(dir);
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  const g = (...a) => execFileSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.com", ...a], { cwd: dir });
  g("init", "-q", "-b", "main");
  g("config", "core.autocrlf", "false");
  g("add", "-A");
  g("commit", "-qm", "init");
  return dir;
}

const web = repo("acme-web", {
  "tokens.css": ":root {\n  --bg: #ffffff;\n  --ink: #111827;\n  --accent: #3366ff;\n}\n",
  "package.json": '{ "name": "acme-web", "scripts": { "lint": "echo \\"eslint: 0 problems\\"", "build": "vite build" } }\n',
});
const api = repo("billing-api", { "README.md": "# billing-api\n" });

const patch = `*** Begin Patch
*** Update File: tokens.css
 :root {
   --bg: #ffffff;
   --ink: #111827;
   --accent: #3366ff;
 }
+
+.dark {
+  --bg: #0b0b0c;
+  --ink: #f4f4f5;
+  --accent: #6b8cff;
+}
*** Add File: theme-toggle.ts
+const KEY = "theme";
+
+export function toggleTheme() {
+  const dark = document.documentElement.classList.toggle("dark");
+  localStorage.setItem(KEY, dark ? "dark" : "light");
+}
*** End Patch`;

const fp = await startFakeProvider({ script: [
  // thread 1 (billing-api), a short one so the sidebar has history
  { text: "The retry policy lives in `src/retry.ts`: three attempts with exponential backoff, capped at 20 s." },
  // thread 2 (acme-web), the hero
  { reasoning: "Read the tokens, then add the dark set and a toggle.", toolCalls: [{ name: "update_plan", arguments: { plan: [
    { step: "Read the current design tokens", status: "completed" },
    { step: "Add dark mode tokens", status: "in_progress" },
    { step: "Add a reusable theme toggle", status: "pending" },
    { step: "Run lint and a production build", status: "pending" }] } }] },
  { toolCalls: [{ name: "apply_patch", arguments: { patch } }] },
  { toolCalls: [{ name: "shell", arguments: { command: "npm run lint", justification: "Check the new code passes the project's lint rules" } }] },
  { toolCalls: [{ name: "update_plan", arguments: { plan: [
    { step: "Read the current design tokens", status: "completed" },
    { step: "Add dark mode tokens", status: "completed" },
    { step: "Add a reusable theme toggle", status: "completed" },
    { step: "Run lint and a production build", status: "completed" }] } }] },
  { text: "Dark mode is in place.\n\n- `tokens.css` gets a `.dark` set for `--bg`, `--ink` and `--accent`\n- `toggleTheme()` flips the class on `<html>` and remembers the choice\n\nLint passes. Want me to wire the toggle into the header next?" },
] });

const home = mkdtempSync(join(tmpdir(), "anvil-shots-home-"));
writeFileSync(join(home, "config.toml"), `model_provider = "gateway"
model = "qwen3-coder-480b"
[model_providers.gateway]
name = "Team gateway"
base_url = "${fp.url}"
wire_api = "chat"
[model_providers.gateway.models."qwen3-coder-480b"]
context_window = 262144
[mcp_servers.calc]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(join(import.meta.dirname, "../../../packages/core/test/fixtures/mcp-server.ts"))}]
`);

const app = await _electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [join(import.meta.dirname, "..")],
  env: { ...process.env, ANVIL_HOME: home },
});
const page = await app.firstWindow();
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
const pick = (dir) => app.evaluate(({ dialog }, f) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
}, dir);
const box = page.getByRole("textbox", { name: "Message", exact: true });
const ask = async (text) => { await box.fill(text); await box.press("Enter"); };

await pick(api);
await page.getByRole("button", { name: "Open folder…" }).click();
await ask("Where is the retry policy for failed charges?");
await page.getByText("capped at 20 s").waitFor();

await pick(web);
await page.getByRole("button", { name: "New thread" }).first().click();
await ask("Add dark mode tokens and a reusable theme toggle, then run lint.");
await page.getByRole("heading", { name: "Run this command?" }).waitFor({ timeout: 20_000 });
await page.waitForTimeout(500);
await page.screenshot({ path: join(OUT, "approval.png") });
await page.getByRole("button", { name: "Allow", exact: true }).click();
await page.getByText("wire the toggle into the header").waitFor({ timeout: 20_000 });
await page.getByRole("button", { name: "Stop" }).waitFor({ state: "detached" });
await box.click();
await page.waitForTimeout(1200); // let the composer glow fade out
await page.screenshot({ path: join(OUT, "app-light.png") });

await page.emulateMedia({ colorScheme: "dark" }); // what the OS setting does for the app
await page.waitForTimeout(800);
await page.screenshot({ path: join(OUT, "app-dark.png") });

await page.emulateMedia({ colorScheme: "light" });
// Settings modal: provider page, then MCP servers.
const dialog = page.getByRole("dialog", { name: "Settings" });
await page.getByRole("button", { name: "Settings" }).click();
await dialog.getByRole("button", { name: "Test connection" }).waitFor();
await page.waitForTimeout(700); // open transition
await page.screenshot({ path: join(OUT, "settings.png") });
await dialog.getByRole("button", { name: "MCP servers" }).click();
await dialog.getByText("2 tools").waitFor({ timeout: 20_000 });
await page.waitForTimeout(300);
await page.screenshot({ path: join(OUT, "settings-mcp.png") });

await app.close();
await fp.close();
console.log(`screenshots written to ${OUT}`);
