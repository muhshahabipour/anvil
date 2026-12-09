// Renders brand/logo.svg to the PNG icons the installers need. The social preview has its own script (render-social.cjs).
// Run: pnpm --filter @anvil/desktop exec electron ../../brand/render.cjs
const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const svg = readFileSync(join(__dirname, "logo.svg"), "utf8");
app.whenReady().then(async () => {
  // One 1024px render, downscaled for the smaller sizes (a second offscreen window is flaky on macOS).
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true,
    webPreferences: { offscreen: true } });
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`;
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 300));
  const img = (await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })).resize({ width: 1024, height: 1024 });
  for (const [size, out] of [[1024, "icon.png"], [256, "icon-256.png"], [128, "icon-128.png"]]) {
    writeFileSync(join(__dirname, out), (size === 1024 ? img : img.resize({ width: size, height: size, quality: "best" })).toPNG());
  }
  console.log("wrote brand/icon.png, icon-256.png, icon-128.png");
  app.quit();
});
