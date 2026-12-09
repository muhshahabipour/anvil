// Puts text on the system clipboard from the terminal: the platform's own tool when there is one, else OSC 52
// (the escape sequence most modern terminals and ssh sessions honour). No dependency.
import { spawn } from "node:child_process";

const TOOLS: Record<string, string[][]> = {
  darwin: [["pbcopy"]],
  win32: [["clip"]],
  linux: [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]],
};

function pipe(cmd: string[], text: string): Promise<boolean> {
  return new Promise((done) => {
    try {
      const p = spawn(cmd[0]!, cmd.slice(1), { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      p.on("error", () => done(false));
      p.on("close", (code) => done(code === 0));
      // Windows' clip reads the console code page; UTF-16 LE with a BOM keeps non-ASCII text intact.
      p.stdin.on("error", () => {});
      p.stdin.end(process.platform === "win32" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) : text);
    } catch {
      done(false);
    }
  });
}

/** Resolves to how it was copied, or undefined if nothing worked. `osc` writes the escape sequence and says if it could. */
export async function copyText(text: string, osc: (s: string) => boolean = (s) => process.stdout.isTTY && process.stdout.write(s)): Promise<"clipboard" | "terminal" | undefined> {
  // Over ssh the machine's clipboard is the wrong one: go straight to the terminal.
  if (!process.env.SSH_TTY && !process.env.SSH_CONNECTION) {
    for (const cmd of TOOLS[process.platform] ?? []) if (await pipe(cmd, text)) return "clipboard";
  }
  // shortcut: some terminals cap OSC 52 around 75 KB (and tmux needs set-clipboard on); longer text is refused, not cut.
  if (text.length > 70_000) return undefined;
  return osc(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`) ? "terminal" : undefined;
}
