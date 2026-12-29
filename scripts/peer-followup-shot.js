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
  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("banner").hidden = true;
    if (typeof applyActivityHeight === "function") applyActivityHeight(150, false);
    state.connections = ["ada@gmail.com|ben@gmail.com", "ada@gmail.com|cara@gmail.com"];
    showTab("peer");
    paintPeerConnections();
  })()`);
  await delay(400);
  const peer = await win.webContents.executeJavaScript(`(() => {
    const body = document.querySelector(".job-panel .panel-body").getBoundingClientRect();
    const visible = (node) => {
      const box = node.getBoundingClientRect();
      return box.height > 0 && box.top >= body.top - 1 && box.bottom <= body.bottom + 1;
    };
    const start = document.getElementById("peer-warmup-start");
    const del = document.getElementById("peer-delete-emails");
    return {
      tab: document.body.dataset.tab,
      connections: document.getElementById("peer-connections").textContent,
      intervalVisible: visible(document.getElementById("peer-interval")),
      periodsVisible: visible(document.getElementById("peer-periods")),
      messageSummaryVisible: visible([...document.querySelectorAll("#pane-peer details.more summary")][0]),
      bodyHeight: Math.round(body.height),
      activity: Math.round(document.querySelector(".activity").getBoundingClientRect().height),
      startVisible: start.getBoundingClientRect().bottom <= window.innerHeight && !start.hidden,
      deleteVisible: del.getBoundingClientRect().bottom <= window.innerHeight && !del.hidden,
    };
  })()`);
  fs.writeFileSync(path.join(root, "peer-shot.png"), (await win.webContents.capturePage()).toPNG());

  await win.webContents.executeJavaScript(`document.getElementById("peer-show-connections").click()`);
  await delay(250);
  const connections = await win.webContents.executeJavaScript(`(() => ({
    hidden: document.getElementById("connections-modal").hidden,
    rows: document.querySelectorAll("#connections-table tr, #connections-table .connection-row, #connections-table li").length,
    text: document.getElementById("connections-table").textContent,
  }))()`);
  fs.writeFileSync(path.join(root, "peer-connections-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.getElementById("connections-close").click()`);

  await win.webContents.executeJavaScript(`(() => {
    const more = document.querySelector("#pane-peer details.more");
    if (more) more.open = true;
    document.getElementById("use-custom-replies").checked = true;
    document.getElementById("use-custom-replies").dispatchEvent(new Event("change"));
    document.getElementById("use-custom-templates-peer").checked = true;
    document.getElementById("use-custom-templates-peer").dispatchEvent(new Event("change"));
    document.getElementById("use-custom-warmup-index").checked = true;
    document.getElementById("use-custom-warmup-index").dispatchEvent(new Event("change"));
    more?.scrollIntoView({ block: "nearest" });
  })()`);
  await delay(250);
  fs.writeFileSync(path.join(root, "peer-message-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.getElementById("custom-reply-editor").scrollIntoView({ block: "nearest" })`);
  await delay(300);
  const peerCustom = await win.webContents.executeJavaScript(`(() => ({
    repliesOpen: !document.getElementById("custom-reply-editor").hidden,
    indexOpen: !document.getElementById("custom-warmup-index-editor").hidden,
    templatesOn: document.getElementById("use-custom-templates-peer").checked,
  }))()`);
  fs.writeFileSync(path.join(root, "peer-custom-shot.png"), (await win.webContents.capturePage()).toPNG());

  await win.webContents.executeJavaScript(`(() => {
    showTab("followup");
    document.getElementById("followup-from").value = "2026-12-20";
    document.getElementById("followup-to").value = "2026-12-29";
    document.getElementById("followup-body").value = "Hi,\\n\\nJust following up on my previous email.\\n\\nBest regards,\\nAlex";
  })()`);
  await delay(400);
  const followup = await win.webContents.executeJavaScript(`(() => {
    const body = document.querySelector(".job-panel .panel-body").getBoundingClientRect();
    const visible = (node) => {
      const box = node.getBoundingClientRect();
      return box.height > 0 && box.top >= body.top - 1 && box.bottom <= body.bottom + 1;
    };
    const start = document.getElementById("followup-start");
    return {
      tab: document.body.dataset.tab,
      scrollTop: document.querySelector(".job-panel .panel-body").scrollTop,
      fromVisible: visible(document.getElementById("followup-from")),
      toVisible: visible(document.getElementById("followup-to")),
      intervalVisible: visible(document.getElementById("followup-interval")),
      bodyTopVisible: document.getElementById("followup-body").getBoundingClientRect().top < body.bottom,
      bodyVisible: visible(document.getElementById("followup-body")),
      customVisible: visible(document.getElementById("use-custom-followups")),
      sequenceGone: !document.getElementById("followup-sequence") && !document.body.textContent.includes("Scheduled sequence"),
      helpGone: !document.body.textContent.includes("Which emails get a reply"),
      startVisible: start.getBoundingClientRect().bottom <= window.innerHeight && !start.hidden,
      bodyHeight: Math.round(body.height),
      bodyBottom: Math.round(body.bottom),
      textarea: (() => {
        const box = document.getElementById("followup-body").getBoundingClientRect();
        return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height) };
      })(),
      history: document.getElementById("last-history").textContent,
      note: document.getElementById("action-note").textContent,
      panel: Math.round(document.querySelector(".job-panel").getBoundingClientRect().height),
      activity: Math.round(document.querySelector(".activity").getBoundingClientRect().height),
    };
  })()`);
  fs.writeFileSync(path.join(root, "followup-shot.png"), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.getElementById("followup-interval").scrollIntoView({ block: "nearest" })`);
  await delay(200);
  fs.writeFileSync(path.join(root, "followup-email-shot.png"), (await win.webContents.capturePage()).toPNG());

  await win.webContents.executeJavaScript(`(() => {
    document.getElementById("use-custom-followups").checked = true;
    document.getElementById("use-custom-followups").dispatchEvent(new Event("change"));
    document.getElementById("custom-followup-editor")?.scrollIntoView({ block: "nearest" });
  })()`);
  await delay(250);
  fs.writeFileSync(path.join(root, "followup-custom-shot.png"), (await win.webContents.capturePage()).toPNG());

  const followupCustom = await win.webContents.executeJavaScript(`(() => ({
    editorOpen: !document.getElementById("custom-followup-editor").hidden,
  }))()`);

  await win.webContents.executeJavaScript(`(() => {
    showTab("followup");
    document.getElementById("followup-from").value = "2026-12-20";
    document.getElementById("followup-to").value = "2026-12-29";
    if (typeof clearFollowupDates === "function") clearFollowupDates();
    else document.getElementById("followup-clear-dates").click();
  })()`);
  await delay(200);
  const cleared = await win.webContents.executeJavaScript(`(() => ({
    from: document.getElementById("followup-from").value,
    to: document.getElementById("followup-to").value,
  }))()`);
  console.log(JSON.stringify({ peer, connections, peerCustom, followup, followupCustom, cleared }, null, 2));
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
