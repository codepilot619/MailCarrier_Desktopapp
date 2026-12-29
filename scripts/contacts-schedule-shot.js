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
    state.scheduleContacts = [
      { name: "Dana", email: "dana@client.com", company: "South", country: "UK" },
    ];
    state.clients = {
      "old@client.com": { email: "old@client.com", gmail: "ada@gmail.com", country: "UK", sentAt: Date.now(), bouncedAt: 0, repliedAt: 0, followups: 0 },
    };
    showTab("contacts");
    renderContacts();
  })()`);
  await delay(500);
  const contacts = await win.webContents.executeJavaScript(`(() => {
    const preview = document.getElementById("contacts-preview").getBoundingClientRect();
    const start = document.getElementById("start").getBoundingClientRect();
    return {
      names: [...document.querySelectorAll("#contacts-preview .contact-card-name")].map((node) => node.textContent),
      previewVisible: preview.top > 0 && preview.bottom < window.innerHeight,
      startVisible: start.bottom <= window.innerHeight,
      clientBarVisible: document.querySelector(".client-record-bar").getBoundingClientRect().bottom <= window.innerHeight,
      countryVisible: !document.getElementById("shared-country-filter").hidden,
      timingOpen: document.querySelector("#pane-contacts details.contacts-more:last-of-type")?.open || false,
      summary: document.getElementById("client-summary").textContent,
    };
  })()`);
  fs.writeFileSync(path.join(root, "contacts-shot.png"), (await win.webContents.capturePage()).toPNG());

  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("shared-contact-search").value = "ben";
    document.getElementById("shared-contact-search").dispatchEvent(new Event("input"));
  })()`);
  await delay(200);
  const search = await win.webContents.executeJavaScript(`(() => ({
    names: [...document.querySelectorAll("#contacts-preview .contact-card-name")].map((node) => node.textContent),
    count: document.querySelector("#contacts-preview .contact-list-count")?.textContent || "",
  }))()`);

  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("shared-contact-search").value = "";
    document.getElementById("shared-contact-search").dispatchEvent(new Event("input"));
    document.getElementById("client-show").click();
  })()`);
  await delay(200);
  const record = await win.webContents.executeJavaScript(`(() => ({
    hidden: document.getElementById("clients-modal").hidden,
    headers: [...document.querySelectorAll("#clients-table th")].map((node) => node.textContent),
    date: [...document.querySelectorAll("#clients-table td")].map((node) => node.textContent).at(-1) || "",
  }))()`);
  fs.writeFileSync(path.join(root, "contacts-record-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.getElementById("clients-close").click()`);
  await win.webContents.executeJavaScript(`(() => {
    const timing = [...document.querySelectorAll("#pane-contacts details.contacts-more")].find((node) => node.querySelector("summary")?.textContent === "Timing");
    if (timing) timing.open = true;
    timing?.scrollIntoView({ block: "nearest" });
  })()`);
  await delay(200);
  fs.writeFileSync(path.join(root, "contacts-timing-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`(() => {
    const timing = [...document.querySelectorAll("#pane-contacts details.contacts-more")].find((node) => node.querySelector("summary")?.textContent === "Timing");
    if (timing) timing.open = false;
    document.querySelector(".panel-body").scrollTop = 0;
  })()`);

  await win.webContents.executeJavaScript(`(() => {
    showTab("schedule");
    renderContacts();
    renderSendScheduleList();
    document.getElementById("schedule-apply-date").value = "2026-12-30";
    document.getElementById("schedule-apply-time").value = "09:00";
    document.getElementById("schedule-apply-end-date").value = "2026-12-30";
    document.getElementById("schedule-apply-end-time").value = "17:00";
    ["schedule-apply-date", "schedule-apply-time", "schedule-apply-end-date", "schedule-apply-end-time"].forEach((id) => {
      document.getElementById(id).dispatchEvent(new Event("input"));
    });
    paintScheduleRows();
  })()`);
  await delay(400);
  const schedule = await win.webContents.executeJavaScript(`(() => {
    const windowBox = document.querySelector("#pane-schedule .send-schedule-apply").getBoundingClientRect();
    const list = document.getElementById("schedule-contacts-preview");
    return {
      source: document.getElementById("schedule-source-note").textContent,
      importLabel: document.getElementById("schedule-import-contacts").textContent,
      names: [...list.querySelectorAll(".contact-card-name")].map((node) => node.textContent),
      windowVisible: windowBox.top > 0 && windowBox.bottom < window.innerHeight,
      endTimeVisible: document.getElementById("schedule-apply-end-time").getBoundingClientRect().bottom <= window.innerHeight,
      listHeadVisible: document.querySelector("#pane-schedule .list-block-head .source-tabs").getBoundingClientRect().top < window.innerHeight,
      listVisible: document.getElementById("schedule-contacts-preview").getBoundingClientRect().bottom <= window.innerHeight,
      perGmailVisible: document.getElementById("schedule-per-gmail").getBoundingClientRect().bottom <= window.innerHeight,
      preview: document.getElementById("schedule-shared-preview").textContent,
      startDateVisible: document.getElementById("schedule-apply-date").getBoundingClientRect().height > 0,
    };
  })()`);
  fs.writeFileSync(path.join(root, "schedule-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.getElementById("schedule-contacts-preview").scrollIntoView({ block: "nearest" })`);
  await delay(200);
  fs.writeFileSync(path.join(root, "schedule-list-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.getElementById("pane-schedule").scrollTop = 0; document.querySelector("#pane-schedule").parentElement.scrollTop = 0`);

  await win.webContents.executeJavaScript(`document.getElementById("schedule-source-schedule").click()`);
  await delay(300);
  const switched = await win.webContents.executeJavaScript(`(() => ({
    source: document.getElementById("schedule-source-note").textContent,
    importLabel: document.getElementById("schedule-import-contacts").textContent,
    names: [...document.querySelectorAll("#schedule-contacts-preview .contact-card-name")].map((node) => node.textContent),
  }))()`);
  await win.webContents.executeJavaScript(`document.getElementById("schedule-contacts-preview").scrollIntoView({ block: "nearest" })`);
  await delay(200);
  fs.writeFileSync(path.join(root, "schedule-source-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("schedule-contact-search").value = "dana";
    document.getElementById("schedule-contact-search").dispatchEvent(new Event("input"));
  })()`);
  await delay(200);
  const scheduleSearch = await win.webContents.executeJavaScript(`(() => ({
    names: [...document.querySelectorAll("#schedule-contacts-preview .contact-card-name")].map((node) => node.textContent),
    countryVisible: !document.getElementById("schedule-country-filter").hidden,
  }))()`);
  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("schedule-contact-search").value = "";
    document.getElementById("schedule-contact-search").dispatchEvent(new Event("input"));
    document.getElementById("schedule-source-contacts").click();
    document.querySelector(".panel-body").scrollTop = 0;
  })()`);

  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("schedule-per-gmail").checked = true;
    document.getElementById("schedule-per-gmail").dispatchEvent(new Event("change"));
    renderSendScheduleList();
    paintScheduleRows();
  })()`);
  await delay(300);
  const per = await win.webContents.executeJavaScript(`(() => ({
    rows: document.querySelectorAll("#send-schedule-list .send-schedule-row").length,
    copyHidden: document.getElementById("schedule-apply-all").hidden,
    copyVisible: document.getElementById("schedule-apply-all").getBoundingClientRect().height > 0
      && document.getElementById("schedule-apply-all").getBoundingClientRect().bottom <= window.innerHeight,
    rowVisible: (() => {
      const row = document.querySelector("#send-schedule-list .send-schedule-row");
      if (!row) return false;
      const box = row.getBoundingClientRect();
      return box.height > 0 && box.top < window.innerHeight && box.bottom > 0;
    })(),
  }))()`);
  fs.writeFileSync(path.join(root, "schedule-per-shot.png"), (await win.webContents.capturePage()).toPNG());

  console.log(JSON.stringify({ contacts, search, record, schedule, switched, scheduleSearch, per }, null, 2));
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
