const { app, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");

const root = path.join(__dirname, "..");
const shot = path.join(root, "chart-weekend-check.png");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  await win.loadFile(path.join(root, "renderer", "index.html"));
  await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (typeof renderDashboard === "function") return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("renderer did not load"));
        setTimeout(tick, 50);
      };
      tick();
    })
  `);
  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("banner").hidden = true;
    const days = {};
    for (let i = 0; i < 14; i += 1) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      days[localDayKey(date)] = 80 + (i % 5) * 40;
    }
    state.tab = "dashboard";
    document.body.dataset.tab = "dashboard";
    state.sendLog = { contacts: { "ada@gmail.com": days }, followup: {}, warmup: {} };
    renderDashboard();
  })()`);
  await delay(500);
  const svg = await win.webContents.executeJavaScript(`(() => {
    const rect = document.querySelector("#dashboard-chart svg").getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  })()`);
  const image = await win.webContents.capturePage(svg);
  fs.writeFileSync(shot, image.toPNG());
  console.log(JSON.stringify({ svg, bytes: image.toPNG().length }));
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
