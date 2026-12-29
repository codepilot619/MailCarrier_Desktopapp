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
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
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
      { name: "Cara", email: "cara@client.com", company: "East GmbH", country: "DE" },
    ];
    showTab("contacts");
    renderContacts();
    document.getElementById("shared-country-filter").open = true;
  })()`);
  await delay(300);
  const country = await win.webContents.executeJavaScript(`(() => ({
    open: document.getElementById("shared-country-filter").open,
    options: [...document.querySelectorAll("#shared-country-filter-menu label, #shared-country-filter-menu .country-filter-option")].map((node) => node.textContent.trim()),
  }))()`);
  fs.writeFileSync(path.join(root, "contacts-country-shot.png"), (await win.webContents.capturePage()).toPNG());
  console.log(JSON.stringify(country, null, 2));
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
