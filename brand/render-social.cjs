// Renders brand/social.html to brand/social-preview.png (1280×640) for GitHub → Settings → Social preview.
// Run: cd apps/desktop && ./node_modules/.bin/electron ../../brand/render-social.cjs
const { app, BrowserWindow } = require("electron");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 640, show: false, frame: false, useContentSize: true,
    webPreferences: { offscreen: true } });
  await win.loadFile(join(__dirname, "social.html"));
  await win.webContents.executeJavaScript("document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.decode())))");
  await new Promise((r) => setTimeout(r, 300));
  const img = (await win.webContents.capturePage({ x: 0, y: 0, width: 1280, height: 640 })).resize({ width: 1280, height: 640, quality: "best" });
  writeFileSync(join(__dirname, "social-preview.png"), img.toPNG());
  console.log("wrote brand/social-preview.png");
  app.quit();
});
