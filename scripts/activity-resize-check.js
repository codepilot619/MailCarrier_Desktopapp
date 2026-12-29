const { app, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");

const root = path.join(__dirname, "..");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, offscreen: true },
  });
  await win.loadFile(path.join(root, "renderer", "index.html"));
  await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (typeof showTab === "function") return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("renderer did not load"));
        setTimeout(tick, 50);
      };
      tick();
    })
  `);
  const before = await win.webContents.executeJavaScript(`(() => {
    document.getElementById("banner").hidden = true;
    showTab("contacts");
    const activity = document.querySelector(".activity");
    const handle = document.getElementById("activity-resize");
    const log = document.getElementById("log");
    log.innerHTML = "";
    const item = document.createElement("li");
    item.textContent = "Sending stopped · A5-1 · sample@gmail.com";
    log.append(item);
    return {
      tab: document.body.dataset.tab,
      height: Math.round(activity.getBoundingClientRect().height),
      handleHeight: Math.round(handle.getBoundingClientRect().height),
      logVisible: log.getBoundingClientRect().height > 0,
      cssVar: getComputedStyle(document.body).getPropertyValue("--activity-height").trim(),
    };
  })()`);
  await delay(500);
  fs.writeFileSync(path.join(root, "activity-before.png"), (await win.webContents.capturePage()).toPNG());

  const after = await win.webContents.executeJavaScript(`(() => {
    const handle = document.getElementById("activity-resize");
    const activity = document.querySelector(".activity");
    const startHeight = activity.getBoundingClientRect().height;
    const box = handle.getBoundingClientRect();
    const startY = box.top + box.height / 2;
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientY: startY, pointerId: 1 }));
    handle.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: startY - 80, pointerId: 1 }));
    handle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: startY - 80, pointerId: 1 }));
    return {
      startHeight: Math.round(startHeight),
      height: Math.round(activity.getBoundingClientRect().height),
      cssVar: getComputedStyle(document.body).getPropertyValue("--activity-height").trim(),
    };
  })()`);
  await delay(200);
  fs.writeFileSync(path.join(root, "activity-after.png"), (await win.webContents.capturePage()).toPNG());
  console.log(JSON.stringify({ before, after }, null, 2));
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
