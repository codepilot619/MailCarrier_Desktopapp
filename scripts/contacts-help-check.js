const { app, BrowserWindow } = require("electron");
app.disableHardwareAcceleration();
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
  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("banner").hidden = true;
    state.contacts = [
      { name: "Ann Client", email: "ann@client.com", company: "North Co", country: "UK" },
      { name: "Ben Buyer", email: "ben@client.com", company: "West Ltd", country: "US" },
    ];
    showTab("contacts");
    renderContacts();
    const timing = [...document.querySelectorAll("#pane-contacts details.contacts-more")].find((node) => node.querySelector("summary")?.textContent === "Timing");
    if (timing) {
      timing.open = true;
      timing.scrollIntoView({ block: "nearest" });
    }
  })()`);
  await delay(400);
  const result = await win.webContents.executeJavaScript(`(() => {
    const pane = document.getElementById("pane-contacts");
    const summaries = [...pane.querySelectorAll("details.more summary")].map((node) => node.textContent.trim());
    return {
      summaries,
      hasListsHelp: pane.textContent.includes("Lists, columns, and send times")
        || pane.textContent.includes("CSV or Excel headers")
        || pane.textContent.includes("Shared clients are split"),
      timingOpen: [...pane.querySelectorAll("details.contacts-more")].some((node) => node.querySelector("summary")?.textContent === "Timing" && node.open),
    };
  })()`);
  await delay(800);
  const png = await win.webContents.capturePage();
  const bytes = png.toPNG();
  fs.writeFileSync(path.join(root, "contacts-help-removed.png"), bytes);
  console.log(JSON.stringify({ ...result, empty: png.isEmpty(), shotBytes: bytes.length }, null, 2));
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
