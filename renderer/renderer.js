const api = window.mailCarrier;

const state = {
  settings: {
    apiBase: "http://127.0.0.1:40000",
    apiToken: "",
    language: "en",
    intervalSeconds: 600,
    betweenAccountSeconds: 10,
    startDelaySeconds: 60,
    defaultLimit: 20,
    mentionAttachment: true,
    useCustomTemplates: false,
    customSubjects: [],
    customBodies: [],
    customReplies: [],
    useCustomReplies: false,
    customFollowups: [],
    useCustomFollowups: false,
    useCustomWarmupIndex: false,
    warmupIndex: "",
    browserSource: "morelogin",
    scheduleSharedSource: "contacts",
    scheduleSendCount: 20,
  },
  settingsLoaded: false,
  warmup: {
    email: "",
    company: "",
    clientName: "",
    intervalSeconds: 600,
    peerIntervalSeconds: 600,
    peerPeriods: 1,
    selectedId: "",
    businesses: [],
  },
  followup: {
    body: "Hi,\n\nJust following up on my previous email.\n\nBest regards,\n{sender}",
    intervalSeconds: 600,
    date: "",
    from: "",
    to: "",
  },
  analysis: {
    from: "",
    to: "",
    limit: 40,
    counts: {},
    contacts: [],
    updatedAt: 0,
  },
  contacts: [],
  contactLists: [],
  scheduleContacts: [],
  scheduleContactLists: [],
  clients: {},
  history: null,
  profiles: [],
  hiddenProfiles: [],
  prefs: {},
  cvs: {},
  countries: {},
  senderNames: {},
  gmailStatus: {},
  connections: [],
  sentToday: null,
  scheduledSent: null,
  sendLog: { warmup: {}, followup: {}, contacts: {} },
  campaign: null,
  campaigns: {},
  jobLists: {},
  busy: "",
  tab: "dashboard",
  selectedOnly: false,
  peerLockKey: "",
};

const countryFilterSelection = {
  shared: new Set(),
  schedule: new Set(),
  clients: new Set(),
};

function normalizeContactCountry(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function countryFilterKey(value) {
  return normalizeContactCountry(value).toLowerCase();
}

function uniqueCountryLabels(rows) {
  const seen = new Map();
  for (const row of rows || []) {
    const label = normalizeContactCountry(row?.country);
    if (!label) continue;
    const key = label.toLowerCase();
    if (!seen.has(key)) seen.set(key, label);
  }
  return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" }));
}

function contactMatchesCountry(contact, which) {
  const selected = countryFilterSelection[which];
  if (!selected || !selected.size) return true;
  return selected.has(countryFilterKey(contact?.country));
}

function countryFilterForJob(schedule) {
  if (schedule && scheduleSharedSource() === "schedule") {
    return [...countryFilterSelection.schedule];
  }
  return [...countryFilterSelection.shared];
}

function contactsMatchingCountry(list, which) {
  const rows = Array.isArray(list) ? list : [];
  if (!countryFilterSelection[which]?.size) return rows;
  return rows.filter((contact) => contactMatchesCountry(contact, which));
}

function applyCountryFilter(which) {
  if (which === "clients") renderClientTable();
  else if (which === "schedule") {
    renderScheduleShared();
    syncButtons();
  } else {
    renderContacts();
    syncButtons();
  }
}

function paintCountryFilter(which, rows) {
  const root = document.getElementById(`${which}-country-filter`);
  const menu = document.getElementById(`${which}-country-filter-menu`);
  const summary = root?.querySelector("summary");
  if (!root || !menu || !summary) return;
  const labels = uniqueCountryLabels(rows);
  const selected = countryFilterSelection[which];
  const known = new Set(labels.map(([key]) => key));
  for (const key of [...selected]) {
    if (!known.has(key)) selected.delete(key);
  }
  if (!labels.length) {
    root.hidden = true;
    root.open = false;
    selected.clear();
    menu.replaceChildren();
    return;
  }
  root.hidden = false;
  summary.textContent = selected.size ? `Country (${selected.size})` : "Country";
  menu.replaceChildren();
  const allLine = el("label", "country-filter-option country-filter-all");
  const allBox = document.createElement("input");
  allBox.type = "checkbox";
  allBox.checked = selected.size === labels.length;
  allBox.indeterminate = selected.size > 0 && selected.size < labels.length;
  allBox.addEventListener("change", () => {
    selected.clear();
    if (allBox.checked) {
      for (const [key] of labels) selected.add(key);
    }
    applyCountryFilter(which);
  });
  allLine.append(allBox, document.createTextNode("Select all"));
  menu.append(allLine);
  labels.forEach(([key, label]) => {
    const line = el("label", "country-filter-option");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selected.has(key);
    box.addEventListener("change", () => {
      if (box.checked) selected.add(key);
      else selected.delete(key);
      applyCountryFilter(which);
    });
    line.append(box, document.createTextNode(label));
    menu.append(line);
  });
}

function tabKind(tab = state.tab) {
  if (tab === "dashboard") return "dashboard";
  if (tab === "warmup") return "warmup";
  if (tab === "peer") return "peer-warmup";
  if (tab === "followup") return "followup";
  if (tab === "schedule") return "schedule";
  return "campaign";
}

function tabJobKinds(tab = state.tab) {
  if (tab === "dashboard") return [];
  if (tab === "peer") return ["peer-warmup", "peer-delete"];
  return [tabKind(tab)];
}

function jobsForTab(tab = state.tab) {
  return tabJobKinds(tab).flatMap((kind) => jobsOfKind(kind));
}

function pickPrimary(list) {
  const rank = (campaign) => {
    if (!campaign) return 0;
    if (campaign.status === "running" || campaign.status === "scheduled") return 4;
    if (campaign.status === "paused" || campaign.status === "error") return 3;
    if (campaign.status === "done" || campaign.status === "stopped") return 1;
    return 0;
  };
  const items = (list || []).filter(Boolean);
  items.sort((a, b) => rank(b) - rank(a) || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  return items[0] || null;
}

function jobsOfKind(kind) {
  const key = kind || "campaign";
  const listed = state.jobLists?.[key];
  if (Array.isArray(listed) && listed.length) return listed.filter(Boolean);
  const single = state.campaigns?.[key];
  return single && !Array.isArray(single) ? [single] : [];
}

function rememberCampaigns(campaigns, campaign, kind) {
  if (campaigns && typeof campaigns === "object") {
    const jobs = campaigns.jobs;
    const singles = { ...campaigns };
    delete singles.jobs;
    state.campaigns = { ...state.campaigns, ...singles };
    if (jobs && typeof jobs === "object") {
      state.jobLists = { ...state.jobLists, ...jobs };
    }
  }
  if (campaign) {
    const key = kind || campaign.kind || "campaign";
    const list = Array.isArray(state.jobLists[key]) ? [...state.jobLists[key]] : [];
    const index = campaign.id ? list.findIndex((item) => item && item.id === campaign.id) : -1;
    if (index >= 0) list[index] = campaign;
    else list.push(campaign);
    state.jobLists[key] = list;
    state.campaigns[key] = pickPrimary(list) || campaign;
    state.campaign = campaign;
  } else if (!state.campaign) {
    state.campaign = pickPrimary(jobsOfKind(tabKind())) || null;
  }
}

function campaignForTab(tab = state.tab) {
  return pickPrimary(jobsForTab(tab));
}

function controlJob(action) {
  const jobs = jobsForTab();
  if (action === "pause") return jobs.filter((campaign) => isActiveStatus(campaign.status)).slice(-1)[0] || null;
  if (action === "resume") return jobs.filter((campaign) => isPausedStatus(campaign.status)).slice(-1)[0] || null;
  return jobs.filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status)).slice(-1)[0] || null;
}

function isActiveStatus(status) {
  return status === "running" || status === "scheduled";
}

function isPausedStatus(status) {
  return status === "paused" || status === "error";
}

const seenLogs = new Set();
const pendingEvents = [];
let prefsTimer = null;
let warmupTimer = null;
let peerTimer = null;
let warmupEditingId = "";
let progressTimer = null;
let dashboardOpen = "";
let dashboardChartRange = "day";
let dashboardChartShift = 0;
let ready = false;
const treeOpen = new Map();

document.addEventListener("DOMContentLoaded", () => {
  document.body.dataset.tab = state.tab;
  bindStaticEvents();
  bindActivityResize();
  boot().catch((error) => {
    showStatus(error.message || String(error), "error");
    setConnection(error.message || "Could not start.", false);
  });
});

async function boot() {
  if (!api) {
    showBanner("This screen is the Mail Carrier desktop window. MoreLogin controls run after you start the app.");
    state.profiles = [
      {
        envId: "1",
        envName: "Example profile",
        uniqueId: 1,
        groupName: "",
        running: true,
        gmailAccounts: [
          { index: 0, email: "ada@gmail.com", name: "Ada Lovelace" },
          { index: 1, email: "ben@gmail.com", name: "Ben Okonkwo" },
        ],
      },
      {
        envId: "2",
        envName: "Closed profile",
        uniqueId: 2,
        groupName: "Outreach",
        running: false,
        gmailAccounts: [],
      },
      {
        envId: "chrome:Profile 2",
        envName: "David (Ron)",
        uniqueId: null,
        groupName: "Chrome",
        source: "chrome",
        running: false,
        gmailAccounts: [{ index: 0, email: "ron@gmail.com", name: "David Ron" }],
      },
    ];
    state.contacts = [{ name: "Sam", email: "sam@client.com", company: "North Co" }];
    state.connections = ["ada@gmail.com|ben@gmail.com"];
    state.prefs = {
      "1:0": {
        selected: true,
        senderName: "Ada",
        limit: 20,
        cvPath: "",
        cvName: "",
        email: "ada@gmail.com",
        contactFileName: "clients.csv",
        contacts: [{ name: "Jane", email: "jane@example.com", company: "Acme" }],
        sendAt: new Date(2026, 10, 3, 13, 0, 0).getTime(),
      },
    };
    state.gmailStatus = { "ada@gmail.com": "Warming up", "ben@gmail.com": "Active" };
    state.senderNames = { "ada@gmail.com-Ada": "Ada" };
    state.settingsLoaded = true;
    fillSettings();
    renderContacts();
    renderProfiles();
    renderProgress();
    syncButtons();
    setConnection("Not connected to the desktop app.", false);
    return;
  }

  api.onEvent((event) => {
    if (!ready) {
      pendingEvents.push(event);
      return;
    }
    onEvent(event);
  });
  const snapshot = await api.getState();
  applySnapshot(snapshot);
  ready = true;
  pendingEvents.splice(0).forEach(onEvent);
  await refreshProfiles();
}

function applySnapshot(snapshot) {
  state.settingsLoaded = true;
  state.settings = snapshot.settings || state.settings;
  state.warmup = snapshot.warmup || state.warmup;
  state.followup = snapshot.followup || state.followup;
  state.analysis = snapshot.analysis || state.analysis;
  state.contacts = snapshot.contacts || [];
  state.contactLists = Array.isArray(snapshot.contactLists) ? snapshot.contactLists : [];
  state.scheduleContacts = Array.isArray(snapshot.scheduleContacts) ? snapshot.scheduleContacts : [];
  state.scheduleContactLists = Array.isArray(snapshot.scheduleContactLists) ? snapshot.scheduleContactLists : [];
  state.clients = snapshot.clients || {};
  state.history = snapshot.history || null;
  state.prefs = snapshot.prefs || {};
  state.cvs = snapshot.cvs && typeof snapshot.cvs === "object" ? snapshot.cvs : {};
  state.countries = snapshot.countries && typeof snapshot.countries === "object" ? snapshot.countries : {};
  state.senderNames = snapshot.senderNames || {};
  state.sentToday = snapshot.sentToday || null;
  state.scheduledSent = snapshot.scheduledSent || null;
  state.sendLog = snapshot.sendLog || { warmup: {}, followup: {}, contacts: {} };
  state.gmailStatus = snapshot.gmailStatus || {};
  state.connections = Array.isArray(snapshot.gmailConnections) ? snapshot.gmailConnections : [];
  state.profiles = snapshot.profiles || [];
  state.hiddenProfiles = snapshot.hiddenProfiles || [];
  rememberCampaigns(snapshot.campaigns, snapshot.campaign);
  fillSettings();
  renderContacts();
  renderProfiles();
  renderDashboard();
  renderProgress();
  paintPeerConnections();
  const statusLine = campaignStatusLine(state.campaign);
  if (statusLine) showStatus(statusLine.message, statusLine.type);
  document.getElementById("log").replaceChildren();
  seenLogs.clear();
  for (const line of snapshot.logs || []) appendLog(line);
  syncButtons();
}

function shouldAutoResume(campaign) {
  if (!campaign || campaign.status !== "error") return false;
  return !/sign in/i.test(String(campaign.lastError || ""));
}

function campaignStatusLine(campaign) {
  if (!campaign) return null;
  const warmup = campaign.kind === "warmup" || campaign.kind === "peer-warmup";
  const peerDelete = campaign.kind === "peer-delete";
  const followup = campaign.kind === "followup";
  const analyse = campaign.kind === "analyse";
  const peer = campaign.kind === "peer-warmup";
  const sent = peerDelete
    ? `${campaign.sentTotal || 0} warm-up conversations deleted`
    : peer
      ? `${campaign.sentTotal || 0} warm-up emails sent, ${campaign.replyTotal || 0} replies`
      : followup
        ? `${campaign.sentTotal || 0} of ${campaign.total || 0} follow-up emails sent`
        : analyse
          ? `${campaign.sentTotal || 0} sent emails opened, ${campaign.foundTotal || 0} delivery reports`
          : warmup
            ? `${campaign.sentTotal || 0} of ${campaign.total || 0} warm-up emails sent`
            : `${campaign.sentTotal || 0} of ${campaign.total || 0} sent`;
  if (campaign.status === "scheduled") return { message: "Sending is scheduled.", type: "success" };
  if (campaign.status === "running" && campaign.phase === "waiting" && campaign.waitUntil) {
    return { message: `Next email ${new Date(campaign.waitUntil).toLocaleString()}.`, type: "success" };
  }
  if (campaign.status === "running") {
    return {
      message: peerDelete
        ? "Deleting warm-up emails."
        : analyse
          ? "Analysing sent mail."
          : followup
            ? "Following up."
            : warmup
              ? "Warming up."
              : "Sending.",
      type: "success",
    };
  }
  if (campaign.status === "paused") {
    return {
      message: peerDelete
        ? `Delete paused. ${sent}.`
        : analyse
          ? `Analyse paused. ${sent}.`
          : followup
            ? `Follow-up paused. ${sent}.`
            : warmup
              ? `Warm-up paused. ${sent}.`
              : `Sending paused. ${sent}.`,
      type: "success",
    };
  }
  if (campaign.status === "error") {
    return {
      message: campaign.lastError || (peerDelete ? "Delete paused." : analyse ? "Analyse paused." : followup ? "Follow-up paused." : warmup ? "Warm-up paused." : "Sending paused."),
      type: "error",
    };
  }
  if (campaign.status === "stopped") {
    return {
      message: analyse ? `Analyse stopped. ${sent}.` : followup ? `Follow-up stopped. ${sent}.` : warmup ? `Warm-up stopped. ${sent}.` : `Sending stopped. ${sent}.`,
      type: "success",
    };
  }
  if (campaign.status === "done") {
    return {
      message: analyse ? `Analyse finished. ${sent}.` : followup ? `Follow-up finished. ${sent}.` : warmup ? `Warm-up finished. ${sent}.` : `Finished. ${sent}.`,
      type: "success",
    };
  }
  return null;
}

function onEvent(event) {
  if (event.type === "log") appendLog(event.line);
  if (event.type === "campaign") {
    rememberCampaigns(event.campaigns, event.campaign, event.kind);
    if (event.contacts) state.contacts = event.contacts;
    if (Array.isArray(event.contactLists)) state.contactLists = event.contactLists;
    if (Array.isArray(event.scheduleContacts)) state.scheduleContacts = event.scheduleContacts;
    if (Array.isArray(event.scheduleContactLists)) state.scheduleContactLists = event.scheduleContactLists;
    if (event.prefs && typeof event.prefs === "object") {
      state.prefs = event.prefs;
      document.querySelectorAll(".gmail-row").forEach((row) => paintAccountContacts(row));
    }
    if (event.clients) state.clients = event.clients;
    if ("history" in event) state.history = event.history;
    if ("sentToday" in event) state.sentToday = event.sentToday;
    if ("scheduledSent" in event) state.scheduledSent = event.scheduledSent || null;
    if ("sendLog" in event) state.sendLog = event.sendLog || { warmup: {}, followup: {}, contacts: {} };
    if (event.gmailStatus && typeof event.gmailStatus === "object") {
      const nextStatus = JSON.stringify(event.gmailStatus);
      const sameStatus = JSON.stringify(state.gmailStatus || {}) === nextStatus;
      state.gmailStatus = event.gmailStatus;
      if (!sameStatus) paintGmailStatuses();
    }
    if (event.analysis) state.analysis = event.analysis;
    if (Array.isArray(event.campaign?.connections)) {
      state.connections = event.campaign.connections;
      paintPeerConnections();
    }
    renderContacts();
    paintTodaySent();
    renderSendLogModal();
    applyCampaignToCards(campaignForTab());
    renderProgress();
    syncButtons();
    const line = campaignStatusLine(event.campaign);
    if (line) showStatus(line.message, line.type);
    queueAutoResume(event.campaign);
  }
}

let resumeInFlight = false;
let resumeTimer = null;
let autoResumeKind = "";
let autoResumeId = "";

function queueAutoResume(campaign) {
  if (!api || !shouldAutoResume(campaign) || resumeInFlight || resumeTimer) return;
  autoResumeKind = campaign?.kind || tabKind();
  autoResumeId = campaign?.id || "";
  resumeTimer = setTimeout(() => {
    resumeTimer = null;
    const target = jobsOfKind(autoResumeKind).find((item) => item.id === autoResumeId) || state.campaigns[autoResumeKind] || state.campaign;
    if (!api || !shouldAutoResume(target) || resumeInFlight) return;
    resumeCampaign(autoResumeId);
  }, 1000);
}

const ACTIVITY_HEIGHT_KEY = "mailCarrier.activityHeight";
const ACTIVITY_MIN_HEIGHT = 88;
const ACTIVITY_DEFAULT_HEIGHT = 150;

function activityHeightLimit() {
  return Math.max(ACTIVITY_MIN_HEIGHT, window.innerHeight - 240);
}

function applyActivityHeight(height, persist) {
  const preferred = Math.max(ACTIVITY_MIN_HEIGHT, Math.round(Number(height) || ACTIVITY_DEFAULT_HEIGHT));
  const shown = Math.min(preferred, activityHeightLimit());
  document.documentElement.style.setProperty("--activity-height", `${shown}px`);
  const handle = document.getElementById("activity-resize");
  if (handle) {
    handle.setAttribute("aria-valuemin", String(ACTIVITY_MIN_HEIGHT));
    handle.setAttribute("aria-valuemax", String(activityHeightLimit()));
    handle.setAttribute("aria-valuenow", String(shown));
  }
  if (persist) {
    try {
      localStorage.setItem(ACTIVITY_HEIGHT_KEY, String(preferred));
    } catch (error) {}
  }
  return shown;
}

function storedActivityHeight() {
  try {
    const value = Number(localStorage.getItem(ACTIVITY_HEIGHT_KEY));
    if (value >= ACTIVITY_MIN_HEIGHT) return value;
  } catch (error) {}
  return ACTIVITY_DEFAULT_HEIGHT;
}

function bindActivityResize() {
  const handle = document.getElementById("activity-resize");
  if (!handle) return;
  applyActivityHeight(storedActivityHeight(), false);
  window.addEventListener("resize", () => applyActivityHeight(storedActivityHeight(), false));
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = document.querySelector(".activity").getBoundingClientRect().height;
    document.body.classList.add("is-resizing-activity");
    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      applyActivityHeight(startHeight + (startY - moveEvent.clientY), false);
    };
    const end = (endEvent) => {
      if (handle.hasPointerCapture(endEvent.pointerId)) handle.releasePointerCapture(endEvent.pointerId);
      document.body.classList.remove("is-resizing-activity");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      const shown = document.querySelector(".activity").getBoundingClientRect().height;
      applyActivityHeight(shown, true);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });
  handle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const step = event.shiftKey ? 48 : 16;
    const current = document.querySelector(".activity").getBoundingClientRect().height;
    const next = current + (event.key === "ArrowUp" ? step : -step);
    applyActivityHeight(next, true);
  });
  handle.addEventListener("dblclick", () => applyActivityHeight(ACTIVITY_DEFAULT_HEIGHT, true));
}

function bindStaticEvents() {
  document.getElementById("refresh").addEventListener("click", () => refreshProfiles(true));
  document.getElementById("peer-show-connections").addEventListener("click", openConnections);
  document.getElementById("connections-close").addEventListener("click", closeConnections);
  document.getElementById("connections-modal").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeConnections();
  });
  document.getElementById("send-log-modal-close").addEventListener("click", closeSendLogModal);
  document.getElementById("send-log-modal").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeSendLogModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!document.getElementById("dashboard-list-modal")?.hidden) {
      closeDashboardList();
      return;
    }
    if (!document.getElementById("send-log-modal").hidden) {
      closeSendLogModal();
      return;
    }
    if (!document.getElementById("connections-modal").hidden) closeConnections();
  });
  document.getElementById("import-contacts").addEventListener("click", importContacts);
  document.getElementById("export-contacts").addEventListener("click", exportContacts);
  document.getElementById("clear-contacts").addEventListener("click", clearContacts);
  document.getElementById("schedule-import-contacts").addEventListener("click", () => importContacts("schedule"));
  document.getElementById("schedule-export-contacts").addEventListener("click", () => exportContacts("schedule"));
  document.getElementById("schedule-clear-contacts").addEventListener("click", () => clearContacts("schedule"));
  document.getElementById("schedule-contact-search").addEventListener("input", () => {
    renderScheduleShared();
    syncButtons();
  });
  document.getElementById("schedule-source-schedule").addEventListener("click", () => setScheduleSharedSource("schedule"));
  document.getElementById("schedule-source-contacts").addEventListener("click", () => setScheduleSharedSource("contacts"));
  const scheduleCount = document.getElementById("schedule-send-count");
  scheduleCount.addEventListener("input", refreshStartButton);
  scheduleCount.addEventListener("change", () => {
    state.settings.scheduleSendCount = positiveLimit(scheduleCount.value) || 20;
    if (!api) return;
    api.saveSettings({ scheduleSendCount: scheduleCount.value }).then((result) => {
      if (result?.settings) state.settings = result.settings;
      if (result && !result.ok) showStatus(result.error || "Could not save that number.", "error");
    }).catch((error) => showStatus(error.message || String(error), "error"));
  });
  document.getElementById("shared-contact-search").addEventListener("input", () => {
    renderContacts();
    syncButtons();
  });
  document.addEventListener("click", (event) => {
    document.querySelectorAll("details.country-filter").forEach((node) => {
      if (!node.contains(event.target)) node.open = false;
    });
  });
  document.getElementById("open-selected").addEventListener("click", openSelected);
  document.getElementById("read-gmail").addEventListener("click", readSelectedGmail);
  document.getElementById("status-pick").addEventListener("change", () => {
    const status = document.getElementById("status-pick").value;
    if (status) selectByStatus(status);
  });
  document.getElementById("select-all").addEventListener("click", () => setAllSelected(true));
  document.getElementById("clear-all").addEventListener("click", () => setAllSelected(false));
  document.getElementById("expand-all").addEventListener("click", () => setAllTreeExpanded(true));
  document.getElementById("collapse-all").addEventListener("click", () => setAllTreeExpanded(false));
  document.getElementById("show-selected").addEventListener("click", toggleSelectedOnly);
  document.getElementById("apply-limit").addEventListener("click", applyLimit);
  document.getElementById("dashboard-list-close").addEventListener("click", () => closeDashboardList());
  document.getElementById("dashboard-list-modal").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeDashboardList();
  });
  document.getElementById("tab-dashboard").addEventListener("click", () => showTab("dashboard"));
  document.getElementById("dashboard-chart-range").addEventListener("click", (event) => {
    const next = event.target.closest("button")?.dataset.range;
    if (!next || next === dashboardChartRange) return;
    dashboardChartRange = next;
    dashboardChartShift = 0;
    renderDashboard();
  });
  document.getElementById("dashboard-chart-earlier").addEventListener("click", () => {
    dashboardChartShift = Math.min(chartMaxShift(dashboardChartRange), dashboardChartShift + 1);
    renderDashboard();
  });
  document.getElementById("dashboard-chart-later").addEventListener("click", () => {
    dashboardChartShift = Math.max(0, dashboardChartShift - 1);
    renderDashboard();
  });
  document.getElementById("tab-warmup").addEventListener("click", () => showTab("warmup"));
  document.getElementById("tab-peer").addEventListener("click", () => showTab("peer"));
  document.getElementById("tab-followup").addEventListener("click", () => showTab("followup"));
  document.getElementById("tab-contacts").addEventListener("click", () => showTab("contacts"));
  document.getElementById("tab-schedule").addEventListener("click", () => showTab("schedule"));
  document.getElementById("jobs").addEventListener("click", (event) => {
    const job = event.target.closest(".job");
    if (job?.dataset.tab) showTab(job.dataset.tab);
  });
  document.getElementById("source-morelogin").addEventListener("click", () => showSource("morelogin"));
  document.getElementById("source-chrome").addEventListener("click", () => showSource("chrome"));
  document.getElementById("start").addEventListener("click", () => startCampaign(false));
  document.getElementById("send-schedule").addEventListener("click", () => startCampaign(true));
  document.getElementById("schedule-apply-all").addEventListener("click", applyScheduleToAll);
  ["schedule-apply-date", "schedule-apply-time", "schedule-apply-end-date", "schedule-apply-end-time"].forEach((id) => {
    document.getElementById(id).addEventListener("input", () => {
      const box = document.getElementById("send-schedule-list");
      if (box) box.dataset.keys = "";
      refreshStartButton();
    });
  });
  document.getElementById("schedule-per-gmail").addEventListener("change", () => {
    const box = document.getElementById("send-schedule-list");
    if (box) box.dataset.keys = "";
    refreshStartButton();
  });
  document.getElementById("warmup-start").addEventListener("click", startWarmup);
  document.getElementById("peer-warmup-start").addEventListener("click", startPeerWarmup);
  document.getElementById("peer-delete-emails").addEventListener("click", deleteWarmupEmails);
  document.getElementById("followup-start").addEventListener("click", startFollowup);
  document.getElementById("followup-sequence").addEventListener("click", startDueFollowups);
  document.getElementById("warmup-plan-apply").addEventListener("click", applyWarmupPlan);
  document.getElementById("warmup-plan-run").addEventListener("click", runWarmupPlan);
  document.getElementById("client-show").addEventListener("click", showClients);
  document.getElementById("clients-close").addEventListener("click", () => {
    document.getElementById("clients-modal").hidden = true;
  });
  document.getElementById("peer-clear-connections").addEventListener("click", clearPeerConnections);
  document.getElementById("warmup-add").addEventListener("click", saveWarmupDraft);
  document.getElementById("warmup-cancel").addEventListener("click", cancelWarmupEdit);
  document.getElementById("warmup-list").addEventListener("click", onWarmupListClick);
  document.getElementById("warmup-list").addEventListener("change", onWarmupListChange);
  document.getElementById("pause").addEventListener("click", pauseCampaign);
  document.getElementById("stop").addEventListener("click", stopCampaign);
  document.getElementById("resume").addEventListener("click", resumeCampaign);
  document.getElementById("profile-search").addEventListener("input", applySearch);
  document.getElementById("profile-list").addEventListener("input", onProfileEdit);
  document.getElementById("profile-list").addEventListener("change", onProfileEdit);
  document.getElementById("profile-list").addEventListener("click", onProfileClick);
  ["interval-time", "between-accounts", "default-limit", "email-language"].forEach((id) => {
    document.getElementById(id).addEventListener("input", refreshStartButton);
    document.getElementById(id).addEventListener("change", saveSettingsFromForm);
  });
  ["use-custom-templates", "use-custom-templates-warmup", "use-custom-templates-peer"].forEach((id) => {
    document.getElementById(id).addEventListener("change", onCustomTemplateToggle);
  });
  document.getElementById("use-custom-replies").addEventListener("change", onCustomReplyToggle);
  document.getElementById("use-custom-warmup-index").addEventListener("change", onWarmupIndexToggle);
  document.getElementById("warmup-index").addEventListener("input", refreshStartButton);
  document.getElementById("warmup-index").addEventListener("change", saveSettingsFromForm);
  document.getElementById("use-custom-followups").addEventListener("change", onCustomFollowupToggle);
  document.getElementById("custom-subject-add").addEventListener("click", () => addCustomTemplate("subject"));
  document.getElementById("custom-body-add").addEventListener("click", () => addCustomTemplate("body"));
  document.getElementById("custom-reply-add").addEventListener("click", addCustomReply);
  document.getElementById("custom-followup-add").addEventListener("click", addCustomFollowup);
  document.getElementById("custom-subject-cancel").addEventListener("click", () => cancelTemplateEdit("subject"));
  document.getElementById("custom-body-cancel").addEventListener("click", () => cancelTemplateEdit("body"));
  document.getElementById("custom-followup-cancel").addEventListener("click", () => cancelTemplateEdit("followup"));
  document.getElementById("custom-subject-clear").addEventListener("click", () => clearCustomTemplates("subject"));
  document.getElementById("custom-body-clear").addEventListener("click", () => clearCustomTemplates("body"));
  document.getElementById("custom-followup-clear").addEventListener("click", () => clearCustomTemplates("followup"));
  document.getElementById("custom-subject-import").addEventListener("click", () => importTemplateFile("subject"));
  document.getElementById("custom-body-import").addEventListener("click", () => importTemplateFile("body"));
  document.getElementById("custom-reply-import").addEventListener("click", () => importTemplateFile("reply"));
  document.getElementById("custom-followup-import").addEventListener("click", () => importTemplateFile("followup"));
  document.getElementById("custom-template-sample").addEventListener("click", () => downloadTemplateSamples("message"));
  document.getElementById("custom-reply-sample").addEventListener("click", () => downloadTemplateSamples("reply"));
  document.getElementById("custom-followup-sample").addEventListener("click", () => downloadTemplateSamples("followup"));
  document.getElementById("custom-subject-input").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelTemplateEdit("subject");
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    addCustomTemplate("subject");
  });
  document.getElementById("custom-body-input").addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    cancelTemplateEdit("body");
  });
  document.getElementById("custom-followup-input").addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    cancelTemplateEdit("followup");
  });
  document.getElementById("custom-template-editor").addEventListener("click", (event) => {
    const control = event.target.closest("[data-template-kind]");
    if (!control) return;
    const kind = control.dataset.templateKind;
    const index = Number(control.dataset.templateIndex);
    if (control.dataset.templateAction === "edit") {
      beginTemplateEdit(kind, index);
      return;
    }
    removeCustomTemplate(kind, index);
  });
  bindTemplateBrowsers();
  document.getElementById("custom-reply-list").addEventListener("click", (event) => {
    const control = event.target.closest("[data-reply-index]");
    if (!control) return;
    removeCustomReply(Number(control.dataset.replyIndex));
  });
  document.getElementById("custom-followup-list").addEventListener("click", (event) => {
    const control = event.target.closest("[data-followup-index]");
    if (!control) return;
    const index = Number(control.dataset.followupIndex);
    if (control.dataset.followupAction === "edit") {
      beginTemplateEdit("followup", index);
      return;
    }
    removeCustomFollowup(index);
  });
  ["api-base", "api-token"].forEach((id) => {
    document.getElementById(id).addEventListener("change", saveSettingsFromForm);
  });
  ["warmup-email", "warmup-company", "warmup-client"].forEach((id) => {
    const field = document.getElementById(id);
    field.addEventListener("input", refreshStartButton);
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      saveWarmupDraft();
    });
  });
  const warmupInterval = document.getElementById("warmup-interval");
  warmupInterval.addEventListener("input", refreshStartButton);
  warmupInterval.addEventListener("change", saveWarmupFromForm);
  ["peer-interval", "peer-periods", "warmup-plan-start", "warmup-plan-step", "warmup-plan-cap"].forEach((id) => {
    const field = document.getElementById(id);
    field.addEventListener("input", () => {
      paintWarmupPlan();
      refreshStartButton();
    });
    field.addEventListener("change", savePeerWarmupFromForm);
  });
  const followupBody = document.getElementById("followup-body");
  followupBody.addEventListener("input", refreshStartButton);
  followupBody.addEventListener("change", saveFollowupFromForm);
  ["followup-from", "followup-to"].forEach((id) => {
    const field = document.getElementById(id);
    field.addEventListener("input", refreshStartButton);
    field.addEventListener("change", saveFollowupFromForm);
  });
  document.getElementById("followup-clear-dates").addEventListener("click", clearFollowupDates);
  const followupInterval = document.getElementById("followup-interval");
  followupInterval.addEventListener("input", refreshStartButton);
  followupInterval.addEventListener("change", saveFollowupFromForm);
  ["followup-step1-days", "followup-step2-days", "followup-step1-body", "followup-step2-body"].forEach((id) => {
    const field = document.getElementById(id);
    field.addEventListener("input", refreshStartButton);
    field.addEventListener("change", saveFollowupFromForm);
  });
}

function readSettingsForm() {
  return {
    apiBase: document.getElementById("api-base").value.trim(),
    apiToken: document.getElementById("api-token").value,
    language: document.getElementById("email-language").value,
    intervalSeconds: document.getElementById("interval-time").value,
    betweenAccountSeconds: document.getElementById("between-accounts").value,
    defaultLimit: document.getElementById("default-limit").value,
    scheduleSendCount: document.getElementById("schedule-send-count")?.value,
    limitTab: currentTab(),
    browserSource: browserSource(),
    ...customTemplatePayload(),
  };
}

function fillSettings() {
  const settings = state.settings;
  setIfIdle("api-base", settings.apiBase);
  setIfIdle("api-token", settings.apiToken || "");
  setIfIdle("email-language", settings.language || "en");
  setIfIdle("interval-time", String(settings.intervalSeconds));
  setIfIdle("schedule-send-count", String(settings.scheduleSendCount || 20));
  setIfIdle("between-accounts", String(settings.betweenAccountSeconds ?? 10));
  syncLimitChrome();
  setCustomTemplateChecks(settings.useCustomTemplates === true);
  setChecked("use-custom-replies", settings.useCustomReplies === true);
  setChecked("use-custom-followups", settings.useCustomFollowups === true);
  setChecked("use-custom-warmup-index", settings.useCustomWarmupIndex === true);
  setIfIdle("warmup-index", settings.warmupIndex || "");
  syncCustomTemplateEditor();
  syncCustomListEditors();
  syncWarmupIndexEditor();
  renderCustomTemplates();
  applySource();
  const warmup = state.warmup || {};
  if (!Array.isArray(warmup.businesses)) warmup.businesses = [];
  setIfIdle("warmup-interval", String(warmup.intervalSeconds ?? 600));
  setIfIdle("peer-interval", String(warmup.peerIntervalSeconds ?? warmup.intervalSeconds ?? 600));
  setIfIdle("peer-periods", String(warmup.peerPeriods ?? 1));
  const followup = state.followup || {};
  setIfIdle("followup-body", followup.body || "");
  setIfIdle("followup-from", followup.from || followup.date || "");
  setIfIdle("followup-to", followup.to || "");
  setIfIdle("followup-interval", String(followup.intervalSeconds ?? 600));
  const steps = Array.isArray(followup.steps) ? followup.steps : [];
  setIfIdle("followup-step1-days", String(steps[0]?.days ?? 3));
  setIfIdle("followup-step1-body", steps[0]?.body || "");
  setIfIdle("followup-step2-days", String(steps[1]?.days ?? 7));
  setIfIdle("followup-step2-body", steps[1]?.body || "");
  const plan = warmup.plan || {};
  setIfIdle("warmup-plan-start", String(plan.startLimit ?? 5));
  setIfIdle("warmup-plan-step", String(plan.dailyStep ?? 5));
  setIfIdle("warmup-plan-cap", String(plan.cap ?? 20));
  paintWarmupPlan();
  paintClientSummary();
  renderWarmupList();
  paintScheduleSource();
}

function warmupBusinesses() {
  return Array.isArray(state.warmup?.businesses) ? state.warmup.businesses : [];
}

function selectedWarmupBusiness() {
  const businesses = warmupBusinesses();
  const selectedId = String(state.warmup?.selectedId || "");
  const match = businesses.find((row) => row.id === selectedId);
  if (match) return match;
  return businesses.length === 1 ? businesses[0] : null;
}

function selectionAfterBusinessChange(next, addedId = "") {
  const currentId = String(state.warmup?.selectedId || "");
  if (next.some((row) => row.id === currentId)) return currentId;
  if (addedId && next.some((row) => row.id === addedId)) return addedId;
  return next.length === 1 ? next[0].id : "";
}

function localWarmup(businesses, selectedId) {
  const requested = String(selectedId || "").trim();
  const match = businesses.find((row) => row.id === requested);
  const chosen = match || (businesses.length === 1 ? businesses[0] : null);
  return {
    ...state.warmup,
    businesses,
    selectedId: chosen?.id || "",
    email: chosen?.email || "",
    company: chosen?.company || "",
    clientName: chosen?.firstName || "",
  };
}

function readWarmupDraft() {
  return {
    email: document.getElementById("warmup-email").value.trim(),
    firstName: document.getElementById("warmup-client").value.trim(),
    company: document.getElementById("warmup-company").value.trim(),
  };
}

function readWarmupForm() {
  const draft = readWarmupDraft();
  return {
    email: draft.email,
    company: draft.company,
    clientName: draft.firstName,
    intervalSeconds: document.getElementById("warmup-interval").value,
  };
}

function warmupDraftError(draft, businesses, editingId) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email)) return "Enter the business email.";
  if (!draft.firstName) return "Enter the first name.";
  if (!draft.company) return "Enter the company name.";
  const key = draft.email.toLowerCase();
  const duplicate = businesses.some((row) => String(row.email || "").toLowerCase() === key && row.id !== editingId);
  if (duplicate) return "That business email is already in the list.";
  return "";
}

function businessesWithDraft(businesses, draft, editingId) {
  const next = businesses.map((row) => ({ ...row }));
  if (editingId) {
    const index = next.findIndex((row) => row.id === editingId);
    if (index < 0) return null;
    next[index] = { ...next[index], email: draft.email, firstName: draft.firstName, company: draft.company };
    return next;
  }
  next.push({
    id: `biz-${Date.now().toString(36)}-${next.length}`,
    email: draft.email,
    firstName: draft.firstName,
    company: draft.company,
  });
  return next;
}

function clearWarmupDraft() {
  warmupEditingId = "";
  document.getElementById("warmup-email").value = "";
  document.getElementById("warmup-client").value = "";
  document.getElementById("warmup-company").value = "";
  renderWarmupList();
}

function cancelWarmupEdit() {
  clearWarmupDraft();
  refreshStartButton();
}

function beginWarmupEdit(id) {
  const row = warmupBusinesses().find((item) => item.id === id);
  if (!row || isCampaignRunning() || state.busy) return;
  warmupEditingId = row.id;
  document.getElementById("warmup-email").value = row.email || "";
  document.getElementById("warmup-client").value = row.firstName || "";
  document.getElementById("warmup-company").value = row.company || "";
  renderWarmupList();
  document.getElementById("warmup-email").focus();
}

async function persistWarmupBusinesses(businesses, selectedId = state.warmup?.selectedId || "") {
  if (!api) {
    state.warmup = localWarmup(businesses, selectedId);
    renderWarmupList();
    refreshStartButton();
    return true;
  }
  const result = await api.saveWarmup({
    businesses,
    selectedId,
    intervalSeconds: document.getElementById("warmup-interval").value,
  });
  if (!result.ok) {
    showStatus(result.error, "error");
    return false;
  }
  state.warmup = result.warmup;
  renderWarmupList();
  refreshStartButton();
  return true;
}

async function saveWarmupDraft() {
  if (isCampaignRunning() || state.busy) return;
  const draft = readWarmupDraft();
  const businesses = warmupBusinesses();
  const error = warmupDraftError(draft, businesses, warmupEditingId);
  if (error) {
    showStatus(error, "error");
    return;
  }
  const next = businessesWithDraft(businesses, draft, warmupEditingId);
  if (!next) {
    showStatus("That business email is no longer in the list.", "error");
    clearWarmupDraft();
    return;
  }
  const wasEditing = Boolean(warmupEditingId);
  const addedId = wasEditing ? "" : next[next.length - 1].id;
  const saved = await persistWarmupBusinesses(next, selectionAfterBusinessChange(next, addedId));
  if (!saved) return;
  clearWarmupDraft();
  showStatus(wasEditing ? "Business email saved." : "Business email added.", "success");
}

async function deleteWarmupBusiness(id) {
  if (isCampaignRunning() || state.busy) return;
  const row = warmupBusinesses().find((item) => item.id === id);
  if (!row) return;
  if (!window.confirm(`Delete ${row.email}?`)) return;
  const next = warmupBusinesses().filter((item) => item.id !== id);
  const saved = await persistWarmupBusinesses(next, selectionAfterBusinessChange(next));
  if (!saved) return;
  if (warmupEditingId === id) clearWarmupDraft();
  showStatus("Business email deleted.", "success");
}

function onWarmupListClick(event) {
  const button = event.target.closest("button");
  const row = event.target.closest(".business-row");
  if (!button || !row) return;
  if (button.dataset.action === "edit") beginWarmupEdit(row.dataset.id);
  if (button.dataset.action === "delete") deleteWarmupBusiness(row.dataset.id);
}

function onWarmupListChange(event) {
  const input = event.target;
  if (!input || input.name !== "warmup-business") return;
  selectWarmupBusiness(input.value);
}

async function selectWarmupBusiness(id) {
  if (isCampaignRunning() || state.busy) return;
  if (!warmupBusinesses().some((row) => row.id === id)) return;
  if ((state.warmup?.selectedId || "") === id) return;
  if (!api) {
    state.warmup = localWarmup(warmupBusinesses(), id);
    renderWarmupList();
    refreshStartButton();
    return;
  }
  const result = await api.saveWarmup({ selectedId: id });
  if (!result.ok) {
    showStatus(result.error, "error");
    renderWarmupList();
    return;
  }
  state.warmup = result.warmup;
  renderWarmupList();
  refreshStartButton();
}

function renderWarmupList() {
  const list = document.getElementById("warmup-list");
  const empty = document.getElementById("warmup-empty");
  if (!list || !empty) return;
  const rows = warmupBusinesses();
  const selected = selectedWarmupBusiness();
  empty.hidden = rows.length > 0;
  list.replaceChildren();
  const locked = isCampaignRunning() || Boolean(state.busy);
  for (const row of rows) {
    const item = document.createElement("article");
    const classes = ["business-row"];
    if (row.id === warmupEditingId) classes.push("is-editing");
    if (selected && row.id === selected.id) classes.push("is-selected");
    item.className = classes.join(" ");
    item.dataset.id = row.id;
    const pick = document.createElement("label");
    pick.className = "business-pick";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "warmup-business";
    radio.value = row.id;
    radio.checked = Boolean(selected && row.id === selected.id);
    radio.disabled = locked;
    radio.setAttribute("aria-label", `Select ${row.email || "business email"}`);
    const copy = document.createElement("span");
    copy.className = "business-copy";
    const email = document.createElement("strong");
    email.textContent = row.email || "Business email";
    const meta = document.createElement("span");
    meta.textContent = [row.firstName, row.company].filter(Boolean).join(" · ");
    copy.append(email, meta);
    pick.append(radio, copy);
    const actions = document.createElement("div");
    actions.className = "business-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "secondary";
    edit.dataset.action = "edit";
    edit.textContent = "Edit";
    edit.disabled = locked;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.dataset.action = "delete";
    remove.textContent = "Delete";
    remove.disabled = locked;
    actions.append(edit, remove);
    item.append(pick, actions);
    list.append(item);
  }
  const add = document.getElementById("warmup-add");
  if (add) {
    add.textContent = warmupEditingId ? "Save" : "Add business";
    add.disabled = locked;
  }
  const cancel = document.getElementById("warmup-cancel");
  if (cancel) {
    cancel.hidden = !warmupEditingId;
    cancel.disabled = locked;
  }
}

async function saveWarmupFromForm() {
  if (!api) return;
  clearTimeout(warmupTimer);
  warmupTimer = setTimeout(async () => {
    try {
      const result = await api.saveWarmup({
        intervalSeconds: document.getElementById("warmup-interval").value,
      });
      if (!result.ok) {
        showStatus(result.error, "error");
        return;
      }
      state.warmup = result.warmup;
      refreshStartButton();
    } catch (error) {
      showStatus(error.message || String(error), "error");
    }
  }, 200);
}

async function savePeerWarmupFromForm() {
  if (!api) return;
  clearTimeout(peerTimer);
  peerTimer = setTimeout(async () => {
    try {
      const result = await api.saveWarmup({
        peerIntervalSeconds: document.getElementById("peer-interval").value,
        peerPeriods: document.getElementById("peer-periods").value,
        plan: warmupPlanFromForm(),
      });
      if (!result.ok) {
        showStatus(result.error, "error");
        return;
      }
      state.warmup = result.warmup;
      refreshStartButton();
    } catch (error) {
      showStatus(error.message || String(error), "error");
    }
  }, 200);
}

function setIfIdle(id, value) {
  const field = document.getElementById(id);
  if (document.activeElement === field) return;
  if (field.value !== String(value)) field.value = value;
}

function setChecked(id, checked) {
  const field = document.getElementById(id);
  if (!field || document.activeElement === field) return;
  field.checked = Boolean(checked);
}

function customTemplatePayload() {
  if (api && !state.settingsLoaded) return {};
  return {
    useCustomTemplates: document.getElementById("use-custom-templates").checked,
    customSubjects: templateList("customSubjects"),
    customBodies: templateList("customBodies"),
    useCustomReplies: document.getElementById("use-custom-replies").checked,
    customReplies: templateList("customReplies"),
    useCustomFollowups: document.getElementById("use-custom-followups").checked,
    customFollowups: templateList("customFollowups"),
    useCustomWarmupIndex: document.getElementById("use-custom-warmup-index").checked,
    warmupIndex: document.getElementById("warmup-index").value,
  };
}

function templateList(key) {
  const value = state.settings?.[key];
  return Array.isArray(value) ? value : [];
}

function templateCheckboxIds() {
  return ["use-custom-templates", "use-custom-templates-warmup", "use-custom-templates-peer"];
}

function setCustomTemplateChecks(checked) {
  templateCheckboxIds().forEach((id) => {
    const box = document.getElementById(id);
    if (box) box.checked = checked;
  });
}

function syncCustomTemplateEditor() {
  const box = document.getElementById("use-custom-templates");
  document.getElementById("custom-template-editor").hidden = !box.checked;
}

function syncCustomListEditors() {
  document.getElementById("custom-reply-editor").hidden = !document.getElementById("use-custom-replies").checked;
  document.getElementById("custom-followup-editor").hidden = !document.getElementById("use-custom-followups").checked;
}

function syncWarmupIndexEditor() {
  document.getElementById("custom-warmup-index-editor").hidden = !document.getElementById("use-custom-warmup-index").checked;
}

function onWarmupIndexToggle() {
  syncWarmupIndexEditor();
  refreshStartButton();
  saveSettingsFromForm();
}

function templateEditingLocked() {
  if (!api) return false;
  if (state.busy) return true;
  return isCampaignRunning();
}

function setTemplateControlsDisabled(disabled) {
  [
    "use-custom-templates",
    "use-custom-templates-warmup",
    "use-custom-templates-peer",
    "custom-subject-input",
    "custom-subject-add",
    "custom-subject-cancel",
    "custom-subject-import",
    "custom-subject-clear",
    "custom-body-input",
    "custom-body-add",
    "custom-body-cancel",
    "custom-body-import",
    "custom-body-clear",
    "custom-template-sample",
  ].forEach((id) => {
    const node = document.getElementById(id);
    if (node) node.disabled = disabled;
  });
  document.querySelectorAll("[data-template-kind]").forEach((node) => {
    node.disabled = disabled;
  });
}

const TEMPLATE_LIST_MAX = 500;
const TEMPLATE_PAGE_SIZE = 8;
const templateBrowsers = {
  "custom-subject-list": { key: "customSubjects", noun: "subject", nouns: "subjects", kind: "subject" },
  "custom-body-list": { key: "customBodies", noun: "body", nouns: "bodies", kind: "body" },
  "custom-reply-list": { key: "customReplies", noun: "reply", nouns: "replies" },
  "custom-followup-list": { key: "customFollowups", noun: "follow-up", nouns: "follow-ups" },
};
const templateViews = {};
const templateEditIndex = { subject: -1, body: -1, followup: -1 };

function templateView(listId) {
  if (!templateViews[listId]) templateViews[listId] = { query: "", page: 0, open: -1 };
  return templateViews[listId];
}

function templatePreview(text) {
  const line = String(text || "").replace(/\s+/g, " ").trim();
  if (line.length <= 90) return line;
  return `${line.slice(0, 90).trimEnd()}…`;
}

function shiftTemplateOpen(listId, removedIndex) {
  const view = templateView(listId);
  if (view.open === removedIndex) view.open = -1;
  else if (view.open > removedIndex) view.open -= 1;
}

function showNewestTemplate(listId, index) {
  const view = templateView(listId);
  view.query = "";
  view.open = index;
  view.page = Math.floor(index / TEMPLATE_PAGE_SIZE);
  const search = document.querySelector(`[data-template-browser="${listId}"] [data-template-search]`);
  if (search) search.value = "";
}

function bindTemplateBrowsers() {
  document.querySelectorAll("[data-template-browser]").forEach((browser) => {
    const listId = browser.dataset.templateBrowser;
    browser.addEventListener("click", (event) => {
      const toggle = event.target.closest("[data-template-toggle]");
      if (toggle && toggle.dataset.templateList === listId) {
        const view = templateView(listId);
        const index = Number(toggle.dataset.templateToggle);
        view.open = view.open === index ? -1 : index;
        renderTemplateBrowser(listId);
        return;
      }
      const pageButton = event.target.closest("[data-template-page]");
      if (!pageButton || !browser.contains(pageButton)) return;
      const view = templateView(listId);
      view.page += pageButton.dataset.templatePage === "next" ? 1 : -1;
      renderTemplateBrowser(listId);
    });
    const search = browser.querySelector("[data-template-search]");
    if (!search) return;
    search.addEventListener("input", () => {
      const view = templateView(listId);
      view.query = search.value;
      view.page = 0;
      renderTemplateBrowser(listId);
    });
  });
}

function renderTemplateBrowser(listId) {
  const meta = templateBrowsers[listId];
  const items = templateList(meta.key);
  const view = templateView(listId);
  const browser = document.querySelector(`[data-template-browser="${listId}"]`);
  const list = document.getElementById(listId);
  const count = browser?.querySelector("[data-template-count]");
  const pager = browser?.querySelector("[data-template-pager]");
  const pageLabel = pager?.querySelector("[data-template-page-label]");
  const query = view.query.trim().toLowerCase();
  const matched = items
    .map((text, index) => ({ text, index }))
    .filter((item) => !query || String(item.text).toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(matched.length / TEMPLATE_PAGE_SIZE));
  if (view.page > pages - 1) view.page = pages - 1;
  if (view.page < 0) view.page = 0;
  const start = view.page * TEMPLATE_PAGE_SIZE;
  const visible = matched.slice(start, start + TEMPLATE_PAGE_SIZE);
  if (browser) browser.classList.toggle("is-empty", items.length === 0);
  if (count) {
    if (!items.length) count.textContent = "";
    else if (query) count.textContent = `${matched.length} of ${items.length}`;
    else count.textContent = `${items.length} ${items.length === 1 ? meta.noun : meta.nouns}`;
  }
  list.replaceChildren();
  if (items.length && !matched.length) list.append(el("li", "template-empty", "No matches."));
  visible.forEach((item) => {
    const row = el("li", "template-item");
    const open = view.open === item.index;
    if (open) row.classList.add("is-open");
    const toggle = button("template-preview", templatePreview(item.text));
    toggle.dataset.templateList = listId;
    toggle.dataset.templateToggle = String(item.index);
    toggle.title = open ? "Hide the full text" : "Show the full text";
    const actions = el("div", "template-item-actions");
    const locked = meta.kind || listId === "custom-followup-list"
      ? templateEditingLocked()
      : Boolean(state.busy);
    if (meta.kind || listId === "custom-followup-list") {
      const edit = button("linkish", "Edit");
      if (meta.kind) {
        edit.dataset.templateKind = meta.kind;
        edit.dataset.templateIndex = String(item.index);
        edit.dataset.templateAction = "edit";
      } else {
        edit.dataset.followupIndex = String(item.index);
        edit.dataset.followupAction = "edit";
      }
      edit.disabled = locked;
      actions.append(edit);
    }
    const remove = button("linkish", "Remove");
    if (meta.kind) {
      remove.dataset.templateKind = meta.kind;
      remove.dataset.templateIndex = String(item.index);
      remove.dataset.templateAction = "remove";
    } else if (listId === "custom-reply-list") {
      remove.dataset.replyIndex = String(item.index);
    } else {
      remove.dataset.followupIndex = String(item.index);
      remove.dataset.followupAction = "remove";
    }
    remove.disabled = locked;
    actions.append(remove);
    row.append(el("span", "template-index", String(item.index + 1)), toggle, actions);
    if (open) row.append(el("p", "template-full", item.text));
    list.append(row);
  });
  if (pager) {
    const showPager = matched.length > TEMPLATE_PAGE_SIZE;
    pager.hidden = !showPager;
    if (pageLabel && showPager) {
      const end = start + visible.length;
      pageLabel.textContent = `${start + 1}–${end} of ${matched.length}`;
    }
    pager.querySelectorAll("button").forEach((pageButton) => {
      const next = pageButton.dataset.templatePage === "next";
      pageButton.disabled = next ? view.page >= pages - 1 : view.page <= 0;
    });
  }
}

function renderCustomTemplates() {
  Object.keys(templateBrowsers).forEach(renderTemplateBrowser);
  ["subject", "body", "followup"].forEach(syncTemplateEditChrome);
  setTemplateControlsDisabled(templateEditingLocked());
}

function onCustomTemplateToggle(event) {
  setCustomTemplateChecks(event.target.checked);
  syncCustomTemplateEditor();
  if (!api) {
    state.settings = {
      ...state.settings,
      useCustomTemplates: event.target.checked,
    };
  } else {
    saveSettingsFromForm();
  }
  syncButtons();
}

function onCustomReplyToggle() {
  syncCustomListEditors();
  if (!api) {
    state.settings = {
      ...state.settings,
      useCustomReplies: document.getElementById("use-custom-replies").checked,
    };
  } else {
    saveSettingsFromForm();
  }
  syncButtons();
}

function onCustomFollowupToggle() {
  syncCustomListEditors();
  if (!api) {
    state.settings = {
      ...state.settings,
      useCustomFollowups: document.getElementById("use-custom-followups").checked,
    };
  } else {
    saveSettingsFromForm();
  }
  syncButtons();
}

function customTemplatesReady() {
  const box = document.getElementById("use-custom-templates");
  if (!box?.checked) return true;
  return templateList("customSubjects").length > 0 && templateList("customBodies").length > 0;
}

async function saveTemplateLists(patch) {
  if (!api) {
    state.settings = {
      ...state.settings,
      useCustomTemplates: document.getElementById("use-custom-templates").checked,
      customSubjects: templateList("customSubjects"),
      customBodies: templateList("customBodies"),
      useCustomReplies: document.getElementById("use-custom-replies").checked,
      customReplies: templateList("customReplies"),
      useCustomFollowups: document.getElementById("use-custom-followups").checked,
      customFollowups: templateList("customFollowups"),
      ...patch,
    };
    fillSettings();
    refreshStartButton();
    return true;
  }
  const result = await api.saveSettings({ ...readSettingsForm(), ...patch });
  if (!result.ok) {
    showStatus(result.error, "error");
    return false;
  }
  state.settings = result.settings;
  fillSettings();
  refreshStartButton();
  return true;
}

const TEMPLATE_IMPORTS = {
  subject: { key: "customSubjects", listId: "custom-subject-list", flag: "useCustomTemplates", noun: "subject", nouns: "subjects" },
  body: { key: "customBodies", listId: "custom-body-list", flag: "useCustomTemplates", noun: "body", nouns: "bodies" },
  reply: { key: "customReplies", listId: "custom-reply-list", flag: "useCustomReplies", noun: "reply", nouns: "replies" },
  followup: { key: "customFollowups", listId: "custom-followup-list", flag: "useCustomFollowups", noun: "follow-up", nouns: "follow-ups" },
};

async function downloadTemplateSamples(group) {
  if (!api) {
    showStatus("Download the sample files after you start the desktop app.", "error");
    return;
  }
  state.busy = "import";
  syncButtons();
  try {
    const result = await api.downloadTemplateSamples(group);
    if (!result || result.canceled) return;
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    showStatus(`Saved ${(result.files || []).join(", ")}.`, "success");
  } catch (error) {
    showStatus(error.message || "Could not save the sample files.", "error");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function importTemplateFile(kind) {
  const meta = TEMPLATE_IMPORTS[kind];
  if (!meta) return;
  if (!api) {
    showStatus("Import a text file after you start the desktop app.", "error");
    return;
  }
  state.busy = "import";
  syncButtons();
  try {
    const result = await api.importTemplates(kind);
    if (!result || result.canceled) return;
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    const current = templateList(meta.key);
    const seen = new Set(current.map((item) => String(item).toLowerCase()));
    const added = [];
    let duplicate = 0;
    let overflow = 0;
    for (const text of result.texts || []) {
      const token = String(text).toLowerCase();
      if (seen.has(token)) {
        duplicate += 1;
        continue;
      }
      if (current.length + added.length >= TEMPLATE_LIST_MAX) {
        overflow += 1;
        continue;
      }
      seen.add(token);
      added.push(text);
    }
    if (!added.length) {
      showStatus(duplicate ? "Those texts are already in the list." : "That file has no text.", "error");
      return;
    }
    showNewestTemplate(meta.listId, current.length + added.length - 1);
    const saved = await saveTemplateLists({
      [meta.key]: current.concat(added),
      [meta.flag]: true,
    });
    if (!saved) return;
    const noun = added.length === 1 ? meta.noun : meta.nouns;
    const duplicateNote = duplicate ? ` ${duplicate} already in the list were left out.` : "";
    const overflowNote = overflow ? ` The list stops at ${TEMPLATE_LIST_MAX}.` : "";
    showStatus(`Imported ${added.length} ${noun}.${duplicateNote}${overflowNote}`, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

function templateEditMeta(kind) {
  if (kind === "subject") {
    return {
      key: "customSubjects",
      listId: "custom-subject-list",
      inputId: "custom-subject-input",
      addId: "custom-subject-add",
      cancelId: "custom-subject-cancel",
      addLabel: "Add",
      saveLabel: "Save",
      flag: "useCustomTemplates",
      empty: "Write a subject first.",
      duplicate: "That subject is already in the list.",
      limit: `You can save ${TEMPLATE_LIST_MAX} subjects.`,
      clearConfirm: "Remove all subject templates?",
      clearEmpty: "There are no subjects to remove.",
      cleared: "Removed all subjects.",
      normalize: (raw) => String(raw || "").replace(/\s+/g, " ").trim(),
    };
  }
  if (kind === "body") {
    return {
      key: "customBodies",
      listId: "custom-body-list",
      inputId: "custom-body-input",
      addId: "custom-body-add",
      cancelId: "custom-body-cancel",
      addLabel: "Add body",
      saveLabel: "Save body",
      flag: "useCustomTemplates",
      empty: "Write a body first.",
      duplicate: "That body is already in the list.",
      limit: `You can save ${TEMPLATE_LIST_MAX} bodies.`,
      clearConfirm: "Remove all body templates?",
      clearEmpty: "There are no bodies to remove.",
      cleared: "Removed all bodies.",
      normalize: (raw) => String(raw || "").replace(/\r\n/g, "\n").trim(),
    };
  }
  return {
    key: "customFollowups",
    listId: "custom-followup-list",
    inputId: "custom-followup-input",
    addId: "custom-followup-add",
    cancelId: "custom-followup-cancel",
    addLabel: "Add follow-up",
    saveLabel: "Save follow-up",
    flag: "useCustomFollowups",
    empty: "Write a follow-up email first.",
    duplicate: "That follow-up email is already in the list.",
    limit: `You can save ${TEMPLATE_LIST_MAX} follow-up emails.`,
    clearConfirm: "Remove all follow-up emails?",
    clearEmpty: "There are no follow-up emails to remove.",
    cleared: "Removed all follow-up emails.",
    normalize: (raw) => String(raw || "").replace(/\r\n/g, "\n").trim(),
  };
}

function syncTemplateEditChrome(kind) {
  const meta = templateEditMeta(kind);
  const editing = templateEditIndex[kind] >= 0;
  const add = document.getElementById(meta.addId);
  const cancel = document.getElementById(meta.cancelId);
  if (add) add.textContent = editing ? meta.saveLabel : meta.addLabel;
  if (cancel) cancel.hidden = !editing;
}

function beginTemplateEdit(kind, index) {
  if (templateEditingLocked()) return;
  const meta = templateEditMeta(kind);
  const current = templateList(meta.key);
  if (!(index >= 0) || index >= current.length) return;
  templateEditIndex[kind] = index;
  const input = document.getElementById(meta.inputId);
  if (input) {
    input.value = current[index];
    input.focus();
    if (typeof input.setSelectionRange === "function") {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
  }
  syncTemplateEditChrome(kind);
  showNewestTemplate(meta.listId, index);
  renderTemplateBrowser(meta.listId);
}

function cancelTemplateEdit(kind) {
  const meta = templateEditMeta(kind);
  templateEditIndex[kind] = -1;
  const input = document.getElementById(meta.inputId);
  if (input) input.value = "";
  syncTemplateEditChrome(kind);
}

function shiftTemplateEditIndex(kind, removedIndex) {
  const editing = templateEditIndex[kind];
  if (editing < 0) return;
  if (editing === removedIndex) cancelTemplateEdit(kind);
  else if (editing > removedIndex) templateEditIndex[kind] -= 1;
}

async function addCustomTemplate(kind) {
  const meta = templateEditMeta(kind);
  const text = meta.normalize(document.getElementById(meta.inputId).value);
  if (!text) {
    showStatus(meta.empty, "error");
    return;
  }
  const current = templateList(meta.key).slice();
  const editing = templateEditIndex[kind];
  const duplicate = current.some((item, index) => index !== editing && item.toLowerCase() === text.toLowerCase());
  if (duplicate) {
    showStatus(meta.duplicate, "error");
    return;
  }
  if (editing >= 0 && editing < current.length) {
    current[editing] = text;
    showNewestTemplate(meta.listId, editing);
    const saved = await saveTemplateLists({ [meta.key]: current, [meta.flag]: true });
    if (!saved) return;
    templateEditIndex[kind] = -1;
    document.getElementById(meta.inputId).value = "";
    syncTemplateEditChrome(kind);
    return;
  }
  if (current.length >= TEMPLATE_LIST_MAX) {
    showStatus(meta.limit, "error");
    return;
  }
  showNewestTemplate(meta.listId, current.length);
  const saved = await saveTemplateLists({ [meta.key]: current.concat(text), useCustomTemplates: true });
  if (!saved) return;
  document.getElementById(meta.inputId).value = "";
}

async function addCustomReply() {
  const input = document.getElementById("custom-reply-input");
  const text = input.value.replace(/\r\n/g, "\n").trim();
  if (!text) {
    showStatus("Write a reply first.", "error");
    return;
  }
  const current = templateList("customReplies");
  if (current.some((item) => item.toLowerCase() === text.toLowerCase())) {
    showStatus("That reply is already in the list.", "error");
    return;
  }
  if (current.length >= TEMPLATE_LIST_MAX) {
    showStatus(`You can save ${TEMPLATE_LIST_MAX} replies.`, "error");
    return;
  }
  showNewestTemplate("custom-reply-list", current.length);
  const saved = await saveTemplateLists({ customReplies: current.concat(text), useCustomReplies: true });
  if (!saved) return;
  input.value = "";
}

async function addCustomFollowup() {
  const meta = templateEditMeta("followup");
  const text = meta.normalize(document.getElementById(meta.inputId).value);
  if (!text) {
    showStatus(meta.empty, "error");
    return;
  }
  const current = templateList(meta.key).slice();
  const editing = templateEditIndex.followup;
  const duplicate = current.some((item, index) => index !== editing && item.toLowerCase() === text.toLowerCase());
  if (duplicate) {
    showStatus(meta.duplicate, "error");
    return;
  }
  if (editing >= 0 && editing < current.length) {
    current[editing] = text;
    showNewestTemplate(meta.listId, editing);
    const saved = await saveTemplateLists({ customFollowups: current, useCustomFollowups: true });
    if (!saved) return;
    templateEditIndex.followup = -1;
    document.getElementById(meta.inputId).value = "";
    syncTemplateEditChrome("followup");
    return;
  }
  if (current.length >= TEMPLATE_LIST_MAX) {
    showStatus(meta.limit, "error");
    return;
  }
  showNewestTemplate(meta.listId, current.length);
  const saved = await saveTemplateLists({ customFollowups: current.concat(text), useCustomFollowups: true });
  if (!saved) return;
  document.getElementById(meta.inputId).value = "";
}

async function clearCustomTemplates(kind) {
  if (templateEditingLocked()) return;
  const meta = templateEditMeta(kind);
  const current = templateList(meta.key);
  if (!current.length) {
    showStatus(meta.clearEmpty, "error");
    return;
  }
  if (!confirm(meta.clearConfirm)) return;
  templateEditIndex[kind] = -1;
  const input = document.getElementById(meta.inputId);
  if (input) input.value = "";
  syncTemplateEditChrome(kind);
  const view = templateView(meta.listId);
  view.open = -1;
  view.page = 0;
  const payload = { [meta.key]: [] };
  if (kind === "followup") payload.useCustomFollowups = true;
  else payload.useCustomTemplates = true;
  const saved = await saveTemplateLists(payload);
  if (!saved) return;
  showStatus(meta.cleared, "success");
}

async function removeCustomFollowup(index) {
  const current = templateList("customFollowups").slice();
  if (!(index >= 0) || index >= current.length) return;
  current.splice(index, 1);
  shiftTemplateOpen("custom-followup-list", index);
  shiftTemplateEditIndex("followup", index);
  await saveTemplateLists({ customFollowups: current });
}

async function removeCustomReply(index) {
  const current = templateList("customReplies").slice();
  if (!(index >= 0) || index >= current.length) return;
  current.splice(index, 1);
  shiftTemplateOpen("custom-reply-list", index);
  await saveTemplateLists({ customReplies: current });
}

async function removeCustomTemplate(kind, index) {
  const key = kind === "subject" ? "customSubjects" : "customBodies";
  const current = templateList(key).slice();
  if (!(index >= 0) || index >= current.length) return;
  current.splice(index, 1);
  shiftTemplateOpen(kind === "subject" ? "custom-subject-list" : "custom-body-list", index);
  shiftTemplateEditIndex(kind, index);
  await saveTemplateLists({ [key]: current });
}

async function saveSettingsFromForm() {
  if (!api) return;
  const result = await api.saveSettings(readSettingsForm());
  if (!result.ok) {
    showStatus(result.error, "error");
    return;
  }
  state.settings = result.settings;
  fillSettings();
  refreshStartButton();
  syncButtons();
}

async function refreshProfiles(readAll) {
  if (!api) return;
  state.busy = "refresh";
  syncButtons();
  try {
    const result = await api.refreshProfiles(readSettingsForm(), { readAll: readAll === true });
    if (result.settings) {
      state.settings = result.settings;
      fillSettings();
    }
    if (result.gmailStatus) state.gmailStatus = result.gmailStatus;
    state.loadingProfiles = false;
    if (!result.ok) {
      setConnection(result.error, false);
      showStatus(result.error, "error");
      renderProfiles();
      return;
    }
    state.profiles = result.profiles;
    if (result.hiddenProfiles) state.hiddenProfiles = result.hiddenProfiles;
    setConnection(result.connection, !result.warning);
    if (result.warning) showStatus(result.warning, "error");
    renderProfiles();
  } finally {
    state.loadingProfiles = false;
    state.busy = "";
    syncButtons();
  }
}

async function openSelected() {
  const accounts = collectAccounts().filter((account) => account.selected);
  if (!accounts.length) {
    showStatus("Select at least one profile.", "error");
    return;
  }
  await runProfileAction("open", () => api.openProfiles(accounts.map((account) => ({
    envId: account.envId,
    gmailIndex: account.gmailIndex,
  }))));
}

async function readSelectedGmail() {
  let envIds = selectedEnvIds();
  if (!envIds.length) envIds = state.profiles.filter((profile) => profile.running).map((profile) => profile.envId);
  if (!envIds.length) {
    showStatus("Open a browser, or check a closed profile.", "error");
    return;
  }
  await runProfileAction("read", (options) => api.readGmail(envIds, options));
}

async function runProfileAction(busy, action) {
  state.busy = busy;
  syncButtons();
  try {
    const result = await action();
    if (result.profiles) state.profiles = result.profiles;
    if (result.hiddenProfiles) state.hiddenProfiles = result.hiddenProfiles;
    if (result.profiles || result.hiddenProfiles) renderProfiles();
    if (!result.ok) showStatus(result.error || result.message, "error");
    else showStatus(result.message, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

function sharedListName(list) {
  return list === "schedule" ? "schedule" : "contacts";
}

function applySharedListResult(result, list) {
  if (!result) return;
  if (sharedListName(list) === "schedule") {
    if (Array.isArray(result.contacts)) state.scheduleContacts = result.contacts;
    if (Array.isArray(result.contactLists)) state.scheduleContactLists = result.contactLists;
  } else {
    if (Array.isArray(result.contacts)) state.contacts = result.contacts;
    if (Array.isArray(result.contactLists)) state.contactLists = result.contactLists;
  }
  if (Array.isArray(result.scheduleContacts)) state.scheduleContacts = result.scheduleContacts;
  if (Array.isArray(result.scheduleContactLists)) state.scheduleContactLists = result.scheduleContactLists;
  renderContacts();
}

function sharedListCount(list) {
  const rows = sharedListName(list) === "schedule" ? state.scheduleContacts : state.contacts;
  return Array.isArray(rows) ? rows.length : 0;
}

async function importContacts(list) {
  if (!api) {
    showStatus("Import a contact list after you start the desktop app.", "error");
    return;
  }
  const which = sharedListName(list);
  state.busy = "import";
  syncButtons();
  try {
    const result = await api.importContacts({ list: which });
    if (!result || result.canceled) return;
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    applySharedListResult(result, which);
    const skipped = result.skipped ? ` ${result.skipped} invalid rows were skipped.` : "";
    const alreadySent = Number(result.alreadySent) || 0;
    const sentNote = alreadySent
      ? ` ${alreadySent} already sent ${alreadySent === 1 ? "was" : "were"} left out.`
      : "";
    const alreadyOnOther = Number(result.alreadyOnOther) || 0;
    const otherName = result.otherList === "schedule" ? "schedule list" : "contacts list";
    const listedNote = alreadyOnOther
      ? ` ${alreadyOnOther} already on the ${otherName} ${alreadyOnOther === 1 ? "was" : "were"} left out.`
      : "";
    const total = Number(result.total) || sharedListCount(which);
    const where = which === "schedule" ? "schedule shared list" : "shared list";
    showStatus(`Imported ${result.count} contacts in front of the ${where}. ${total} contacts now.${sentNote}${listedNote}${skipped}`, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function exportContacts(list) {
  if (!api) {
    showStatus("Export the shared list after you start the desktop app.", "error");
    return;
  }
  const which = sharedListName(list);
  state.busy = "import";
  syncButtons();
  try {
    const result = await api.exportContacts({ list: which });
    if (!result || result.canceled) return;
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    const count = Number(result.count) || 0;
    const noun = count === 1 ? "contact" : "contacts";
    showStatus(`Exported ${count} shared ${noun}.`, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function clearContacts(list) {
  const which = sharedListName(list);
  if (!sharedListCount(which)) return;
  const label = which === "schedule" ? "schedule shared list" : "shared contact list";
  if (!confirm(`Remove the ${label}?`)) return;
  if (!api) {
    if (which === "schedule") {
      state.scheduleContacts = [];
      state.scheduleContactLists = [];
    } else {
      state.contacts = [];
      state.contactLists = [];
    }
    renderContacts();
    syncButtons();
    return;
  }
  const result = await api.clearContacts({ list: which });
  if (!result.ok) {
    showStatus(result.error, "error");
    return;
  }
  applySharedListResult(result, which);
  syncButtons();
}

async function deleteSharedFile(id, name, count, list) {
  const noun = count === 1 ? "contact" : "contacts";
  const which = sharedListName(list);
  const where = which === "schedule" ? "schedule list" : "contacts list";
  if (!confirm(`Remove ${count} ${noun} from ${name} off the ${where}? The file on your computer stays.`)) return;
  if (!api) return;
  const result = await api.deleteContactList({ id, list: which });
  if (!result.ok) {
    showStatus(result.error, "error");
    return;
  }
  applySharedListResult(result, which);
  syncButtons();
  showStatus(`Removed ${count} ${noun} from the ${where}. ${sharedListCount(which)} contacts now. ${name} is still on your computer.`, "success");
}

async function deleteSharedContact(email, list) {
  const address = String(email || "").trim();
  if (!address) return;
  if (!confirm(`Delete ${address} from the shared list?`)) return;
  const which = sharedListName(list);
  if (!api) {
    const drop = (rows) => (rows || []).filter((contact) => String(contact.email || "").trim().toLowerCase() !== address.toLowerCase());
    if (which === "schedule") state.scheduleContacts = drop(state.scheduleContacts);
    else state.contacts = drop(state.contacts);
    renderContacts();
    return;
  }
  const result = await api.deleteContact({ email: address, list: which });
  if (!result.ok) {
    showStatus(result.error, "error");
    return;
  }
  applySharedListResult(result, which);
  syncButtons();
  showStatus(`Deleted ${address}. ${sharedListCount(which)} shared contacts now.`, "success");
}

async function importAccountContacts(row) {
  if (!api) {
    showStatus("Import a contact list after you start the desktop app.", "error");
    return;
  }
  state.busy = "import";
  syncButtons();
  try {
    const result = await api.importAccountContacts({
      envId: row.dataset.envId,
      gmailIndex: Number(row.dataset.gmailIndex) || 0,
    });
    if (!result || result.canceled) return;
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    const key = row.dataset.accountKey;
    state.prefs[key] = {
      ...(state.prefs[key] || {}),
      contacts: result.contacts || [],
      contactFileName: result.fileName || "",
    };
    paintAccountContacts(row);
    rememberRow(row);
    renderContacts();
    const skipped = result.skipped ? ` ${result.skipped} invalid rows were skipped.` : "";
    const who = row.dataset.email || "this Gmail";
    showStatus(`Imported ${result.count} contacts for ${who}.${skipped}`, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function clearAccountContacts(row) {
  const key = row.dataset.accountKey;
  const count = (state.prefs[key]?.contacts || []).length;
  if (!count) return;
  const who = row.dataset.email || "this Gmail";
  if (!confirm(`Remove the contact list for ${who}?`)) return;
  if (api) {
    const result = await api.clearAccountContacts({
      envId: row.dataset.envId,
      gmailIndex: Number(row.dataset.gmailIndex) || 0,
    });
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
  }
  state.prefs[key] = {
    ...(state.prefs[key] || {}),
    contacts: [],
    contactFileName: "",
  };
  paintAccountContacts(row);
  rememberRow(row);
  renderContacts();
  syncButtons();
}

function scheduleStamp(day, time) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || "").trim());
  const clock = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(time || "").trim());
  if (!match || !clock) return 0;
  const stamp = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(clock[1]), Number(clock[2]), 0, 0).getTime();
  return Number.isFinite(stamp) ? stamp : 0;
}

function schedulePerGmail() {
  return Boolean(document.getElementById("schedule-per-gmail")?.checked);
}

function readSharedSchedule() {
  return {
    date: String(document.getElementById("schedule-apply-date")?.value || "").trim(),
    time: String(document.getElementById("schedule-apply-time")?.value || "").trim(),
    endDate: String(document.getElementById("schedule-apply-end-date")?.value || "").trim(),
    endTime: String(document.getElementById("schedule-apply-end-time")?.value || "").trim(),
  };
}

function scheduleWindowMinutes(start, end) {
  if (!start || !end || end < start) return 0;
  return Math.floor((end - start) / 60000) + 1;
}

function sharedChoice() {
  const shared = readSharedSchedule();
  return {
    gmailScheduleDate: shared.date,
    gmailScheduleTime: shared.time,
    gmailScheduleEndDate: shared.endDate,
    gmailScheduleEndTime: shared.endTime,
  };
}

function writeSharedSchedule(touchRows) {
  const choice = sharedChoice();
  if (!choice.gmailScheduleDate || !choice.gmailScheduleTime || !choice.gmailScheduleEndDate || !choice.gmailScheduleEndTime) return;
  const selected = collectAccounts().filter((account) => account.selected);
  let changed = false;
  selected.forEach((account) => {
    const prior = state.prefs[account.key] || {};
    if (
      prior.gmailScheduleDate === choice.gmailScheduleDate
      && prior.gmailScheduleTime === choice.gmailScheduleTime
      && prior.gmailScheduleEndDate === choice.gmailScheduleEndDate
      && prior.gmailScheduleEndTime === choice.gmailScheduleEndTime
    ) return;
    state.prefs[account.key] = { ...prior, ...choice };
    changed = true;
  });
  if (touchRows) {
    document.querySelectorAll(".send-schedule-row[data-account-key]").forEach((row) => {
      const pairs = [
        [".send-schedule-date", choice.gmailScheduleDate],
        [".send-schedule-time", choice.gmailScheduleTime],
        [".send-schedule-end-date", choice.gmailScheduleEndDate],
        [".send-schedule-end-time", choice.gmailScheduleEndTime],
      ];
      for (const [selector, value] of pairs) {
        const box = row.querySelector(selector);
        if (box && box.value !== value) {
          box.value = value;
          changed = true;
        }
      }
    });
  }
  if (changed) schedulePrefsSave();
}

function seedSharedScheduleFields() {
  const dateBox = document.getElementById("schedule-apply-date");
  if (!dateBox || dateBox.dataset.seeded === "1") return;
  dateBox.dataset.seeded = "1";
  const selected = collectAccounts().filter((account) => account.selected);
  const prefs = selected.map((account) => state.prefs[account.key] || {});
  const filled = prefs.filter((pref) => pref.gmailScheduleDate && pref.gmailScheduleTime);
  if (!filled.length) return;
  const signature = (pref) => `${pref.gmailScheduleDate || ""}|${pref.gmailScheduleTime || ""}|${pref.gmailScheduleEndDate || ""}|${pref.gmailScheduleEndTime || ""}`;
  const mixed = prefs.some((pref) => signature(pref) !== signature(prefs[0]));
  if (mixed) {
    const perBox = document.getElementById("schedule-per-gmail");
    if (perBox) perBox.checked = true;
    return;
  }
  const pref = filled[0];
  dateBox.value = pref.gmailScheduleDate;
  const timeBox = document.getElementById("schedule-apply-time");
  const endDateBox = document.getElementById("schedule-apply-end-date");
  const endTimeBox = document.getElementById("schedule-apply-end-time");
  if (timeBox) timeBox.value = pref.gmailScheduleTime;
  if (endDateBox && !endDateBox.value) endDateBox.value = pref.gmailScheduleEndDate || "";
  if (endTimeBox && !endTimeBox.value) endTimeBox.value = pref.gmailScheduleEndTime || "";
}

function scheduleChoices() {
  const choices = new Map();
  if (!schedulePerGmail()) {
    const choice = sharedChoice();
    collectAccounts().filter((account) => account.selected).forEach((account) => {
      choices.set(account.key, choice);
    });
    return choices;
  }
  document.querySelectorAll(".send-schedule-row[data-account-key]").forEach((row) => {
    choices.set(row.dataset.accountKey, {
      gmailScheduleDate: String(row.querySelector(".send-schedule-date")?.value || "").trim(),
      gmailScheduleTime: String(row.querySelector(".send-schedule-time")?.value || "").trim(),
      gmailScheduleEndDate: String(row.querySelector(".send-schedule-end-date")?.value || "").trim(),
      gmailScheduleEndTime: String(row.querySelector(".send-schedule-end-time")?.value || "").trim(),
    });
  });
  return choices;
}

function localDayKey(now = Date.now()) {
  const date = new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function clientsSentToday(account) {
  const day = localDayKey();
  const row = contactRowsFor(account?.email, account?.key).find(([key]) => key === day);
  return row ? row[1] : 0;
}

function clientsSentOnDay(account, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ""))) return 0;
  const row = contactRowsFor(account?.email, account?.key).find(([key]) => key === day);
  return row ? row[1] : 0;
}

function scheduleSendCount() {
  const parsed = positiveLimit(document.getElementById("schedule-send-count")?.value);
  return parsed || positiveLimit(state.settings.scheduleSendCount) || 20;
}

function scheduleTargetDay(account) {
  if (schedulePerGmail()) {
    const key = window.CSS && CSS.escape ? CSS.escape(String(account?.key || "")) : String(account?.key || "");
    const row = document.querySelector(`.send-schedule-row[data-account-key="${key}"]`);
    return String(row?.querySelector(".send-schedule-date")?.value || "").trim();
  }
  return String(document.getElementById("schedule-apply-date")?.value || "").trim();
}

function scheduleSharedSource() {
  return state.settings.scheduleSharedSource === "schedule" ? "schedule" : "contacts";
}

function scheduleSharedContacts() {
  return scheduleSharedSource() === "schedule" ? (state.scheduleContacts || []) : (state.contacts || []);
}

function paintScheduleSource() {
  const usingSchedule = scheduleSharedSource() === "schedule";
  const scheduleButton = document.getElementById("schedule-source-schedule");
  const contactsButton = document.getElementById("schedule-source-contacts");
  if (scheduleButton) scheduleButton.setAttribute("aria-selected", usingSchedule ? "true" : "false");
  if (contactsButton) contactsButton.setAttribute("aria-selected", usingSchedule ? "false" : "true");
  const note = document.getElementById("schedule-source-note");
  if (!note) return;
  const count = scheduleSharedContacts().length;
  const noun = count === 1 ? "contact" : "contacts";
  note.textContent = usingSchedule
    ? `Scheduling uses this list. ${count} ${noun}, from the front.`
    : `Scheduling uses the Contacts shared list. ${count} ${noun}, from the front.`;
}

async function setScheduleSharedSource(source) {
  const next = source === "schedule" ? "schedule" : "contacts";
  state.settings.scheduleSharedSource = next;
  paintScheduleSource();
  refreshStartButton();
  if (!api) return;
  try {
    const result = await api.saveSettings({ scheduleSharedSource: next });
    if (result?.settings) state.settings = result.settings;
    if (!result?.ok) showStatus(result?.error || "Could not save that choice.", "error");
  } catch (error) {
    showStatus(error.message || String(error), "error");
  }
  paintScheduleSource();
  refreshStartButton();
}

function schedulePlan(selected) {
  const plans = (selected || []).map((account) => {
    const pref = state.prefs[account.key] || {};
    const own = Array.isArray(pref.contacts) ? pref.contacts : [];
    const max = scheduleSendCount();
    const day = scheduleTargetDay(account);
    const sent = clientsSentOnDay(account, day);
    return {
      account,
      own,
      max,
      sent,
      day,
      remaining: Math.max(0, max - sent),
      shared: 0,
    };
  });
  const owned = new Set();
  for (const plan of plans) {
    for (const contact of plan.own) {
      const key = String(contact?.email || "").trim().toLowerCase();
      if (key) owned.add(key);
    }
  }
  const available = [];
  const seen = new Set();
  for (const contact of scheduleSharedContacts()) {
    const key = String(contact?.email || "").trim().toLowerCase();
    if (!key || owned.has(key) || seen.has(key)) continue;
    seen.add(key);
    available.push(key);
  }
  const sharers = plans.filter((plan) => plan.own.length === 0);
  let cursor = 0;
  for (const email of available) {
    let placed = false;
    for (let offset = 0; offset < sharers.length; offset += 1) {
      const index = (cursor + offset) % sharers.length;
      const plan = sharers[index];
      if (plan.shared >= plan.remaining) continue;
      plan.shared += 1;
      cursor = (index + 1) % sharers.length;
      placed = true;
      break;
    }
    if (!placed) break;
  }
  const counts = new Map();
  for (const plan of plans) {
    const count = plan.own.length ? Math.min(plan.own.length, plan.remaining) : plan.shared;
    counts.set(plan.account.key, { count, max: plan.max, sent: plan.sent, day: plan.day, remaining: plan.remaining });
  }
  return counts;
}

function scheduleClock(stamp) {
  return new Date(stamp).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function scheduleAssignmentState(name, date, time, endDate, endTime, plan) {
  const when = scheduleStamp(date, time);
  const end = scheduleStamp(endDate, endTime);
  const count = Number(plan?.count) || 0;
  if (!date || !time || !endDate || !endTime) {
    return { invalid: true, reason: `${name} needs a start and an end.`, preview: "Choose a start and an end. Gmail uses that account's timezone." };
  }
  if (end < when) {
    return { invalid: true, reason: `${name} needs an end after the start.`, preview: "The end is before the start." };
  }
  if (when < Date.now() + 60 * 1000) {
    return { invalid: true, reason: `${name} needs a start at least 1 minute from now.`, preview: "That start is less than 1 minute from now. Gmail uses that account's timezone." };
  }
  const minutes = scheduleWindowMinutes(when, end);
  const needed = count <= 1 ? 1 : (count - 1) * 10 + 1;
  if (minutes < needed) {
    const minuteLabel = minutes === 1 ? "1 minute" : `${minutes} minutes`;
    const emailLabel = count === 1 ? "1 email" : `${count} emails`;
    return {
      invalid: true,
      reason: `${name} has ${emailLabel}. Each email on one Gmail needs at least 10 minutes after the one before it, and this window is ${minuteLabel}. Make the end later.`,
      preview: `The window is ${minuteLabel}. This Gmail has ${emailLabel}, and each one needs 10 minutes after the last.`,
    };
  }
  if (count < 1) {
    const sent = Number(plan?.sent) || 0;
    const max = Number(plan?.max) || 0;
    const day = formatLogDay(plan?.day) || "that date";
    const preview = sent >= max && max > 0
      ? `Already ${sent} on ${day}. This number is ${max}.`
      : "No contacts left for this Gmail.";
    const reason = sent >= max && max > 0
      ? `${name} already has ${sent} on ${day}. This number is ${max}.`
      : `${name} has no contacts left to schedule.`;
    return { invalid: false, reason, preview };
  }
  const noun = count === 1 ? "1 email" : `${count} emails`;
  const sent = Number(plan?.sent) || 0;
  const day = formatLogDay(plan?.day);
  const already = sent > 0 && day ? ` ${sent} already on ${day}.` : "";
  const preview = count === 1 && when === end
    ? `1 email at ${scheduleClock(when)}.${already} Gmail uses that account's timezone.`
    : `${noun} at random times from ${scheduleClock(when)} to ${scheduleClock(end)}, at least 10 minutes apart.${already} Gmail uses that account's timezone.`;
  return { invalid: false, reason: "", preview };
}

function scheduleRowState(row, plan) {
  const name = row.querySelector(".send-schedule-name")?.textContent || "This Gmail";
  const date = String(row.querySelector(".send-schedule-date")?.value || "").trim();
  const time = String(row.querySelector(".send-schedule-time")?.value || "").trim();
  const endDate = String(row.querySelector(".send-schedule-end-date")?.value || "").trim();
  const endTime = String(row.querySelector(".send-schedule-end-time")?.value || "").trim();
  return scheduleAssignmentState(name, date, time, endDate, endTime, plan);
}

function sharedSchedulePreview(selected, plans) {
  if (!selected.length) return "Check the Gmails to schedule. One start and end covers every one of them.";
  const shared = readSharedSchedule();
  const when = scheduleStamp(shared.date, shared.time);
  const end = scheduleStamp(shared.endDate, shared.endTime);
  if (!shared.date || !shared.time || !shared.endDate || !shared.endTime) {
    return "Set the start and end once. Every checked Gmail uses that window. Each email gets a random minute inside it, at least 10 minutes after the previous email from that Gmail.";
  }
  if (end < when) return "The end is before the start.";
  if (when < Date.now() + 60 * 1000) return "That start is less than 1 minute from now. Gmail uses that account's timezone.";
  const count = selected.length;
  const firstName = selected[0].email || selected[0].envName || "First Gmail";
  const start = count === 1
    ? `${firstName} uses ${scheduleClock(when)} to ${scheduleClock(end)}.`
    : `${count} Gmails use ${scheduleClock(when)} to ${scheduleClock(end)}.`;
  let total = 0;
  let blocked = "";
  for (const account of selected) {
    const plan = plans.get(account.key);
    total += Number(plan?.count) || 0;
    if (!blocked) {
      const stateOfAccount = scheduleAssignmentState(account.email || account.envName || "Gmail", shared.date, shared.time, shared.endDate, shared.endTime, plan);
      if (stateOfAccount.invalid || stateOfAccount.reason) blocked = stateOfAccount.reason;
    }
  }
  const emails = total === 1 ? "1 email" : `${total} emails`;
  const tail = ` ${emails} in total. Each email gets a random minute in that window, at least 10 minutes apart on one Gmail. Gmail uses that account's timezone.`;
  return blocked ? `${start}${tail} ${blocked}` : `${start}${tail}`;
}

function paintScheduleRows() {
  if (state.tab !== "schedule") return;
  const selected = collectAccounts().filter((account) => account.selected);
  const plans = schedulePlan(selected);
  const locked = Boolean(state.busy) || !api;
  const per = schedulePerGmail();
  const apply = document.querySelector(".send-schedule-apply");
  const preview = document.getElementById("schedule-shared-preview");
  const copy = document.getElementById("schedule-apply-all");
  if (copy) copy.hidden = !per;
  if (preview) preview.hidden = per;
  if (!per) {
    const shared = readSharedSchedule();
    const when = scheduleStamp(shared.date, shared.time);
    const end = scheduleStamp(shared.endDate, shared.endTime);
    const touched = Boolean(shared.date || shared.time || shared.endDate || shared.endTime);
    const invalid = touched && (
      !when
      || !end
      || end < when
      || when < Date.now() + 60 * 1000
    );
    if (apply) apply.classList.toggle("is-invalid", invalid);
    if (preview) preview.textContent = sharedSchedulePreview(selected, plans);
    return;
  }
  if (apply) apply.classList.remove("is-invalid");
  document.querySelectorAll(".send-schedule-row[data-account-key]").forEach((row) => {
    row.querySelectorAll("input").forEach((input) => {
      input.disabled = locked;
    });
    const stateOfRow = scheduleRowState(row, plans.get(row.dataset.accountKey));
    row.classList.toggle("is-invalid", stateOfRow.invalid);
    const rowPreview = row.querySelector(".send-schedule-preview");
    if (rowPreview) rowPreview.textContent = stateOfRow.preview;
  });
}

function scheduleBlockReason(selected) {
  if (!selected.length) return "Check the Gmail accounts to schedule. One start and end covers every one of them.";
  if (!schedulePerGmail()) {
    const shared = readSharedSchedule();
    if (!shared.date || !shared.time || !shared.endDate || !shared.endTime) return "Choose one start and end. Every checked Gmail uses that window.";
    const plans = schedulePlan(selected);
    for (const account of selected) {
      const stateOfAccount = scheduleAssignmentState(
        account.email || account.envName || "Gmail",
        shared.date,
        shared.time,
        shared.endDate,
        shared.endTime,
        plans.get(account.key)
      );
      if (stateOfAccount.invalid || stateOfAccount.reason) return stateOfAccount.reason;
    }
    return "";
  }
  const plans = schedulePlan(selected);
  for (const row of document.querySelectorAll(".send-schedule-row[data-account-key]")) {
    const stateOfRow = scheduleRowState(row, plans.get(row.dataset.accountKey));
    if (stateOfRow.invalid || stateOfRow.reason) return stateOfRow.reason;
  }
  return "";
}

function applyScheduleToAll() {
  writeSharedSchedule(true);
  refreshStartButton();
}

function renderSendScheduleList() {
  const box = document.getElementById("send-schedule-list");
  if (!box || state.tab !== "schedule") return;
  seedSharedScheduleFields();
  const per = schedulePerGmail();
  const selected = collectAccounts().filter((account) => account.selected);
  if (!per) {
    writeSharedSchedule(false);
    box.dataset.keys = "";
    box.replaceChildren();
    return;
  }
  const signature = selected.map((account) => account.key).join("\n");
  if (box.dataset.keys === signature) return;
  box.dataset.keys = signature;
  box.replaceChildren();
  if (!selected.length) {
    box.append(el("p", "help", "Check a Gmail, then set its start and end."));
    return;
  }
  selected.forEach((account) => {
    const pref = state.prefs[account.key] || {};
    const row = el("div", "send-schedule-row");
    row.dataset.accountKey = account.key;
    const name = account.email || account.envName || "Gmail";
    const fields = [
      ["Start date", "date", "send-schedule-date", pref.gmailScheduleDate || "", `Start date for ${name}`],
      ["Start time", "time", "send-schedule-time", pref.gmailScheduleTime || "", `Start time for ${name}`],
      ["End date", "date", "send-schedule-end-date", pref.gmailScheduleEndDate || "", `End date for ${name}`],
      ["End time", "time", "send-schedule-end-time", pref.gmailScheduleEndTime || "", `End time for ${name}`],
    ];
    const inputs = fields.map(([label, type, className, value, aria]) => {
      const field = el("label", "send-schedule-field", label);
      const input = document.createElement("input");
      input.type = type;
      input.className = className;
      input.value = value;
      input.setAttribute("aria-label", aria);
      field.append(input);
      return { field, input };
    });
    const preview = el("p", "help send-schedule-preview", "");
    const save = () => {
      const current = state.prefs[account.key] || {};
      state.prefs[account.key] = {
        ...current,
        gmailScheduleDate: inputs[0].input.value,
        gmailScheduleTime: inputs[1].input.value,
        gmailScheduleEndDate: inputs[2].input.value,
        gmailScheduleEndTime: inputs[3].input.value,
      };
      schedulePrefsSave();
      refreshStartButton();
    };
    for (const item of inputs) item.input.addEventListener("input", save);
    row.append(el("span", "send-schedule-name", name), ...inputs.map((item) => item.field), preview);
    box.append(row);
  });
}

async function startCampaign(schedule) {
  state.busy = "start";
  syncButtons();
  try {
    const choices = scheduleChoices();
    const accounts = collectAccounts().map((account) => {
      const choice = schedule && account.selected ? choices.get(account.key) : null;
      return choice
        ? { ...account, gmailSchedule: true, ...choice }
        : { ...account, gmailSchedule: false };
    });
    const scheduling = schedule === true;
    const result = await api.startCampaign({
      ...readSettingsForm(),
      kind: scheduling ? "schedule" : "campaign",
      accounts,
      countries: countryFilterForJob(scheduling),
    });
    if (result.settings) {
      state.settings = result.settings;
      fillSettings();
    }
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, scheduling ? "schedule" : "campaign");
    if (Array.isArray(result.contacts)) state.contacts = result.contacts;
    if (Array.isArray(result.contactLists)) state.contactLists = result.contactLists;
    if (Array.isArray(result.scheduleContacts)) state.scheduleContacts = result.scheduleContacts;
    if (Array.isArray(result.scheduleContactLists)) state.scheduleContactLists = result.scheduleContactLists;
    renderContacts();
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    const when = Number(result.campaign?.startTime) || 0;
    showStatus(
      scheduling ? "Scheduling client emails in Gmail." : when > Date.now() + 1000 ? `Sending starts ${new Date(when).toLocaleString()}.` : "Sending.",
      "success"
    );
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function startWarmup() {
  clearTimeout(warmupTimer);
  const draft = readWarmupDraft();
  const draftTouched = Boolean(warmupEditingId) || Boolean(draft.email || draft.firstName || draft.company);
  if (draftTouched) {
    const error = warmupDraftError(draft, warmupBusinesses(), warmupEditingId);
    if (error) {
      showStatus(error, "error");
      return;
    }
    const next = businessesWithDraft(warmupBusinesses(), draft, warmupEditingId);
    if (!next) {
      showStatus("That business email is no longer in the list.", "error");
      clearWarmupDraft();
      return;
    }
    const targetId = warmupEditingId || next[next.length - 1].id;
    const saved = await persistWarmupBusinesses(next, targetId);
    if (!saved) return;
    clearWarmupDraft();
  }
  state.busy = "warmup";
  syncButtons();
  try {
    const result = await api.startWarmup({
      businesses: warmupBusinesses(),
      selectedId: state.warmup?.selectedId || "",
      intervalSeconds: document.getElementById("warmup-interval").value,
      language: document.getElementById("email-language").value,
      ...customTemplatePayload(),
      accounts: collectAccounts(),
    });
    if (result.warmup) state.warmup = result.warmup;
    if (result.settings) state.settings = result.settings;
    fillSettings();
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, "warmup");
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    showStatus("Warming up.", "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function startPeerWarmup() {
  state.busy = "peer-warmup";
  syncButtons();
  try {
    const result = await api.startPeerWarmup({
      intervalSeconds: document.getElementById("peer-interval").value,
      periods: document.getElementById("peer-periods").value,
      ...customTemplatePayload(),
      accounts: collectAccounts(),
    });
    if (result.warmup) state.warmup = result.warmup;
    if (Array.isArray(result.gmailConnections)) state.connections = result.gmailConnections;
    fillSettings();
    paintPeerConnections();
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, "peer-warmup");
    if (Array.isArray(result.campaign?.connections)) state.connections = result.campaign.connections;
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    paintPeerConnections();
    showStatus("Warming up the selected Gmail accounts.", "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function deleteWarmupEmails() {
  if (!api) {
    showStatus("Delete warm-up emails after you start the desktop app.", "error");
    return;
  }
  const selected = collectAccounts().filter((account) => (
    account.selected
    && account.senderName.trim()
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)
  ));
  if (!selected.length) {
    showStatus("Select at least one Gmail account with a read address.", "error");
    return;
  }
  if (!confirm(`Delete warm-up conversations that already have a reply (2 messages) from ${selected.length} selected Gmail account${selected.length === 1 ? "" : "s"}? Up to 10 threads are deleted at a time. This starts as its own job thread.`)) {
    return;
  }
  state.busy = "peer-delete";
  syncButtons();
  try {
    const result = await api.deleteWarmupEmails({
      ...customTemplatePayload(),
      accounts: collectAccounts(),
    });
    if (!result.ok) {
      showStatus(result.error || result.message, "error");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, "peer-delete");
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    showStatus(result.message || "Delete started.", "success");
  } catch (error) {
    showStatus(error.message || String(error), "error");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

function followupFormPayload(extra = {}) {
  const from = document.getElementById("followup-from").value;
  const to = document.getElementById("followup-to").value;
  return {
    body: document.getElementById("followup-body").value,
    from,
    to,
    date: from,
    intervalSeconds: document.getElementById("followup-interval").value,
    ...extra,
  };
}

function clearFollowupDates() {
  let cleared = 0;
  document.querySelectorAll(".gmail-row").forEach((row) => {
    const from = row.querySelector(".followup-from");
    const to = row.querySelector(".followup-to");
    if (!from && !to) return;
    const had = Boolean((from && from.value) || (to && to.value));
    if (from) from.value = "";
    if (to) to.value = "";
    if (!had) return;
    cleared += 1;
    rememberRow(row);
  });
  document.querySelectorAll(".profile-node").forEach((node) => syncProfileFollowupDates(node));
  refreshStartButton();
  showStatus(
    cleared ? `Cleared sent dates on ${cleared} Gmail${cleared === 1 ? "" : "s"}.` : "No sent dates to clear.",
    cleared ? "success" : ""
  );
}

async function saveFollowupFromForm() {
  if (!api) return;
  clearTimeout(peerTimer);
  try {
    const result = await api.saveFollowup(followupFormPayload({ steps: followupStepsFromForm() }));
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    if (result.followup) state.followup = result.followup;
  } catch (error) {
    showStatus(error.message || String(error), "error");
  }
}

function followupStepsFromForm() {
  return [
    {
      days: document.getElementById("followup-step1-days").value,
      body: document.getElementById("followup-step1-body").value,
    },
    {
      days: document.getElementById("followup-step2-days").value,
      body: document.getElementById("followup-step2-body").value,
    },
  ];
}

function warmupPlanFromForm() {
  return {
    startLimit: document.getElementById("warmup-plan-start").value,
    dailyStep: document.getElementById("warmup-plan-step").value,
    cap: document.getElementById("warmup-plan-cap").value,
    startedAt: state.warmup?.plan?.startedAt || "",
    lastRunDay: state.warmup?.plan?.lastRunDay || "",
  };
}

function paintWarmupPlan() {
  const node = document.getElementById("warmup-plan-today");
  if (!node) return;
  const plan = warmupPlanFromForm();
  const start = Math.max(1, Number(plan.startLimit) || 5);
  const step = Math.max(0, Number(plan.dailyStep) || 0);
  const cap = Math.max(start, Number(plan.cap) || start);
  const started = plan.startedAt;
  let days = 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(started)) {
    const [year, month, day] = started.split("-").map((part) => Number(part));
    const from = Date.UTC(year, month - 1, day);
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    days = Math.max(0, Math.round((today - from) / 86400000));
  }
  const limit = Math.min(cap, start + days * step);
  node.textContent = started
    ? `Today's max is ${limit}. The plan started on ${started}.`
    : `Today's max is ${limit}. It starts the first time you apply it.`;
}

function clientStatus(record) {
  if (record.bouncedAt) return record.bounceLabel || "Bounced";
  if (record.repliedAt) return "Replied";
  if (record.followups) return `Follow-up ${record.followups}`;
  if (record.sentAt) return "Sent";
  return "";
}

function paintClientSummary() {
  const node = document.getElementById("client-summary");
  if (!node) return;
  const rows = Object.values(state.clients || {});
  if (!rows.length) {
    node.textContent = "No client record yet. It fills in as client emails are sent.";
    renderDashboard();
    return;
  }
  const bounced = rows.filter((row) => row.bouncedAt).length;
  const replied = rows.filter((row) => row.repliedAt).length;
  node.textContent = `${rows.length} client record${rows.length === 1 ? "" : "s"}. ${bounced} bounced. ${replied} replied.`;
  if (!document.getElementById("clients-modal").hidden) renderClientTable();
  renderDashboard();
}

function renderClientTable() {
  const table = document.getElementById("clients-table");
  table.replaceChildren();
  const rows = Object.values(state.clients || {}).sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0));
  paintCountryFilter("clients", rows);
  const shown = rows.filter((record) => contactMatchesCountry(record, "clients"));
  if (!rows.length) {
    table.append(el("p", "help", "No client record yet."));
    return;
  }
  if (!shown.length) {
    table.append(el("p", "help", "No client record matches that country."));
    return;
  }
  const grid = document.createElement("table");
  grid.className = "record-table";
  const head = document.createElement("tr");
  ["Client", "Gmail", "Country", "Status"].forEach((label) => head.append(el("th", "", label)));
  grid.append(head);
  shown.slice(0, 200).forEach((record) => {
    const line = document.createElement("tr");
    [record.email, record.gmail || "", record.country || "", clientStatus(record)].forEach((value) => {
      const cell = document.createElement("td");
      const text = contactFieldText(value);
      cell.textContent = text;
      if (text) cell.title = text;
      line.append(cell);
    });
    grid.append(line);
  });
  table.append(grid);
}

function showClients() {
  renderClientTable();
  document.getElementById("clients-modal").hidden = false;
}

async function startDueFollowups() {
  state.busy = "followup";
  syncButtons();
  try {
    const result = await api.startDueFollowups({
      ...followupFormPayload({ steps: followupStepsFromForm() }),
      accounts: collectAccounts(),
    });
    if (result.followup) state.followup = result.followup;
    fillSettings();
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    if (!result.due) {
      showStatus(result.message || "No follow-up is due.", "success");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, "followup");
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    showStatus("Running due follow-ups.", "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function applyWarmupPlan() {
  state.busy = "warmup-plan";
  syncButtons();
  try {
    const result = await api.applyWarmupPlan({
      intervalSeconds: document.getElementById("peer-interval").value,
      periods: document.getElementById("peer-periods").value,
      plan: warmupPlanFromForm(),
      accounts: collectAccounts(),
    });
    if (result.warmup) state.warmup = result.warmup;
    if (result.prefs) state.prefs = result.prefs;
    fillSettings();
    renderProfiles();
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    showStatus(`Today's max is ${result.limit}.`, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function runWarmupPlan() {
  state.busy = "peer";
  syncButtons();
  try {
    const result = await api.runWarmupPlan({
      intervalSeconds: document.getElementById("peer-interval").value,
      periods: document.getElementById("peer-periods").value,
      plan: warmupPlanFromForm(),
      ...customTemplatePayload(),
      accounts: collectAccounts(),
    });
    if (result.warmup) state.warmup = result.warmup;
    fillSettings();
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    if (Array.isArray(result.gmailConnections)) state.connections = result.gmailConnections;
    paintPeerConnections();
    rememberCampaigns(result.campaigns, result.campaign, "peer");
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    showStatus("Today's Gmail warm-up is running.", "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function startFollowup() {
  await runFollowup();
}

async function runFollowup() {
  state.busy = "followup";
  syncButtons();
  try {
    const result = await api.startFollowup({
      ...followupFormPayload(),
      accounts: collectAccounts(),
    });
    if (result.followup) state.followup = result.followup;
    fillSettings();
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, "followup");
    renderProgress();
    applyCampaignToCards(campaignForTab() || state.campaign);
    showStatus("Following up.", "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function clearPeerConnections() {
  if (!api) return;
  state.busy = "connections";
  syncButtons();
  try {
    const result = await api.clearGmailConnections();
    if (!result.ok) {
      showStatus(result.error || "Could not clear connections.", "error");
      return;
    }
    state.connections = [];
    paintPeerConnections();
    showStatus("Cleared the saved Gmail connections.", "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

function paintPeerConnections() {
  const node = document.getElementById("peer-connections");
  if (!node) return;
  const count = connectionPairs().length;
  node.textContent = count === 0
    ? "No connections saved."
    : count === 1
      ? "1 connection saved."
      : `${count} connections saved.`;
  if (!document.getElementById("connections-modal").hidden) renderConnectionsTable();
}

function connectionPairs() {
  const pairs = [];
  for (const item of Array.isArray(state.connections) ? state.connections : []) {
    const text = String(item || "");
    const splitAt = text.indexOf("|");
    if (splitAt <= 0) continue;
    const left = text.slice(0, splitAt).trim();
    const right = text.slice(splitAt + 1).trim();
    if (!left || !right) continue;
    pairs.push([left, right]);
  }
  pairs.sort((left, right) => `${left[0]}|${left[1]}`.localeCompare(`${right[0]}|${right[1]}`));
  return pairs;
}

function emailLabel(email) {
  const wanted = String(email || "").trim().toLowerCase();
  let name = "";
  for (const pref of Object.values(state.prefs || {})) {
    if (String(pref?.email || "").trim().toLowerCase() !== wanted) continue;
    name = String(pref.senderName || "").trim();
    if (name) break;
  }
  if (!name) {
    for (const profile of state.profiles || []) {
      for (const account of profile.gmailAccounts || []) {
        if (String(account.email || "").trim().toLowerCase() !== wanted) continue;
        name = String(account.name || "").trim();
        if (name) break;
      }
      if (name) break;
    }
  }
  return name ? `${name} · ${email}` : email;
}

function renderConnectionsTable() {
  const wrap = document.getElementById("connections-table");
  if (!wrap) return;
  const pairs = connectionPairs();
  wrap.replaceChildren();
  if (!pairs.length) {
    wrap.append(el("p", "help", "No connections saved."));
    return;
  }
  const table = document.createElement("table");
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  headRow.append(el("th", "", "Gmail"), el("th", "", "Connected Gmail"));
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const [left, right] of pairs) {
    const row = document.createElement("tr");
    row.append(el("td", "", emailLabel(left)), el("td", "", emailLabel(right)));
    body.append(row);
  }
  table.append(head, body);
  wrap.append(table);
}

function openConnections() {
  renderConnectionsTable();
  document.getElementById("connections-modal").hidden = false;
  document.getElementById("connections-close").focus();
}

function closeConnections() {
  document.getElementById("connections-modal").hidden = true;
}

function jobById(id) {
  const jobId = String(id || "");
  if (!jobId) return null;
  return allKnownJobs().find((item) => String(item?.id) === jobId) || null;
}

async function pauseCampaign(id) {
  const target = typeof id === "string" ? (jobById(id) || jobsForTab().find((item) => item.id === id)) : controlJob("pause");
  const kind = target?.kind || tabKind();
  const jobId = target?.id;
  showStatus("Pausing after the current step. Progress will be saved.", "success");
  const result = await api.pauseCampaign({ kind, id: jobId });
  if (!result.ok) showStatus(result.error, "error");
  rememberCampaigns(result.campaigns, result.campaign, result.kind || kind);
  renderProgress();
  renderDashboard();
  syncButtons();
}

async function stopCampaign(id) {
  const target = typeof id === "string" ? (jobById(id) || jobsForTab().find((item) => item.id === id)) : controlJob("stop");
  const kind = target?.kind || tabKind();
  const jobId = target?.id;
  showStatus("Stopping.", "success");
  const result = await api.stopCampaign({ kind, id: jobId });
  if (!result.ok) showStatus(result.error, "error");
  rememberCampaigns(result.campaigns, result.campaign, result.kind || kind);
  renderProgress();
  renderDashboard();
  applyCampaignToCards(campaignForTab() || state.campaign);
  syncButtons();
}

async function removeCampaign(id) {
  const target = typeof id === "string" ? jobById(id) : null;
  if (!target?.id || !api?.removeCampaign) return;
  const label = dashboardKindLabel(target.kind) || "this job";
  if (!confirm(`Remove ${label}?\n\nIf it is still running, it will be stopped.`)) return;
  const result = await api.removeCampaign({ kind: target.kind, id: target.id });
  if (!result.ok) {
    showStatus(result.error, "error");
    return;
  }
  rememberCampaigns(result.campaigns, result.campaign, result.kind || target.kind);
  const kind = target.kind || "campaign";
  const list = Array.isArray(state.jobLists[kind]) ? state.jobLists[kind].filter((item) => String(item?.id) !== String(target.id)) : [];
  state.jobLists[kind] = list;
  if (state.campaigns[kind] && String(state.campaigns[kind].id) === String(target.id)) {
    state.campaigns[kind] = pickPrimary(list);
  }
  if (state.campaign && String(state.campaign.id) === String(target.id)) {
    state.campaign = pickPrimary(list) || pickPrimary(allKnownJobs());
  }
  renderProgress();
  renderDashboard();
  renderJobs();
  applyCampaignToCards(campaignForTab() || state.campaign);
  syncButtons();
  showStatus(`${label} removed.`, "success");
}

async function resumeCampaign(id) {
  if (resumeInFlight) return;
  resumeInFlight = true;
  if (resumeTimer) {
    clearTimeout(resumeTimer);
    resumeTimer = null;
  }
  try {
    const target = typeof id === "string"
      ? (jobById(id) || jobsForTab().find((item) => item.id === id))
      : (autoResumeId
        ? (jobById(autoResumeId) || jobsForTab().find((item) => item.id === autoResumeId))
        : controlJob("resume"));
    const kind = autoResumeKind || target?.kind || tabKind();
    const jobId = typeof id === "string" ? id : (autoResumeId || target?.id);
    const result = await api.resumeCampaign({ kind, id: jobId });
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    rememberCampaigns(result.campaigns, result.campaign, result.kind || kind);
    renderProgress();
    renderDashboard();
    applyCampaignToCards(campaignForTab() || state.campaign);
    syncButtons();
    showStatus("Resuming.", "success");
  } finally {
    resumeInFlight = false;
    autoResumeKind = "";
    autoResumeId = "";
  }
}

function renderSharedFiles() {
  const box = document.getElementById("shared-file-lists");
  if (!box) return;
  box.replaceChildren();
  const lists = Array.isArray(state.contactLists) ? state.contactLists : [];
  if (!lists.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  lists.forEach((list) => {
    const row = el("div", "shared-list-row");
    const noun = list.count === 1 ? "contact" : "contacts";
    row.append(el("span", "", `${list.name} — ${list.count} ${noun}`));
    const remove = button("linkish delete-shared-file", "Remove from list");
    remove.addEventListener("click", () => deleteSharedFile(list.id, list.name || "Shared list", list.count));
    row.append(remove);
    box.append(row);
  });
}

function sharedContactQuery() {
  return String(document.getElementById("shared-contact-search")?.value || "").trim().toLowerCase();
}

function contactFieldText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function truncatedText(className, value) {
  const node = el("span", className);
  const text = contactFieldText(value);
  node.textContent = text;
  if (text) node.title = text;
  return node;
}

function contactListItem(contact, onDelete) {
  const row = el("article", "contact-card");
  const copy = el("div", "contact-card-copy");
  const nameNode = el("strong", "contact-card-name");
  const nameText = contactFieldText(contact.name) || contactFieldText(contact.email);
  nameNode.textContent = nameText;
  if (nameText) nameNode.title = nameText;
  copy.append(nameNode, truncatedText("contact-card-email", contact.email));
  const meta = [contactFieldText(contact.company), contactFieldText(contact.country)].filter(Boolean).join(" · ");
  if (meta) copy.append(truncatedText("contact-card-meta", meta));
  const remove = button("linkish delete-contact", "Delete");
  remove.addEventListener("click", () => onDelete(contact.email));
  row.append(copy, remove);
  return row;
}

function paintContactPreview(preview, rows, shown, noun, onDelete) {
  const filtered = shown.length !== rows.length ? ` · ${shown.length} shown` : "";
  preview.append(el("p", "help contact-list-count", `${rows.length} ${noun}${filtered}`));
  const list = el("div", "contact-list");
  shown.forEach((contact) => list.append(contactListItem(contact, onDelete)));
  preview.append(list);
}

function renderScheduleShared() {
  paintScheduleSource();
  const box = document.getElementById("schedule-file-lists");
  if (box) {
    box.replaceChildren();
    const lists = Array.isArray(state.scheduleContactLists) ? state.scheduleContactLists : [];
    if (!lists.length) box.hidden = true;
    else {
      box.hidden = false;
      lists.forEach((list) => {
        const row = el("div", "shared-list-row");
        const noun = list.count === 1 ? "contact" : "contacts";
        row.append(el("span", "", `${list.name} — ${list.count} ${noun}`));
        const remove = button("linkish delete-shared-file", "Remove from list");
        remove.addEventListener("click", () => deleteSharedFile(list.id, list.name || "Schedule list", list.count, "schedule"));
        row.append(remove);
        box.append(row);
      });
    }
  }
  const preview = document.getElementById("schedule-contacts-preview");
  if (!preview) return;
  preview.replaceChildren();
  const query = String(document.getElementById("schedule-contact-search")?.value || "").trim().toLowerCase();
  const rows = Array.isArray(state.scheduleContacts) ? state.scheduleContacts : [];
  paintCountryFilter("schedule", rows);
  const shown = rows.filter((contact) => {
    if (!contactMatchesCountry(contact, "schedule")) return false;
    if (!query) return true;
    return `${contact.name || ""} ${contact.email || ""} ${contact.company || ""} ${contact.country || ""}`.toLowerCase().includes(query);
  });
  if (!rows.length) {
    preview.append(el("p", "help", "No schedule contacts yet."));
    return;
  }
  if (!shown.length) {
    preview.append(el("p", "help", "No schedule contacts match that search."));
    return;
  }
  const noun = rows.length === 1 ? "schedule contact" : "schedule contacts";
  paintContactPreview(preview, rows, shown, noun, (email) => deleteSharedContact(email, "schedule"));
}

function renderContacts() {
  renderScheduleShared();
  const history = document.getElementById("last-history");
  history.textContent = state.history?.date ? `Last sent: ${state.history.date} — ${state.history.sent}` : "";
  paintClientSummary();
  renderSharedFiles();
  const preview = document.getElementById("contacts-preview");
  if (!preview) return;
  preview.replaceChildren();
  const query = sharedContactQuery();
  paintCountryFilter("shared", state.contacts);
  const shown = state.contacts.filter((contact) => {
    if (!contactMatchesCountry(contact, "shared")) return false;
    if (!query) return true;
    return `${contact.name || ""} ${contact.email || ""} ${contact.company || ""} ${contact.country || ""}`.toLowerCase().includes(query);
  });
  if (!state.contacts.length) {
    preview.append(el("p", "help", "No shared contacts yet."));
  } else if (!shown.length) {
    preview.append(el("p", "help", "No shared contacts match that search."));
  } else {
    const noun = state.contacts.length === 1 ? "shared contact" : "shared contacts";
    paintContactPreview(preview, state.contacts, shown, noun, (email) => deleteSharedContact(email));
  }
  const lists = contactLists();
  if (!lists.length) return;
  preview.append(el("p", "help", "Gmail accounts with their own list"));
  const items = document.createElement("ul");
  items.className = "contact-summary";
  lists.forEach((list) => {
    const noun = list.count === 1 ? "contact" : "contacts";
    const file = list.fileName ? `${list.fileName} · ` : "";
    items.append(el("li", "", `${list.email} — ${file}${list.count} ${noun}`));
  });
  preview.append(items);
}

function contactLists() {
  return Object.entries(state.prefs || {})
    .map(([key, pref]) => ({
      key,
      email: pref?.email || key,
      count: Array.isArray(pref?.contacts) ? pref.contacts.length : 0,
      fileName: pref?.contactFileName || "",
    }))
    .filter((row) => row.count > 0);
}

function browserSource() {
  return state.settings.browserSource === "chrome" ? "chrome" : "morelogin";
}

function isChromeProfile(profile) {
  return profile?.source === "chrome";
}

function profilesForSource() {
  const chromeMode = browserSource() === "chrome";
  return state.profiles.filter((profile) => isChromeProfile(profile) === chromeMode);
}

function hiddenForSource() {
  const chromeMode = browserSource() === "chrome";
  return state.hiddenProfiles.filter((profile) => isChromeProfile(profile) === chromeMode);
}

const MORELOGIN_NOTE = "Groups open into browsers, then Gmail accounts. Each tab keeps its own checks. Hide on a browser removes that browser from this list. Hide on a Gmail removes only that account.";
const CHROME_NOTE = "Chrome profiles on this computer. Open one to use the Gmail signed in there. Each tab keeps its own checks. Hide on a profile removes that profile from this list. Hide on a Gmail removes only that account.";

function applySource() {
  const chromeMode = browserSource() === "chrome";
  document.getElementById("source-morelogin").setAttribute("aria-selected", chromeMode ? "false" : "true");
  document.getElementById("source-chrome").setAttribute("aria-selected", chromeMode ? "true" : "false");
  document.getElementById("morelogin-fields").hidden = chromeMode;
  document.getElementById("brand-tagline").textContent = chromeMode
    ? "Send through the Gmail account signed in to each Chrome profile."
    : "Send through the Gmail account signed in to each MoreLogin browser.";
  document.getElementById("browser-title").textContent = chromeMode ? "Chrome profiles" : "MoreLogin browsers";
  const note = document.getElementById("toolbar-note");
  note.textContent = chromeMode ? CHROME_NOTE : MORELOGIN_NOTE;
  note.title = note.textContent;
}

async function showSource(source) {
  const next = source === "chrome" ? "chrome" : "morelogin";
  if (browserSource() === next || isCampaignRunning() || state.busy) return;
  state.settings.browserSource = next;
  applySource();
  if (!api) {
    renderProfiles();
    return;
  }
  state.loadingProfiles = true;
  state.profiles = [];
  state.hiddenProfiles = [];
  renderProfiles();
  await refreshProfiles();
}

function renderProfiles() {
  const list = document.getElementById("profile-list");
  list.querySelectorAll("details[data-node]").forEach((node) => {
    treeOpen.set(node.dataset.node, node.open);
  });
  list.querySelectorAll(".profile-node[data-node]").forEach((node) => {
    treeOpen.set(node.dataset.node, node.classList.contains("is-open"));
  });
  list.replaceChildren();
  applySource();
  const profiles = profilesForSource();
  const hidden = hiddenForSource();
  const hiddenCount = hidden.length;
  const chromeMode = browserSource() === "chrome";

  if (state.loadingProfiles) {
    list.append(el("p", "help", "Loading profiles."));
  } else if (!profiles.length && !hiddenCount) {
    list.append(el("p", "help", chromeMode
      ? "No Chrome profiles yet. Sign in to Gmail in Chrome, then click Refresh."
      : "No profiles yet. Open MoreLogin and sign in, then click Refresh."));
  } else if (!profiles.length) {
    list.append(el("p", "help", "Every profile is hidden in this app. Show one below to use it again."));
  } else if (chromeMode) {
    profiles.forEach((profile) => list.append(renderProfile(profile)));
  } else {
    groupedProfiles(profiles).forEach(([groupName, group]) => {
      list.append(renderGroup(groupName, group));
    });
  }
  if (hiddenCount) list.append(renderHidden(hidden));
  const hiddenGmail = hiddenGmailEntries();
  if (hiddenGmail.length) list.append(renderHiddenGmail(hiddenGmail));
  fillStatusPick();
  syncShowSelectedButton();
  updateSelectedSummary();
  applySearch();
  applyCampaignToCards(campaignForTab());
  state.peerLockKey = peerLockSignature();
  setRowsLocked(Boolean(state.busy));
}

function groupedProfiles(profiles) {
  const groups = new Map();
  profiles.forEach((profile) => {
    const name = profile.groupName || "Ungrouped";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(profile);
  });
  return [...groups.entries()].sort((a, b) => {
    if (a[0] === "Ungrouped") return 1;
    if (b[0] === "Ungrouped") return -1;
    return a[0].localeCompare(b[0]);
  });
}

function disclosure(className, nodeKey, fallbackOpen) {
  const node = document.createElement("details");
  node.className = className;
  node.dataset.node = nodeKey;
  node.open = treeOpen.has(nodeKey) ? treeOpen.get(nodeKey) : fallbackOpen;
  node.addEventListener("toggle", () => {
    treeOpen.set(nodeKey, node.open);
  });
  return node;
}

function renderGroup(groupName, profiles) {
  const group = disclosure("tree-group", `group:${groupName}`, true);
  const summary = document.createElement("summary");
  summary.append(el("span", "twisty", ""));
  const openCount = profiles.filter((profile) => profile.running).length;
  summary.append(el("span", "group-label", `${groupName} · ${profiles.length} browsers, ${openCount} open`));
  group.append(summary);
  profiles.forEach((profile) => group.append(renderProfile(profile)));
  return group;
}

function gmailAccountsOf(profile) {
  return profile.gmailAccounts?.length ? profile.gmailAccounts : [{ index: 0, email: "", name: "" }];
}

function visibleGmailAccounts(profile) {
  return gmailAccountsOf(profile).filter((account) => !prefFor(profile, account).hidden);
}

function gmailSummary(profile) {
  const accounts = gmailAccountsOf(profile);
  const visible = visibleGmailAccounts(profile);
  const hiddenCount = accounts.length - visible.length;
  const emails = visible.map((account) => account.email).filter(Boolean);
  const hiddenNote = hiddenCount ? `${hiddenCount} hidden` : "";
  if (!emails.length && !hiddenCount) return "Gmail not read yet";
  if (!emails.length) return hiddenNote;
  const listed = `${emails.length} Gmail account${emails.length === 1 ? "" : "s"} · ${emails.join(", ")}`;
  return hiddenNote ? `${listed} · ${hiddenNote}` : listed;
}

function renderProfile(profile) {
  const accounts = visibleGmailAccounts(profile);
  const emails = gmailAccountsOf(profile).map((account) => `${account.email} ${account.name || ""} ${statusFor(account.email)}`).join(" ");
  const nodeKey = `profile:${profile.envId}`;
  const node = el("div", "profile-node");
  node.dataset.node = nodeKey;
  node.dataset.search = `${profile.envName} ${profile.groupName || ""} ${profile.uniqueId ?? ""} ${emails}`.toLowerCase();
  const expanded = treeOpen.has(nodeKey) ? treeOpen.get(nodeKey) : Boolean(profile.running);
  if (expanded) node.classList.add("is-open");

  const head = el("div", "profile-head");
  const twisty = button("twisty-btn", "");
  twisty.append(el("span", "twisty", ""));
  twisty.setAttribute("aria-label", expanded ? `Collapse ${profile.envName}` : `Expand ${profile.envName}`);
  const master = document.createElement("input");
  master.type = "checkbox";
  master.className = "profile-select";
  const blocked = profileBlocked(profile.envId);
  const chosen = accounts.filter((account) => prefFor(profile, account).selected).length;
  master.checked = !blocked && chosen === accounts.length && accounts.length > 0;
  master.indeterminate = !blocked && chosen > 0 && chosen < accounts.length;
  master.dataset.empty = accounts.length ? "0" : "1";
  master.dataset.peerBusy = blocked ? "1" : "";
  master.disabled = blocked;
  master.title = blocked ? profileBlockTitle(profile.envId) : "";
  master.setAttribute("aria-label", `Select every Gmail in ${profile.envName}`);
  if (blocked) node.classList.add("is-peer-busy");
  const text = el("div", "profile-text");
  const title = el("div", "profile-title");
  title.append(document.createTextNode(profile.envName));
  if (profile.uniqueId != null) title.append(el("span", "help profile-serial", ` #${profile.uniqueId}`));
  text.append(title, el("div", "profile-meta", gmailSummary(profile)));
  const followupDates = profileFollowupDates(profile, accounts, blocked);
  const hide = button("linkish hide-profile", "Hide");
  hide.dataset.envId = profile.envId;
  hide.title = profile.source === "chrome"
    ? "Remove this profile from the list. It stays in Chrome."
    : "Remove this browser from the list. It stays in MoreLogin.";
  head.append(twisty, master, text, followupDates, el("span", profile.running ? "pill open" : "pill", profile.running ? "Open" : "Closed"), hide);

  const branch = el("div", "gmail-branch");
  branch.hidden = !expanded;
  if (accounts.length) accounts.forEach((account) => branch.append(renderGmailRow(profile, account)));
  else branch.append(el("p", "help gmail-empty", "Every Gmail in this browser is hidden."));
  twisty.addEventListener("click", () => setProfileExpanded(node, branch.hidden));
  text.addEventListener("click", () => twisty.click());
  node.append(head, branch);
  return node;
}

function sharedAccountDate(accounts, profile, field) {
  const values = accounts.map((account) => {
    const pref = prefFor(profile, account);
    return field === "to"
      ? String(pref.followupTo || "").trim()
      : String(pref.followupFrom || pref.followupDate || "").trim();
  });
  if (!values.length || values.some((value) => value !== values[0])) return "";
  return values[0];
}

function profileFollowupDates(profile, accounts, blocked) {
  const line = el("div", "profile-followup-dates");
  line.hidden = currentTab() !== "followup" || !accounts.length;
  line.append(el("span", "followup-date-caption", "Sent"));
  const from = document.createElement("input");
  from.type = "date";
  from.className = "profile-followup-from";
  from.value = sharedAccountDate(accounts, profile, "from");
  from.disabled = blocked;
  from.title = `Sets the sent start date on every Gmail in ${profile.envName}.`;
  from.setAttribute("aria-label", `Sent from for every Gmail in ${profile.envName}`);
  const to = document.createElement("input");
  to.type = "date";
  to.className = "profile-followup-to";
  to.value = sharedAccountDate(accounts, profile, "to");
  to.disabled = blocked;
  to.title = `Sets the sent end date on every Gmail in ${profile.envName}. Leave empty to use only the start date.`;
  to.setAttribute("aria-label", `Sent to for every Gmail in ${profile.envName}`);
  line.append(from, el("span", "followup-date-sep", "to"), to);
  return line;
}

function applyProfileFollowupDates(node, which) {
  if (!node) return;
  const source = node.querySelector(which === "to" ? ".profile-followup-to" : ".profile-followup-from");
  if (!source || source.disabled) return;
  const value = String(source.value || "").trim();
  node.querySelectorAll(".gmail-row").forEach((row) => {
    const field = row.querySelector(which === "to" ? ".followup-to" : ".followup-from");
    if (!field || field.value === value) return;
    field.value = value;
    rememberRow(row);
  });
  const envId = String(node.dataset.node || "").replace(/^profile:/, "");
  const profile = state.profiles.find((item) => item.envId === envId);
  if (!profile) return;
  let hiddenChanged = false;
  gmailAccountsOf(profile).forEach((account) => {
    const pref = prefFor(profile, account);
    if (!pref.hidden) return;
    const prior = state.prefs[pref.key] || {};
    const current = which === "to"
      ? String(prior.followupTo || "").trim()
      : String(prior.followupFrom || prior.followupDate || "").trim();
    if (current === value) return;
    const base = {
      ...prior,
      key: pref.key,
      envId,
      envName: profile.envName,
      gmailIndex: account.index,
      email: prior.email || account.email || "",
    };
    state.prefs[pref.key] = which === "to"
      ? { ...base, followupTo: value }
      : { ...base, followupFrom: value, followupDate: value };
    hiddenChanged = true;
  });
  if (hiddenChanged) schedulePrefsSave();
}

function syncProfileFollowupDates(node) {
  if (!node) return;
  const froms = [...node.querySelectorAll(".gmail-row .followup-from")].map((input) => input.value);
  const tos = [...node.querySelectorAll(".gmail-row .followup-to")].map((input) => input.value);
  const from = node.querySelector(".profile-followup-from");
  const to = node.querySelector(".profile-followup-to");
  if (from && document.activeElement !== from) {
    from.value = froms.length && froms.every((value) => value === froms[0]) ? froms[0] : "";
  }
  if (to && document.activeElement !== to) {
    to.value = tos.length && tos.every((value) => value === tos[0]) ? tos[0] : "";
  }
}

function renderHidden(hiddenProfiles) {
  const hidden = hiddenProfiles || hiddenForSource();
  const group = disclosure("tree-group hidden-group", "hidden-bin", false);
  const summary = document.createElement("summary");
  summary.append(el("span", "twisty", ""));
  summary.append(el("span", "group-label", `Hidden in this app · ${hidden.length}`));
  group.append(summary);
  hidden.forEach((profile) => {
    const row = el("div", "hidden-row");
    const label = el("span", "profile-title", profile.envName);
    const meta = [profile.uniqueId != null ? `#${profile.uniqueId}` : "", profile.groupName || "", profile.running ? "Open" : "Closed"]
      .filter(Boolean)
      .join(" · ");
    const show = button("linkish show-profile", "Show");
    show.dataset.envId = profile.envId;
    row.append(label, el("span", "help", meta), show);
    row.dataset.search = `${profile.envName} ${profile.groupName || ""} ${profile.uniqueId ?? ""}`.toLowerCase();
    group.append(row);
  });
  return group;
}

function hiddenGmailEntries() {
  const entries = [];
  profilesForSource().forEach((profile) => {
    gmailAccountsOf(profile).forEach((account) => {
      const pref = prefFor(profile, account);
      if (!pref.hidden) return;
      entries.push({ profile, account, pref });
    });
  });
  return entries;
}

function renderHiddenGmail(entries) {
  const group = disclosure("tree-group hidden-group hidden-gmail-group", "hidden-gmail", false);
  const summary = document.createElement("summary");
  summary.append(el("span", "twisty", ""));
  summary.append(el("span", "group-label", `Hidden Gmail accounts · ${entries.length}`));
  group.append(summary);
  entries.forEach(({ profile, account, pref }) => {
    const row = el("div", "hidden-row");
    const who = account.email || pref.email || `Gmail ${account.index}`;
    const show = button("linkish show-gmail", "Show");
    show.dataset.accountKey = pref.key;
    show.title = "Show this Gmail in the list again.";
    row.append(el("span", "profile-title", who), el("span", "help", profile.envName), show);
    row.dataset.search = `${who} ${account.name || ""} ${profile.envName}`.toLowerCase();
    group.append(row);
  });
  return group;
}

function renderGmailRow(profile, account) {
  const pref = prefFor(profile, account);
  const blocked = profileBlocked(profile.envId);
  const row = el("div", `gmail-row${pref.selected && !blocked ? " is-selected" : ""}${blocked ? " is-peer-busy" : ""}${showsSendRecord() ? " is-record" : ""}`);
  row.dataset.accountKey = pref.key;
  row.dataset.envId = profile.envId;
  row.dataset.envName = profile.envName;
  row.dataset.gmailIndex = String(account.index);
  row.dataset.email = account.email || pref.email || "";
  row.dataset.peerBusy = blocked ? "1" : "";
  row.dataset.cvPath = pref.cvPath || "";
  row.dataset.cvName = pref.cvName || "";

  const line = el("div", "account-line");
  const main = el("label", "account-main");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "account-select";
  checkbox.checked = Boolean(pref.selected) && !blocked;
  checkbox.disabled = blocked;
  checkbox.title = blocked ? profileBlockTitle(profile.envId) : "";
  const copy = el("span", "account-identity");
  copy.append(el("span", "account-email", account.email || "Gmail not read yet"));
  if (account.name) copy.append(el("span", "account-name", account.name));
  const recordTab = showsSendRecord();
  const badge = el("span", "badge", String(account.index));
  if (recordTab) {
    const open = button("analyse-open send-log-open", "");
    open.append(copy);
    open.title = "Show the send record for this Gmail";
    main.append(checkbox, badge);
    line.append(main, open);
  } else {
    main.append(checkbox, badge, copy);
    line.append(main);
  }
  const status = el("div", "account-status");
  const today = el("span", "today-sent", todaySentLabel(pref.key));
  const sent = el("span", "campaign-sent", "");
  status.append(today, sent);
  const hideAccount = button("linkish hide-gmail", "Hide");
  hideAccount.title = "Hide this Gmail from the list. It stays signed in.";
  const removeFromSend = button("linkish remove-from-send", "Remove");
  removeFromSend.hidden = true;
  removeFromSend.title = "Take this Gmail out of the send that is running.";
  line.append(status, renderStatusSelect(account.email), removeFromSend, hideAccount);

  const tools = el("div", "account-tools");
  const senderLabel = el("label", "", "First name");
  const sender = document.createElement("input");
  sender.type = "text";
  sender.className = "sender";
  sender.value = senderFor(pref, account);
  sender.placeholder = "First name";
  senderLabel.append(sender);
  const countryLabel = el("label", "", "Country");
  const country = document.createElement("input");
  country.type = "text";
  country.className = "country";
  country.value = String(pref.country || "").trim();
  country.placeholder = "Country";
  country.maxLength = 80;
  country.title = "Used as [Country] in email templates for this Gmail.";
  countryLabel.append(country);
  const priceLabel = el("label", "", "Price");
  const price = document.createElement("input");
  price.type = "number";
  price.className = "price";
  price.min = "1";
  price.step = "any";
  price.value = String(pref.price || 3000);
  price.title = "Used as [price] in contact and schedule emails for this Gmail.";
  priceLabel.append(price);
  const priceUnitLabel = el("label", "", "Unit");
  const priceUnit = document.createElement("select");
  priceUnit.className = "price-unit";
  priceUnit.append(new Option("USD", "USD"), new Option("EUR", "EUR"));
  priceUnit.value = pref.priceUnit === "EUR" ? "EUR" : "USD";
  priceUnit.title = "Used as [price_unit] in contact and schedule emails for this Gmail.";
  priceUnitLabel.append(priceUnit);
  const limitLabel = el("label", "", "Max");
  const limit = document.createElement("input");
  limit.type = "number";
  limit.min = "1";
  limit.className = "limit";
  const tabLimit = LIMIT_TABS.includes(currentTab())
    ? limitForTab(pref, currentTab(), state.settings.defaultLimit || 20)
    : (positiveLimit(pref.limit) || positiveLimit(state.settings.defaultLimit) || 20);
  limit.value = String(tabLimit);
  limit.title = currentTab() === "contacts"
    ? "Max clients this Gmail may send today"
    : "Max emails";
  limitLabel.append(limit);
  if (currentTab() === "schedule") limitLabel.hidden = true;
  const cvLine = el("div", "cv-line");
  const pick = button("secondary pick-cv", "CV");
  pick.title = "Choose the CV for this email address";
  cvLine.append(pick);
  cvLine.append(el("span", "cv-name", pref.cvName || "No CV"));
  const remove = button("linkish remove-cv", "Remove");
  remove.hidden = !pref.cvPath;
  cvLine.append(remove);
  const contactLine = el("div", "contact-line");
  const importList = button("secondary import-contacts-account", "Import list");
  importList.title = "Import a contact list for this Gmail. Without one, it sends the shared list.";
  contactLine.append(importList);
  const contactName = el("span", "contact-name", contactLabel(pref));
  const contactCount = Array.isArray(pref.contacts) ? pref.contacts.length : 0;
  contactName.title = contactCount
    ? pref.contacts.slice(0, 3).map((item) => item.email).join(", ")
    : "This Gmail sends the shared contact list.";
  contactLine.append(contactName);
  const clearList = button("linkish clear-contacts-account", "Clear");
  clearList.hidden = contactCount === 0;
  contactLine.append(clearList);
  const scheduleLine = el("label", "schedule-line");
  const scheduleBox = document.createElement("input");
  scheduleBox.type = "checkbox";
  scheduleBox.className = "use-send-time";
  scheduleBox.checked = Boolean(pref.scheduleSend);
  scheduleBox.title = "Show a send time for this Gmail. The time is required.";
  const sendAt = document.createElement("input");
  sendAt.type = "datetime-local";
  sendAt.className = "send-at";
  sendAt.value = toDatetimeLocal(pref.sendAt);
  sendAt.hidden = !scheduleBox.checked;
  sendAt.title = "Required while Send at a time is checked. This Gmail waits until then, and its controls lock while sending.";
  scheduleLine.append(scheduleBox, document.createTextNode("Send at a time"), sendAt);
  const followupLine = el("div", "followup-date-line");
  followupLine.append(el("span", "followup-date-caption", "Sent"));
  const followupFrom = document.createElement("input");
  followupFrom.type = "date";
  followupFrom.className = "followup-from";
  followupFrom.value = pref.followupFrom || pref.followupDate || "";
  followupFrom.title = "Start of the sent period for this Gmail. Overrides the Follow-up tab.";
  followupFrom.setAttribute("aria-label", "Sent from");
  const followupTo = document.createElement("input");
  followupTo.type = "date";
  followupTo.className = "followup-to";
  followupTo.value = pref.followupTo || "";
  followupTo.title = "End of the sent period for this Gmail. Leave empty to use only the start date.";
  followupTo.setAttribute("aria-label", "Sent to");
  followupLine.append(followupFrom, el("span", "followup-date-sep", "to"), followupTo);
  const followupTab = currentTab() === "followup";
  const extrasHidden = hidesAccountExtras();
  followupLine.hidden = !followupTab;
  const priceHidden = currentTab() !== "contacts" && currentTab() !== "schedule";
  priceLabel.hidden = priceHidden;
  priceUnitLabel.hidden = priceHidden;
  limitLabel.hidden = currentTab() === "peer";
  cvLine.hidden = extrasHidden;
  contactLine.hidden = extrasHidden;
  scheduleLine.hidden = extrasHidden;
  tools.append(senderLabel, countryLabel, priceLabel, priceUnitLabel, limitLabel, cvLine, contactLine, scheduleLine, followupLine);
  row.append(line, tools);
  return row;
}

function firstPersonalName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (!name) return "";
  return name.split(" ")[0].slice(0, 80);
}

function senderNameKey(email, name) {
  const mail = String(email || "").trim().toLowerCase();
  const first = firstPersonalName(name);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || !first || first.includes("@")) return "";
  return `${mail}-${first}`;
}

function storedSenderName(email, detectedName) {
  const book = state.senderNames || {};
  const exact = book[senderNameKey(email, detectedName)];
  if (exact) return exact;
  const mail = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return "";
  const matches = Object.entries(book).filter(([key]) => key.startsWith(`${mail}-`));
  return matches.length === 1 ? matches[0][1] : "";
}

function senderFor(pref, account) {
  const saved = String(pref.senderName || "").trim();
  const full = String(account.name || "").trim();
  const stored = storedSenderName(account.email, full || saved);
  if (stored) return stored;
  const first = firstPersonalName(full);
  if (!saved || (full && saved.toLowerCase() === full.toLowerCase())) return first;
  return saved;
}

function jobHoldLabel(kind) {
  if (kind === "peer-warmup") return "Gmail warm-up";
  if (kind === "peer-delete") return "Delete emails";
  if (kind === "warmup") return "Business warm-up";
  if (kind === "followup") return "Follow-up";
  if (kind === "analyse") return "Analyse";
  if (kind === "schedule") return "Schedule";
  if (kind === "campaign") return "Contacts";
  return "another job";
}

function profilesBusyElsewhere() {
  const holders = new Map();
  for (const kind of ["campaign", "schedule", "warmup", "peer-warmup", "peer-delete", "followup", "analyse"]) {
    for (const campaign of jobsOfKind(kind)) {
      const status = String(campaign?.status || "");
      // Paused/error jobs leave Gmails free to select and edit.
      if (!isActiveStatus(status)) continue;
      for (const account of campaign.accounts || []) {
        const id = String(account?.envId || "");
        if (id && !holders.has(id)) holders.set(id, campaign.kind || kind);
      }
    }
  }
  return holders;
}

function profileBlocked(envId) {
  return profilesBusyElsewhere().has(String(envId || ""));
}

function profileBlockTitle(envId) {
  const kind = profilesBusyElsewhere().get(String(envId || ""));
  return kind ? `This profile is in ${jobHoldLabel(kind)}.` : "";
}

function peerLockSignature() {
  return [...profilesBusyElsewhere().keys()].sort().join("|");
}

function currentTab() {
  if (state.tab === "dashboard") return "contacts";
  if (state.tab === "peer" || state.tab === "contacts" || state.tab === "followup" || state.tab === "schedule") return state.tab;
  return "warmup";
}

function hidesAccountExtras() {
  const tab = currentTab();
  return tab === "warmup" || tab === "peer" || tab === "followup";
}

function tabName(tab = currentTab()) {
  if (tab === "peer") return "Gmail";
  if (tab === "followup") return "Follow-up";
  if (tab === "contacts") return "Contacts";
  if (tab === "schedule") return "Schedule";
  return "Business";
}

const LIMIT_TABS = ["warmup", "contacts", "followup", "schedule"];

function positiveLimit(value) {
  const number = Number.parseInt(value, 10);
  return number >= 1 ? number : 0;
}

function limitBook(pref, fallback) {
  const legacy = positiveLimit(pref?.limit);
  const base = legacy || positiveLimit(fallback) || 20;
  const saved = pref?.limitByTab && typeof pref.limitByTab === "object" ? pref.limitByTab : {};
  const book = {};
  for (const tab of LIMIT_TABS) book[tab] = positiveLimit(saved[tab]) || base;
  return book;
}

function limitForTab(pref, tab, fallback) {
  if (!LIMIT_TABS.includes(tab)) return positiveLimit(fallback) || 20;
  return limitBook(pref, fallback)[tab];
}

function toolbarLimit(tab = currentTab()) {
  const fallback = positiveLimit(state.settings.defaultLimit) || 20;
  if (!LIMIT_TABS.includes(tab)) return fallback;
  const book = state.settings.limitByTab;
  return (book && positiveLimit(book[tab])) || fallback;
}

function syncLimitChrome() {
  const peer = currentTab() === "peer" || currentTab() === "schedule";
  const label = document.getElementById("default-limit-label");
  const button = document.getElementById("apply-limit");
  if (label) label.hidden = peer;
  if (button) button.hidden = peer;
  const input = document.getElementById("default-limit");
  if (input && !peer && document.activeElement !== input) input.value = String(toolbarLimit());
}

function selectionMap(saved) {
  const prior = saved?.selectedByTab && typeof saved.selectedByTab === "object" ? saved.selectedByTab : null;
  const fallback = Boolean(saved?.selected);
  const value = (tab) => (prior && Object.prototype.hasOwnProperty.call(prior, tab) ? Boolean(prior[tab]) : fallback);
  return {
    warmup: value("warmup"),
    peer: value("peer"),
    contacts: value("contacts"),
    followup: value("followup"),
    analyse: value("analyse"),
    schedule: value("schedule"),
  };
}

function cvEmailKey(email) {
  const mail = String(email || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) ? mail : "";
}

function priceForAccount(account, saved, own, fallback) {
  const source = own ? saved : (account?.index === 0 ? fallback : null);
  const amount = Number(String(source?.price ?? "").replace(/,/g, ""));
  return Number.isFinite(amount) && amount > 0 ? amount : 3000;
}

function priceUnitForAccount(account, saved, own, fallback) {
  const source = own ? saved : (account?.index === 0 ? fallback : null);
  return String(source?.priceUnit || "").trim().toUpperCase() === "EUR" ? "EUR" : "USD";
}

function countryForAccount(account, saved, own, fallback) {
  const email = cvEmailKey(account?.email || saved?.email);
  const fromBook = email ? String(state.countries?.[email] || "").trim() : "";
  if (fromBook) return fromBook.slice(0, 80);
  if (own) return String(saved?.country || "").trim().slice(0, 80);
  return account?.index === 0 ? String(fallback?.country || "").trim().slice(0, 80) : "";
}

function cvRecord(account, saved) {
  const email = cvEmailKey(account?.email || saved?.email);
  const book = state.cvs && typeof state.cvs === "object" ? state.cvs : {};
  const stored = email ? book[email] : null;
  if (stored?.cvPath) return { cvPath: stored.cvPath, cvName: stored.cvName || "" };
  const slotEmail = cvEmailKey(saved?.email);
  const slotPath = String(saved?.cvPath || "").trim();
  if (!slotPath || (slotEmail && email && slotEmail !== email)) return { cvPath: "", cvName: "" };
  return { cvPath: slotPath, cvName: String(saved?.cvName || "").trim() };
}

function writeCvForEmail(email, cvPath, cvName) {
  const key = cvEmailKey(email);
  if (!key) return;
  const file = String(cvPath || "").trim();
  const name = file ? String(cvName || "").trim() : "";
  if (!state.cvs || typeof state.cvs !== "object") state.cvs = {};
  if (file) state.cvs[key] = { cvPath: file, cvName: name };
  else delete state.cvs[key];
  for (const pref of Object.values(state.prefs || {})) {
    if (!pref || cvEmailKey(pref.email) !== key) continue;
    pref.cvPath = file;
    pref.cvName = name;
  }
  document.querySelectorAll(".gmail-row").forEach((row) => {
    if (cvEmailKey(row.dataset.email) !== key) return;
    row.dataset.cvPath = file;
    row.dataset.cvName = name;
    const label = row.querySelector(".cv-name");
    if (label) label.textContent = name || "No CV";
    const remove = row.querySelector(".remove-cv");
    if (remove) remove.hidden = !file;
  });
}

function prefFor(profile, account) {
  const key = `${profile.envId}:${account.index}`;
  const saved = state.prefs[key] || {};
  const fallback = state.prefs[`${profile.envId}:0`] || {};
  const own = Boolean(state.prefs[key]);
  const selectionSource = own ? saved : (account.index === 0 ? fallback : null);
  const cv = cvRecord(account, saved);
  return {
    key,
    selected: selectionSource ? selectionMap(selectionSource)[currentTab()] : false,
    selectedByTab: selectionMap(selectionSource || {}),
    senderName: own ? (saved.senderName || "") : (account.index === 0 ? (fallback.senderName || "") : ""),
    country: countryForAccount(account, saved, own, fallback),
    price: priceForAccount(account, saved, own, fallback),
    priceUnit: priceUnitForAccount(account, saved, own, fallback),
    limit: limitForTab(own ? saved : fallback, currentTab(), state.settings.defaultLimit || 20),
    limitByTab: limitBook(own ? saved : fallback, state.settings.defaultLimit || 20),
    cvPath: cv.cvPath,
    cvName: cv.cvName,
    contacts: Array.isArray(saved.contacts) ? saved.contacts : [],
    contactFileName: saved.contactFileName || "",
    scheduleSend: own
      ? (Object.prototype.hasOwnProperty.call(saved, "scheduleSend") ? Boolean(saved.scheduleSend) : Number(saved.sendAt) > 0)
      : false,
    sendAt: Number(saved.sendAt) || 0,
    gmailSchedule: own ? Boolean(saved.gmailSchedule) : false,
    gmailScheduleDate: own ? String(saved.gmailScheduleDate || "").trim() : "",
    gmailScheduleTime: own ? String(saved.gmailScheduleTime || "").trim() : "",
    gmailScheduleEndDate: own ? String(saved.gmailScheduleEndDate || "").trim() : "",
    gmailScheduleEndTime: own ? String(saved.gmailScheduleEndTime || "").trim() : "",
    gmailScheduleGapMinutes: own ? (Number(saved.gmailScheduleGapMinutes) || 5) : 5,
    followupDate: own ? String(saved.followupDate || saved.followupFrom || "").trim() : (account.index === 0 ? String(fallback.followupDate || fallback.followupFrom || "").trim() : ""),
    followupFrom: own ? String(saved.followupFrom || saved.followupDate || "").trim() : (account.index === 0 ? String(fallback.followupFrom || fallback.followupDate || "").trim() : ""),
    followupTo: own ? String(saved.followupTo || "").trim() : (account.index === 0 ? String(fallback.followupTo || "").trim() : ""),
    email: saved.email || account.email || "",
    hidden: own ? Boolean(saved.hidden) : false,
  };
}

function contactLabel(pref) {
  const count = Array.isArray(pref?.contacts) ? pref.contacts.length : 0;
  if (!count) return "Uses shared list";
  const noun = count === 1 ? "contact" : "contacts";
  const file = pref.contactFileName ? `${pref.contactFileName} · ` : "";
  return `${file}${count} ${noun}`;
}

function paintAccountContacts(row) {
  const pref = state.prefs[row.dataset.accountKey] || {};
  const count = Array.isArray(pref.contacts) ? pref.contacts.length : 0;
  const name = row.querySelector(".contact-name");
  if (name) {
    name.textContent = contactLabel(pref);
    name.title = count
      ? pref.contacts.slice(0, 3).map((item) => item.email).join(", ")
      : "This Gmail sends the shared contact list.";
  }
  const clear = row.querySelector(".clear-contacts-account");
  if (clear) clear.hidden = count === 0;
}

function parseLocalDateTime(value) {
  const text = String(value || "").trim();
  if (!text) return 0;
  const time = new Date(text).getTime();
  return Number.isFinite(time) ? time : 0;
}

function toDatetimeLocal(ms) {
  const date = new Date(Number(ms));
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return "";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const STATUS_ORDER = ["Active", "Warming up", "Paused", "Blocked"];

function statusFor(email) {
  return state.gmailStatus[String(email || "").trim().toLowerCase()] || "";
}

function statusChoices(map) {
  const found = new Set(Object.values(map || {}).map((status) => String(status || "").trim()).filter(Boolean));
  const ordered = STATUS_ORDER.filter((status) => found.has(status));
  const extra = [...found].filter((status) => !STATUS_ORDER.includes(status)).sort((a, b) => a.localeCompare(b));
  return [...ordered, ...extra];
}

function statusClass(status) {
  const key = String(status || "").toLowerCase();
  if (key === "active") return "is-active-status";
  if (key === "warming up") return "is-warming";
  if (key === "paused") return "is-paused";
  if (key === "blocked") return "is-blocked";
  return "";
}

function paintStatusSelect(select) {
  select.classList.remove("is-active-status", "is-warming", "is-paused", "is-blocked");
  const extra = statusClass(select.value);
  if (extra) select.classList.add(extra);
}

function renderStatusSelect(email) {
  const select = document.createElement("select");
  select.className = "status-select";
  select.title = "Status for this Gmail. This choice is kept when you reopen the app.";
  const current = statusFor(email);
  const choices = [...STATUS_ORDER];
  statusChoices(state.gmailStatus).forEach((status) => {
    if (!choices.includes(status)) choices.push(status);
  });
  if (current && !choices.includes(current)) choices.push(current);
  select.append(new Option("No status", ""));
  choices.forEach((status) => select.append(new Option(status, status)));
  select.value = current;
  select.disabled = !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
  paintStatusSelect(select);
  return select;
}

function fillStatusPick() {
  const select = document.getElementById("status-pick");
  if (!select) return;
  const choices = statusChoices(state.gmailStatus);
  select.replaceChildren(new Option("Choose", ""));
  choices.forEach((status) => select.append(new Option(status, status)));
  select.value = "";
}

function revealGmailRow(row) {
  const card = row.closest(".profile-node");
  const branch = row.closest(".gmail-branch");
  if (branch) branch.hidden = false;
  if (card) {
    card.classList.add("is-open");
    if (card.dataset.node) treeOpen.set(card.dataset.node, true);
  }
  let node = row.parentElement;
  while (node) {
    if (node.tagName === "DETAILS") {
      node.open = true;
      if (node.dataset.node) treeOpen.set(node.dataset.node, true);
    }
    node = node.parentElement;
  }
}

function selectByStatus(status) {
  let count = 0;
  document.querySelectorAll(".profile-node").forEach((card) => {
    card.querySelectorAll(".gmail-row").forEach((row) => {
      const email = (row.dataset.email || "").trim().toLowerCase();
      const match = Boolean(email) && state.gmailStatus[email] === status;
      const box = row.querySelector(".account-select");
      box.checked = match;
      row.classList.toggle("is-selected", match);
      if (match) {
        count += 1;
        revealGmailRow(row);
      }
      rememberRow(row);
    });
    syncProfileCheckbox(card);
  });
  document.getElementById("status-pick").value = "";
  refreshSelectionChrome();
  const noun = count === 1 ? "Gmail account" : "Gmail accounts";
  showStatus(
    count ? `Selected ${count} ${noun} marked ${status} for ${tabName()}.` : `No Gmail accounts are marked ${status}.`,
    count ? "success" : "error"
  );
}

function onProfileEdit(event) {
  if (event.target.classList.contains("status-select")) {
    if (event.type !== "change") return;
    const row = event.target.closest(".gmail-row");
    if (!row) return;
    const email = (row.dataset.email || "").trim().toLowerCase();
    const status = event.target.value;
    if (email) {
      if (status) state.gmailStatus[email] = status;
      else delete state.gmailStatus[email];
    }
    paintStatusSelect(event.target);
    fillStatusPick();
    if (api && email) {
      api.saveGmailStatus({ email, status }).then((result) => {
        if (!result?.ok) {
          showStatus(result?.error || "Could not save that status.", "error");
          return;
        }
        if (result.gmailStatus) state.gmailStatus = result.gmailStatus;
      }).catch((error) => showStatus(error.message, "error"));
    }
    return;
  }
  if (event.target.classList.contains("profile-select")) {
    if (event.target.dataset.peerBusy === "1") return;
    const node = event.target.closest(".profile-node");
    node.querySelectorAll(".gmail-row").forEach((row) => {
      if (row.dataset.peerBusy === "1") return;
      const box = row.querySelector(".account-select");
      box.checked = event.target.checked;
      row.classList.toggle("is-selected", event.target.checked);
      rememberRow(row);
    });
    event.target.indeterminate = false;
    refreshSelectionChrome();
    return;
  }
  if (event.target.classList.contains("profile-followup-from") || event.target.classList.contains("profile-followup-to")) {
    applyProfileFollowupDates(
      event.target.closest(".profile-node"),
      event.target.classList.contains("profile-followup-to") ? "to" : "from"
    );
    return;
  }
  const row = event.target.closest(".gmail-row");
  if (!row) return;
  if (event.target.classList.contains("account-select")) {
    if (row.dataset.peerBusy === "1") return;
    row.classList.toggle("is-selected", event.target.checked);
    syncProfileCheckbox(row.closest(".profile-node"));
  }
  if (event.target.classList.contains("use-send-time")) {
    const field = row.querySelector(".send-at");
    if (field) field.hidden = !event.target.checked;
  }
  rememberRow(row);
  if (event.target.classList.contains("followup-from") || event.target.classList.contains("followup-to")) {
    syncProfileFollowupDates(row.closest(".profile-node"));
  }
  if (event.target.classList.contains("account-select")) {
    refreshSelectionChrome();
  }
}

function syncProfileCheckbox(node) {
  if (!node) return;
  const boxes = [...node.querySelectorAll(".account-select")];
  const selected = boxes.filter((box) => box.checked).length;
  const master = node.querySelector(".profile-select");
  if (!master) return;
  master.checked = boxes.length > 0 && selected === boxes.length;
  master.indeterminate = selected > 0 && selected < boxes.length;
}

function onProfileClick(event) {
  const control = event.target.closest("button");
  if (!control) return;
  if (control.classList.contains("send-log-open")) {
    event.preventDefault();
    event.stopPropagation();
    openSendLog(control.closest(".gmail-row"));
    return;
  }
  if (control.classList.contains("remove-from-send")) {
    event.preventDefault();
    event.stopPropagation();
    removeGmailFromSend(control.closest(".gmail-row"));
    return;
  }
  if (control.classList.contains("hide-profile") || control.classList.contains("show-profile") || control.classList.contains("hide-gmail") || control.classList.contains("show-gmail")) {
    event.preventDefault();
    event.stopPropagation();
    if (control.classList.contains("hide-profile")) hideProfile(control.dataset.envId);
    else if (control.classList.contains("show-profile")) restoreProfile(control.dataset.envId);
    else if (control.classList.contains("hide-gmail")) hideGmail(control.closest(".gmail-row"));
    else showGmail(control.dataset.accountKey);
    return;
  }
  const row = control.closest(".gmail-row");
  if (!row) return;
  if (control.classList.contains("pick-cv")) pickCv(row);
  if (control.classList.contains("remove-cv")) removeCv(row);
  if (control.classList.contains("import-contacts-account")) importAccountContacts(row);
  if (control.classList.contains("clear-contacts-account")) clearAccountContacts(row);
}

function hideGmail(row) {
  if (!row) return;
  const who = row.dataset.email || "this Gmail";
  if (!confirm(`Hide ${who} from this list?\n\nIt stays signed in. Show it again under Hidden Gmail accounts.`)) return;
  const box = row.querySelector(".account-select");
  if (box) box.checked = false;
  row.dataset.hidden = "1";
  const saved = readRow(row);
  saved.hidden = true;
  saved.selected = false;
  saved.selectedByTab = { warmup: false, peer: false, contacts: false, followup: false, analyse: false, schedule: false };
  state.prefs[saved.key] = saved;
  schedulePrefsSave();
  renderProfiles();
}

function showGmail(key) {
  const accountKey = String(key || "");
  if (!accountKey) return;
  const prior = state.prefs[accountKey] || {};
  state.prefs[accountKey] = { ...prior, key: accountKey, hidden: false };
  schedulePrefsSave();
  renderProfiles();
}

async function hideProfile(envId) {
  const profile = state.profiles.find((item) => item.envId === envId);
  const name = profile?.envName || "this profile";
  const where = profile?.source === "chrome" ? "Chrome" : "MoreLogin";
  if (!confirm(`Hide "${name}" from this list?\n\nIt stays in ${where}. Show it again under Hidden in this app.`)) return;
  if (!api) {
    state.profiles = state.profiles.filter((item) => item.envId !== envId);
    if (profile) state.hiddenProfiles = [...state.hiddenProfiles, profile];
    renderProfiles();
    return;
  }
  state.busy = "hide";
  syncButtons();
  try {
    const result = await api.hideProfiles([envId]);
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    if (result.profiles) state.profiles = result.profiles;
    if (result.hiddenProfiles) state.hiddenProfiles = result.hiddenProfiles;
    renderProfiles();
    showStatus(result.message, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

async function restoreProfile(envId) {
  if (!api) {
    const profile = state.hiddenProfiles.find((item) => item.envId === envId);
    state.hiddenProfiles = state.hiddenProfiles.filter((item) => item.envId !== envId);
    if (profile) state.profiles = [...state.profiles, profile];
    renderProfiles();
    return;
  }
  state.busy = "restore";
  syncButtons();
  try {
    const result = await api.restoreProfiles([envId]);
    if (!result.ok) {
      showStatus(result.error, "error");
      return;
    }
    if (result.profiles) state.profiles = result.profiles;
    if (result.hiddenProfiles) state.hiddenProfiles = result.hiddenProfiles;
    renderProfiles();
    showStatus(result.message, "success");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

function rememberRow(row) {
  const account = readRow(row);
  state.prefs[account.key] = account;
  const mail = cvEmailKey(account.email);
  if (mail) {
    if (!state.countries || typeof state.countries !== "object") state.countries = {};
    if (account.country) state.countries[mail] = account.country;
    else delete state.countries[mail];
    for (const pref of Object.values(state.prefs)) {
      if (cvEmailKey(pref?.email) === mail) pref.country = account.country;
    }
    document.querySelectorAll(".gmail-row").forEach((other) => {
      if (other === row || cvEmailKey(other.dataset.email) !== mail) return;
      const field = other.querySelector(".country");
      if (field && field !== document.activeElement && field.value !== account.country) field.value = account.country;
    });
    for (const pref of Object.values(state.prefs)) {
      if (cvEmailKey(pref?.email) === mail) {
        pref.price = account.price;
        pref.priceUnit = account.priceUnit;
      }
    }
    document.querySelectorAll(".gmail-row").forEach((other) => {
      if (other === row || cvEmailKey(other.dataset.email) !== mail) return;
      const priceField = other.querySelector(".price");
      if (priceField && priceField !== document.activeElement && Number(priceField.value) !== account.price) priceField.value = String(account.price);
      const unitField = other.querySelector(".price-unit");
      if (unitField && unitField !== document.activeElement && unitField.value !== account.priceUnit) unitField.value = account.priceUnit;
    });
  }
  const key = senderNameKey(account.email, account.senderName);
  if (key) {
    const prefix = `${String(account.email || "").trim().toLowerCase()}-`;
    const next = {};
    for (const [item, value] of Object.entries(state.senderNames || {})) {
      if (!item.startsWith(prefix)) next[item] = value;
    }
    next[key] = firstPersonalName(account.senderName);
    state.senderNames = next;
  }
  schedulePrefsSave();
  refreshStartButton();
}

function readRow(row) {
  const key = row.dataset.accountKey;
  const prior = state.prefs[key] || {};
  const blocked = row.dataset.peerBusy === "1";
  const selected = blocked
    ? Boolean(selectionMap(prior)[currentTab()])
    : Boolean(row.querySelector(".account-select").checked);
  const tab = currentTab();
  const selectedByTab = { ...selectionMap(prior), [tab]: selected };
  const limitPrior = state.prefs[key] || state.prefs[`${row.dataset.envId}:0`] || {};
  const limitByTab = limitBook(limitPrior, state.settings.defaultLimit || 20);
  let limit = positiveLimit(prior.limit) || limitByTab.contacts;
  let limitTab = "";
  if (LIMIT_TABS.includes(tab)) {
    const parsed = positiveLimit(row.querySelector(".limit")?.value);
    if (parsed) limitByTab[tab] = parsed;
    limit = limitByTab[tab];
    limitTab = tab;
  }
  return {
    key,
    envId: row.dataset.envId,
    envName: row.dataset.envName,
    gmailIndex: Number(row.dataset.gmailIndex) || 0,
    email: row.dataset.email || prior.email || "",
    selected,
    selectedByTab,
    senderName: row.querySelector(".sender").value,
    country: String(row.querySelector(".country")?.value || "").trim().slice(0, 80),
    price: (() => {
      const amount = Number(String(row.querySelector(".price")?.value || "").replace(/,/g, ""));
      return Number.isFinite(amount) && amount > 0 ? amount : 3000;
    })(),
    priceUnit: String(row.querySelector(".price-unit")?.value || "").trim().toUpperCase() === "EUR" ? "EUR" : "USD",
    limit,
    limitTab,
    limitByTab,
    cvPath: row.dataset.cvPath || "",
    cvName: row.dataset.cvName || "",
    mentionAttachment: Boolean(row.dataset.cvPath),
    scheduleSend: Boolean(row.querySelector(".use-send-time")?.checked),
    sendAt: parseLocalDateTime(row.querySelector(".send-at")?.value),
    gmailScheduleDate: String(prior.gmailScheduleDate || "").trim(),
    gmailScheduleTime: String(prior.gmailScheduleTime || "").trim(),
    gmailScheduleEndDate: String(prior.gmailScheduleEndDate || "").trim(),
    gmailScheduleEndTime: String(prior.gmailScheduleEndTime || "").trim(),
    gmailScheduleGapMinutes: Number(prior.gmailScheduleGapMinutes) || 5,
    followupFrom: String(row.querySelector(".followup-from")?.value || "").trim(),
    followupTo: String(row.querySelector(".followup-to")?.value || "").trim(),
    followupDate: String(row.querySelector(".followup-from")?.value || "").trim(),
    hidden: row.dataset.hidden === "1" || Boolean(prior.hidden),
    contacts: Array.isArray(prior.contacts) ? prior.contacts : [],
    contactFileName: prior.contactFileName || "",
  };
}

function collectAccounts() {
  return [...document.querySelectorAll(".gmail-row")].map(readRow);
}

function selectedEnvIds() {
  return [...new Set(collectAccounts().filter((account) => account.selected).map((account) => account.envId))];
}

function schedulePrefsSave() {
  if (!api) return;
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    api.savePrefs(prefsForSave(state.prefs)).then((result) => {
      if (result?.cvs && typeof result.cvs === "object") state.cvs = result.cvs;
      if (result?.countries && typeof result.countries === "object") state.countries = result.countries;
    }).catch((error) => showStatus(error.message, "error"));
  }, 250);
}

function prefsForSave(prefs) {
  const next = {};
  for (const [key, value] of Object.entries(prefs || {})) {
    if (!value || typeof value !== "object") continue;
    const rest = { ...value };
    delete rest.contacts;
    delete rest.contactFileName;
    next[key] = rest;
  }
  return next;
}

async function pickCv(row) {
  const result = await api.pickCv();
  if (!result || result.canceled) return;
  if (!result.ok) {
    showStatus(result.error, "error");
    return;
  }
  writeCvForEmail(row.dataset.email, result.path, result.name);
  row.dataset.cvPath = result.path;
  row.dataset.cvName = result.name;
  row.querySelector(".cv-name").textContent = result.name;
  row.querySelector(".remove-cv").hidden = false;
  rememberRow(row);
}

function removeCv(row) {
  writeCvForEmail(row.dataset.email, "", "");
  row.dataset.cvPath = "";
  row.dataset.cvName = "";
  row.querySelector(".cv-name").textContent = "No CV";
  row.querySelector(".remove-cv").hidden = true;
  rememberRow(row);
}

function setAllSelected(selected) {
  document.querySelectorAll(".profile-node").forEach((card) => {
    if (card.hidden) return;
    card.querySelectorAll(".gmail-row").forEach((row) => {
      if (row.hidden || row.dataset.peerBusy === "1") return;
      const box = row.querySelector(".account-select");
      box.checked = selected;
      row.classList.toggle("is-selected", selected);
      rememberRow(row);
    });
    syncProfileCheckbox(card);
  });
  refreshSelectionChrome();
}

function applyLimit() {
  if (!LIMIT_TABS.includes(currentTab())) return;
  const value = Number.parseInt(document.getElementById("default-limit").value, 10);
  if (!(value >= 1)) {
    showStatus("Max emails must be at least 1.", "error");
    return;
  }
  document.querySelectorAll(".limit").forEach((input) => {
    input.value = String(value);
  });
  document.querySelectorAll(".gmail-row").forEach(rememberRow);
  saveSettingsFromForm();
}

function selectedAccountCount() {
  return [...document.querySelectorAll("#profile-list .account-select")].filter((box) => box.checked).length;
}

function updateSelectedSummary() {
  const count = selectedAccountCount();
  const profiles = profilesForSource();
  const hiddenCount = hiddenForSource().length;
  const open = profiles.filter((profile) => profile.running).length;
  const line = document.getElementById("profile-count");
  if (!profiles.length && !hiddenCount) {
    line.textContent = count ? `${count} selected` : "";
    return;
  }
  const shown = `${profiles.length} shown${hiddenCount ? `, ${hiddenCount} hidden` : ""}, ${open} open`;
  line.textContent = `${count} selected · ${shown}`;
}

function syncShowSelectedButton() {
  const button = document.getElementById("show-selected");
  if (!button) return;
  button.setAttribute("aria-pressed", state.selectedOnly ? "true" : "false");
  button.textContent = state.selectedOnly ? "Show all" : "Show selected";
}

function toggleSelectedOnly() {
  state.selectedOnly = !state.selectedOnly;
  syncShowSelectedButton();
  applySearch();
}

function setProfileExpanded(node, open) {
  node.classList.toggle("is-open", open);
  const branch = node.querySelector(".gmail-branch");
  if (branch) branch.hidden = !open;
  const twisty = node.querySelector(".twisty-btn");
  if (twisty) {
    const name = (twisty.getAttribute("aria-label") || "").replace(/^(Collapse|Expand)\s+/, "") || "profile";
    twisty.setAttribute("aria-label", `${open ? "Collapse" : "Expand"} ${name}`);
  }
  if (node.dataset.node) treeOpen.set(node.dataset.node, open);
}

function setAllTreeExpanded(open) {
  document.querySelectorAll("#profile-list .tree-group:not(.hidden-group)").forEach((group) => {
    group.open = open;
    if (group.dataset.node) treeOpen.set(group.dataset.node, open);
  });
  document.querySelectorAll("#profile-list .profile-node").forEach((node) => setProfileExpanded(node, open));
}

function revealCard(card) {
  setProfileExpanded(card, true);
}

function cardMatchesFilter(card, query) {
  let visibleRows = 0;
  card.querySelectorAll(".gmail-row").forEach((row) => {
    const show = !state.selectedOnly || Boolean(row.querySelector(".account-select")?.checked);
    row.hidden = !show;
    if (show) visibleRows += 1;
  });
  const textMatch = !query || (card.dataset.search || "").includes(query);
  return textMatch && (!state.selectedOnly || visibleRows > 0);
}

function refreshSelectionChrome() {
  updateSelectedSummary();
  applySearch();
}

function applySearch() {
  const query = document.getElementById("profile-search").value.trim().toLowerCase();
  const filtering = Boolean(query) || state.selectedOnly;
  let visible = 0;
  let hiddenMatches = 0;
  document.querySelectorAll("#profile-list > .profile-node").forEach((card) => {
    const match = cardMatchesFilter(card, query);
    card.hidden = !match;
    if (!match) return;
    visible += 1;
    if (filtering) revealCard(card);
  });
  document.querySelectorAll(".tree-group").forEach((group) => {
    if (group.classList.contains("hidden-group")) {
      if (state.selectedOnly) {
        group.hidden = true;
        return;
      }
      let hiddenVisible = 0;
      group.querySelectorAll(".hidden-row").forEach((row) => {
        const match = !query || (row.dataset.search || "").includes(query);
        row.hidden = !match;
        if (match) hiddenVisible += 1;
      });
      hiddenMatches += query ? hiddenVisible : 0;
      group.hidden = Boolean(query) && hiddenVisible === 0;
      if (query && hiddenVisible) group.open = true;
      return;
    }
    let groupVisible = 0;
    group.querySelectorAll(".profile-node").forEach((card) => {
      const match = cardMatchesFilter(card, query);
      card.hidden = !match;
      if (match) {
        groupVisible += 1;
        visible += 1;
        if (filtering) revealCard(card);
      }
    });
    group.hidden = filtering && groupVisible === 0;
    if (filtering && groupVisible) group.open = true;
  });
  const searchable = profilesForSource().length + hiddenForSource().length;
  const empty = document.getElementById("search-empty");
  empty.hidden = !filtering || visible + hiddenMatches > 0 || !searchable;
  empty.textContent = state.selectedOnly && !query
    ? "No selected Gmail accounts."
    : "No profiles match that search.";
}

function localDayKey(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function todaySentCount(key) {
  const book = state.sentToday;
  const live = book && book.day === localDayKey() && book.counts
    ? Math.max(0, Number(book.counts[key]) || 0)
    : 0;
  const extra = state.scheduledSent?.[localDayKey()];
  const scheduled = extra ? Math.max(0, Number(extra[key]) || 0) : 0;
  return live + scheduled;
}

function dashboardKindLabel(kind) {
  if (kind === "followup") return "Follow-up";
  if (kind === "analyse") return "Analyse";
  if (kind === "peer-delete") return "Delete emails";
  if (kind === "peer-warmup") return "Gmail warm-up";
  if (kind === "warmup") return "Business warm-up";
  if (kind === "schedule") return "Schedule";
  return "Contacts";
}

function allKnownJobs() {
  return ["campaign", "schedule", "warmup", "peer-warmup", "peer-delete", "followup", "analyse"]
    .flatMap((kind) => jobsOfKind(kind));
}

function todayContactSendTotal() {
  const day = localDayKey();
  const log = state.sendLog?.contacts || {};
  let total = 0;
  for (const days of Object.values(log)) {
    total += Math.max(0, Number(days?.[day]) || 0);
  }
  if (total) return total;
  return collectAccounts().reduce((sum, account) => sum + todaySentCount(account.key), 0);
}

function dashboardClientCounts() {
  const rows = Object.values(state.clients || {});
  return {
    records: rows.length,
    bounced: rows.filter((row) => row.bouncedAt).length,
    replied: rows.filter((row) => row.repliedAt).length,
  };
}

function dashboardStripText() {
  const sent = todayContactSendTotal();
  const leftover = Array.isArray(state.contacts) ? state.contacts.length : 0;
  const live = allKnownJobs().filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
  const sentLabel = sent === 1 ? "1 client send today" : `${sent} client sends today`;
  const leftLabel = leftover === 1 ? "1 left on the shared list" : `${leftover} left on the shared list`;
  if (live.length === 1) return `${sentLabel} · ${leftLabel} · ${dashboardKindLabel(live[0].kind)} ${jobStateLabel(jobVisualState(live[0])).toLowerCase()}`;
  if (live.length > 1) return `${sentLabel} · ${leftLabel} · ${live.length} jobs running`;
  return `${sentLabel} · ${leftLabel}`;
}

function parseDashDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfWeek(date) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (next.getDay() + 6) % 7;
  next.setDate(next.getDate() - offset);
  return next;
}

function shiftDate(date, days) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function gmailLabelForLogKey(key) {
  const want = sendLogKey(key);
  for (const account of collectAccounts()) {
    if (sendLogKey(account.email) === want || sendLogKey(account.key) === want) {
      return account.email || account.envName || want;
    }
  }
  return want;
}

function followupDayTotals() {
  const days = {};
  for (const rows of Object.values(state.sendLog?.followup || {})) {
    for (const [id, count] of Object.entries(rows || {})) {
      const parts = String(id).split("|");
      const sent = parts.length >= 3 ? parts[2] : parts[1];
      const amount = Math.max(0, Number(count) || 0);
      if (/^\d{4}-\d{2}-\d{2}$/.test(sent) && amount) days[sent] = (days[sent] || 0) + amount;
    }
  }
  return days;
}

function warmupDayTotals() {
  const days = {};
  for (const row of Object.values(state.sendLog?.warmup || {})) {
    for (const [day, value] of Object.entries(row?.days || {})) {
      const sent = value && typeof value === "object" ? Math.max(0, Number(value.sent) || 0) : Math.max(0, Number(value) || 0);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && sent) days[day] = (days[day] || 0) + sent;
    }
  }
  return days;
}

function contactDayTotals() {
  const days = {};
  for (const book of Object.values(state.sendLog?.contacts || {})) {
    for (const [day, count] of Object.entries(book || {})) {
      const amount = Math.max(0, Number(count) || 0);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && amount) days[day] = (days[day] || 0) + amount;
    }
  }
  return days;
}

function todayFollowupSendTotal() {
  return Math.max(0, Number(followupDayTotals()[localDayKey()]) || 0);
}

function todayWarmupSendTotal() {
  return Math.max(0, Number(warmupDayTotals()[localDayKey()]) || 0);
}

function dashboardTable(headers, rows, emptyText) {
  const wrap = el("div", "");
  if (!rows.length) {
    wrap.append(el("p", "help", emptyText));
    return wrap;
  }
  const grid = document.createElement("table");
  grid.className = "record-table";
  const head = document.createElement("tr");
  headers.forEach((label) => head.append(el("th", "", label)));
  grid.append(head);
  rows.forEach((cells) => {
    const line = document.createElement("tr");
    cells.forEach((value) => {
      const cell = document.createElement("td");
      const text = String(value || "");
      cell.textContent = text;
      if (text) cell.title = text;
      line.append(cell);
    });
    grid.append(line);
  });
  wrap.append(grid);
  return wrap;
}

function dashboardClientSendRows() {
  const day = localDayKey();
  const book = state.sendLog?.contacts || {};
  const rows = [];
  for (const [key, days] of Object.entries(book)) {
    const count = Math.max(0, Number(days?.[day]) || 0);
    if (count) rows.push([gmailLabelForLogKey(key), String(count)]);
  }
  rows.sort((a, b) => Number(b[1]) - Number(a[1]) || a[0].localeCompare(b[0]));
  return rows;
}

function dashboardFollowupRows() {
  const day = localDayKey();
  const book = state.sendLog?.followup || {};
  const rows = [];
  for (const [key, records] of Object.entries(book)) {
    for (const [id, count] of Object.entries(records || {})) {
      const amount = Math.max(0, Number(count) || 0);
      const parts = String(id).split("|");
      const from = parts.length >= 3 ? parts[0] : parts[0];
      const to = parts.length >= 3 ? parts[1] : parts[0];
      const sent = parts.length >= 3 ? parts[2] : parts[1];
      if (sent !== day || !amount) continue;
      const period = from && to && from !== to
        ? `${formatLogDay(from)} – ${formatLogDay(to)}`
        : formatLogDay(from || sent);
      rows.push([gmailLabelForLogKey(key), String(amount), period, formatLogDay(sent)]);
    }
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return rows;
}

function dashboardWarmupRows() {
  const day = localDayKey();
  const book = state.sendLog?.warmup || {};
  const rows = [];
  for (const [key, row] of Object.entries(book)) {
    const today = row?.days?.[day];
    const sent = today && typeof today === "object" ? Math.max(0, Number(today.sent) || 0) : 0;
    const replies = today && typeof today === "object" ? Math.max(0, Number(today.replies) || 0) : 0;
    if (sent || replies) rows.push([gmailLabelForLogKey(key), String(sent), String(replies)]);
  }
  rows.sort((a, b) => Number(b[1]) - Number(a[1]) || a[0].localeCompare(b[0]));
  return rows;
}

function dashboardRecordRows() {
  return Object.values(state.clients || {})
    .sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0))
    .map((record) => [
      record.email || "",
      record.gmail || "",
      record.country || "",
      clientStatus(record),
      record.sentAt ? new Date(record.sentAt).toLocaleString() : "",
    ]);
}

function dashboardListCopy(id) {
  if (id === "contacts") return { title: "Client sends today", note: "Emails sent today, grouped by Gmail." };
  if (id === "followup") return { title: "Follow-up sends today", note: "Follow-up emails sent today, with the follow-up date used for each Gmail." };
  if (id === "warmup") return { title: "Warm-up today", note: "Warm-up emails and replies recorded today, grouped by Gmail." };
  return { title: "Client records", note: "Every person this app emailed." };
}

function paintDashboardList() {
  const modal = document.getElementById("dashboard-list-modal");
  const title = document.getElementById("dashboard-list-title");
  const note = document.getElementById("dashboard-list-note");
  const body = document.getElementById("dashboard-list-body");
  if (!modal || !title || !note || !body) return;
  if (!dashboardOpen) {
    modal.hidden = true;
    body.replaceChildren();
    return;
  }
  const copy = dashboardListCopy(dashboardOpen);
  title.textContent = copy.title;
  note.textContent = copy.note;
  body.replaceChildren();
  if (dashboardOpen === "contacts") {
    body.append(dashboardTable(["Gmail", "Emails"], dashboardClientSendRows(), "No client sends today."));
  } else if (dashboardOpen === "followup") {
    body.append(dashboardTable(
      ["Gmail", "Emails", "Follow-up date", "Sent"],
      dashboardFollowupRows(),
      "No follow-up sends today.",
    ));
  } else if (dashboardOpen === "warmup") {
    body.append(dashboardTable(["Gmail", "Sent", "Replies"], dashboardWarmupRows(), "No warm-up sends today."));
  } else {
    body.append(dashboardTable(
      ["Client", "Gmail", "Country", "Status", "Sent"],
      dashboardRecordRows(),
      "No client record yet.",
    ));
  }
  modal.hidden = false;
}

function openDashboardList(id) {
  dashboardOpen = id;
  paintDashboardList();
  document.querySelectorAll(".dashboard-stat").forEach((node) => {
    node.classList.toggle("is-open", node.dataset.open === id);
  });
}

function closeDashboardList() {
  dashboardOpen = "";
  const modal = document.getElementById("dashboard-list-modal");
  if (modal) modal.hidden = true;
  document.querySelectorAll(".dashboard-stat").forEach((node) => node.classList.remove("is-open"));
}

const CHART_WINDOW = { day: 14, week: 8, month: 6 };
const CHART_MAX_SHIFT = { day: 24, week: 6, month: 3 };

function chartWindowSize(range) {
  return CHART_WINDOW[range] || CHART_WINDOW.day;
}

function chartMaxShift(range) {
  return CHART_MAX_SHIFT[range] || CHART_MAX_SHIFT.day;
}

function dashboardChartBuckets(range) {
  const today = parseDashDay(localDayKey()) || new Date();
  const shift = Math.max(0, Math.min(dashboardChartShift, chartMaxShift(range)));
  const size = chartWindowSize(range);
  const buckets = [];
  if (range === "month") {
    const end = new Date(today.getFullYear(), today.getMonth() - shift * size, 1);
    for (let index = size - 1; index >= 0; index -= 1) {
      const date = new Date(end.getFullYear(), end.getMonth() - index, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      buckets.push({
        key,
        label: date.toLocaleDateString(undefined, { month: "short" }),
        title: date.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
      });
    }
    return buckets;
  }
  if (range === "week") {
    const start = shiftDate(startOfWeek(today), -(shift * size + (size - 1)) * 7);
    for (let index = 0; index < size; index += 1) {
      const date = shiftDate(start, index * 7);
      const finish = shiftDate(date, 6);
      const short = { month: "short", day: "numeric" };
      const full = { month: "short", day: "numeric", year: "numeric" };
      const from = date.toLocaleDateString(undefined, short);
      const to = finish.toLocaleDateString(undefined, short);
      buckets.push({
        key: localDayKey(date),
        label: `${from} – ${to}`,
        lines: [from, `– ${to}`],
        title: `${date.toLocaleDateString(undefined, full)} – ${finish.toLocaleDateString(undefined, full)}`,
      });
    }
    return buckets;
  }
  const end = shiftDate(today, -shift * size);
  for (let index = size - 1; index >= 0; index -= 1) {
    const date = shiftDate(end, -index);
    const monthStart = index === size - 1 || date.getDate() === 1;
    buckets.push({
      key: localDayKey(date),
      label: date.toLocaleDateString(undefined, monthStart
        ? { month: "short", day: "numeric" }
        : { day: "numeric" }),
      title: date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
    });
  }
  return buckets;
}

function dashboardChartPeriodText(buckets, range) {
  if (!buckets.length) return "";
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  if (range === "month") return `${first.title} – ${last.title}`;
  const start = parseDashDay(first.key);
  const end = range === "week"
    ? shiftDate(parseDashDay(last.key) || new Date(), 6)
    : parseDashDay(last.key);
  if (!start || !end) return `${first.label} – ${last.label}`;
  const options = { month: "short", day: "numeric", year: "numeric" };
  return `${start.toLocaleDateString(undefined, options)} – ${end.toLocaleDateString(undefined, options)}`;
}

function chartBucketKey(day, range) {
  if (range === "month") return String(day || "").slice(0, 7);
  if (range === "week") {
    const date = parseDashDay(day);
    return date ? localDayKey(startOfWeek(date)) : "";
  }
  return day;
}

function sumDaysIntoBuckets(days, range, buckets) {
  const totals = Object.fromEntries(buckets.map((bucket) => [bucket.key, 0]));
  for (const [day, count] of Object.entries(days || {})) {
    const key = chartBucketKey(day, range);
    if (Object.prototype.hasOwnProperty.call(totals, key)) totals[key] += Math.max(0, Number(count) || 0);
  }
  return totals;
}

function svgNode(name, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function niceChartPeak(value) {
  const amount = Math.max(0, Number(value) || 0);
  if (amount <= 4) return 4;
  const mag = 10 ** Math.floor(Math.log10(amount));
  const scaled = amount / mag;
  const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return nice * mag;
}

function paintDashboardLegend(clientTotal, followTotal, warmTotal) {
  const box = document.getElementById("dashboard-chart-legend");
  if (!box) return;
  box.replaceChildren();
  [
    ["is-client", "Client sends", clientTotal],
    ["is-followup", "Follow-up", followTotal],
    ["is-warmup", "Warm-up", warmTotal],
  ].forEach(([kind, label, total]) => {
    const item = el("span", "dashboard-legend-item");
    item.append(el("span", `chart-swatch ${kind}`), document.createTextNode(`${label} `), el("strong", "", String(total)));
    box.append(item);
  });
}

function paintDashboardChart() {
  const plot = document.getElementById("dashboard-chart");
  const rangeBox = document.getElementById("dashboard-chart-range");
  if (!plot) return;
  if (rangeBox) {
    rangeBox.querySelectorAll("button").forEach((node) => {
      node.setAttribute("aria-pressed", node.dataset.range === dashboardChartRange ? "true" : "false");
    });
  }
  dashboardChartShift = Math.max(0, Math.min(dashboardChartShift, chartMaxShift(dashboardChartRange)));
  const buckets = dashboardChartBuckets(dashboardChartRange);
  const client = sumDaysIntoBuckets(contactDayTotals(), dashboardChartRange, buckets);
  const followup = sumDaysIntoBuckets(followupDayTotals(), dashboardChartRange, buckets);
  const warmup = sumDaysIntoBuckets(warmupDayTotals(), dashboardChartRange, buckets);
  const clientTotal = buckets.reduce((sum, bucket) => sum + (client[bucket.key] || 0), 0);
  const followTotal = buckets.reduce((sum, bucket) => sum + (followup[bucket.key] || 0), 0);
  const warmTotal = buckets.reduce((sum, bucket) => sum + (warmup[bucket.key] || 0), 0);
  paintDashboardLegend(clientTotal, followTotal, warmTotal);
  const rawPeak = Math.max(
    0,
    ...buckets.map((bucket) => Math.max(client[bucket.key] || 0, followup[bucket.key] || 0, warmup[bucket.key] || 0)),
  );
  const period = document.getElementById("dashboard-chart-period");
  if (period) period.textContent = dashboardChartPeriodText(buckets, dashboardChartRange);
  const earlier = document.getElementById("dashboard-chart-earlier");
  const later = document.getElementById("dashboard-chart-later");
  if (earlier) earlier.disabled = dashboardChartShift >= chartMaxShift(dashboardChartRange);
  if (later) later.disabled = dashboardChartShift <= 0;
  plot.replaceChildren();
  if (!rawPeak) {
    plot.append(el("p", "dashboard-chart-empty", "No sends in this range. Use Earlier to see past days."));
    return;
  }
  const peak = niceChartPeak(rawPeak);
  const width = 800;
  const height = 280;
  const left = 44;
  const right = 12;
  const top = 18;
  const bottom = dashboardChartRange === "week" ? 52 : 42;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const svg = svgNode("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Sends by Client, Follow-up, and Warm-up",
  });
  const ticks = 4;
  for (let index = 0; index <= ticks; index += 1) {
    const value = peak * (1 - index / ticks);
    const y = top + (plotH * index) / ticks;
    const line = svgNode("line", {
      x1: left,
      x2: left + plotW,
      y1: y,
      y2: y,
      stroke: index === ticks ? "#d5dde5" : "#e8eef3",
      "stroke-width": 1,
    });
    svg.append(line);
    const label = svgNode("text", {
      x: left - 8,
      y: y + 4,
      "text-anchor": "end",
      fill: "#5b6670",
      "font-size": "11",
      "font-family": "Segoe UI, sans-serif",
    });
    label.textContent = String(Math.round(value));
    svg.append(label);
  }
  const count = buckets.length;
  const groupW = plotW / count;
  const barW = Math.min(18, Math.max(8, groupW / 5.2));
  const gap = 4;
  const groupSpan = barW * 3 + gap * 2;
  const colors = { client: "#0f5c57", followup: "#2f6fed", warmup: "#d48b1a" };
  const series = [
    ["client", client, "Client sends", colors.client],
    ["followup", followup, "Follow-up", colors.followup],
    ["warmup", warmup, "Warm-up", colors.warmup],
  ];
  buckets.forEach((bucket, index) => {
    const gx = left + index * groupW + (groupW - groupSpan) / 2;
    series.forEach(([key, totals, label, color], seriesIndex) => {
      const value = totals[bucket.key] || 0;
      const barH = value ? Math.max(3, (value / peak) * plotH) : 0;
      const x = gx + seriesIndex * (barW + gap);
      const y = top + plotH - barH;
      const rect = svgNode("rect", {
        x,
        y,
        width: barW,
        height: barH,
        rx: 3,
        fill: color,
      });
      const tip = svgNode("title");
      tip.textContent = `${bucket.title || bucket.label} · ${label}: ${value}`;
      rect.append(tip);
      svg.append(rect);
    });
    const axisX = left + index * groupW + groupW / 2;
    const lines = Array.isArray(bucket.lines) && bucket.lines.length ? bucket.lines : [bucket.label];
    lines.forEach((line, lineIndex) => {
      const text = svgNode("text", {
        x: axisX,
        y: height - 16 - (lines.length - 1 - lineIndex) * 13,
        "text-anchor": "middle",
        fill: "#5b6670",
        "font-size": "11",
        "font-family": "Segoe UI, sans-serif",
      });
      text.textContent = line;
      svg.append(text);
    });
  });
  plot.append(svg);
}

function dashboardStat(id, label, value) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = `dashboard-stat${dashboardOpen === id ? " is-open" : ""}`;
  card.dataset.open = id;
  card.append(el("span", "dashboard-stat-label", label));
  const amount = el("span", "dashboard-stat-value", value);
  amount.title = String(value);
  card.append(amount);
  card.addEventListener("click", () => openDashboardList(id));
  return card;
}

function renderDashboard() {
  if (state.tab !== "dashboard") return;
  const stats = document.getElementById("dashboard-stats");
  const jobsBox = document.getElementById("dashboard-jobs");
  if (!stats || !jobsBox) return;
  const clients = dashboardClientCounts();
  stats.replaceChildren(
    dashboardStat("contacts", "Client sends today", String(todayContactSendTotal())),
    dashboardStat("followup", "Follow-up sends today", String(todayFollowupSendTotal())),
    dashboardStat("warmup", "Warm-up today", String(todayWarmupSendTotal())),
    dashboardStat("records", "Client records", String(clients.records)),
  );
  paintDashboardList();
  paintDashboardChart();
  const live = allKnownJobs().filter((campaign) => (
    campaign && ["running", "scheduled", "paused", "error"].includes(campaign.status)
  ));
  jobsBox.replaceChildren();
  if (!live.length) {
    jobsBox.append(el("p", "help", "No live job."));
  } else {
    live.forEach((campaign) => {
      const row = el("div", "dashboard-job");
      const copy = el("div", "dashboard-job-copy");
      copy.append(el("strong", "", `${dashboardKindLabel(campaign.kind)} · ${jobStateLabel(jobVisualState(campaign))}`));
      copy.append(el("span", "", jobCardDetail(campaign, "")));
      const actions = el("div", "dashboard-job-actions");
      const canResume = isPausedStatus(campaign.status);
      const canStop = isActiveStatus(campaign.status) || isPausedStatus(campaign.status);
      const resume = button("", "Resume");
      resume.disabled = !canResume;
      resume.title = canResume ? "Resume this job" : "Resume is available when the job is paused";
      resume.addEventListener("click", () => resumeCampaign(campaign.id));
      const stop = button("secondary", "Stop");
      stop.disabled = !canStop;
      stop.title = "Stop this job";
      stop.addEventListener("click", () => stopCampaign(campaign.id));
      const remove = button("secondary", "Remove");
      remove.title = "Stop this job if needed and take it off the dashboard";
      remove.addEventListener("click", () => removeCampaign(campaign.id));
      actions.append(stop, remove, resume);
      row.append(copy, actions);
      jobsBox.append(row);
    });
  }
}

function showsSendRecord() {
  const tab = currentTab();
  return tab === "warmup" || tab === "peer" || tab === "followup" || tab === "contacts" || tab === "schedule";
}

function sendLogKey(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return text.toLowerCase();
  return text;
}

function formatLogDay(key) {
  const match = String(key || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(key || "");
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function recordKeys(email, accountKey) {
  const keys = [];
  const seen = new Set();
  for (const key of [sendLogKey(email), sendLogKey(accountKey)]) {
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

function warmupRecordFor(email, accountKey) {
  const book = state.sendLog?.warmup || {};
  let sent = 0;
  let replies = 0;
  for (const key of recordKeys(email, accountKey)) {
    const row = book[key];
    if (!row || typeof row !== "object") continue;
    sent += Math.max(0, Number(row.sent) || 0);
    replies += Math.max(0, Number(row.replies) || 0);
  }
  return { sent, replies };
}

function followupRowsFor(email, accountKey) {
  const book = state.sendLog?.followup || {};
  const merged = {};
  for (const key of recordKeys(email, accountKey)) {
    const rows = book[key];
    if (!rows || typeof rows !== "object") continue;
    for (const [id, count] of Object.entries(rows)) {
      const amount = Math.max(0, Number(count) || 0);
      if (amount) merged[id] = (merged[id] || 0) + amount;
    }
  }
  return Object.entries(merged)
    .map(([id, count]) => {
      const parts = String(id).split("|");
      const from = parts.length >= 3 ? parts[0] : (parts[0] || "");
      const to = parts.length >= 3 ? parts[1] : (parts[0] || "");
      const sent = parts.length >= 3 ? parts[2] : (parts[1] || "");
      return { from: from || "", to: to || "", sent: sent || "", count };
    })
    .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.sent))
    .sort((a, b) => (a.sent < b.sent ? 1 : a.sent > b.sent ? -1 : (a.from < b.from ? 1 : a.from > b.from ? -1 : (a.to < b.to ? 1 : -1))));
}

function contactRowsFor(email, accountKey) {
  const book = state.sendLog?.contacts || {};
  const merged = {};
  for (const key of recordKeys(email, accountKey)) {
    const days = book[key];
    if (!days || typeof days !== "object") continue;
    for (const [day, count] of Object.entries(days)) {
      const amount = Math.max(0, Number(count) || 0);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && amount) merged[day] = (merged[day] || 0) + amount;
    }
  }
  return Object.entries(merged).sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

function countLine(label, value) {
  const line = el("div", "analyse-count");
  line.append(el("span", "", label), el("span", "", value));
  return line;
}

let sendLogModal = null;

function openSendLog(row) {
  if (!row || !showsSendRecord()) return;
  sendLogModal = {
    email: String(row.dataset.email || "").trim(),
    accountKey: String(row.dataset.accountKey || ""),
  };
  document.getElementById("send-log-modal").hidden = false;
  renderSendLogModal();
}

function closeSendLogModal() {
  sendLogModal = null;
  const modal = document.getElementById("send-log-modal");
  if (modal) modal.hidden = true;
}

function renderSendLogModal() {
  const modal = document.getElementById("send-log-modal");
  if (!modal || modal.hidden || !sendLogModal) return;
  if (!showsSendRecord()) {
    closeSendLogModal();
    return;
  }
  const email = sendLogModal.email;
  const accountKey = sendLogModal.accountKey;
  document.getElementById("send-log-modal-title").textContent = email || "Gmail";
  const note = document.getElementById("send-log-modal-note");
  note.hidden = true;
  const body = document.getElementById("send-log-modal-body");
  body.replaceChildren();

  const warm = warmupRecordFor(email, accountKey);
  const warmSection = el("section", "send-record-section");
  warmSection.append(el("h3", "", "Warm up"));
  const warmList = el("div", "analyse-counts");
  warmList.append(countLine("total sent", String(warm.sent)), countLine("total reply", String(warm.replies)));
  warmSection.append(warmList);
  body.append(warmSection);

  const followSection = el("section", "send-record-section");
  followSection.append(el("h3", "", "Follow up"));
  const followRows = followupRowsFor(email, accountKey);
  if (!followRows.length) {
    followSection.append(el("p", "help", "No follow-ups recorded yet."));
  } else {
    const table = el("div", "send-record-table cols-4");
    ["From date", "To date", "Send date", "Emails"].forEach((header) => table.append(el("span", "send-record-head", header)));
    followRows.forEach((row) => {
      table.append(
        el("span", "", row.from ? formatLogDay(row.from) : "—"),
        el("span", "", row.to ? formatLogDay(row.to) : "—"),
        el("span", "", formatLogDay(row.sent)),
        el("span", "send-record-count", String(row.count)),
      );
    });
    followSection.append(table);
  }
  body.append(followSection);

  const contactSection = el("section", "send-record-section");
  contactSection.append(el("h3", "", "Contacts"));
  const contactRows = contactRowsFor(email, accountKey);
  if (!contactRows.length) {
    contactSection.append(el("p", "help", "No contact emails recorded yet."));
  } else {
    const table = el("div", "send-record-table cols-2");
    ["Send date", "Emails"].forEach((header) => table.append(el("span", "send-record-head", header)));
    contactRows.forEach(([day, count]) => {
      table.append(el("span", "", formatLogDay(day)), el("span", "send-record-count", String(count)));
    });
    contactSection.append(table);
  }
  body.append(contactSection);
}

function sendingJobForRow(row) {
  if (currentTab() !== "contacts" && currentTab() !== "schedule") return null;
  const jobs = jobsForTab().filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
  for (const campaign of jobs) {
    const match = (campaign.accounts || []).find((account) => account.key === row.dataset.accountKey);
    if (match && !match.done) return campaign;
  }
  return null;
}

function paintRemoveFromSend(row) {
  const button = row.querySelector(".remove-from-send");
  if (!button) return;
  const job = sendingJobForRow(row);
  button.hidden = !job;
  button.disabled = Boolean(state.busy);
}

async function removeGmailFromSend(row) {
  const job = row ? sendingJobForRow(row) : null;
  if (!job || !api) return;
  const who = row.dataset.email || "this Gmail";
  if (!confirm(`Remove ${who} from this send? Emails already sent stay sent.`)) return;
  state.busy = "remove-send";
  syncButtons();
  try {
    const result = await api.removeFromSend({ id: job.id, key: row.dataset.accountKey });
    if (result?.campaigns) rememberCampaigns(result.campaigns, result.campaign, result.campaign?.kind);
    if (Array.isArray(result?.contacts)) state.contacts = result.contacts;
    if (Array.isArray(result?.contactLists)) state.contactLists = result.contactLists;
    if (Array.isArray(result?.scheduleContacts)) state.scheduleContacts = result.scheduleContacts;
    if (Array.isArray(result?.scheduleContactLists)) state.scheduleContactLists = result.scheduleContactLists;
    if (!result?.ok) {
      showStatus(result?.error || "Could not remove that Gmail.", "error");
      return;
    }
    renderContacts();
    applyCampaignToCards();
    syncButtons();
    showStatus(`Removed ${who} from this send.`, "success");
  } catch (error) {
    showStatus(error.message || String(error), "error");
  } finally {
    state.busy = "";
    syncButtons();
  }
}

function todaySentLabel(key) {
  return `Today sent : ${todaySentCount(key)}`;
}

function paintGmailStatuses() {
  document.querySelectorAll(".gmail-row").forEach((row) => {
    const select = row.querySelector(".status-select");
    if (!select) return;
    const current = statusFor(row.dataset.email);
    if (current && ![...select.options].some((option) => option.value === current)) {
      select.append(new Option(current, current));
    }
    if (select.value !== current) select.value = current;
    paintStatusSelect(select);
  });
  fillStatusPick();
}

function paintTodaySent() {
  document.querySelectorAll(".gmail-row").forEach((row) => {
    const node = row.querySelector(".today-sent");
    if (node) node.textContent = todaySentLabel(row.dataset.accountKey);
  });
  renderDashboard();
}

function applyCampaignToCards() {
  const jobs = jobsForTab().filter((campaign) => (
    campaign && ["running", "scheduled", "paused", "error", "done"].includes(campaign.status)
  ));
  document.querySelectorAll(".gmail-row").forEach((row) => {
    row.classList.remove("is-active", "is-done", "is-held");
    const sent = row.querySelector(".campaign-sent");
    const matches = [];
    for (const campaign of jobs) {
      const match = campaign.accounts?.find((account) => account.key === row.dataset.accountKey);
      if (match) matches.push(match);
    }
    if (sent) {
      const totalSent = matches.reduce((sum, match) => sum + (Number(match.sent) || 0), 0);
      if (tabKind() === "peer-warmup") {
        sent.textContent = matches.length ? `Sent ${totalSent}` : "";
      } else {
        const totalLimit = matches.reduce((sum, match) => sum + (Number(match.limit) || 0), 0);
        sent.textContent = matches.length ? `Sent ${totalSent} / ${totalLimit}` : "";
      }
    }
    paintRemoveFromSend(row);
    if (!matches.length) return;
    if (matches.some((match) => match.active)) row.classList.add("is-active");
    if (matches.every((match) => match.done)) row.classList.add("is-done");
    if (matches.some((match) => Number(match.sendAt) > 0) && jobs.some((campaign) => campaign.status === "running" || campaign.status === "scheduled")) {
      row.classList.add("is-held");
    }
  });
}

function campaignKindLabel(campaign) {
  if (campaign?.kind === "followup") return "Follow-up";
  if (campaign?.kind === "analyse") return "Analyse";
  if (campaign?.kind === "peer-delete") return "Delete emails";
  if (campaign?.kind === "peer-warmup") return "Gmail warm-up";
  if (campaign?.kind === "warmup") return "Business warm-up";
  if (campaign?.kind === "schedule") return "Schedule";
  return "Sending";
}

function accountLines(account) {
  if (!account) return [];
  const email = String(account.email || "").trim();
  const name = String(account.envName || "").trim();
  const fallback = email || (account.gmailIndex != null ? `Gmail ${account.gmailIndex}` : "");
  if (name && fallback && name !== fallback) return [name, fallback];
  return [name || fallback].filter(Boolean);
}

function progressSummary(campaign) {
  if (!campaign) return { title: "", lines: [] };
  const account = campaign.accounts?.[campaign.accountCursor];
  const who = accountLines(account).join(" · ");
  const warmup = campaign.kind === "warmup";
  const peer = campaign.kind === "peer-warmup";
  const peerDelete = campaign.kind === "peer-delete";
  const followup = campaign.kind === "followup";
  const analyse = campaign.kind === "analyse";
  const sent = peerDelete
    ? `${campaign.sentTotal || 0} warm-up conversations deleted`
    : peer
      ? `${campaign.sentTotal || 0} warm-up emails sent`
      : followup
        ? `${campaign.sentTotal || 0} of ${campaign.total || 0} follow-up emails sent`
        : analyse
          ? `${campaign.sentTotal || 0} sent emails opened`
          : warmup
            ? `${campaign.sentTotal || 0} of ${campaign.total || 0} warm-up emails sent`
            : `${campaign.sentTotal || 0} of ${campaign.total || 0} sent`;
  const extra = peer
    ? `${campaign.replyTotal || 0} replies`
    : peerDelete
      ? `${campaign.foundTotal || 0} found`
      : analyse
        ? `${campaign.foundTotal || 0} delivery reports`
        : "";
  const toLine = campaign.currentRecipient ? `To ${campaign.currentRecipient}` : "";
  const join = (...parts) => parts.map((part) => String(part || "").trim()).filter(Boolean).join(" · ");
  const pair = (title, detail) => ({ title, lines: detail ? [detail] : [] });
  if (campaign.status === "scheduled") {
    return pair(join(`${campaignKindLabel(campaign)}: waiting to start`, who), `Starts in ${formatDuration((campaign.startTime || 0) - Date.now())}`);
  }
  if (campaign.status === "running" && campaign.phase === "waiting") {
    return pair(
      join(campaignKindLabel(campaign), who),
      join(`Next step in ${formatDuration((campaign.waitUntil || 0) - Date.now())}`, toLine, sent, extra),
    );
  }
  if (campaign.status === "running") {
    const peerReply = peer && (campaign.stage === "replying" || campaign.phase === "replying");
    const title = peerReply ? `${campaignKindLabel(campaign)}: replying` : campaignKindLabel(campaign);
    return pair(join(title, who), join(toLine, sent, extra));
  }
  if (campaign.status === "paused") {
    return pair(join(`${campaignKindLabel(campaign)} paused`, who), join(sent, extra, "Progress saved."));
  }
  if (campaign.status === "error") {
    return pair(join(`${campaignKindLabel(campaign)} needs attention`, who), join(campaign.lastError || "Gmail needs attention.", sent, extra));
  }
  if (campaign.status === "stopped") {
    return pair(join(`${campaignKindLabel(campaign)} stopped`, who), join(sent, extra));
  }
  if (campaign.status === "done") {
    return pair(join(`${campaignKindLabel(campaign)} finished`, who), join(sent, extra));
  }
  return pair(campaignKindLabel(campaign), join(sent, extra));
}

const JOBS = [
  { tab: "dashboard", idle: "Today's send numbers" },
  { tab: "warmup", kind: "warmup", idle: "Warm up one business inbox" },
  { tab: "peer", kind: "peer-warmup", idle: "Warm up between your Gmail accounts" },
  { tab: "followup", kind: "followup", idle: "Reply to mail you already sent" },
  { tab: "contacts", kind: "campaign", idle: "Send to client lists" },
  { tab: "schedule", kind: "schedule", idle: "Schedule client emails in Gmail" },
];

function jobVisualState(campaign) {
  if (!campaign?.status || campaign.status === "idle") return "idle";
  if (campaign.status === "scheduled") return "scheduled";
  if (campaign.status === "running" && campaign.phase === "waiting") return "waiting";
  if (campaign.status === "running") return "running";
  if (campaign.status === "paused") return "paused";
  if (campaign.status === "error") return "error";
  if (campaign.status === "done") return "done";
  if (campaign.status === "stopped") return "stopped";
  return "idle";
}

function jobStateLabel(mode) {
  if (mode === "scheduled") return "Scheduled";
  if (mode === "waiting") return "Waiting";
  if (mode === "running") return "Running";
  if (mode === "paused") return "Paused";
  if (mode === "error") return "Error";
  if (mode === "done") return "Done";
  if (mode === "stopped") return "Stopped";
  return "Ready";
}

function jobCountText(campaign) {
  if (campaign?.kind === "peer-warmup") {
    const replies = campaign.replyTotal || 0;
    return `${campaign.sentTotal || 0} sent, ${replies} ${replies === 1 ? "reply" : "replies"}`;
  }
  if (campaign?.kind === "peer-delete") {
    return `${campaign.sentTotal || 0} deleted`;
  }
  if (campaign?.kind === "analyse") {
    const found = campaign.foundTotal || 0;
    return `${campaign.sentTotal || 0} opened, ${found} ${found === 1 ? "report" : "reports"}`;
  }
  return `${campaign?.sentTotal || 0} of ${campaign?.total || 0}`;
}

function jobCardDetail(campaign, idleText) {
  const mode = jobVisualState(campaign);
  if (mode === "idle") return idleText;
  const account = campaign.accounts?.[campaign.accountCursor];
  const who = accountLines(account);
  const sent = jobCountText(campaign);
  const to = campaign.currentRecipient ? `To ${campaign.currentRecipient}` : "";
  const join = (...parts) => parts.map((part) => String(part || "").trim()).filter(Boolean).join("\n");
  if (mode === "scheduled") return `Starts in ${formatDuration((campaign.startTime || 0) - Date.now())}`;
  if (mode === "waiting") return join(...who, `Next in ${formatDuration((campaign.waitUntil || 0) - Date.now())}`);
  if (mode === "running") return join(...who, to, sent);
  if (mode === "error") return campaign.lastError || "Needs attention";
  if (mode === "done") return join("Finished", sent);
  return sent;
}

function renderJobs() {
  for (const job of JOBS) {
    if (job.tab === "dashboard") {
      const card = document.getElementById("job-dashboard");
      if (card) {
        const live = allKnownJobs().filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
        const mode = live.length ? "running" : "idle";
        card.dataset.state = mode;
        card.classList.toggle("is-current", state.tab === "dashboard");
        card.setAttribute("aria-pressed", state.tab === "dashboard" ? "true" : "false");
        const detail = dashboardStripText();
        card.title = detail;
        const stateNode = card.querySelector(".job-state");
        const detailNode = card.querySelector(".job-detail");
        if (stateNode) stateNode.textContent = live.length ? "Live" : "Ready";
        if (detailNode) detailNode.textContent = detail;
      }
      continue;
    }
    const list = job.tab === "peer"
      ? [...jobsOfKind("peer-warmup"), ...jobsOfKind("peer-delete")]
      : jobsOfKind(job.kind);
    const live = list.filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
    const campaign = pickPrimary(list);
    const mode = live.length > 1 ? "running" : jobVisualState(campaign);
    const detail = live.length > 1 ? `${live.length} jobs running` : jobCardDetail(campaign, job.idle);
    const card = document.getElementById(`job-${job.tab}`);
    const pip = document.querySelector(`#tab-${job.tab} .tab-pip`);
    if (card) {
      card.dataset.state = mode;
      card.classList.toggle("is-current", state.tab === job.tab);
      card.setAttribute("aria-pressed", state.tab === job.tab ? "true" : "false");
      card.title = detail;
      const stateNode = card.querySelector(".job-state");
      const detailNode = card.querySelector(".job-detail");
      if (stateNode) stateNode.textContent = jobStateLabel(mode);
      if (detailNode) detailNode.textContent = detail;
    }
    if (pip) {
      pip.dataset.state = mode;
      pip.hidden = mode === "idle";
    }
  }
}

function progressGapSeconds(campaign) {
  return Math.max(0, Math.round((Number(campaign?.betweenAccountMs) || 0) / 1000));
}

function betweenAccountLabel(seconds) {
  const value = Math.round(Number(seconds));
  if (!(value >= 10)) return "At least 10 sec";
  if (value < 60) return `${value} sec`;
  return gapLabel(value, true);
}

function showsProgressGap(campaign) {
  return Boolean(campaign)
    && (campaign.kind === "campaign" || !campaign.kind)
    && (isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
}

function progressIntervalSeconds(campaign) {
  return Math.max(0, Math.round((Number(campaign?.intervalMs) || 0) / 1000));
}

function intervalControlLabel(kind) {
  if (kind === "followup") return "Seconds between Gmail accounts";
  if (kind === "warmup" || kind === "peer-warmup") return "Seconds between warm-up emails";
  return "Seconds between emails";
}

function intervalFieldId(kind) {
  if (kind === "warmup") return "warmup-interval";
  if (kind === "peer-warmup") return "peer-interval";
  if (kind === "followup") return "followup-interval";
  return "interval-time";
}

function showsProgressInterval(campaign) {
  const kind = campaign?.kind || "campaign";
  return ["campaign", "warmup", "peer-warmup", "followup"].includes(kind)
    && (isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
}

function progressRowKey(campaign) {
  const marks = [];
  if (showsProgressInterval(campaign)) marks.push("interval");
  if (showsProgressGap(campaign)) marks.push("gap");
  return `${campaign.id}:${campaign.status}:${marks.join("+")}`;
}

async function commitProgressInterval(input) {
  const seconds = Math.round(Number(input.value));
  const kind = input.dataset.jobKind || "campaign";
  const minimum = kind === "followup" ? 10 : 3;
  if (!(seconds >= minimum) || seconds > 86400) {
    showStatus(kind === "followup"
      ? "Seconds between Gmail accounts must be between 10 and 86400."
      : "Seconds must be between 3 and 86400.", "error");
    return;
  }
  input.value = String(seconds);
  const hint = input.parentElement?.querySelector(".progress-gap-hint");
  if (hint) hint.textContent = gapLabel(seconds);
  if (input.dataset.saved === String(seconds)) return;
  const field = document.getElementById(intervalFieldId(kind));
  if (!api) {
    if (kind === "warmup") state.warmup.intervalSeconds = seconds;
    else if (kind === "peer-warmup") state.warmup.peerIntervalSeconds = seconds;
    else if (kind === "followup") state.followup.intervalSeconds = seconds;
    else state.settings.intervalSeconds = seconds;
    for (const campaign of jobsOfKind(kind)) {
      if (String(campaign.id) === String(input.dataset.campaignId)) campaign.intervalMs = seconds * 1000;
    }
    if (field) field.value = String(seconds);
    input.dataset.saved = String(seconds);
    renderProgress();
    return;
  }
  const result = await api.setJobInterval({ id: input.dataset.campaignId, seconds });
  if (!result?.ok) {
    showStatus(result?.error || "Could not change the seconds.", "error");
    return;
  }
  input.dataset.saved = String(seconds);
  if (result.warmup) state.warmup = result.warmup;
  if (result.followup) state.followup = result.followup;
  rememberCampaigns(result.campaigns, result.campaign, kind);
  if (field) field.value = String(seconds);
  renderProgress();
}

function progressIntervalControl(campaign) {
  const kind = campaign.kind || "campaign";
  const seconds = progressIntervalSeconds(campaign);
  const title = intervalControlLabel(kind);
  const label = el("label", "progress-gap");
  label.append(document.createTextNode(title));
  const input = document.createElement("input");
  input.type = "number";
  input.min = kind === "followup" ? "10" : "3";
  input.max = "86400";
  input.className = "progress-interval-input";
  input.dataset.campaignId = String(campaign.id || "");
  input.dataset.jobKind = kind;
  input.setAttribute("aria-label", title);
  const previous = document.activeElement;
  const editing = previous
    && previous.classList.contains("progress-interval-input")
    && previous.dataset.campaignId === input.dataset.campaignId;
  input.value = editing ? previous.value : String(seconds);
  input.dataset.saved = String(seconds);
  const hint = el("span", "progress-gap-hint", gapLabel(editing ? input.value : seconds));
  input.addEventListener("input", () => {
    hint.textContent = gapLabel(input.value);
  });
  input.addEventListener("change", () => commitProgressInterval(input));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      input.blur();
    }
  });
  label.append(input, hint);
  return { label, input, editing };
}

async function commitProgressGap(input) {
  const seconds = Math.round(Number(input.value));
  if (!(seconds >= 10) || seconds > 86400) {
    showStatus("Seconds between Gmail accounts must be between 10 and 86400.", "error");
    return;
  }
  input.value = String(seconds);
  const hint = input.parentElement?.querySelector(".progress-gap-hint");
  if (hint) hint.textContent = betweenAccountLabel(seconds);
  if (input.dataset.saved === String(seconds)) return;
  const field = document.getElementById("between-accounts");
  if (!api) {
    state.settings.betweenAccountSeconds = seconds;
    for (const campaign of jobsOfKind("campaign")) {
      if (String(campaign.id) === String(input.dataset.campaignId)) campaign.betweenAccountMs = seconds * 1000;
    }
    if (field) field.value = String(seconds);
    input.dataset.saved = String(seconds);
    renderProgress();
    return;
  }
  const result = await api.setBetweenAccounts({ id: input.dataset.campaignId, seconds });
  if (!result?.ok) {
    showStatus(result?.error || "Could not change the time between Gmail accounts.", "error");
    return;
  }
  input.dataset.saved = String(seconds);
  if (result.settings) state.settings = result.settings;
  if (field) field.value = String(state.settings.betweenAccountSeconds ?? seconds);
  rememberCampaigns(result.campaigns, result.campaign, "campaign");
  renderProgress();
}

function progressGapControl(campaign) {
  const seconds = progressGapSeconds(campaign);
  const label = el("label", "progress-gap");
  label.append(document.createTextNode("Seconds between Gmail accounts"));
  const input = document.createElement("input");
  input.type = "number";
  input.min = "10";
  input.max = "86400";
  input.className = "progress-gap-input";
  input.dataset.campaignId = String(campaign.id || "");
  input.setAttribute("aria-label", "Seconds between Gmail accounts");
  const previous = document.activeElement;
  const editing = previous
    && previous.classList.contains("progress-gap-input")
    && previous.dataset.campaignId === input.dataset.campaignId;
  input.value = editing ? previous.value : String(seconds);
  input.dataset.saved = String(seconds);
  const hint = el("span", "progress-gap-hint", betweenAccountLabel(editing ? input.value : seconds));
  input.addEventListener("input", () => {
    hint.textContent = betweenAccountLabel(input.value);
  });
  input.addEventListener("change", () => commitProgressGap(input));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      input.blur();
    }
  });
  label.append(input, hint);
  return { label, input, editing };
}

function renderProgress() {
  clearInterval(progressTimer);
  const jobs = jobsForTab().filter((campaign) => campaign && campaign.status && campaign.status !== "idle");
  const live = jobs.filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
  const shown = live.length ? live : jobs.slice(-1);
  const panel = document.getElementById("progress");
  const paint = () => {
    renderDashboard();
    renderJobs();
    const currentJobs = jobsForTab().filter((campaign) => campaign && campaign.status && campaign.status !== "idle");
    const currentLive = currentJobs.filter((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
    const rows = currentLive.length ? currentLive : currentJobs.slice(-1);
    if (!rows.length) {
      panel.hidden = true;
      panel.replaceChildren();
      panel.dataset.key = "";
      return;
    }
    panel.hidden = false;
    const key = rows.map((campaign) => progressRowKey(campaign)).join("|");
    if (panel.dataset.key === key && panel.childElementCount === rows.length) {
      rows.forEach((campaign, index) => {
        const summary = progressSummary(campaign);
        const row = panel.children[index];
        const title = row.querySelector(".progress-title");
        const details = [...row.querySelectorAll(".progress-detail")];
        const lines = summary.lines || [];
        if (details.length !== lines.length) {
          panel.dataset.key = "";
          return;
        }
        if (title) title.textContent = summary.title;
        lines.forEach((line, lineIndex) => {
          details[lineIndex].textContent = line;
        });
        const intervalInput = row.querySelector(".progress-interval-input");
        if (intervalInput && document.activeElement !== intervalInput) {
          const seconds = progressIntervalSeconds(campaign);
          intervalInput.value = String(seconds);
          intervalInput.dataset.saved = String(seconds);
          const hint = intervalInput.parentElement?.querySelector(".progress-gap-hint");
          if (hint) hint.textContent = gapLabel(seconds);
        }
        const input = row.querySelector(".progress-gap-input");
        if (input && document.activeElement !== input) {
          const seconds = progressGapSeconds(campaign);
          input.value = String(seconds);
          input.dataset.saved = String(seconds);
          const hint = input.parentElement?.querySelector(".progress-gap-hint");
          if (hint) hint.textContent = betweenAccountLabel(seconds);
        }
      });
      if (panel.dataset.key === key) return;
    }
    panel.dataset.key = key;
    panel.replaceChildren();
    let focusInput = null;
    for (const campaign of rows) {
      const summary = progressSummary(campaign);
      const row = el("div", "progress-job");
      const copy = el("div", "progress-copy");
      copy.append(el("div", "progress-title", summary.title));
      for (const line of summary.lines || []) copy.append(el("div", "progress-detail", line));
      row.append(copy);
      const actions = el("div", "progress-actions");
      if (isActiveStatus(campaign.status)) {
        const pause = button("secondary", "Pause");
        pause.addEventListener("click", () => pauseCampaign(campaign.id));
        const stop = button("secondary", "Stop");
        stop.addEventListener("click", () => stopCampaign(campaign.id));
        actions.append(pause, stop);
      } else if (isPausedStatus(campaign.status)) {
        const resume = button("", "Resume");
        resume.addEventListener("click", () => resumeCampaign(campaign.id));
        const stop = button("secondary", "Stop");
        stop.addEventListener("click", () => stopCampaign(campaign.id));
        actions.append(resume, stop);
      }
      if (showsProgressInterval(campaign)) {
        const interval = progressIntervalControl(campaign);
        actions.append(interval.label);
        if (interval.editing) focusInput = interval.input;
      }
      if (showsProgressGap(campaign)) {
        const gap = progressGapControl(campaign);
        actions.append(gap.label);
        if (gap.editing) focusInput = gap.input;
      }
      if (actions.childElementCount) row.append(actions);
      panel.append(row);
    }
    if (focusInput) focusInput.focus();
  };
  paint();
  if (live.length || shown.some((campaign) => campaign.status === "scheduled" || (campaign.status === "running" && campaign.phase === "waiting"))) {
    progressTimer = setInterval(paint, 1000);
  }
}

function accountLabel(account) {
  if (!account) return "the next profile";
  const who = account.email || `Gmail ${account.gmailIndex}`;
  return `${account.envName} (${who})`;
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function appendLog(line) {
  if (!line) return;
  const key = `${line.at}|${line.message}`;
  if (seenLogs.has(key)) return;
  seenLogs.add(key);
  const item = el("li", `log-line ${line.level || "info"}`);
  item.append(el("time", "", new Date(line.at).toLocaleTimeString()), document.createTextNode(line.message));
  const log = document.getElementById("log");
  log.append(item);
  while (log.children.length > 200) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

function showTab(name) {
  const tabs = ["dashboard", "warmup", "peer", "followup", "contacts", "schedule"];
  state.tab = tabs.includes(name) ? name : "dashboard";
  document.body.dataset.tab = state.tab;
  if (state.tab !== "dashboard") closeDashboardList();
  for (const tab of tabs) {
    document.getElementById(`pane-${tab}`).hidden = state.tab !== tab;
    document.getElementById(`tab-${tab}`).setAttribute("aria-selected", state.tab === tab ? "true" : "false");
  }
  renderProfiles();
  applyCampaignToCards(campaignForTab());
  renderDashboard();
  renderProgress();
  syncButtons();
  if (!showsSendRecord()) closeSendLogModal();
  else renderSendLogModal();
}

function isCampaignRunning() {
  return ["campaign", "schedule", "warmup", "peer-warmup", "peer-delete", "followup", "analyse"].some((kind) => (
    jobsOfKind(kind).some((campaign) => isActiveStatus(campaign.status))
  ));
}

function tabJobBusy(tab = state.tab) {
  const own = campaignForTab(tab);
  // Only running/scheduled freeze Gmail rows; paused jobs stay editable.
  return isActiveStatus(own?.status);
}

function syncButtons() {
  const ownJobs = jobsForTab();
  const running = ownJobs.some((campaign) => isActiveStatus(campaign.status));
  const paused = ownJobs.some((campaign) => isPausedStatus(campaign.status));
  const anyRunning = isCampaignRunning();
  const noApi = !api;
  const busy = Boolean(state.busy);
  const locked = busy;
  const peerLive = [...jobsOfKind("peer-warmup"), ...jobsOfKind("peer-delete")]
    .some((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
  ["refresh", "open-selected", "read-gmail"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked || anyRunning;
  });
  ["import-contacts", "export-contacts", "clear-contacts", "schedule-import-contacts", "schedule-export-contacts", "schedule-clear-contacts"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked;
  });
  ["schedule-source-schedule", "schedule-source-contacts"].forEach((id) => {
    document.getElementById(id).disabled = locked;
  });
  document.querySelectorAll(".delete-contact, .delete-shared-file").forEach((node) => {
    node.disabled = noApi || locked;
  });
  ["select-all", "clear-all", "apply-limit"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked;
  });
  syncLimitChrome();
  ["source-morelogin", "source-chrome"].forEach((id) => {
    document.getElementById(id).disabled = locked || anyRunning;
  });
  ["api-base", "api-token"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked || anyRunning;
  });
  const control = controlJob("pause") || controlJob("resume") || controlJob("stop");
  const kind = control?.kind || tabKind();
  const jobName = kind === "peer-delete"
    ? "delete"
    : kind === "followup"
      ? "follow-up"
      : kind === "analyse"
        ? "analyse"
        : kind === "schedule"
          ? "scheduling"
        : kind === "peer-warmup"
          ? "Gmail warm-up"
          : kind === "warmup"
            ? "business warm-up"
            : "sending";
  const pauseButton = document.getElementById("pause");
  const stopButton = document.getElementById("stop");
  const resumeButton = document.getElementById("resume");
  pauseButton.textContent = "Pause";
  stopButton.textContent = "Stop";
  resumeButton.textContent = "Resume";
  pauseButton.title = `Pause ${jobName}`;
  stopButton.title = `Stop ${jobName}`;
  resumeButton.title = `Resume ${jobName}`;
  pauseButton.setAttribute("aria-label", pauseButton.title);
  stopButton.setAttribute("aria-label", stopButton.title);
  resumeButton.setAttribute("aria-label", resumeButton.title);
  document.getElementById("start").hidden = state.tab !== "contacts";
  document.getElementById("send-schedule").hidden = state.tab !== "schedule";
  document.getElementById("warmup-start").hidden = state.tab !== "warmup";
  document.getElementById("peer-warmup-start").hidden = state.tab !== "peer";
  document.getElementById("peer-delete-emails").hidden = state.tab !== "peer";
  document.getElementById("followup-start").hidden = state.tab !== "followup";
  document.getElementById("peer-clear-connections").hidden = state.tab !== "peer";
  document.getElementById("peer-clear-connections").disabled = noApi || peerLive;
  document.getElementById("pause").hidden = !running;
  document.getElementById("stop").hidden = !(running || paused);
  document.getElementById("resume").hidden = !paused;
  document.getElementById("status-pick").disabled = noApi || busy;
  ["email-language", "interval-time", "between-accounts", "default-limit"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked;
  });
  document.querySelectorAll("#send-schedule-list input, #schedule-apply-date, #schedule-apply-time, #schedule-apply-end-date, #schedule-apply-end-time, #schedule-per-gmail, #schedule-apply-all").forEach((node) => {
    node.disabled = noApi || locked;
  });
  if (document.getElementById("use-custom-templates").checked) {
    document.getElementById("email-language").disabled = true;
  }
  const templatesLocked = Boolean(api) && (locked || templateEditingLocked());
  ["use-custom-replies", "use-custom-followups", "custom-followup-input", "custom-followup-add", "custom-followup-cancel", "custom-followup-import", "custom-followup-sample", "custom-followup-clear"].forEach((id) => {
    const node = document.getElementById(id);
    if (node) node.disabled = templatesLocked;
  });
  setTemplateControlsDisabled(templatesLocked);
  ["subject", "body", "followup"].forEach(syncTemplateEditChrome);
  ["warmup-interval", "warmup-email", "warmup-company", "warmup-client"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked;
  });
  ["peer-interval", "peer-periods", "warmup-plan-start", "warmup-plan-step", "warmup-plan-cap", "use-custom-warmup-index", "warmup-index"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked;
  });
  ["custom-reply-input", "custom-reply-add", "custom-reply-import", "custom-reply-sample"].forEach((id) => {
    document.getElementById(id).disabled = locked;
  });
  document.querySelectorAll("[data-reply-index], [data-followup-index]").forEach((node) => {
    node.disabled = templatesLocked;
  });
  ["followup-interval", "followup-body", "followup-from", "followup-to", "followup-step1-days", "followup-step2-days", "followup-step1-body", "followup-step2-body"].forEach((id) => {
    document.getElementById(id).disabled = noApi || locked;
  });
  document.getElementById("followup-clear-dates").disabled = noApi || locked || tabJobBusy();
  if (peerLockSignature() !== state.peerLockKey) renderProfiles();
  setRowsLocked(locked);
  renderWarmupList();
  refreshStartButton();
}

function setRowsLocked(locked) {
  const freeze = Boolean(locked) && tabJobBusy();
  const hold = Boolean(state.busy);
  const peerBusy = profilesBusyElsewhere();
  document.querySelectorAll(".gmail-row").forEach((row) => {
    const held = peerBusy.has(String(row.dataset.envId || ""));
    row.dataset.peerBusy = held ? "1" : "";
    row.classList.toggle("is-peer-busy", held);
    const timed = Boolean(row.querySelector(".use-send-time")?.checked);
    const selected = Boolean(row.querySelector(".account-select")?.checked);
    const disable = hold || held || (freeze && (selected || timed));
    if (held) {
      const box = row.querySelector(".account-select");
      if (box) {
        box.checked = false;
        box.title = profileBlockTitle(row.dataset.envId);
      }
      row.classList.remove("is-selected");
    }
    row.classList.toggle("is-held", Boolean(freeze && timed));
    row.querySelectorAll("input, button, select").forEach((node) => {
      if (node.classList.contains("analyse-open") || node.classList.contains("send-log-open")) return;
      if (node.classList.contains("hide-gmail")) {
        node.disabled = hold || isCampaignRunning();
        return;
      }
      if (node.classList.contains("remove-from-send")) {
        node.disabled = hold;
        return;
      }
      if (node.classList.contains("status-select")) {
        const email = (row.dataset.email || "").trim();
        node.disabled = disable || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
        return;
      }
      node.disabled = disable;
    });
  });
  document.querySelectorAll(".profile-select").forEach((node) => {
    const envId = String(node.closest(".profile-node")?.dataset.node || "").replace(/^profile:/, "");
    const held = peerBusy.has(envId);
    const profile = node.closest(".profile-node");
    if (profile) profile.classList.toggle("is-peer-busy", held);
    node.dataset.peerBusy = held ? "1" : "";
    if (held) {
      node.checked = false;
      node.indeterminate = false;
      node.title = profileBlockTitle(envId);
    }
    node.disabled = hold || freeze || held || node.dataset.empty === "1";
  });
  document.querySelectorAll(".profile-followup-from, .profile-followup-to").forEach((node) => {
    const envId = String(node.closest(".profile-node")?.dataset.node || "").replace(/^profile:/, "");
    node.disabled = hold || freeze || peerBusy.has(envId);
  });
  document.querySelectorAll(".hide-profile, .show-profile, .show-gmail").forEach((node) => {
    node.disabled = hold || isCampaignRunning();
  });
}

function gapLabel(seconds, allowZero) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return "";
  if (allowZero && !(value >= 10)) return "At least 10 sec";
  if (!allowZero && value < 3) return "At least 3 sec";
  const total = Math.round(value);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (hours) parts.push(hours === 1 ? "1 hour" : `${hours} hours`);
  if (minutes) parts.push(`${minutes} min`);
  if (secs && hours === 0) parts.push(`${secs} sec`);
  return parts.join(" ");
}

function followupRangeReady(from, to) {
  const start = String(from || "").trim();
  const end = String(to || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return false;
  if (!end) return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(end) && end >= start;
}

function periodLabel(from, to) {
  const start = dayLabel(from);
  const end = dayLabel(to);
  if (start && end && start !== end) return `${start} to ${end}`;
  return start || end || "";
}

function dayLabel(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!match) return "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function paintTimeHints() {
  [
    ["warmup-interval", false],
    ["peer-interval", false],
    ["followup-interval", false],
    ["interval-time", false],
    ["between-accounts", true],
  ].forEach(([id, allowZero]) => {
    const hint = document.getElementById(`${id}-hint`);
    const input = document.getElementById(id);
    if (hint && input) hint.textContent = gapLabel(input.value, allowZero);
  });
}

function paintActionNote(selected) {
  const note = document.getElementById("action-note");
  if (!note) return;
  if (state.tab === "dashboard") {
    note.textContent = "Dashboard does not send. Open Contacts or Schedule to start.";
    return;
  }
  const count = selected.length;
  const gmails = count === 1 ? "1 Gmail" : `${count} Gmails`;
  if (state.tab === "followup") {
    if (!count) {
      note.textContent = "Check the Gmail accounts that should follow up.";
      return;
    }
    const wait = gapLabel(document.getElementById("followup-interval").value, false);
    const when = periodLabel(document.getElementById("followup-from").value, document.getElementById("followup-to").value);
    note.textContent = when
      ? `${gmails} · sent ${when} · ${wait} after each reply. An empty search skips that Gmail.`
      : `${gmails} · ${wait} after each reply. Set a sent period here, or on a Gmail row. An empty search skips that Gmail.`;
    return;
  }
  if (state.tab === "schedule") {
    const blocked = scheduleBlockReason(selected);
    const readyNote = schedulePerGmail()
      ? `${gmails} · each Gmail keeps its own start and end. Each email gets a random minute in that window, at least 10 minutes apart.`
      : `${gmails} · one start and end for every checked Gmail. Each email gets a random minute in that window, at least 10 minutes apart.`;
    note.textContent = blocked || readyNote;
    return;
  }
  if (state.tab === "contacts") {
    if (!count) {
      note.textContent = "Check the Gmail accounts that should email clients.";
      return;
    }
    const people = contactsMatchingCountry(state.contacts, "shared").length;
    const filtered = countryFilterSelection.shared.size && people !== state.contacts.length;
    const list = people
      ? `${people} shared contact${people === 1 ? "" : "s"}${filtered ? " in the selected countries" : ""} · `
      : (countryFilterSelection.shared.size ? "No shared contacts in the selected countries · " : "No shared list · ");
    const wait = gapLabel(document.getElementById("interval-time").value, false);
    note.textContent = `${gmails} · ${list}${wait} between emails from the same Gmail.`;
    return;
  }
  if (state.tab === "peer") {
    if (count < 2) {
      note.textContent = "Check at least two Gmail accounts.";
      return;
    }
    const periods = Number(document.getElementById("peer-periods").value) || 1;
    const rounds = periods === 1 ? "1 period" : `${periods} periods`;
    const wait = gapLabel(document.getElementById("peer-interval").value, false);
    note.textContent = `${gmails} email each other · ${rounds} · ${wait} between messages.`;
    return;
  }
  const business = selectedWarmupBusiness();
  const who = business?.email || "the business you select";
  if (!count) {
    note.textContent = `Check the Gmail accounts that should email ${who}.`;
    return;
  }
  const wait = gapLabel(document.getElementById("warmup-interval").value, false);
  note.textContent = count === 1
    ? `1 Gmail sends one email to ${who} · ${wait} apart.`
    : `${gmails} each send one email to ${who} · ${wait} apart.`;
}

function refreshStartButton() {
  paintTimeHints();
  renderSendScheduleList();
  paintScheduleRows();
  const busyProfiles = profilesBusyElsewhere();
  const selected = collectAccounts().filter((account) => account.selected && !busyProfiles.has(String(account.envId)));
  const namesReady = selected.length > 0 && selected.every((account) => account.senderName.trim() && account.limit >= 1);
  const timesReady = selected.every((account) => !account.scheduleSend || account.sendAt > 0);
  const ownLists = selected.every((account) => {
    const list = state.prefs[account.key]?.contacts;
    return Array.isArray(list) && list.length > 0;
  });
  const sharedReady = contactsMatchingCountry(state.contacts, "shared").length > 0;
  const scheduleWhich = scheduleSharedSource() === "schedule" ? "schedule" : "shared";
  const scheduleReadyList = contactsMatchingCountry(scheduleSharedContacts(), scheduleWhich).length > 0;
  const covered = namesReady && (sharedReady || ownLists);
  const scheduleCovered = namesReady && (scheduleReadyList || ownLists);
  const apiReady = Boolean(api) && !state.busy;
  const contactsIdle = apiReady;
  const warmupIdle = apiReady;
  const peerIdle = apiReady;
  const followupIdle = apiReady;
  const emailInterval = Number(document.getElementById("interval-time").value);
  const betweenAccounts = Number(document.getElementById("between-accounts").value);
  const templatesReady = customTemplatesReady();
  const pacingReady = emailInterval >= 3 && emailInterval <= 86400 && betweenAccounts >= 10 && betweenAccounts <= 86400;
  const contactsReady = templatesReady && contactsIdle && namesReady && covered && pacingReady;
  const scheduleListReady = templatesReady && contactsIdle && namesReady && scheduleCovered && pacingReady;
  document.getElementById("start").disabled = !(contactsReady && timesReady);
  const schedulePlans = schedulePlan(selected);
  const scheduleWindowOk = (account, stateOfWindow) => {
    const count = Number(schedulePlans.get(account.key)?.count) || 0;
    return !count || !stateOfWindow.invalid;
  };
  const sharedWindow = readSharedSchedule();
  const scheduleReady = selected.length > 0
    && [...schedulePlans.values()].some((plan) => Number(plan?.count) > 0)
    && (schedulePerGmail()
      ? [...document.querySelectorAll(".send-schedule-row[data-account-key]")].every((row) => {
        const account = selected.find((item) => item.key === row.dataset.accountKey) || { key: row.dataset.accountKey };
        return scheduleWindowOk(account, scheduleRowState(row, schedulePlans.get(account.key)));
      })
      : selected.every((account) => scheduleWindowOk(
        account,
        scheduleAssignmentState(account.email || account.envName || "Gmail", sharedWindow.date, sharedWindow.time, sharedWindow.endDate, sharedWindow.endTime, schedulePlans.get(account.key))
      )));
  document.getElementById("send-schedule").disabled = !(scheduleListReady && scheduleReady);
  const warmupInterval = Number(document.getElementById("warmup-interval").value);
  const peerInterval = Number(document.getElementById("peer-interval").value);
  const peerPeriods = Number(document.getElementById("peer-periods").value);
  const selectedBusiness = selectedWarmupBusiness();
  const listReady = Boolean(selectedBusiness)
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(selectedBusiness.email || "").trim())
    && String(selectedBusiness.firstName || "").trim()
    && String(selectedBusiness.company || "").trim();
  const warmupAccounts = selected.filter((account) => (
    account.senderName.trim()
    && account.limit >= 1
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)
  ));
  const warmupReady = templatesReady
    && warmupIdle
    && listReady
    && warmupAccounts.length > 0
    && warmupInterval >= 3
    && warmupInterval <= 86400;
  document.getElementById("warmup-start").disabled = !warmupReady;
  const peerAccounts = selected.filter((account) => account.senderName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email));
  const repliesReady = !document.getElementById("use-custom-replies").checked || templateList("customReplies").length > 0;
  const indexOn = document.getElementById("use-custom-warmup-index").checked;
  const indexReady = !indexOn || Boolean(String(document.getElementById("warmup-index").value || "").trim());
  const peerReady = templatesReady && repliesReady && indexReady && peerIdle && peerAccounts.length >= 2 && peerInterval >= 3 && peerInterval <= 86400 && peerPeriods >= 1 && peerPeriods <= 30;
  document.getElementById("peer-warmup-start").disabled = !peerReady;
  const deleteIdle = !jobsOfKind("peer-delete").some((campaign) => isActiveStatus(campaign.status) || isPausedStatus(campaign.status));
  const deleteReady = deleteIdle && indexReady && peerAccounts.length > 0;
  document.getElementById("peer-delete-emails").disabled = !deleteReady || Boolean(state.busy);
  const followupInterval = Number(document.getElementById("followup-interval").value);
  const followupBody = String(document.getElementById("followup-body").value || "").trim();
  const followupCustom = document.getElementById("use-custom-followups").checked;
  const followupTextReady = followupCustom ? templateList("customFollowups").length > 0 : Boolean(followupBody);
  const followupFrom = String(document.getElementById("followup-from").value || "").trim();
  const followupTo = String(document.getElementById("followup-to").value || "").trim();
  const followupDateOk = followupRangeReady(followupFrom, followupTo);
  const followupAccounts = selected.filter((account) => {
    const ownFrom = String(account.followupFrom || account.followupDate || "").trim();
    const ownTo = String(account.followupTo || "").trim();
    const ownReady = Boolean(ownFrom || ownTo) && followupRangeReady(ownFrom, ownTo);
    return account.senderName.trim()
      && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)
      && account.limit >= 1
      && (ownReady || (!ownFrom && !ownTo && followupDateOk));
  });
  const followupReady = followupIdle
    && followupAccounts.length > 0
    && followupAccounts.length === selected.length
    && followupTextReady
    && followupInterval >= 10
    && followupInterval <= 86400;
  document.getElementById("followup-start").disabled = !followupReady;
  const sequenceAccounts = selected.filter((account) => (
    account.senderName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)
  ));
  document.getElementById("followup-sequence").disabled = !(followupIdle && sequenceAccounts.length > 0 && followupTextReady && followupInterval >= 10 && followupInterval <= 86400);
  document.getElementById("warmup-plan-apply").disabled = !(peerIdle && peerAccounts.length >= 1);
  document.getElementById("warmup-plan-run").disabled = !peerReady;
  paintActionNote(selected);
  paintPeerConnections();
}

function showBanner(message) {
  const banner = document.getElementById("banner");
  banner.hidden = false;
  banner.textContent = message;
}

function setConnection(text, ok) {
  const node = document.getElementById("connection-status");
  node.textContent = text;
  node.classList.toggle("is-ok", Boolean(ok));
  node.classList.toggle("is-error", !ok);
}

function showStatus(message, type) {
  const status = document.getElementById("status");
  status.textContent = message || "";
  status.className = message ? `status ${type || ""}` : "status";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}
