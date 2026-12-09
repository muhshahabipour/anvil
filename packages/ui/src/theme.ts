// Light/dark: the user's choice (Settings → Appearance), else the host (VS Code's theme, or the OS).
// BoardUI flips its tokens with `.dark` on <html>.
export type ThemeChoice = "system" | "light" | "dark";
const KEY = "theme";

export function themeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function setThemeChoice(choice: ThemeChoice) {
  try {
    localStorage.setItem(KEY, choice);
  } catch { /* not persisted; still applied for this session */ }
  applyTheme();
}

const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export function applyTheme() {
  const choice = themeChoice();
  const vs = document.body.className.match(/vscode-(light|dark|high-contrast-light|high-contrast)/)?.[1];
  const hostDark = vs ? vs === "dark" || vs === "high-contrast" : media().matches;
  const dark = choice === "system" ? hostDark : choice === "dark";
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

/** Apply now and follow host changes (OS setting, VS Code theme switch). */
export function syncTheme() {
  applyTheme();
  media().addEventListener("change", applyTheme);
  new MutationObserver(applyTheme).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}
