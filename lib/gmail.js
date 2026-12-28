const path = require("path");
const { acquire, releasePort, findTarget, targetIdOf, forgetBrowser, isProtocolTimeout } = require("./browser-session");
const { gmailScheduleFieldText, nextFollowupScheduleAt } = require("./followup");

const SEND_MODIFIER = process.platform === "darwin" ? "Meta" : "Control";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pause(ms, isStopped) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    checkStop(isStopped);
    await delay(Math.min(500, end - Date.now()));
  }
}

function fatal(message) {
  const error = new Error(message);
  error.fatal = true;
  return error;
}

function isLoginUrl(url) {
  return /accounts\.google\.com|ServiceLogin|signin\/v2|\/challenge\//i.test(String(url || ""));
}

function firstPersonalName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (!name) return "";
  return name.split(" ")[0].slice(0, 80);
}

function mailboxNameKey(email, name) {
  const mail = String(email || "").trim().toLowerCase();
  const first = firstPersonalName(name);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || !first || /@/.test(first)) return "";
  return `${mail}-${first}`;
}

function looksLikePersonName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (!name || name.length > 80) return "";
  if (/@|https?:|\\|\/|\d{3,}/i.test(name)) return "";
  if (!/\p{L}/u.test(name)) return "";
  return name;
}

function pickAccountName(row) {
  if (!Array.isArray(row)) return "";
  const display = looksLikePersonName(row[2]);
  const given = looksLikePersonName(row[10]);
  const family = looksLikePersonName(row[11]);
  const combined = [given, family].filter(Boolean).join(" ");
  if (combined && (!display || (combined.length > display.length && combined.toLowerCase().includes(display.toLowerCase().split(" ")[0])))) {
    return combined.slice(0, 120);
  }
  return display.slice(0, 120);
}

function nameFromAccountLabel(label, email) {
  const text = String(label || "").replace(/\s+/g, " ").trim();
  if (!/google account/i.test(text)) return "";
  if (email && !text.toLowerCase().includes(String(email).toLowerCase())) return "";
  const match = text.match(/google account:\s*(.+?)(?:\s*\(|$)/i);
  return looksLikePersonName(match && match[1]).slice(0, 120);
}

function emailFromText(value) {
  const match = String(value || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0] : "";
}

function emailFromAccountRow(row) {
  if (Array.isArray(row)) {
    const preferred = emailFromText(row[3]);
    if (preferred) return preferred;
    for (const value of row) {
      if (Array.isArray(value)) continue;
      const email = emailFromText(value);
      if (email) return email;
    }
    return "";
  }
  return emailFromText(row);
}

function rowsFromListPayload(data) {
  const rows = [];
  const visit = (value) => {
    if (!Array.isArray(value)) return;
    const nested = value.some((item) => Array.isArray(item));
    const directEmail = !Array.isArray(value[3]) && emailFromText(value[3]);
    if (directEmail || (!nested && emailFromAccountRow(value))) rows.push(value);
    for (const child of value) {
      if (Array.isArray(child)) visit(child);
    }
  };
  visit(data);
  return rows;
}

function accountsFromListRows(listRows) {
  const found = [];
  const seen = new Set();
  for (const row of Array.isArray(listRows) ? listRows : []) {
    const email = emailFromAccountRow(row);
    const key = email.toLowerCase();
    if (!email || seen.has(key)) continue;
    seen.add(key);
    found.push({ index: found.length, email });
  }
  return found;
}

function jsonPayloadFromText(value) {
  const cleaned = String(value || "").replace(/^\uFEFF/, "").replace(/^\)\]\}'\s*/, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end <= start) return "";
  return cleaned.slice(start, end + 1);
}

function accountsFromListPayloads(payloads) {
  const groups = [];
  for (const payload of Array.isArray(payloads) ? payloads : []) {
    const text = jsonPayloadFromText(payload);
    if (!text) continue;
    try {
      const accounts = accountsFromListRows(rowsFromListPayload(JSON.parse(text)));
      if (accounts.length) groups.push(accounts);
    } catch (error) {}
  }
  groups.sort((left, right) => right.length - left.length);
  const found = [];
  const seen = new Set();
  for (const group of groups) {
    for (const account of group) {
      const key = String(account.email || "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      found.push({ index: found.length, email: account.email });
    }
  }
  return found;
}

function listRowsFromPayloads(payloads) {
  let best = [];
  for (const payload of Array.isArray(payloads) ? payloads : []) {
    const text = jsonPayloadFromText(payload);
    if (!text) continue;
    try {
      const rows = rowsFromListPayload(JSON.parse(text));
      if (rows.length > best.length) best = rows;
    } catch (error) {}
  }
  return best;
}

function mailboxIndexFromHref(rawHref) {
  const raw = String(rawHref || "");
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw, "https://mail.google.com");
  } catch (error) {
    return null;
  }
  const authuser = parsed.searchParams.get("authuser");
  if (/^\d+$/.test(authuser || "")) return Number(authuser);
  if (/mail\.google\.com$/i.test(parsed.hostname)) {
    const mail = parsed.pathname.match(/\/mail\/u\/(\d+)/i);
    if (mail) return Number(mail[1]);
  }
  return null;
}

function mailboxFromHint(hint) {
  const rawHref = String(hint && hint.href || "");
  const href = decodeURIComponentSafe(rawHref);
  const email = emailFromText(hint && hint.email) || emailFromText(href) || emailFromText(hint && hint.label);
  if (!email) return null;
  let index = null;
  if (/^\d+$/.test(String(hint && hint.authuser || ""))) index = Number(hint.authuser);
  if (index === null) index = mailboxIndexFromHref(rawHref);
  return { email, index };
}

function decodeURIComponentSafe(value) {
  const text = String(value || "").replace(/\+/g, " ");
  try {
    return decodeURIComponent(text);
  } catch (error) {
    return text;
  }
}

function mailboxesFromHints(hints) {
  const found = [];
  const seen = new Set();
  for (const hint of Array.isArray(hints) ? hints : []) {
    const mailbox = mailboxFromHint(hint);
    if (!mailbox) continue;
    const key = mailbox.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(mailbox);
  }
  return found;
}

const MAILBOX_PROBE_LIMIT = 30;

function combineDetectedMailboxes(fromProbe, fromSwitcher, fromList) {
  return mergeMailboxAccounts(
    [...(Array.isArray(fromProbe) ? fromProbe : []), ...(Array.isArray(fromSwitcher) ? fromSwitcher : [])],
    Array.isArray(fromList) ? fromList : []
  );
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function atomMailboxFromFeed(head) {
  const text = String(head || "");
  const title = (text.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const author = (text.match(/<author>[\s\S]*?<email>([^<]+)<\/email>/i) || [])[1] || "";
  return emailFromText(decodeXml(title)) || emailFromText(decodeXml(author)) || emailFromText(decodeXml(text));
}

function feedProbeSettled(feeds) {
  if (!Array.isArray(feeds) || !feeds.length) return false;
  const last = feeds[feeds.length - 1];
  const ended = Boolean(last && (last.missing || last.redirected || !last.head));
  const capped = feeds.length >= MAILBOX_PROBE_LIMIT && feeds.every((feed) => feed && feed.head && !feed.missing && !feed.redirected);
  if (!ended && !capped) return false;
  const usable = feeds.filter((feed) => feed && feed.head && !feed.missing && !feed.redirected);
  return usable.length > 0 && mailboxesFromFeeds(feeds).length === usable.length;
}

function mailboxesFromFeeds(feeds) {
  const found = [];
  const seen = new Set();
  for (const feed of Array.isArray(feeds) ? feeds : []) {
    if (!feed || feed.redirected || feed.missing) continue;
    const index = Number(feed.index);
    const email = atomMailboxFromFeed(feed.head || "");
    if (!email || !Number.isInteger(index) || index < 0) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ index, email });
  }
  return found;
}

function signedInMailboxes(feeds, openPages) {
  const rejected = new Set();
  for (const feed of Array.isArray(feeds) ? feeds : []) {
    if (!feed) continue;
    const index = Number(feed.index);
    if (!Number.isInteger(index) || index < 0) continue;
    const signedIn = feed.head && !feed.missing && !feed.redirected;
    if (!signedIn) rejected.add(index);
  }
  const pages = withKnownIndex(openPages).filter((account) => !rejected.has(account.index));
  return mergeMailboxAccounts([...mailboxesFromFeeds(feeds), ...pages], []);
}

function withKnownIndex(accounts) {
  const found = [];
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (!account || account.index === null || account.index === undefined || account.index === "") continue;
    const index = Number(account.index);
    const email = String(account.email || "").trim();
    if (!email || !Number.isInteger(index) || index < 0) continue;
    found.push({ index, email });
  }
  return found;
}

function mergeMailboxAccounts(preferred, extra) {
  const usedEmails = new Set();
  const usedIndexes = new Set();
  const result = [];
  const add = (index, email) => {
    const clean = String(email || "").trim();
    const key = clean.toLowerCase();
    const at = Number(index);
    if (!clean || !Number.isInteger(at) || at < 0) return false;
    if (usedEmails.has(key) || usedIndexes.has(at)) return false;
    usedEmails.add(key);
    usedIndexes.add(at);
    result.push({ index: at, email: clean });
    return true;
  };
  for (const account of [...(preferred || []), ...(extra || [])]) {
    add(account && account.index, account && account.email);
  }
  for (const account of [...(extra || []), ...(preferred || [])]) {
    const email = String(account && account.email || "").trim();
    if (!email || usedEmails.has(email.toLowerCase())) continue;
    let index = 0;
    while (usedIndexes.has(index)) index += 1;
    add(index, email);
  }
  return result.sort((left, right) => left.index - right.index);
}

function attachAccountNames(accounts, listRows, labels) {
  const rows = Array.isArray(listRows) ? listRows : [];
  const captions = Array.isArray(labels) ? labels : [];
  return (Array.isArray(accounts) ? accounts : []).map((account) => {
    const email = String(account?.email || "");
    const row = rows.find((item) => emailFromAccountRow(item).toLowerCase() === email.toLowerCase());
    const fromRow = row ? pickAccountName(row) : "";
    const fromLabel = captions.map((label) => nameFromAccountLabel(label, email)).find(Boolean) || "";
    const name = fromLabel.length > fromRow.length ? fromLabel : fromRow;
    return {
      index: Number(account.index) || 0,
      email,
      name,
    };
  });
}

function gmailAccountIndex(url) {
  const match = String(url || "").match(/\/mail\/u\/(\d+)/);
  return match ? Number(match[1]) : null;
}

function mailboxMatches(actual, expected) {
  const wanted = String(expected || "").trim().toLowerCase();
  if (!wanted) return true;
  return String(actual || "").trim().toLowerCase() === wanted;
}

async function readOpenMailbox(page, index) {
  const accountIndex = Number(index) || 0;
  return page.evaluate(async (wantedIndex) => {
    try {
      const response = await fetch(`https://mail.google.com/mail/u/${wantedIndex}/feed/atom`, {
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
      const finalIndex = (response.url.match(/\/mail\/u\/(\d+)/) || [])[1];
      if (finalIndex !== undefined && Number(finalIndex) !== Number(wantedIndex)) return "";
      if (!response.ok) return "";
      const xml = await response.text();
      const head = xml.split(/<entry[\s>]/i)[0];
      const emailMatch = head.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      return emailMatch ? emailMatch[0] : "";
    } catch (error) {
      return "";
    }
  }, accountIndex);
}

function checkStop(isStopped) {
  if (typeof isStopped === "function" && isStopped()) {
    const error = new Error("Stopped");
    error.code = "STOP";
    throw error;
  }
}

async function pageForTarget(browser, targetId) {
  const wanted = String(targetId || "");
  const started = Date.now();
  while (Date.now() - started < 10000) {
    if (typeof browser.pages === "function") {
      let pages = [];
      try {
        pages = await browser.pages();
      } catch (error) {
        pages = [];
      }
      for (const page of pages || []) {
        const target = page && typeof page.target === "function" ? page.target() : null;
        if (target && targetIdOf(target) === wanted) return page;
      }
    }
    const target = findTarget(browser, wanted);
    if (target && typeof target.page === "function") {
      const page = await target.page();
      if (page) return page;
    }
    await delay(250);
  }
  throw new Error("That Chrome profile tab is not available. Click Open and try again.");
}

async function withBrowser(debugPort, fn, options = {}) {
  const browserWSEndpoint = options.browserWSEndpoint || "";
  let browser = await acquire({ debugPort, browserWSEndpoint });
  const run = async (active) => {
    if (!options.targetId) return fn(active);
    const page = await pageForTarget(active, options.targetId);
    // Keep operating on the opened Chrome tab, but expose the real browser so
    // extra Gmail mailbox tabs can still be closed during send/reply/delete.
    const scope = {
      preservePage: true,
      realBrowser: active,
      connected: active.connected,
      async pages() {
        return page.isClosed() ? [] : [page];
      },
      async newPage() {
        if (page.isClosed()) throw new Error("The Chrome profile tab was closed. Click Open and try again.");
        return page;
      },
      browserContexts() {
        return typeof active.browserContexts === "function" ? active.browserContexts() : [];
      },
      targets() {
        return typeof active.targets === "function" ? active.targets() : [];
      },
    };
    return fn(scope);
  };
  try {
    return await run(browser);
  } catch (error) {
    if (!isProtocolTimeout(error)) throw error;
    forgetBrowser(browser);
    await browser.disconnect().catch(() => {});
    browser = await acquire({ debugPort, browserWSEndpoint, forceNew: true });
    try {
      return await run(browser);
    } catch (retryError) {
      if (isProtocolTimeout(retryError)) {
        forgetBrowser(browser);
        throw fatal(`Browser debugging timed out. Close extra tabs in that profile, then press Resume. ${retryError.message || retryError}`);
      }
      throw retryError;
    }
  } finally {
    await releasePort(browser);
  }
}

function inboxReady(index, email) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  const match = location.href.match(/\/mail\/u\/(\d+)/);
  const indexOk = Boolean(match) && Number(match[1]) === Number(index);
  const wanted = String(email || "").trim().toLowerCase();
  const titleOk = Boolean(wanted) && String(document.title || "").toLowerCase().includes(wanted);
  if (!indexOk && !titleOk) return false;
  const classicButton = document.querySelector('div[role="button"][gh="cm"]');
  if (isVisible(classicButton)) return true;
  const styledButton = document.querySelector('div.T-I.T-I-KE[role="button"]');
  if (isVisible(styledButton)) return true;
  const composeLabels = ["compose", "rédiger", "escribir", "schreiben", "scrivi", "escrever"];
  const buttons = document.querySelectorAll('div[role="button"]');
  for (const button of buttons) {
    const label = (button.getAttribute("aria-label") || button.textContent || "").trim().toLowerCase();
    if (composeLabels.some((text) => label === text || label.startsWith(`${text} `)) && isVisible(button)) return true;
  }
  return false;
}

function clickComposeButtonInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function find() {
    const classicButton = document.querySelector('div[role="button"][gh="cm"]');
    if (isVisible(classicButton)) return classicButton;
    const styledButton = document.querySelector('div.T-I.T-I-KE[role="button"]');
    if (isVisible(styledButton)) return styledButton;
    const composeLabels = ["compose", "rédiger", "escribir", "schreiben", "scrivi", "escrever"];
    const buttons = document.querySelectorAll('div[role="button"]');
    for (const button of buttons) {
      const label = (button.getAttribute("aria-label") || button.textContent || "").trim().toLowerCase();
      if (composeLabels.some((text) => label === text || label.startsWith(`${text} `)) && isVisible(button)) return button;
    }
    return null;
  }

  const button = find();
  if (!button) return false;
  button.scrollIntoView({ block: "center", inline: "nearest" });
  // One activation. element.click() already sends the click sequence; a second
  // synthetic click opens another compose window.
  button.click();
  return true;
}

function composeButtonPointInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function find() {
    const classicButton = document.querySelector('div[role="button"][gh="cm"]');
    if (isVisible(classicButton)) return classicButton;
    const styledButton = document.querySelector('div.T-I.T-I-KE[role="button"]');
    if (isVisible(styledButton)) return styledButton;
    const composeLabels = ["compose", "rédiger", "escribir", "schreiben", "scrivi", "escrever"];
    const buttons = document.querySelectorAll('div[role="button"]');
    for (const button of buttons) {
      const label = (button.getAttribute("aria-label") || button.textContent || "").trim().toLowerCase();
      if (composeLabels.some((text) => label === text || label.startsWith(`${text} `)) && isVisible(button)) return button;
    }
    return null;
  }

  const button = find();
  if (!button) return null;
  button.scrollIntoView({ block: "center", inline: "nearest" });
  const rect = button.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function composeOpenPlan(openCount, clicked) {
  const count = Number(openCount) || 0;
  if (clicked) return count > 1 ? "close-extras" : "wait";
  if (count > 0) return "close-all";
  return "click";
}

function expandCollapsedComposeInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function labelOf(node) {
    return `${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-tooltip") || ""}`
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function isCompose(node) {
    if (node.querySelector('input[name="subjectbox"]')) return true;
    return labelOf(node).includes("new message");
  }

  const nodes = [...document.querySelectorAll('div[role="dialog"], div[role="region"]')];
  const matched = nodes.filter((node) => isVisible(node) && isCompose(node));
  const open = matched.filter((node) => !matched.some((other) => other !== node && node.contains(other)));
  if (!open.length) return "missing";

  function collapsed(root) {
    const subject = root.querySelector('input[name="subjectbox"]');
    if (!isVisible(subject)) return true;
    return root.getBoundingClientRect().height < 160;
  }

  if (open.every((root) => !collapsed(root))) return "expanded";

  function pick(buttons, accept) {
    return buttons.find((button) => isVisible(button) && accept(labelOf(button)));
  }

  let clicked = false;
  for (const root of open) {
    if (!collapsed(root)) continue;
    const buttons = [...root.querySelectorAll('[role="button"], button')];
    const target = pick(buttons, (label) => label === "maximize" || label.startsWith("maximize ") || label === "expand" || label.startsWith("expand "))
      || pick(buttons, (label) => label === "new message" || label.startsWith("new message "))
      || pick(buttons, (label) => !label.includes("exit") && (label === "full screen" || label.startsWith("full screen")));
    if (!target) continue;
    target.click();
    clicked = true;
  }
  return clicked ? "clicked" : "collapsed";
}

async function enableCdpInput(page) {
  if (!page || typeof page.createCDPSession !== "function") return null;
  const apply = async (client) => {
    await client.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    try {
      await client.send("Input.setIgnoreInputEvents", { ignore: false });
    } catch (error) {}
    return client;
  };
  if (page.__mailCarrierInput) {
    try {
      return await apply(page.__mailCarrierInput);
    } catch (error) {
      page.__mailCarrierInput = null;
    }
  }
  try {
    const session = await Promise.race([
      page.createCDPSession(),
      delay(5000).then(() => null),
    ]);
    if (!session) return null;
    page.__mailCarrierInput = session;
    return await apply(session);
  } catch (error) {
    page.__mailCarrierInput = null;
    return null;
  }
}

// Gmail's /mail/u/N/feed/atom returns HTTP 401 Basic Auth when the mailbox is
// missing or signed out. A top-level navigation (or some Chromium forks on
// credentialed fetch) then shows the Username/Password dialog in MoreLogin.
// Cancel those challenges so detection never pops that dialog.
async function suppressHttpAuthDialog(page) {
  if (!page || typeof page.createCDPSession !== "function") return () => {};
  let session = null;
  const onAuth = async (event) => {
    try {
      await session.send("Fetch.continueWithAuth", {
        requestId: event.requestId,
        authChallengeResponse: { response: "CancelAuth" },
      });
    } catch (error) {}
  };
  const onPaused = async (event) => {
    try {
      await session.send("Fetch.continueRequest", { requestId: event.requestId });
    } catch (error) {}
  };
  try {
    session = await Promise.race([
      page.createCDPSession(),
      delay(5000).then(() => null),
    ]);
    if (!session) return () => {};
    await session.send("Fetch.enable", { handleAuthRequests: true });
    session.on("Fetch.authRequired", onAuth);
    session.on("Fetch.requestPaused", onPaused);
  } catch (error) {
    return () => {};
  }
  return async () => {
    try {
      session.off("Fetch.authRequired", onAuth);
      session.off("Fetch.requestPaused", onPaused);
      await session.send("Fetch.disable").catch(() => {});
    } catch (error) {}
  };
}

async function landInput(page) {
  await enableCdpInput(page);
}

async function cdpClick(page, x, y) {
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);
  const session = await enableCdpInput(page);
  if (session) {
    let pressed = false;
    try {
      await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py });
      await session.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: px,
        y: py,
        button: "left",
        clickCount: 1,
      });
      pressed = true;
      await delay(40);
    } catch (error) {
    }
    try {
      await session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: px,
        y: py,
        button: "left",
        clickCount: 1,
      });
    } catch (error) {}
    try {
      await page.mouse.up({ button: "left" });
    } catch (error) {}
    if (pressed) return;
  }
  await page.mouse.click(px, py, { delay: 40 });
}

function openComposeRouteInPage() {
  const next = "#inbox?compose=new";
  const hash = String(location.hash || "");
  if (/[?&]compose=new(?:&|$)/i.test(hash)) return "already";
  location.hash = next;
  return "set";
}

async function activateComposeButton(page) {
  const point = await page.evaluate(composeButtonPointInPage);
  if (!point) return false;
  try {
    await landInput(page);
    await cdpClick(page, point.x, point.y);
    return true;
  } catch (error) {
    return page.evaluate(clickComposeButtonInPage);
  }
}

async function expandCollapsedCompose(page) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let state = "missing";
    try {
      state = await page.evaluate(expandCollapsedComposeInPage);
    } catch (error) {
      return false;
    }
    if (state === "expanded") return true;
    if (state === "clicked") {
      await delay(300);
      continue;
    }
    if (state === "collapsed" && attempt < 4) {
      await delay(300);
      continue;
    }
    return false;
  }
  try {
    return (await page.evaluate(expandCollapsedComposeInPage)) === "expanded";
  } catch (error) {
    return false;
  }
}

function inspectComposeWindows(action) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function roots() {
    const nodes = [...document.querySelectorAll('div[role="dialog"], div[role="region"]')];
    const matched = nodes.filter((node) => {
      if (!isVisible(node)) return false;
      if (node.querySelector('input[name="subjectbox"]')) return true;
      const label = (node.getAttribute("aria-label") || "").toLowerCase();
      return label.includes("new message");
    });
    if (!matched.length) {
      const subject = [...document.querySelectorAll('input[name="subjectbox"]')].find(isVisible);
      if (subject) matched.push(subject.closest('[role="dialog"], [role="region"], form') || subject.parentElement || subject);
    }
    return matched.filter((node) => !matched.some((other) => other !== node && node.contains(other)));
  }

  function closeButton(root) {
    let host = root;
    let current = root;
    while (current && current !== document.body) {
      const role = (current.getAttribute && current.getAttribute("role")) || "";
      const label = ((current.getAttribute && current.getAttribute("aria-label")) || "").toLowerCase();
      if (role === "dialog" || label.includes("new message")) host = current;
      current = current.parentElement;
    }
    return host.querySelector('[aria-label="Save & close"], [data-tooltip="Save & close"], [aria-label*="Discard draft"], [data-tooltip*="Discard draft"]');
  }

  const open = roots();
  if (action === "close-all" || action === "close-extras") {
    const targets = action === "close-extras" ? open.slice(0, -1) : open;
    const seen = new Set();
    for (const root of targets) {
      const button = closeButton(root);
      if (!button || seen.has(button)) continue;
      seen.add(button);
      button.click();
    }
  }
  return open.length;
}

function recipientAcceptedInPage(expected) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  const needle = String(expected || "").trim().toLowerCase();
  if (!needle) return false;
  const subjects = [...document.querySelectorAll('input[name="subjectbox"]')].filter(isVisible);
  const roots = [];
  for (const subject of subjects) {
    let node = subject;
    let root = subject.parentElement || subject;
    while (node && node !== document.body) {
      const role = (node.getAttribute && node.getAttribute("role")) || "";
      const label = ((node.getAttribute && node.getAttribute("aria-label")) || "").toLowerCase();
      if (role === "dialog" || label.includes("new message")) root = node;
      node = node.parentElement;
    }
    if (!roots.includes(root)) roots.push(root);
  }
  return roots.some((root) => {
    if ((root.innerText || "").toLowerCase().includes(needle)) return true;
    if ([...root.querySelectorAll("input, textarea")].some((field) => String(field.value || "").toLowerCase().includes(needle))) return true;
    return [...root.querySelectorAll("[email], [data-hovercard-id], [data-name]")].some((node) => {
      const blob = `${node.getAttribute("email") || ""} ${node.getAttribute("data-hovercard-id") || ""} ${node.getAttribute("data-name") || ""}`.toLowerCase();
      return blob.includes(needle);
    });
  });
}

function closeEmptyComposeWindows(expected) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function hasRecipient(root, needle) {
    if ((root.innerText || "").toLowerCase().includes(needle)) return true;
    return [...root.querySelectorAll("[email], [data-hovercard-id]")].some((node) => {
      const blob = `${node.getAttribute("email") || ""} ${node.getAttribute("data-hovercard-id") || ""}`.toLowerCase();
      return blob.includes(needle);
    });
  }

  function closeButton(root) {
    let host = root;
    let current = root;
    while (current && current !== document.body) {
      const role = (current.getAttribute && current.getAttribute("role")) || "";
      const label = ((current.getAttribute && current.getAttribute("aria-label")) || "").toLowerCase();
      if (role === "dialog" || label.includes("new message")) host = current;
      current = current.parentElement;
    }
    return host.querySelector('[aria-label="Save & close"], [data-tooltip="Save & close"], [aria-label*="Discard draft"], [data-tooltip*="Discard draft"]');
  }

  const needle = String(expected || "").trim().toLowerCase();
  const nodes = [...document.querySelectorAll('div[role="dialog"], div[role="region"]')];
  const matched = nodes.filter((node) => isVisible(node) && node.querySelector('input[name="subjectbox"]'));
  const open = matched.filter((node) => !matched.some((other) => other !== node && node.contains(other)));
  if (open.length <= 1 || !needle) return open.length;
  const filled = open.filter((root) => hasRecipient(root, needle));
  if (!filled.length) return open.length;
  for (const root of open) {
    if (filled.includes(root)) continue;
    const button = closeButton(root);
    if (button) button.click();
  }
  return open.length;
}

function inboxUrlOf(url, index, compose) {
  const accountIndex = Number(index) || 0;
  const text = String(url || "");
  if (/[?&]mailcarrier=/i.test(text)) return false;
  const inbox = gmailAccountIndex(text) === accountIndex && /mail\.google\.com\/mail/i.test(text);
  if (!inbox) return false;
  if (compose && !/compose=new/i.test(text)) return false;
  return true;
}

async function pageTitleOf(page) {
  try {
    if (page && typeof page.title === "function") return String(await page.title() || "");
  } catch (error) {}
  return "";
}

async function visibleMailboxEmail(page) {
  let fromPage = "";
  try {
    if (page && typeof page.evaluate === "function") {
      fromPage = await page.evaluate(signedInEmailInPage);
    }
  } catch (error) {
    fromPage = "";
  }
  if (fromPage) return fromPage;
  return emailFromText(await pageTitleOf(page));
}

async function pageShowsMailbox(page, index, email) {
  const url = pageUrl(page);
  if (inboxUrlOf(url, index, false)) return true;
  const wanted = String(email || "").trim().toLowerCase();
  if (!wanted || !/mail\.google\.com\/mail/i.test(url) || isLoginUrl(url)) return false;
  const title = (await pageTitleOf(page)).toLowerCase();
  if (title.includes(wanted)) return true;
  const visible = String(await visibleMailboxEmail(page) || "").trim().toLowerCase();
  return Boolean(visible) && visible === wanted;
}

function inboxNavigationPlan(url, index, navigations) {
  if (inboxUrlOf(url, index, false)) return "ready";
  if (Number(navigations) >= 2) return "wait";
  return "navigate";
}

function blankPageUrl(url) {
  const text = String(url || "").trim();
  return !text || text === "about:blank" || /^chrome:\/\/newtab/i.test(text) || /^chrome:\/\/new-tab-page/i.test(text);
}

function pageTargetId(page) {
  try {
    return targetIdOf(page && page.target && page.target()) || "";
  } catch (error) {
    return "";
  }
}

let protectedTargetLookup = () => [];

function setProtectedTargetLookup(fn) {
  protectedTargetLookup = typeof fn === "function" ? fn : () => [];
}

function protectedTargetIds(exceptId) {
  const skip = String(exceptId || "");
  const ids = new Set();
  let listed = [];
  try {
    listed = protectedTargetLookup() || [];
  } catch (error) {
    listed = [];
  }
  for (const id of listed) {
    const text = String(id || "");
    if (text && text !== skip) ids.add(text);
  }
  return ids;
}

async function closeExtraGmailPages(browser, keep) {
  if (!browser || !keep) return;
  const keepId = pageTargetId(keep);
  // Chrome keeps every profile on one browser connection. Tabs that belong to
  // another profile stay open. Leftover mailbox tabs from this profile still close.
  const spared = browser.preservePage ? protectedTargetIds(keepId) : new Set();
  const pages = await browserPages(browser, { all: true });
  for (const candidate of pages) {
    if (!candidate || candidate === keep) continue;
    const id = pageTargetId(candidate);
    if (keepId && id && id === keepId) continue;
    if (id && spared.has(id)) continue;
    if (!/mail\.google\.com\/mail/i.test(pageUrl(candidate))) continue;
    if (typeof candidate.close !== "function") continue;
    await candidate.close({ runBeforeUnload: false }).catch(() => {});
  }
}

async function inboxPageOnBrowser(browser, index, except, email) {
  if (!browser) return null;
  // Tabs Mail Carrier already owns belong to another profile. Warm-up must not
  // take the Contacts inbox, and Contacts must not take the warm-up inbox.
  const owned = protectedTargetIds("");
  const pages = await browserPages(browser, { all: true });
  for (const candidate of pages) {
    if (!candidate || candidate === except) continue;
    const id = pageTargetId(candidate);
    if (id && owned.has(id)) continue;
    if (await pageShowsMailbox(candidate, index, email)) return candidate;
  }
  return null;
}

function inboxUrlForAccount(index, email, compose) {
  const accountIndex = Number(index) || 0;
  const hash = `#inbox${compose ? "?compose=new" : ""}`;
  const mailbox = String(email || "").trim();
  if (mailbox.includes("@")) {
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}${hash}`;
  }
  return `https://mail.google.com/mail/u/${accountIndex}/${hash}`;
}

async function goToInbox(page, index, timeout, options = {}) {
  const accountIndex = Number(index) || 0;
  const started = Date.now();
  const limit = Math.max(5000, Number(timeout) || 90000);
  const stayOnPage = Boolean(options.browser && options.browser.preservePage);
  const mailboxEmail = String(options.email || "").trim();
  const onDialog = (dialog) => {
    dialog.accept().catch(() => {});
  };
  page.on("dialog", onDialog);
  let navigations = 0;
  let mismatches = 0;
  try {
    while (Date.now() - started < limit) {
      let current = "";
      try {
        current = String(page.url() || "");
      } catch (error) {
        current = "";
      }
      if (isLoginUrl(current) && Date.now() - started > 12000) {
        throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
      }
      // Stay on this profile tab when it is already the selected inbox. An
      // unchecked Gmail in the same browser must not pull sending onto another tab.
      if (await pageShowsMailbox(page, accountIndex, mailboxEmail)) return page;
      if (!stayOnPage) {
        const already = await inboxPageOnBrowser(options.browser, accountIndex, page, mailboxEmail);
        if (already) return already;
      }
      // compose=new is only the first load. Repeating it opens another tab, and
      // stopping after two tries left this tab off the inbox while warm-up used Chrome.
      navigations += 1;
      const compose = Boolean(options.compose) && navigations === 1;
      const landed = gmailAccountIndex(current);
      const wrongAccount = landed !== null && landed !== accountIndex;
      if (wrongAccount) mismatches += 1;
      // Try the mailbox index first. If Gmail stays on an unchecked account,
      // open the selected address directly.
      const target = navigations > 1 && mailboxEmail && (wrongAccount || mismatches > 0)
        ? inboxUrlForAccount(accountIndex, mailboxEmail, compose)
        : `https://mail.google.com/mail/u/${accountIndex}/#inbox${compose ? "?compose=new" : ""}`;
      const remaining = Math.max(1000, limit - (Date.now() - started));
      try {
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: Math.min(20000, remaining) });
      } catch (error) {
        // The inbox may have opened in another tab. The next loop adopts that tab.
      }
      try {
        current = String(page.url() || "");
      } catch (readError) {
        current = "";
      }
      if (await pageShowsMailbox(page, accountIndex, mailboxEmail)) return page;
      const opened = await inboxPageOnBrowser(options.browser, accountIndex, page, mailboxEmail);
      if (opened) return opened;
      await delay(400);
    }
    let finalUrl = "";
    try {
      finalUrl = String(page.url() || "");
    } catch (error) {
      finalUrl = "";
    }
    if (isLoginUrl(finalUrl)) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    throw new Error("Gmail inbox did not open.");
  } finally {
    page.off("dialog", onDialog);
  }
}

function pageUrl(page) {
  try {
    return String(page.url() || "");
  } catch (error) {
    return "";
  }
}

async function browserPages(browser, options = {}) {
  // By default stay on the scoped browser (Chrome preservePage). Pass all:true
  // when closing leftover mailbox tabs across the real browser.
  const source = options.all && browser && browser.realBrowser ? browser.realBrowser : browser;
  const pages = [];
  const seen = new Set();
  const add = (page) => {
    if (!page) return;
    let id = "";
    try {
      id = targetIdOf(page.target && page.target()) || "";
    } catch (error) {
      id = "";
    }
    if (id) {
      if (seen.has(id)) return;
      seen.add(id);
    }
    pages.push(page);
  };
  const collect = async (getter) => {
    if (typeof getter !== "function") return;
    try {
      for (const page of await getter()) add(page);
    } catch (error) {}
  };
  if (source && typeof source.pages === "function") await collect(() => source.pages());
  if (source && typeof source.browserContexts === "function") {
    for (const context of source.browserContexts() || []) {
      if (context && typeof context.pages === "function") await collect(() => context.pages());
    }
  }
  return pages;
}

function pickSignedInContext(browser, pages) {
  const gmail = (pages || []).find((page) => pageUrl(page).includes("mail.google.com/mail"));
  const web = gmail || (pages || []).find((page) => /^https?:/i.test(pageUrl(page)) && !isLoginUrl(pageUrl(page)));
  if (web && typeof web.browserContext === "function") {
    const context = web.browserContext();
    if (context) return context;
  }
  if (browser && typeof browser.browserContexts === "function") {
    const contexts = browser.browserContexts() || [];
    if (contexts.length > 1) return contexts[contexts.length - 1];
  }
  return null;
}

async function openGmailPage(browser, gmailIndex, navigateToInbox, options = {}) {
  const scoped = await browserPages(browser);
  const all = await browserPages(browser, { all: true });
  const index = Number(gmailIndex) || 0;
  const owned = protectedTargetIds("");
  const exactInbox = async (list, skipOwned) => {
    for (const candidate of list) {
      if (!(await pageShowsMailbox(candidate, index, options.email || ""))) continue;
      if (skipOwned) {
        const id = pageTargetId(candidate);
        if (id && owned.has(id) && !scoped.includes(candidate)) continue;
      }
      return candidate;
    }
    return null;
  };
  // This profile's own tab comes first. A new inbox tab in the same Chrome is
  // used only when it is not the tab warm-up or another profile already owns.
  // Chrome keeps one operating tab per profile, even when other Gmail accounts
  // in that browser are unchecked and still signed in.
  let page = browser.preservePage
    ? (await exactInbox(scoped, false)
      || scoped.find((candidate) => pageUrl(candidate).includes("mail.google.com/mail"))
      || scoped.find((candidate) => blankPageUrl(pageUrl(candidate)))
      || null)
    : (await exactInbox(scoped, false) || await exactInbox(all, true));
  let created = false;
  if (!page) {
    page = scoped.find((candidate) => pageUrl(candidate).includes("mail.google.com/mail"))
      || scoped.find((candidate) => blankPageUrl(pageUrl(candidate)))
      || null;
  }
  if (!page) {
    const context = browser.preservePage ? null : pickSignedInContext(browser, scoped);
    if (context && typeof context.newPage === "function") page = await context.newPage();
    else page = await browser.newPage();
    created = !browser.preservePage;
  }
  try {
    if (!options.skipInbox && (navigateToInbox || !(await pageShowsMailbox(page, index, options.email || "")))) {
      const opened = await goToInbox(page, index, options.timeout || 90000, {
        compose: options.compose === true,
        browser,
        email: options.email || "",
      });
      if (opened) page = opened;
    }
  } finally {
    await closeExtraGmailPages(browser, page);
  }
  if (!options.skipInbox && page && !(await pageShowsMailbox(page, index, options.email || ""))) {
    const opened = await goToInbox(page, index, options.timeout || 90000, {
      compose: options.compose === true,
      browser,
      email: options.email || "",
    });
    if (opened) page = opened;
    await closeExtraGmailPages(browser, page);
  }
  if (options.focus !== false) {
    await page.bringToFront().catch(() => {});
    // Chrome drops keyboard and clicks until this tab is the foreground window.
    if (browser && browser.preservePage) await delay(250);
  }
  return { page, created };
}

function signedInEmailInPage() {
  const labels = [...document.querySelectorAll("[aria-label]")]
    .map((node) => node.getAttribute("aria-label") || "");
  const account = labels.find((label) => /google account/i.test(label) && /@/.test(label));
  const source = account || document.title || "";
  const match = String(source).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0] : "";
}

async function accountDirectoryInPage() {
  const labels = [...document.querySelectorAll("[aria-label]")]
    .map((node) => node.getAttribute("aria-label") || "")
    .filter((label) => /google account/i.test(label));
  const payloads = [];
  const urls = [
    "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&mo=1&mn=1&json=standard",
    "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&json=standard",
  ];
  for (const url of urls) {
    try {
      const response = await fetch(url, { credentials: "include", cache: "no-store" });
      if (!response.ok) continue;
      payloads.push((await response.text()).replace(/^\)\]\}'\n?/, ""));
    } catch (error) {}
  }
  return { payloads, labels };
}

function collectMailboxHintsInPage() {
  const hints = [];
  document.querySelectorAll("a[href], [data-email], [data-identifier], [data-authuser]").forEach((node) => {
    const href = node.getAttribute("href") || "";
    const email = node.getAttribute("data-email") || node.getAttribute("data-identifier") || "";
    const authuser = node.getAttribute("data-authuser") || "";
    const label = node.getAttribute("aria-label") || "";
    const accountLink = email || authuser || /google account/i.test(label)
      || /accounts\.google\.com|AccountChooser|SignOutOptions|authuser=/i.test(href);
    if (!accountLink) return;
    hints.push({ href, email, authuser, label });
  });
  return hints;
}

async function openProbePage(browser) {
  const pages = await browserPages(browser);
  if (browser.preservePage) {
    return { page: pages[0] || await browser.newPage(), created: false };
  }
  // Prefer a fresh tab so Refresh does not move the user's Gmail view or
  // navigate their tab to endpoints that can trigger Chrome's HTTP auth dialog.
  const context = pickSignedInContext(browser, pages);
  try {
    if (context && typeof context.newPage === "function") {
      return { page: await context.newPage(), created: true };
    }
  } catch (error) {}
  try {
    return { page: await browser.newPage(), created: true };
  } catch (error) {}
  const openGmail = pages.find((page) => {
    const url = pageUrl(page);
    return /mail\.google\.com\/mail/i.test(url) && !isLoginUrl(url);
  });
  if (openGmail) return { page: openGmail, created: false };
  return { page: pages[0] || await browser.newPage(), created: false };
}

async function readMailboxAtIndex(page, index) {
  const target = `https://mail.google.com/mail/u/${index}/#inbox`;
  const started = Date.now();
  try {
    await page.goto(target, { waitUntil: "domcontentloaded", timeout: 8000 });
  } catch (error) {}
  let mismatchSince = 0;
  while (Date.now() - started < 8000) {
    const url = pageUrl(page);
    if (isLoginUrl(url)) {
      if (Date.now() - started > 2500) return { ok: false, signedOut: true };
    } else {
      const landed = gmailAccountIndex(url);
      if (landed === index) {
        mismatchSince = 0;
        const fromPage = await page.evaluate(signedInEmailInPage).catch(() => "");
        if (fromPage) return { ok: true, email: fromPage };
        const fromFeed = await readOpenMailbox(page, index);
        if (fromFeed) return { ok: true, email: fromFeed };
      } else if (landed !== null) {
        if (!mismatchSince) mismatchSince = Date.now();
        else if (Date.now() - mismatchSince > 1200) return { ok: false };
      } else {
        mismatchSince = 0;
      }
    }
    await delay(300);
  }
  return { ok: false };
}

async function probeAllInPage(limit) {
  function cutHead(xml) {
    return String(xml || "").split(/<entry[\s>]/i)[0].slice(0, 8000);
  }

  async function probe(index) {
    try {
      const response = await fetch(`https://mail.google.com/mail/u/${index}/feed/atom`, {
        credentials: "include",
        cache: "no-store",
      });
      const finalUrl = String(response.url || "");
      const finalIndex = (finalUrl.match(/\/mail\/u\/(\d+)/) || [])[1];
      if (finalIndex !== undefined && Number(finalIndex) !== index) return { index, redirected: true };
      if (!response.ok) return { index, missing: true };
      const xml = await response.text();
      if (!xml.includes("<feed")) return { index, missing: true };
      return { index, head: cutHead(xml) };
    } catch (error) {
      return { index, missing: true };
    }
  }

  const count = Math.max(1, Math.min(40, Number(limit) || 30));
  const urls = [
    "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&mo=1&mn=1&json=standard",
    "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&listPages=0&json=standard&mo=1",
    "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&json=standard",
  ];
  const directory = Promise.all(urls.map(async (url) => {
    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return "";
      return await response.text();
    } catch (error) {
      return "";
    }
  }));
  const feeds = [];
  const batchSize = 6;
  const maxGap = 3;
  let consecutiveMisses = 0;
  let confirmingGap = false;
  for (let start = 0; start < count; start += batchSize) {
    const end = Math.min(start + batchSize, count);
    const rows = await Promise.all(Array.from({ length: end - start }, (_, offset) => probe(start + offset)));
    for (const row of rows) {
      feeds.push(row);
      const signedIn = row && row.head && !row.missing && !row.redirected;
      consecutiveMisses = signedIn ? 0 : consecutiveMisses + 1;
    }
    if (consecutiveMisses < maxGap) {
      confirmingGap = false;
      continue;
    }
    if (confirmingGap) break;
    confirmingGap = true;
  }
  const payloads = (await directory).filter(Boolean);

  const labels = [...document.querySelectorAll("[aria-label]")]
    .map((node) => node.getAttribute("aria-label") || "")
    .filter((label) => /google account/i.test(label));
  return { feeds, payloads, labels };
}

async function focusGmailInbox(debugPort, targetId, options = {}) {
  const index = Number(options.gmailIndex) || 0;
  return withBrowser(debugPort, async (browser) => {
    await openGmailPage(browser, index, true, {
      timeout: 90000,
      focus: options.focus === true,
      compose: options.compose === true,
      email: options.email || "",
    });
  }, { targetId: targetId || "", browserWSEndpoint: options.browserWSEndpoint || "" });
}

async function mailboxHintsFromPage(page) {
  const hints = [];
  const frames = typeof page.frames === "function" ? page.frames() : [];
  const targets = frames.length ? frames : [page];
  for (const frame of targets) {
    try {
      const batch = await frame.evaluate(collectMailboxHintsInPage);
      if (Array.isArray(batch)) hints.push(...batch);
    } catch (error) {}
  }
  return hints;
}

async function readSwitcherAccounts(page) {
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("[aria-label]")]
      .find((node) => /google account/i.test(node.getAttribute("aria-label") || ""));
    if (button) button.click();
  }).catch(() => {});
  let hints = [];
  let lastCount = -1;
  let stable = 0;
  const started = Date.now();
  while (Date.now() - started < 4000) {
    hints = await mailboxHintsFromPage(page);
    const count = mailboxesFromHints(hints).length;
    if (count > 0 && count === lastCount) {
      stable += 1;
      if (stable >= 2) break;
    } else {
      stable = 0;
    }
    lastCount = count;
    await delay(300);
  }
  await page.keyboard.press("Escape").catch(() => {});
  return mailboxesFromHints(hints);
}

async function readListAccountPayloads(page) {
  const payloads = [];
  try {
    const text = await page.evaluate(() => (document.body && (document.body.innerText || document.body.textContent)) || "");
    if (text && text.includes("@")) payloads.push(text);
  } catch (error) {}
  try {
    const fetched = await page.evaluate(async () => {
      const urls = [
        "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&mo=1&mn=1&json=standard",
        "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&listPages=0&json=standard&mo=1",
        "https://accounts.google.com/ListAccounts?gpsia=1&source=ogb&json=standard",
      ];
      const found = [];
      for (const url of urls) {
        try {
          const response = await fetch(url, { credentials: "include", cache: "no-store" });
          if (!response.ok) continue;
          found.push(await response.text());
        } catch (error) {}
      }
      return found;
    });
    if (Array.isArray(fetched)) payloads.push(...fetched);
  } catch (error) {}
  return payloads;
}

async function readChooserMailboxes(page) {
  const urls = [
    "https://accounts.google.com/SignOutOptions?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&hl=en",
    "https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&hl=en",
  ];
  const hints = [];
  for (const url of urls) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
      await page.waitForSelector("[data-email], [data-identifier], a[href*='Email='], a[href*='authuser=']", { timeout: 5000 }).catch(() => {});
      hints.push(...await mailboxHintsFromPage(page));
    } catch (error) {}
    if (mailboxesFromHints(hints).length > 1) break;
  }
  return mailboxesFromHints(hints);
}

async function mailboxesFromOpenPages(browser) {
  const pages = await browserPages(browser);
  const found = [];
  for (const openPage of pages) {
    const url = pageUrl(openPage);
    const index = gmailAccountIndex(url);
    if (index === null || !/mail\.google\.com\/mail/i.test(url)) continue;
    let title = "";
    try {
      title = await openPage.title();
    } catch (error) {
      title = "";
    }
    const email = emailFromText(title);
    if (!email) continue;
    found.push({ index, email });
  }
  return found;
}

async function classifyMailbox(page, index) {
  const accountIndex = Number(index) || 0;
  return page.evaluate(async (wantedIndex) => {
    try {
      const response = await fetch(`https://mail.google.com/mail/u/${wantedIndex}/feed/atom`, {
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
      const finalUrl = String(response.url || "");
      const finalIndex = (finalUrl.match(/\/mail\/u\/(\d+)/) || [])[1];
      if (finalIndex !== undefined && Number(finalIndex) !== Number(wantedIndex)) return { signedOut: true };
      const xml = await response.text();
      if (!response.ok || !String(xml || "").includes("<feed")) return { signedOut: true };
      const head = String(xml).split(/<entry[\s>]/i)[0];
      const emailMatch = head.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      return emailMatch ? { email: emailMatch[0] } : { signedOut: true };
    } catch (error) {
      return { unknown: true };
    }
  }, accountIndex);
}

async function fillMailboxIndexes(page, accounts, limit) {
  const found = mergeMailboxAccounts(withKnownIndex(accounts), []);
  const deadline = Date.now() + 45000;
  const seen = () => new Set(found.map((account) => String(account.email || "").toLowerCase()));
  let complete = false;
  let misses = 0;
  let sawLogin = false;
  const maxGap = 6;
  for (let index = 0; index < limit; index += 1) {
    if (Date.now() > deadline) break;
    if (found.some((account) => account.index === index)) {
      misses = 0;
      continue;
    }
    const classified = await classifyMailbox(page, index);
    const quick = String(classified && classified.email || "").trim();
    if (quick && !seen().has(quick.toLowerCase())) {
      found.push({ index, email: quick });
      misses = 0;
      continue;
    }
    if (classified && classified.signedOut) {
      misses += 1;
      if (misses >= maxGap) {
        complete = true;
        break;
      }
      continue;
    }
    const walked = await readMailboxAtIndex(page, index);
    if (walked.signedOut || walked.needsLogin) sawLogin = true;
    const email = String(walked.email || "").trim();
    if (!walked.ok || !email || seen().has(email.toLowerCase())) {
      misses += 1;
      if (misses >= maxGap) {
        complete = true;
        break;
      }
      continue;
    }
    misses = 0;
    found.push({ index, email });
  }
  if (found.length >= limit) complete = true;
  if (!found.length && sawLogin) return { needsLogin: true, accounts: [], complete: true };
  return { needsLogin: false, accounts: mergeMailboxAccounts(found, []), complete };
}

async function detectGmailAccounts(debugPort, options = {}) {
  return withBrowser(debugPort, async (browser) => {
    const fromPages = await mailboxesFromOpenPages(browser);
    const probe = await openProbePage(browser);
    const page = probe.page;
    const home = pageUrl(page);
    if (browser.preservePage && page && typeof page.bringToFront === "function") {
      await page.bringToFront().catch(() => {});
      await delay(250);
    }
    const stopAuthSuppress = await suppressHttpAuthDialog(page);
    try {
      // Never navigate to /feed/atom in the tab. That URL can return HTTP Basic
      // Auth and Chrome then shows the Username/Password dialog on MoreLogin.
      // Atom checks stay in page.evaluate(fetch...), and auth challenges are
      // cancelled via CDP so the dialog still cannot appear.
      if (!/mail\.google\.com\/mail/i.test(pageUrl(page))) {
        await page.goto("https://mail.google.com/mail/u/0/#inbox", {
          waitUntil: "domcontentloaded",
          timeout: 12000,
        }).catch(() => {});
      }
      const openedOnLogin = isLoginUrl(pageUrl(page));
      let probed = null;
      try {
        probed = await page.evaluate(probeAllInPage, MAILBOX_PROBE_LIMIT);
      } catch (error) {}
      const payloads = [];
      let labels = [];
      if (probed && Array.isArray(probed.payloads)) payloads.push(...probed.payloads);
      if (probed && Array.isArray(probed.labels)) labels = probed.labels.slice();
      const earlyRows = listRowsFromPayloads(payloads);
      const signedIn = signedInMailboxes(probed && probed.feeds, fromPages);
      if (feedProbeSettled(probed && probed.feeds) && signedIn.length) {
        return {
          accounts: attachAccountNames(signedIn, earlyRows, labels),
          needsLogin: false,
        };
      }
      if (!payloads.length) {
        try {
          const raw = await page.evaluate(accountDirectoryInPage);
          if (raw && Array.isArray(raw.payloads)) payloads.push(...raw.payloads);
          if (raw && Array.isArray(raw.labels)) labels.push(...raw.labels);
        } catch (error) {}
      }
      const listRows = listRowsFromPayloads(payloads);
      const filled = await fillMailboxIndexes(page, signedIn, MAILBOX_PROBE_LIMIT);
      let found = filled.accounts;
      if (!found.length && (filled.needsLogin || openedOnLogin || isLoginUrl(pageUrl(page)))) return { accounts: [], needsLogin: true };
      return {
        accounts: attachAccountNames(found, listRows, labels),
        needsLogin: false,
      };
    } finally {
      await stopAuthSuppress();
      if (!probe.created && home && pageUrl(page) !== home) {
        await page.goto(home, { waitUntil: "domcontentloaded", timeout: 10000 }).catch(() => {});
      }
      if (probe.created) await page.close().catch(() => {});
    }
  }, { targetId: options.targetId || "", browserWSEndpoint: options.browserWSEndpoint || "" });
}

async function dismissGmailChrome(page) {
  const overlay = await page.evaluate(() => {
    document.querySelectorAll('div[role="button"][aria-label*="Discard draft"]').forEach((button) => {
      button.click();
    });
    document.querySelectorAll('div[role="alertdialog"] button, div[role="alertdialog"] [role="button"]').forEach((button) => {
      const text = (button.innerText || button.getAttribute("aria-label") || "").trim().toLowerCase();
      if (text === "ok" || button.getAttribute("data-mdc-dialog-action") === "ok") button.click();
    });
    document.querySelectorAll('[aria-modal="true"] [aria-label="Close"], [role="dialog"] [aria-label="Close"]').forEach((button) => {
      button.click();
    });
    const frame = [...document.querySelectorAll("iframe")].find((item) => {
      const src = item.getAttribute("src") || "";
      if (!/accounts\.google\.com|AccountChooser/i.test(src)) return false;
      const rect = item.getBoundingClientRect();
      return rect.width > 80 && rect.height > 80;
    });
    const dialog = document.querySelector('[aria-modal="true"], div[role="dialog"], div[role="alertdialog"]');
    return Boolean(frame || dialog);
  });
  if (overlay) await page.keyboard.press("Escape").catch(() => {});
  await delay(300);
}

function recipientFieldReady() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  const regions = [...document.querySelectorAll('div[role="region"], div[role="dialog"]')].filter(isVisible);
  const subject = [...document.querySelectorAll('input[name="subjectbox"]')].find(isVisible);
  const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')))
    || (subject && (subject.closest('[role="dialog"], [role="region"], form') || document.body));
  if (!region) return false;
  const field = region.querySelector('input[aria-label="To recipients"]')
    || region.querySelector('input[aria-label="To"]')
    || region.querySelector('textarea[name="to"]')
    || region.querySelector('input[name="to"]')
    || region.querySelector("input[peoplekit-id]")
    || region.querySelector('[role="combobox"] input');
  return isVisible(field);
}

async function focusRecipient(page) {
  const point = await page.evaluate(() => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"], div[role="dialog"]')].filter(isVisible);
    const subject = [...document.querySelectorAll('input[name="subjectbox"]')].find(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')))
      || (subject && (subject.closest('[role="dialog"], [role="region"], form') || document.body));
    const field = region && (
      region.querySelector('input[aria-label="To recipients"]')
      || region.querySelector('input[aria-label="To"]')
      || region.querySelector('textarea[name="to"]')
      || region.querySelector('input[name="to"]')
      || region.querySelector("input[peoplekit-id]")
      || region.querySelector('[role="combobox"] input')
    );
    if (!field || !isVisible(field)) return null;
    field.scrollIntoView({ block: "center", inline: "nearest" });
    field.focus();
    field.click();
    const rect = field.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  if (!point) return false;
  await cdpClick(page, point.x, point.y);
  return true;
}

function focusInspectedFieldInPage(kind) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  const subjectField = [...document.querySelectorAll('input[name="subjectbox"]')].find(isVisible);
  const toField = [...document.querySelectorAll('input[aria-label="To recipients"]')].find(isVisible)
    || [...document.querySelectorAll('input[peoplekit-id][role="combobox"]')].find(isVisible);
  const bodyField = [...document.querySelectorAll('div[aria-label="Message Body"][contenteditable="true"]')].find(isVisible)
    || [...document.querySelectorAll('div[g_editable="true"][role="textbox"]')].find(isVisible);
  const field = kind === "to" ? toField : kind === "subject" ? subjectField : bodyField;
  if (!field || !isVisible(field)) return false;
  field.focus();
  try {
    if (typeof field.select === "function") field.select();
    else if (window.getSelection && document.createRange) {
      const range = document.createRange();
      range.selectNodeContents(field);
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  } catch (error) {}
  return true;
}

function readInspectedComposeInPage(email, subjectText, needle) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  const subjectFields = [...document.querySelectorAll('input[name="subjectbox"]')];
  const subjectField = subjectFields.find(isVisible)
    || subjectFields.find((field) => String(field.value || "").trim())
    || subjectFields[0];
  if (!subjectField) return { to: false, subject: false, body: false };
  function hasComposeParts(node) {
    if (!node || typeof node.querySelector !== "function") return false;
    const hasBody = node.querySelector('div[aria-label="Message Body"], div[g_editable="true"][role="textbox"]');
    const hasTo = node.querySelector('input[aria-label="To recipients"], input[aria-label="To"], input[peoplekit-id], textarea[name="to"], input[name="to"]');
    const hasSend = node.querySelector('[aria-label="Send"], [data-tooltip="Send"], [aria-label^="Send "]');
    return Boolean(hasBody || hasTo || hasSend);
  }
  let root = subjectField.parentElement || subjectField;
  let current = subjectField.parentElement;
  while (current && current !== document.body) {
    if (hasComposeParts(current)) {
      root = current;
      break;
    }
    current = current.parentElement;
  }
  const scope = root && root !== subjectField && typeof root.querySelectorAll === "function" ? [root] : [document];
  function nodes(selector) {
    const found = [];
    scope.forEach((item) => {
      if (item && typeof item.querySelectorAll === "function") found.push(...item.querySelectorAll(selector));
    });
    return found;
  }
  const needleEmail = String(email || "").trim().toLowerCase();
  const chip = nodes("[email], [data-hovercard-id], [data-name], [peoplekit-id]").some((node) => {
    const blob = `${node.textContent || ""} ${node.getAttribute("email") || ""} ${node.getAttribute("data-hovercard-id") || ""} ${node.getAttribute("data-name") || ""}`.toLowerCase();
    return needleEmail && blob.includes(needleEmail);
  });
  const toValue = nodes('input[aria-label="To recipients"], input[aria-label="To"], input[peoplekit-id], textarea[name="to"], input[name="to"]').some((field) => {
    return String(field.value || "").toLowerCase().includes(needleEmail);
  });
  const composeText = String((root && root !== subjectField && (root.innerText || root.textContent)) || "").replace(/\s+/g, " ").toLowerCase();
  const textHasEmail = Boolean(needleEmail && composeText.includes(needleEmail));
  const subjectOk = String(subjectField.value || "").replace(/\s+/g, " ").trim() === String(subjectText || "").replace(/\s+/g, " ").trim();
  const bodies = nodes('div[aria-label="Message Body"], div[g_editable="true"][role="textbox"], div[role="textbox"]');
  const bodyField = bodies.find(isVisible) || bodies[0];
  const visible = String((bodyField && (bodyField.innerText || bodyField.textContent)) || "").replace(/\s+/g, " ").trim();
  const wantedBody = String(needle || "").replace(/\s+/g, " ").trim();
  return {
    to: Boolean(needleEmail && (chip || toValue || textHasEmail)),
    toField: Boolean(needleEmail && toValue && !chip && !textHasEmail),
    subject: Boolean(subjectOk),
    body: !wantedBody || visible.includes(wantedBody) || composeText.includes(wantedBody),
  };
}

function writeInspectedComposeInPage(email, subjectText, plain) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  const subjectField = [...document.querySelectorAll('input[name="subjectbox"]')].find(isVisible);
  const toField = [...document.querySelectorAll('input[aria-label="To recipients"]')].find(isVisible)
    || [...document.querySelectorAll('input[peoplekit-id][role="combobox"]')].find(isVisible);
  const bodyField = [...document.querySelectorAll('div[aria-label="Message Body"][contenteditable="true"]')].find(isVisible)
    || [...document.querySelectorAll('div[g_editable="true"][role="textbox"]')].find(isVisible);
  if (!subjectField && !toField && !bodyField) return { ok: false, error: "Subject field not found." };

  function setInputValue(field, value) {
    const prototype = Object.getPrototypeOf(field);
    const inputPrototype = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value")
      || (inputPrototype && Object.getOwnPropertyDescriptor(inputPrototype, "value"));
    if (descriptor && descriptor.set) descriptor.set.call(field, value);
    else field.value = value;
    try {
      field.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: value,
      }));
    } catch (error) {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  if (toField) {
    toField.focus();
    setInputValue(toField, String(email || ""));
  }
  if (subjectField) {
    subjectField.focus();
    setInputValue(subjectField, String(subjectText || ""));
  }
  if (bodyField) {
    bodyField.focus();
    const lines = String(plain || "").split("\n");
    if (typeof bodyField.replaceChildren === "function") bodyField.replaceChildren();
    else bodyField.textContent = "";
    lines.forEach((line, index) => {
      if (index > 0) bodyField.appendChild(document.createElement("br"));
      if (line) bodyField.appendChild(document.createTextNode(line));
    });
    try {
      bodyField.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: String(plain || ""),
      }));
    } catch (error) {
      bodyField.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  const needleEmail = String(email || "").trim().toLowerCase();
  const sample = String(plain || "").replace(/\s+/g, " ").trim().slice(0, 24);
  const bodyText = String((bodyField && bodyField.innerText) || "").replace(/\s+/g, " ").trim();
  const toOk = Boolean(toField && needleEmail && String(toField.value || "").toLowerCase().includes(needleEmail));
  const subjectOk = Boolean(subjectField && String(subjectField.value || "").trim() === String(subjectText || "").trim());
  const bodyOk = Boolean(bodyField && (!sample || bodyText.includes(sample)));
  return {
    ok: toOk && subjectOk && bodyOk,
    to: toOk,
    subject: subjectOk,
    body: bodyOk,
    error: subjectField ? "" : "Subject field not found.",
  };
}

async function insertIntoInspectedField(page, kind, text) {
  const session = await enableCdpInput(page);
  if (!session) return false;
  const focused = await page.evaluate(focusInspectedFieldInPage, kind);
  if (!focused) return false;
  try {
    await session.send("Input.insertText", { text: String(text || "") });
    return true;
  } catch (error) {
    return false;
  }
}

async function pressEnterKey(page) {
  const session = await enableCdpInput(page);
  if (!session) return false;
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  try {
    await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await session.send("Input.dispatchKeyEvent", { type: "char", ...key, text: "\r" });
    await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    return true;
  } catch (error) {
    return false;
  }
}

async function composeFieldsReady(page, email, subject, plain) {
  const sample = String(plain || "").replace(/\s+/g, " ").trim().slice(0, 24);
  const state = await page.evaluate(readInspectedComposeInPage, email, subject, sample).catch(() => null);
  return Boolean(state && state.to && state.subject && state.body);
}

async function fillChromeCompose(page, email, subject, plain, onTyped, isStopped) {
  const announce = () => {
    if (typeof onTyped === "function") onTyped("Typed in the compose window: address, subject, and message.");
  };
  const sample = String(plain || "").replace(/\s+/g, " ").trim().slice(0, 24);
  const read = () => page.evaluate(readInspectedComposeInPage, email, subject, sample).catch(() => null);
  const ready = (state) => Boolean(state && state.to && state.subject && state.body);
  let committed = false;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    checkStop(isStopped);
    await expandCollapsedCompose(page).catch(() => {});
    let state = await read();
    if (ready(state) && (committed || !state.toField)) {
      announce();
      return true;
    }
    await enableCdpInput(page);
    if (!state || !state.subject || !state.body || !state.to) {
      await page.evaluate(writeInspectedComposeInPage, email, subject, plain).catch(() => null);
      state = await read();
    }
    if (!state || !state.to) await insertIntoInspectedField(page, "to", email);
    if (!committed) {
      const focusedTo = await page.evaluate(focusInspectedFieldInPage, "to").catch(() => false);
      if (focusedTo) {
        await pressEnterKey(page);
        committed = true;
      } else if (state && state.to && !state.toField) {
        committed = true;
      }
    }
    state = await read();
    if (!state || !state.subject) await insertIntoInspectedField(page, "subject", subject);
    if (!state || !state.body) await insertIntoInspectedField(page, "body", plain);
    await delay(700);
  }
  const state = await read();
  if (ready(state)) {
    announce();
    return true;
  }
  return false;
}

async function fillRecipient(page, email) {
  await landInput(page);
  await expandCollapsedCompose(page);
  try {
    await page.waitForFunction(recipientFieldReady, { timeout: 20000 });
  } catch (error) {
    throw new Error("The compose window did not open for this Gmail.");
  }

  const focused = await focusRecipient(page);
  if (!focused) throw new Error("Recipient field not found. Set Gmail's display language to English.");

  await enableCdpInput(page);
  await page.keyboard.type(email, { delay: 15 });
  await delay(250);
  await page.keyboard.press("Enter");
  await delay(400);

  const accepted = () => page.evaluate(recipientAcceptedInPage, email);
  if (await accepted()) return;

  await page.keyboard.press("Enter");
  await delay(400);
  if (await accepted()) return;

  await page.evaluate((expected) => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"], div[role="dialog"]')].filter(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')));
    const field = region && (
      region.querySelector('input[aria-label="To recipients"]')
      || region.querySelector('input[aria-label="To"]')
      || region.querySelector('textarea[name="to"]')
      || region.querySelector('input[name="to"]')
      || region.querySelector("input[peoplekit-id]")
      || region.querySelector('[role="combobox"] input')
    );
    if (!field) return;
    field.focus();
    field.value = expected;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, email);
  await page.keyboard.press("Enter");
  await delay(400);
  if (!(await accepted())) throw new Error("Gmail did not accept the recipient.");
}

function plainFromHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

async function fillSubjectAndBody(page, subject, bodyHtml, bodyText) {
  await landInput(page);
  const sample = String(bodyText || plainFromHtml(bodyHtml)).replace(/\s+/g, " ").trim().slice(0, 24);
  const result = await page.evaluate((subjectText, html, plain, needle) => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"], div[role="dialog"]')].filter(isVisible);
    const subjectNode = [...document.querySelectorAll('input[name="subjectbox"]')].find(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')))
      || (subjectNode && (subjectNode.closest('[role="dialog"], [role="region"], form') || document.body));
    if (!region) return { ok: false, error: "Compose window not found." };
    const subjectField = region.querySelector('input[name="subjectbox"]');
    if (!subjectField) return { ok: false, error: "Subject field not found." };
    subjectField.focus();
    subjectField.value = subjectText;
    subjectField.dispatchEvent(new Event("input", { bubbles: true }));

    const boxes = Array.from(region.querySelectorAll('div[role="textbox"]'));
    const bodyField = region.querySelector('div[role="textbox"][aria-label="Message Body"]')
      || region.querySelector('div[role="textbox"][g_editable="true"]')
      || boxes[boxes.length - 1];
    if (!bodyField) {
      return { ok: false, error: "Message body not found. Set Gmail's display language to English." };
    }

    function trusted(value) {
      try {
        if (!window.trustedTypes) return String(value);
        if (!window.__mailCarrierPolicy) {
          window.__mailCarrierPolicy = trustedTypes.createPolicy("mailCarrierHtml", {
            createHTML: (input) => String(input),
          });
        }
        return window.__mailCarrierPolicy.createHTML(String(value));
      } catch (error) {
        return null;
      }
    }

    bodyField.focus();
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, String(plain || ""));
    } catch (error) {
      inserted = false;
    }
    if (!inserted) {
      const htmlValue = trusted(html);
      if (htmlValue != null) {
        const wrap = document.createElement("div");
        wrap.innerHTML = htmlValue;
        bodyField.insertBefore(wrap, bodyField.firstChild);
      } else {
        const lines = String(plain || "").split("\n");
        const fragment = document.createDocumentFragment();
        lines.forEach((line, index) => {
          if (index > 0) fragment.appendChild(document.createElement("br"));
          if (line) fragment.appendChild(document.createTextNode(line));
        });
        bodyField.insertBefore(fragment, bodyField.firstChild);
      }
    }
    try {
      bodyField.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(plain || "") }));
    } catch (error) {
      bodyField.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const visible = (bodyField.innerText || "").replace(/\s+/g, " ");
    if (needle && !visible.includes(needle)) {
      return { ok: false, error: "Gmail did not keep the message body." };
    }
    return { ok: true };
  }, subject, bodyHtml, bodyText, sample);
  if (!result || !result.ok) throw new Error((result && result.error) || "Gmail did not keep the message body.");
}

async function attachFile(page, cvPath) {
  const handle = await page.evaluateHandle(() => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"]')].filter(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')));
    if (!region) return null;
    return region.querySelector('input[type="file"], input[name="Filedata"]');
  });
  const element = handle.asElement();
  if (!element) {
    await handle.dispose().catch(() => {});
    throw new Error("Attachment field not found.");
  }
  try {
    await element.uploadFile(cvPath);
  } finally {
    await element.dispose().catch(() => {});
  }
  const marker = path.basename(cvPath).slice(0, 40);
  await page.waitForFunction((needle) => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"]')].filter(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')));
    if (!region) return false;
    const text = region.innerText || "";
    return text.includes(needle)
      || Boolean(region.querySelector('[aria-label*="Remove attachment"], [data-tooltip*="Remove attachment"]'));
  }, { timeout: 30000 }, marker);
  await page.waitForFunction(() => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"]')].filter(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')));
    return Boolean(region && !region.querySelector('[role="progressbar"]'));
  }, { timeout: 60000 }).catch(() => {});
  await delay(2000);
}

async function pressSendShortcut(page) {
  await enableCdpInput(page);
  await page.keyboard.down(SEND_MODIFIER);
  try {
    await page.keyboard.press("Enter");
  } finally {
    await page.keyboard.up(SEND_MODIFIER);
  }
}

async function focusComposeBody(page) {
  const point = await page.evaluate(() => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const regions = [...document.querySelectorAll('div[role="region"], div[role="dialog"]')].filter(isVisible);
    const region = regions.find((item) => isVisible(item.querySelector('input[name="subjectbox"]')));
    const boxes = region
      ? Array.from(region.querySelectorAll('div[role="textbox"]'))
      : [...document.querySelectorAll('div[role="textbox"]')].filter(isVisible);
    const body = (region && region.querySelector('div[role="textbox"][aria-label="Message Body"]'))
      || (region && region.querySelector('div[role="textbox"][g_editable="true"]'))
      || boxes.find((box) => String(box.getAttribute("aria-label") || "").toLowerCase().includes("message body"))
      || boxes.find((box) => box.getAttribute("g_editable") === "true")
      || boxes[boxes.length - 1];
    if (!body || !isVisible(body)) return null;
    body.focus();
    const rect = body.getBoundingClientRect();
    return { x: rect.left + Math.min(rect.width / 2, 40), y: rect.top + Math.min(rect.height / 2, 24) };
  });
  if (!point) return false;
  await cdpClick(page, point.x, point.y);
  return true;
}

function replyComposeOpenInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  function isCompose(box) {
    if (!isVisible(box)) return false;
    const label = String(box.getAttribute("aria-label") || "").toLowerCase();
    if (label.includes("search")) return false;
    if (label.includes("message body") || label.includes("compose") || label === "body" || label.startsWith("reply")) return true;
    if (box.getAttribute("g_editable") === "true") return true;
    const editable = box.getAttribute("contenteditable") === "true" || box.isContentEditable;
    if (!editable) return false;
    const cls = String(box.className || "");
    if (/\b(Am|Al|LW-avf|editable)\b/.test(cls)) return true;
    if (typeof box.closest === "function" && box.closest(".ip, .aoI, .M9, .Am, div.gA")) return true;
    return false;
  }
  const nodes = [
    ...document.querySelectorAll('div[role="textbox"]'),
    ...document.querySelectorAll('[g_editable="true"]'),
    ...document.querySelectorAll('[contenteditable="true"]'),
  ];
  const seen = new Set();
  for (const node of nodes) {
    if (seen.has(node)) continue;
    seen.add(node);
    if (isCompose(node)) return true;
  }
  return false;
}

function replySendPointInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }
  function labelOf(node) {
    return `${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-tooltip") || ""} ${node.innerText || node.textContent || ""}`
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }
  function isExactSend(node) {
    if (!node || node.nodeType !== 1 || !isVisible(node)) return false;
    const label = labelOf(node);
    if (!/^send\b/.test(label)) return false;
    if (/more send|feedback|schedule/.test(label)) return false;
    const nested = typeof node.querySelectorAll === "function"
      ? [...node.querySelectorAll('[role="button"], button')]
      : [];
    if (nested.some((child) => child !== node && /send/.test(labelOf(child)))) return false;
    return true;
  }
  const bodies = [...document.querySelectorAll('div[role="textbox"]')].filter((box) => {
    if (!isVisible(box)) return false;
    const label = String(box.getAttribute("aria-label") || "").toLowerCase();
    return label.includes("message body") || box.getAttribute("g_editable") === "true";
  });
  const body = bodies[bodies.length - 1];
  if (!body) return null;
  const seen = new Set();
  const found = [];
  let node = body;
  while (node && node !== document.body) {
    const candidates = typeof node.querySelectorAll === "function"
      ? [...node.querySelectorAll('[role="button"], button, [data-tooltip="Send"], [aria-label="Send"]')]
      : [];
    for (const candidate of candidates) {
      if (seen.has(candidate) || !isExactSend(candidate)) continue;
      seen.add(candidate);
      found.push(candidate);
    }
    if (found.length) break;
    node = node.parentElement;
  }
  if (!found.length) {
    for (const candidate of document.querySelectorAll('[role="button"], button, [data-tooltip="Send"], [aria-label="Send"]')) {
      if (!seen.has(candidate) && isExactSend(candidate)) found.push(candidate);
    }
  }
  if (!found.length) return null;
  const bodyRect = body.getBoundingClientRect();
  found.sort((left, right) => {
    const leftRect = left.getBoundingClientRect();
    const rightRect = right.getBoundingClientRect();
    const leftDistance = Math.abs(leftRect.top - bodyRect.bottom) + Math.abs(leftRect.left - bodyRect.left);
    const rightDistance = Math.abs(rightRect.top - bodyRect.bottom) + Math.abs(rightRect.left - bodyRect.left);
    return leftDistance - rightDistance;
  });
  const button = found[0];
  if (typeof button.scrollIntoView === "function") button.scrollIntoView({ block: "center", inline: "nearest" });
  const rect = button.getBoundingClientRect();
  return {
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
  };
}

async function clickSend(page, email) {
  await landInput(page);
  const point = await page.evaluate((expected) => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    function isSend(node) {
      if (!isVisible(node)) return false;
      const label = `${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-tooltip") || ""} ${node.innerText || ""}`
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (!label.startsWith("send")) return false;
      if (label.includes("feedback") || label.includes("schedule") || label.includes("more send")) return false;
      return true;
    }
    const needle = String(expected || "").trim().toLowerCase();
    const subjects = [...document.querySelectorAll('input[name="subjectbox"]')].filter(isVisible);
    const roots = [];
    for (const subject of subjects) {
      let node = subject;
      let root = subject.parentElement || subject;
      while (node && node !== document.body) {
        const role = (node.getAttribute && node.getAttribute("role")) || "";
        const label = ((node.getAttribute && node.getAttribute("aria-label")) || "").toLowerCase();
        if (role === "dialog" || label.includes("new message")) root = node;
        node = node.parentElement;
      }
      if (!roots.includes(root)) roots.push(root);
    }
    roots.sort((left, right) => {
      const score = (root) => (needle && (root.innerText || "").toLowerCase().includes(needle) ? 1 : 0);
      return score(right) - score(left);
    });
    for (const root of roots) {
      const known = [...root.querySelectorAll('div.aoO[role="button"], div[role="button"].aoO, div[role="button"], button')];
      const button = known.find(isSend);
      if (!button) continue;
      button.scrollIntoView({ block: "center", inline: "nearest" });
      const rect = button.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    return null;
  }, email);
  if (point) {
    await cdpClick(page, point.x, point.y);
    await delay(2000);
    const state = await readComposeState(page);
    if (state.state !== "open") return;
    await focusComposeBody(page);
    await pressSendShortcut(page);
    return;
  }
  const replyPoint = await page.evaluate(replySendPointInPage).catch(() => null);
  if (replyPoint) {
    await cdpClick(page, replyPoint.x, replyPoint.y);
    const closedAt = Date.now();
    while (Date.now() - closedAt < 4000) {
      const stillOpen = await page.evaluate(replyComposeOpenInPage).catch(() => false);
      if (!stillOpen) return;
      await delay(100);
    }
    const again = await page.evaluate(replySendPointInPage).catch(() => null);
    if (again) {
      await cdpClick(page, again.x, again.y);
      const closedAgain = Date.now();
      while (Date.now() - closedAgain < 3000) {
        const openAfter = await page.evaluate(replyComposeOpenInPage).catch(() => false);
        if (!openAfter) return;
        await delay(100);
      }
    }
  }
  await focusComposeBody(page);
  await pressSendShortcut(page);
}

async function readComposeState(page) {
  return page.evaluate(() => {
    const alert = document.querySelector('div[role="alertdialog"]');
    if (alert) return { state: "alert", text: (alert.innerText || "").trim().slice(0, 300) };
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const subjects = [...document.querySelectorAll('input[name="subjectbox"]')].filter(isVisible);
    return subjects.length ? { state: "open" } : { state: "sent" };
  });
}

async function waitForInbox(page, index, email) {
  try {
    await page.waitForFunction(inboxReady, { timeout: 45000 }, index, email || "");
    await delay(700);
    await page.waitForFunction(inboxReady, { timeout: 15000 }, index, email || "");
  } catch (error) {
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    throw new Error("Compose button not found. Open the Gmail inbox. Gmail's display language should be English.");
  }
}

async function waitForComposeWindows(page, accept, timeout, isStopped) {
  const started = Date.now();
  let count = 0;
  try {
    count = await page.evaluate(inspectComposeWindows);
  } catch (error) {
    count = 0;
  }
  while (!accept(count) && Date.now() - started < timeout) {
    checkStop(isStopped);
    await delay(300);
    try {
      count = await page.evaluate(inspectComposeWindows);
    } catch (error) {
      count = 0;
    }
  }
  return count;
}

async function openComposeByAddress(page) {
  await page.evaluate(openComposeRouteInPage);
}

async function openCompose(page, index, isStopped, options = {}) {
  await waitForInbox(page, index, options.email || "");
  checkStop(isStopped);
  let count = 0;
  try {
    count = await page.evaluate(inspectComposeWindows);
  } catch (error) {
    count = 0;
  }
  if (count < 1) {
    let opened = false;
    if (options.byUrl) {
      await openComposeByAddress(page);
      opened = true;
    } else {
      opened = await activateComposeButton(page);
    }
    if (!opened) throw new Error("Compose button not found. Open the Gmail inbox. Gmail's display language should be English.");
    count = await waitForComposeWindows(page, (openCount) => openCount >= 1, 8000, isStopped);
    if (count < 1) {
      await enableCdpInput(page);
      await page.keyboard.press("c").catch(() => {});
      count = await waitForComposeWindows(page, (openCount) => openCount >= 1, 8000, isStopped);
    }
  }
  if (count > 1) {
    await page.evaluate(inspectComposeWindows, "close-extras");
    count = await waitForComposeWindows(page, (openCount) => openCount <= 1, 8000, isStopped);
  }
  if (count !== 1) {
    const hasSubject = await page.evaluate(() => Boolean(document.querySelector('input[name="subjectbox"]'))).catch(() => false);
    if (!hasSubject) throw new Error("The compose window did not open for this Gmail.");
  }

  await expandCollapsedCompose(page);
  try {
    await page.waitForFunction(recipientFieldReady, { timeout: 15000 });
  } catch (error) {
    await expandCollapsedCompose(page);
    try {
      await page.waitForFunction(recipientFieldReady, { timeout: 15000 });
    } catch (again) {
      const hasSubject = await page.evaluate(() => Boolean(document.querySelector('input[name="subjectbox"]'))).catch(() => false);
      if (!hasSubject) throw new Error("The compose window did not open for this Gmail.");
    }
  }
  await delay(500);
  count = await page.evaluate(inspectComposeWindows);
  if (count > 1) {
    await page.evaluate(inspectComposeWindows, "close-extras");
    count = await waitForComposeWindows(page, (openCount) => openCount <= 1, 8000, isStopped);
  }
  if (count !== 1) {
    const hasSubject = await page.evaluate(() => Boolean(document.querySelector('input[name="subjectbox"]'))).catch(() => false);
    if (!hasSubject) throw new Error("The compose window did not open for this Gmail.");
  }
}

async function confirmSent(page, email) {
  const started = Date.now();
  let shortcutUsed = false;
  while (Date.now() - started < 25000) {
    const state = await readComposeState(page);
    if (state.state === "sent") return;
    if (state.state === "alert") {
      if (/at least one recipient/i.test(state.text || "")) {
        await page.evaluate(() => {
          document.querySelectorAll('div[role="alertdialog"] button, div[role="alertdialog"] [role="button"]').forEach((button) => {
            const text = (button.innerText || button.getAttribute("aria-label") || "").trim().toLowerCase();
            if (text === "ok" || button.getAttribute("data-mdc-dialog-action") === "ok") button.click();
          });
        });
        throw new Error("Gmail did not accept the recipient.");
      }
      throw new Error(state.text || "Gmail asked for confirmation before sending.");
    }
    if (!shortcutUsed && Date.now() - started > 8000) {
      shortcutUsed = true;
      await clickSend(page, email);
    }
    await delay(300);
  }
  throw new Error("Gmail did not confirm the send. Check the compose window, then press Resume.");
}

async function sendGmail({ debugPort, browserWSEndpoint, targetId, gmailIndex, contact, subject, bodyHtml, bodyText, cvPath, fromEmail, scheduleAt, isStopped, onTyped }) {
  checkStop(isStopped);
  const messageText = bodyText || plainFromHtml(bodyHtml);
  const selectedEmail = String(fromEmail || "").trim();
  return withBrowser(debugPort, async (browser) => {
    const index = Number(gmailIndex) || 0;
    const chromeTab = Boolean(targetId);
    const { page } = await openGmailPage(browser, index, true, { focus: chromeTab, email: selectedEmail });
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    if (selectedEmail) {
      let openEmail = "";
      for (let attempt = 0; attempt < 3; attempt += 1) {
        openEmail = await visibleMailboxEmail(page);
        if (!openEmail) {
          openEmail = await Promise.race([
            readOpenMailbox(page, index),
            delay(5000).then(() => ""),
          ]);
        }
        if (openEmail) break;
        checkStop(isStopped);
        await delay(400);
      }
      if (openEmail && !mailboxMatches(openEmail, selectedEmail)) {
        throw fatal(`This window is signed in as ${openEmail}. Mail Carrier only sends from the selected Gmail ${selectedEmail}.`);
      }
    }
    checkStop(isStopped);
    await openCompose(page, index, isStopped, { email: selectedEmail });
    await landInput(page);
    try {
      await fillRecipient(page, contact.email);
      await fillSubjectAndBody(page, subject, bodyHtml || "", messageText);
      if (chromeTab && typeof onTyped === "function") {
        onTyped("Typed in the compose window: address, subject, and message.");
      }
    } catch (error) {
      if (!chromeTab || error?.code === "STOP" || error?.fatal) throw error;
      const typed = await fillChromeCompose(page, contact.email, subject, messageText, onTyped, isStopped);
      if (!typed) throw error;
    }
    if (cvPath) await attachFile(page, cvPath);
    else await delay(600);
    checkStop(isStopped);
    if (Number(scheduleAt) > 0) await scheduleGmailReply(page, Number(scheduleAt), isStopped);
    else {
      await clickSend(page, contact.email);
      await confirmSent(page, contact.email);
    }
    await closeExtraGmailPages(browser, page);
  }, { targetId: targetId || "", browserWSEndpoint: browserWSEndpoint || "" });
}

function exactReplyQuery(content) {
  const text = String(content || "").replace(/\s+/g, " ").trim();
  if (text.length <= 180) return text;
  const cut = text.slice(0, 180);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim();
}

function searchHasResultInPage(fromEmail, subject, searchAddress) {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function queryVisible() {
    const from = String(fromEmail || "").trim().toLowerCase();
    const typed = String(searchAddress || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!from || !plain(subject) || !typed) return false;
    const box = document.querySelector('input[name="q"], input[aria-label="Search mail"]');
    const query = String((box && box.value) || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!query || !query.includes(typed)) return false;
    const rest = query.replace(typed, " ").replace(/\s+/g, " ").trim();
    if (!rest) return true;
    const parts = rest.split(" ");
    const tokens = [];
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i] === "in:" && parts[i + 1]) {
        tokens.push(`in:${parts[i + 1]}`);
        i += 1;
      } else {
        tokens.push(parts[i]);
      }
    }
    return tokens.every((part) => part === "in:spam" || part === "in:inbox");
  }
  function rowMatches(row) {
    const wanted = plain(subject);
    const subjectNode = row.querySelector(".bog, .bqe");
    const text = plain(subjectNode ? subjectNode.textContent : "");
    if (!wanted || text !== wanted) return false;
    const addressNode = row.querySelector("[email]");
    const address = String((addressNode && addressNode.getAttribute("email")) || "").trim().toLowerCase();
    const from = String(fromEmail || "").trim().toLowerCase();
    return !address || address === from;
  }
  if (!queryVisible()) return "";
  const text = (document.body && document.body.innerText) || "";
  if (/No messages matched your search/i.test(text)) return "empty";
  const match = [...document.querySelectorAll("tr.zA")].some((row) => rowMatches(row));
  return match ? "row" : "";
}

function folderReadyInPage(folder) {
  const name = String(folder || "").trim().toLowerCase();
  let hash = "";
  try {
    hash = decodeURIComponent(String(location.hash || "")).toLowerCase();
  } catch (error) {
    hash = String(location.hash || "").toLowerCase();
  }
  return Boolean(name) && hash.includes(`#${name}`);
}

function searchInputPointInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  const box = [...document.querySelectorAll('input[name="q"], input[aria-label="Search mail"]')].find(isVisible);
  if (!box) return null;
  box.focus();
  const rect = box.getBoundingClientRect();
  return { x: Math.round(rect.left + Math.min(48, rect.width / 2)), y: Math.round(rect.top + rect.height / 2) };
}

function exactThreadPointInPage(fromEmail, subject) {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function rowMatches(row) {
    const wanted = plain(subject);
    const subjectNode = row.querySelector(".bog, .bqe");
    const text = plain(subjectNode ? subjectNode.textContent : "");
    if (!wanted || text !== wanted) return false;
    const addressNode = row.querySelector("[email]");
    const address = String((addressNode && addressNode.getAttribute("email")) || "").trim().toLowerCase();
    const from = String(fromEmail || "").trim().toLowerCase();
    return !address || address === from;
  }
  const rows = [...document.querySelectorAll("tr.zA")].filter((row) => {
    const rect = row.getBoundingClientRect();
    return rect.width >= 20 && rect.height >= 8 && rowMatches(row);
  });
  if (!rows.length) return null;
  let chosen = null;
  let chosenTime = Number.NEGATIVE_INFINITY;
  rows.forEach((row) => {
    const stamp = row.querySelector("td.xW [title]") || row.querySelector("[title]");
    const parsed = Date.parse(stamp ? stamp.getAttribute("title") || "" : "");
    if (!Number.isFinite(parsed) || parsed <= chosenTime) return;
    chosen = row;
    chosenTime = parsed;
  });
  const row = chosen || rows[0];
  const rect = row.getBoundingClientRect();
  return { x: Math.round(rect.left + Math.min(80, rect.width / 3)), y: Math.round(rect.top + rect.height / 2) };
}

function openedSubjectMatchesInPage(subject) {
  const wanted = String(subject || "").replace(/\s+/g, " ").trim().toLowerCase();
  const heading = document.querySelector("h2.hP");
  const text = String(heading ? heading.textContent : "").replace(/\s+/g, " ").trim().toLowerCase();
  return Boolean(wanted) && text === wanted;
}

function reportNotSpamPointInPage(doClick) {
  // Same approach as Delete: the Spam toolbar control, not a wide banner.
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }
  function isDisabled(node) {
    if (node.disabled) return true;
    const aria = String(node.getAttribute("aria-disabled") || "").toLowerCase();
    if (aria === "true") return true;
    return String(node.getAttribute("disabled") || "").toLowerCase() === "true";
  }
  function compact(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function attrLabel(node) {
    return compact(`${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-tooltip") || ""} ${node.getAttribute("title") || ""}`);
  }
  function visibleText(node) {
    return compact(node.innerText || node.textContent || "");
  }
  function isNotSpamLabel(label) {
    const text = compact(label);
    if (!text || text.length > 60) return false;
    if (/\breport spam\b/.test(text) && !/\bnot spam\b/.test(text)) return false;
    return text === "not spam"
      || text === "report not spam"
      || text === "report as not spam"
      || text.startsWith("not spam")
      || text.startsWith("report not spam")
      || text.startsWith("report as not spam")
      || /\breport as not spam\b/.test(text);
  }
  function isReportNotSpam(node) {
    if (isDisabled(node)) return false;
    if (String(node.getAttribute("act") || "") === "18") return true;
    if (isNotSpamLabel(attrLabel(node))) return true;
    return isNotSpamLabel(visibleText(node));
  }
  function hasMatchingChild(node) {
    if (!node || typeof node.querySelectorAll !== "function") return false;
    return [...node.querySelectorAll('[role="button"], button, [role="link"], [act="18"], [aria-label], [data-tooltip]')]
      .some((child) => child !== node && isVisible(child) && isReportNotSpam(child));
  }
  function inTopToolbar(node) {
    if (node.closest && (node.closest('[gh="mtb"]') || node.closest('[role="toolbar"]'))) return true;
    return node.getBoundingClientRect().top < 180;
  }
  function fireClick(node, x, y) {
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    const up = { ...opts, buttons: 0 };
    try {
      if (typeof PointerEvent === "function") {
        node.dispatchEvent(new PointerEvent("pointerdown", opts));
        node.dispatchEvent(new PointerEvent("pointerup", up));
      }
    } catch (error) {}
    try {
      node.dispatchEvent(new MouseEvent("mousedown", opts));
      node.dispatchEvent(new MouseEvent("mouseup", up));
      node.dispatchEvent(new MouseEvent("click", up));
    } catch (error) {}
    if (typeof node.click === "function") node.click();
    return true;
  }
  function clickPoint(node) {
    const rect = node.getBoundingClientRect();
    const x = Math.round(rect.left + Math.min(rect.width / 2, 48));
    const y = Math.round(rect.top + rect.height / 2);
    return { x, y };
  }
  const roots = [];
  if (typeof document.querySelectorAll === "function") {
    roots.push(
      ...document.querySelectorAll('[gh="mtb"]'),
      ...document.querySelectorAll('[role="toolbar"]'),
      ...document.querySelectorAll('.b8, .ZH, [role="alert"]'),
    );
  }
  roots.push(document.body, document);
  const selector = '[role="button"], button, [role="link"], [act="18"], [aria-label], [data-tooltip]';
  const seen = new Set();
  const buttons = [];
  for (const root of roots.filter(Boolean)) {
    if (!root || typeof root.querySelectorAll !== "function") continue;
    for (const node of root.querySelectorAll(selector)) {
      if (seen.has(node) || !isVisible(node) || !isReportNotSpam(node) || hasMatchingChild(node)) continue;
      seen.add(node);
      buttons.push(node);
    }
  }
  buttons.sort((left, right) => {
    const leftAct = String(left.getAttribute("act") || "") === "18" ? 0 : 1;
    const rightAct = String(right.getAttribute("act") || "") === "18" ? 0 : 1;
    if (leftAct !== rightAct) return leftAct - rightAct;
    const leftBar = inTopToolbar(left) ? 0 : 1;
    const rightBar = inTopToolbar(right) ? 0 : 1;
    if (leftBar !== rightBar) return leftBar - rightBar;
    const leftExact = isNotSpamLabel(attrLabel(left)) || isNotSpamLabel(visibleText(left)) ? 0 : 1;
    const rightExact = isNotSpamLabel(attrLabel(right)) || isNotSpamLabel(visibleText(right)) ? 0 : 1;
    if (leftExact !== rightExact) return leftExact - rightExact;
    const leftRect = left.getBoundingClientRect();
    const rightRect = right.getBoundingClientRect();
    return (leftRect.width * leftRect.height) - (rightRect.width * rightRect.height);
  });
  const button = buttons[0];
  if (!button) return doClick ? false : null;
  if (typeof button.scrollIntoView === "function") button.scrollIntoView({ block: "nearest", inline: "nearest" });
  const point = clickPoint(button);
  if (doClick) return fireClick(button, point.x, point.y);
  return point;
}

function notSpamClearedInPage() {
  const text = (document.body && document.body.innerText) || "";
  if (/unmarked as spam/i.test(text)) return true;
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  function isDisabled(node) {
    if (node.disabled) return true;
    const aria = String(node.getAttribute("aria-disabled") || "").toLowerCase();
    if (aria === "true") return true;
    return String(node.getAttribute("disabled") || "").toLowerCase() === "true";
  }
  function labelOf(button) {
    return `${button.getAttribute("aria-label") || ""} ${button.getAttribute("data-tooltip") || ""} ${button.innerText || ""}`
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }
  const stillThere = [...document.querySelectorAll('[role="button"], button, [role="link"]')].some((button) => {
    if (!isVisible(button) || isDisabled(button)) return false;
    const label = labelOf(button);
    return label.includes("report as not spam")
      || label.includes("report not spam")
      || (label.includes("not spam") && !label.includes("report spam"));
  });
  return !stillThere;
}

function replyButtonPointInPage(doClick) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }
  function compact(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function isDisabled(node) {
    if (node.disabled) return true;
    const aria = String(node.getAttribute("aria-disabled") || "").toLowerCase();
    if (aria === "true") return true;
    return String(node.getAttribute("disabled") || "").toLowerCase() === "true";
  }
  function isSuggestedReply(value) {
    const text = compact(value);
    return /\bsuggested reply\b/.test(text)
      || /\breply with\b/.test(text)
      || /\bsmart reply\b/.test(text)
      || text.startsWith("reply:");
  }
  function isExactReply(value) {
    const text = compact(value);
    if (!text || isSuggestedReply(text) || text.includes("all") || text.includes("forward")) return false;
    return text === "reply" || text.startsWith("reply to ") || /^reply\s*\(/.test(text);
  }
  function isReply(node) {
    if (isDisabled(node)) return false;
    const aria = node.getAttribute("aria-label") || "";
    const tooltip = node.getAttribute("data-tooltip") || "";
    const text = node.innerText || node.textContent || "";
    if (isSuggestedReply(aria) || isSuggestedReply(tooltip) || isSuggestedReply(text)) return false;
    return isExactReply(aria) || isExactReply(tooltip) || isExactReply(text);
  }
  function inFooter(node) {
    if (node.closest && node.closest(".gA, .ip, .gB, .ams")) return true;
    const cls = `${node.className || ""} ${typeof node.getAttribute === "function" ? node.getAttribute("class") || "" : ""}`;
    return /\b(gA|ams|bkH)\b/.test(cls);
  }
  function uncovered(node) {
    const rect = node.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (typeof document.elementFromPoint !== "function") return true;
    const hit = document.elementFromPoint(x, y);
    if (!hit) return true;
    return hit === node || (typeof node.contains === "function" && node.contains(hit))
      || (typeof hit.contains === "function" && hit.contains(node));
  }
  function fireClick(node) {
    if (!node) return false;
    const box = typeof node.getBoundingClientRect === "function"
      ? node.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
    try {
      node.dispatchEvent(new MouseEvent("pointerdown", opts));
      node.dispatchEvent(new MouseEvent("mousedown", opts));
      node.dispatchEvent(new MouseEvent("pointerup", opts));
      node.dispatchEvent(new MouseEvent("mouseup", opts));
      node.dispatchEvent(new MouseEvent("click", opts));
    } catch (error) {}
    if (typeof node.click === "function") node.click();
    return true;
  }
  const main = typeof document.querySelector === "function" ? document.querySelector('[role="main"]') : null;
  const searchRoot = main || document;
  const lastMessage = searchRoot && typeof searchRoot.querySelectorAll === "function"
    ? [...searchRoot.querySelectorAll("div.adn, div.gs")].filter(isVisible).slice(-1)[0]
    : null;
  // Reply / Forward pills sit in .gA under the message, not inside div.adn.
  const actionHost = lastMessage && lastMessage.parentElement ? lastMessage.parentElement : null;
  const hosts = [actionHost, searchRoot].filter(Boolean);
  const selector = '[role="button"], button, [role="link"], span.ams.bkH, [aria-label="Reply"], [data-tooltip="Reply"]';
  const seen = new Set();
  const nodes = [];
  for (const host of hosts) {
    if (!host || typeof host.querySelectorAll !== "function") continue;
    for (const node of host.querySelectorAll(selector)) {
      if (seen.has(node) || !isVisible(node) || !isReply(node)) continue;
      seen.add(node);
      nodes.push(node);
    }
  }
  const ranked = (nodes.filter(uncovered).length ? nodes.filter(uncovered) : nodes).slice().sort((left, right) => {
    const leftFoot = inFooter(left) ? 1 : 0;
    const rightFoot = inFooter(right) ? 1 : 0;
    if (leftFoot !== rightFoot) return leftFoot - rightFoot;
    return left.getBoundingClientRect().top - right.getBoundingClientRect().top;
  });
  const button = ranked[ranked.length - 1];
  if (!button) return doClick ? false : null;
  if (typeof button.scrollIntoView === "function") button.scrollIntoView({ block: "center", inline: "nearest" });
  if (doClick) return fireClick(button);
  const rect = button.getBoundingClientRect();
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
}

function focusOpenThreadInPage() {
  const search = document.querySelector('input[name="q"], input[aria-label="Search mail"]');
  if (search && typeof search.blur === "function") search.blur();
  const body = document.querySelector("div.a3s") || document.querySelector("h2.hP") || document.querySelector('[role="main"]');
  if (body && typeof body.click === "function") body.click();
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  const tag = String(active.tagName || "").toLowerCase();
  const label = String((active.getAttribute && active.getAttribute("aria-label")) || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || label.includes("search")) {
    try { active.blur(); } catch (error) {}
  }
  return true;
}

function searchOrFieldFocusedInPage() {
  const active = document.activeElement;
  if (!active || active === document.body) return false;
  const tag = String(active.tagName || "").toLowerCase();
  const label = String((active.getAttribute && active.getAttribute("aria-label")) || "").toLowerCase();
  const name = String((active.getAttribute && active.getAttribute("name")) || "").toLowerCase();
  return tag === "input" || tag === "textarea" || label.includes("search") || name === "q";
}

async function clickGmailReplyButton(page, isStopped, options = {}) {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 20000;
  const stillOpen = typeof options.stillOpen === "function" ? options.stillOpen : null;
  const waitReady = (ms) => page.waitForFunction(replyBodyReadyInPage, { timeout: ms }).then(() => true).catch(() => false);
  const threadStillOpen = async () => !stillOpen || Boolean(await stillOpen());
  const findAndClick = async (findMs) => {
    const started = Date.now();
    let replyPoint = null;
    while (!replyPoint && Date.now() - started < findMs) {
      checkStop(isStopped);
      await page.evaluate(expandOpenedWarmupMessageInPage).catch(() => false);
      if (!(await threadStillOpen())) return false;
      replyPoint = await page.evaluate(replyButtonPointInPage);
      if (replyPoint) {
        await delay(80);
        replyPoint = await page.evaluate(replyButtonPointInPage) || replyPoint;
        break;
      }
      await delay(120);
    }
    if (!replyPoint) return false;
    await landInput(page);
    await page.evaluate(focusOpenThreadInPage).catch(() => false);
    await page.evaluate(blurActiveFieldInPage).catch(() => false);
    let target = await page.evaluate(replyButtonPointInPage).catch(() => null) || replyPoint;
    if (target && target.x != null) await cdpClick(page, target.x, target.y);
    if (await waitReady(4000)) return true;
    await page.evaluate(replyButtonPointInPage, true).catch(() => false);
    if (await waitReady(4000)) return true;
    target = await page.evaluate(replyButtonPointInPage).catch(() => null);
    if (target && target.x != null) await cdpClick(page, target.x, target.y);
    if (await waitReady(4000)) return true;
    await page.evaluate(focusOpenThreadInPage).catch(() => false);
    const inField = await page.evaluate(searchOrFieldFocusedInPage).catch(() => true);
    if (!inField) await page.keyboard.press("r").catch(() => {});
    return waitReady(5000);
  };
  await pause(3000, isStopped);
  if (!(await threadStillOpen())) return false;
  if (await findAndClick(timeout)) return true;
  for (let extra = 0; extra < 2; extra += 1) {
    checkStop(isStopped);
    if (!(await threadStillOpen())) return false;
    await pause(1000, isStopped);
    if (await findAndClick(Math.min(timeout, 8000))) return true;
  }
  return false;
}

function expandOpenedWarmupMessageInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  const bodyOpen = [...document.querySelectorAll("div.a3s, div.adn")].some(isVisible);
  const replyOpen = [...document.querySelectorAll('[role="button"], button, [role="link"], span.ams.bkH')].some((node) => {
    if (!isVisible(node)) return false;
    const label = `${node.getAttribute("aria-label") || ""} ${node.innerText || node.textContent || ""}`
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    return label === "reply" || label.startsWith("reply ");
  });
  if (bodyOpen && replyOpen) return false;
  const collapsed = [...document.querySelectorAll("div.kv, div.kQ, .adf.ads, .h7")].find(isVisible);
  if (!collapsed || typeof collapsed.click !== "function") return false;
  collapsed.click();
  return true;
}

function replyBodyReadyInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  function isCompose(box) {
    if (!isVisible(box)) return false;
    const label = String(box.getAttribute("aria-label") || "").toLowerCase();
    if (label.includes("search")) return false;
    if (label.includes("message body") || label.includes("compose") || label === "body" || label.startsWith("reply")) return true;
    if (box.getAttribute("g_editable") === "true") return true;
    const editable = box.getAttribute("contenteditable") === "true" || box.isContentEditable;
    if (!editable) return false;
    const cls = String(box.className || "");
    if (/\b(Am|Al|LW-avf|editable)\b/.test(cls)) return true;
    if (typeof box.closest === "function" && box.closest(".ip, .aoI, .M9, .Am, div.gA")) return true;
    return false;
  }
  const nodes = [
    ...document.querySelectorAll('div[role="textbox"]'),
    ...document.querySelectorAll('[g_editable="true"]'),
    ...document.querySelectorAll('[contenteditable="true"]'),
  ];
  const seen = new Set();
  for (const node of nodes) {
    if (seen.has(node)) continue;
    seen.add(node);
    if (isCompose(node)) return true;
  }
  return false;
}

async function fillReplyBody(page, bodyText) {
  await landInput(page);
  const ready = await page.waitForFunction(replyBodyReadyInPage, { timeout: 20000 }).then(() => true).catch(() => false);
  if (!ready) throw new Error("Reply box did not open. Set Gmail's display language to English.");
  const wrote = await page.evaluate((plain) => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const boxes = [
      ...document.querySelectorAll('div[role="textbox"]'),
      ...document.querySelectorAll('[g_editable="true"]'),
      ...document.querySelectorAll('[contenteditable="true"]'),
    ].filter(isVisible);
    const seen = new Set();
    const unique = [];
    for (const box of boxes) {
      if (seen.has(box)) continue;
      seen.add(box);
      unique.push(box);
    }
    const bodyField = unique.find((box) => {
      const label = (box.getAttribute("aria-label") || "").toLowerCase();
      return label.includes("message body") || label === "body" || label.startsWith("reply") || box.getAttribute("g_editable") === "true";
    }) || unique[unique.length - 1];
    if (!bodyField) return false;
    bodyField.focus();
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, String(plain || ""));
    } catch (error) {
      inserted = false;
    }
    if (!inserted) {
      const lines = String(plain || "").split("\n");
      bodyField.replaceChildren();
      lines.forEach((line, index) => {
        if (index > 0) bodyField.appendChild(document.createElement("br"));
        if (line) bodyField.appendChild(document.createTextNode(line));
      });
    }
    bodyField.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, bodyText);
  if (!wrote) throw new Error("Reply box did not open. Set Gmail's display language to English.");
}

async function confirmReplySent(page) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const state = await page.evaluate(() => {
      const text = (document.body && document.body.innerText) || "";
      if (/Message sent/i.test(text)) return "sent";
      function isVisible(node) {
        if (!node || node.nodeType !== 1) return false;
        const rect = node.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) return false;
        const style = window.getComputedStyle(node);
        return style.visibility !== "hidden" && style.display !== "none";
      }
      const open = [...document.querySelectorAll('div[role="textbox"]')].some((box) => {
        const label = (box.getAttribute("aria-label") || "").toLowerCase();
        return isVisible(box) && (label.includes("message body") || box.getAttribute("g_editable") === "true");
      });
      return open ? "open" : "closed";
    });
    if (state === "sent" || state === "closed") return;
    await delay(100);
  }
  throw new Error("Gmail did not confirm the reply. Check the message, then press Resume.");
}

async function clickGmailReportNotSpam(page, isStopped, options = {}) {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 20000;
  const stillOpen = typeof options.stillOpen === "function" ? options.stillOpen : null;
  const started = Date.now();
  let point = null;
  while (!point && Date.now() - started < timeout) {
    checkStop(isStopped);
    await page.evaluate(expandOpenedWarmupMessageInPage).catch(() => false);
    if (stillOpen && !(await stillOpen())) {
      await delay(150);
      continue;
    }
    point = await page.evaluate(reportNotSpamPointInPage);
    if (point) {
      await delay(80);
      point = await page.evaluate(reportNotSpamPointInPage) || point;
      break;
    }
    await delay(120);
  }
  if (!point) return false;
  await landInput(page);
  await page.evaluate(blurActiveFieldInPage).catch(() => false);
  await page.evaluate(reportNotSpamPointInPage, true).catch(() => false);
  if (await page.waitForFunction(notSpamClearedInPage, { timeout: 5000 }).then(() => true).catch(() => false)) return true;
  let target = await page.evaluate(reportNotSpamPointInPage).catch(() => null) || point;
  if (target && target.x != null) await cdpClick(page, target.x, target.y);
  if (await page.waitForFunction(notSpamClearedInPage, { timeout: 5000 }).then(() => true).catch(() => false)) return true;
  await delay(80);
  target = await page.evaluate(reportNotSpamPointInPage).catch(() => null);
  if (target && target.x != null) {
    await page.evaluate(reportNotSpamPointInPage, true).catch(() => false);
    await cdpClick(page, target.x, target.y);
  }
  return page.waitForFunction(notSpamClearedInPage, { timeout: 8000 }).then(() => true).catch(() => false);
}

async function reportNotSpam(page, subject, isStopped, options = {}) {
  const afterReply = options.afterReply !== false;
  const clicked = await clickGmailReportNotSpam(page, isStopped, {
    timeout: 20000,
    stillOpen: async () => {
      const wanted = String(subject || "").replace(/\s+/g, " ").trim();
      if (!wanted) return true;
      const heading = String(await page.evaluate(() => {
        const node = document.querySelector("h2.hP");
        return String(node ? node.textContent : "").replace(/\s+/g, " ").trim();
      }).catch(() => ""));
      if (!heading) return false;
      return warmupSubjectMatch(heading, wanted, "");
    },
  });
  if (clicked) return;
  const confirmed = Date.now();
  while (Date.now() - confirmed < 8000) {
    checkStop(isStopped);
    if (await page.evaluate(notSpamClearedInPage)) return;
    await delay(150);
  }
  const error = new Error(afterReply
    ? "Gmail did not confirm Report not spam. The reply was sent."
    : "Gmail did not confirm Report not spam.");
  if (afterReply) error.replied = true;
  throw error;
}

async function waitForGmailFolder(page, index, folder, isStopped) {
  const listUrl = `https://mail.google.com/mail/u/${index}/#${folder}`;
  await page.goto(listUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
  const openedFolder = Date.now();
  let folderReady = false;
  while (!folderReady && Date.now() - openedFolder < 15000) {
    checkStop(isStopped);
    folderReady = await page.evaluate(folderReadyInPage, folder);
    if (!folderReady) {
      await page.evaluate((name) => {
        const next = `#${name}`;
        if (!String(location.hash || "").toLowerCase().includes(next)) location.hash = next;
      }, folder).catch(() => {});
      await delay(500);
    }
  }
  await pause(3000, isStopped);
  return folderReady;
}

async function submitExactSearch(page, query, isStopped) {
  const point = await page.evaluate(searchInputPointInPage);
  if (!point) throw new Error("Gmail search box did not open. Set Gmail's display language to English.");
  checkStop(isStopped);
  await landInput(page);
  await cdpClick(page, point.x, point.y);
  await enableCdpInput(page);
  await delay(150);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(query, { delay: 12 });
  checkStop(isStopped);
  await page.keyboard.press("Enter");
}

function gmailSearchUrl(index, query) {
  const encoded = encodeURIComponent(String(query || ""))
    .replace(/%20/g, "+")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  return `https://mail.google.com/mail/u/${Number(index) || 0}/#search/${encoded}`;
}

function warmupSearchToken(marker) {
  const tag = String(marker || "(w-u)").replace(/\s+/g, " ").trim() || "(w-u)";
  const bare = tag.replace(/[()"]/g, "").trim();
  return bare || "w-u";
}

function warmupPlain(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function warmupSubjectMatch(openSubject, wantedSubject, token) {
  const open = warmupPlain(openSubject);
  const wanted = warmupPlain(wantedSubject);
  if (!open) return false;
  if (wanted) return open === wanted || open.includes(wanted) || wanted.includes(open);
  const marker = warmupPlain(token);
  return Boolean(marker) && open.includes(marker);
}

function warmupSearchScope(folder) {
  const scope = String(folder || "").trim().toLowerCase();
  if (scope === "inbox" || scope === "spam" || scope === "sent") return scope;
  return "anywhere";
}

function warmupSearchQuery(folder, marker) {
  // Quote the marker. Gmail treats an unquoted hyphen as "exclude", so `w-u` does not find every "(w-u)" email.
  return `in:${warmupSearchScope(folder)} "${warmupSearchToken(marker)}"`;
}

function searchScopeReadyInPage(marker, folder) {
  const needle = String(marker || "").replace(/\s+/g, " ").trim().toLowerCase();
  const scope = String(folder || "").trim().toLowerCase();
  const wanted = scope === "inbox" || scope === "spam" || scope === "sent" ? scope : "anywhere";
  const box = document.querySelector('input[name="q"], input[aria-label="Search mail"]');
  const query = String((box && box.value) || "").replace(/\s+/g, " ").trim().toLowerCase();
  let hash = "";
  try {
    hash = decodeURIComponent(String(location.hash || "")).toLowerCase();
  } catch (error) {
    hash = String(location.hash || "").toLowerCase();
  }
  const source = `${query} ${hash}`.replace(/\s+/g, " ");
  if (!needle || (!query.includes(needle) && !hash.includes(needle))) return false;
  return source.includes(`in:${wanted}`) || source.includes(`in: ${wanted}`);
}

function warmupSearchBoxReadyInPage(token, folder) {
  const needle = String(token || "w-u").replace(/\s+/g, " ").trim().toLowerCase() || "w-u";
  const where = String(folder || "anywhere").trim().toLowerCase() || "anywhere";
  const box = document.querySelector('input[name="q"], input[aria-label="Search mail"]');
  const query = String((box && box.value) || "").replace(/\s+/g, " ").trim().toLowerCase();
  return query.includes(`in:${where}`) && query.includes(needle);
}

function searchBoxHasQuery(queryText, query) {
  const plain = (value) => String(value || "").replace(/["']/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = plain(query);
  const actual = plain(queryText);
  return Boolean(wanted) && actual.includes(wanted);
}

const WARMUP_SEARCH_TIMEOUT_MS = 20000;

async function openWarmupSearch(page, index, folder, marker, isStopped) {
  const scope = warmupSearchScope(folder);
  const query = warmupSearchQuery(scope, marker);
  const token = warmupSearchToken(marker);
  const url = gmailSearchUrl(index, query);
  const hash = url.slice(url.indexOf("#"));
  const beforeUrl = pageUrl(page);
  const alreadyOnSearch = followupResultsAlreadyOpen(beforeUrl, query);
  const before = alreadyOnSearch
    ? null
    : await page.evaluate(followupSearchSnapshotInPage).catch(() => null);
  const deadline = Date.now() + WARMUP_SEARCH_TIMEOUT_MS;
  const remaining = () => Math.max(0, deadline - Date.now());
  await showFollowupHash(page, index, hash, isStopped);
  let boxReady = false;
  while (!boxReady && remaining() > 0) {
    checkStop(isStopped);
    boxReady = await page.evaluate(warmupSearchBoxReadyInPage, token, scope).catch(() => false);
    if (!boxReady) {
      await page.evaluate((nextHash) => {
        if (location.hash !== nextHash) location.hash = nextHash;
      }, hash).catch(() => {});
      await delay(Math.min(400, remaining() || 400));
    }
  }
  let settled = "";
  if ((boxReady || alreadyOnSearch) && remaining() > 0) {
    settled = await waitForFollowupSearchResults(page, isStopped, remaining(), {
      query,
      previousSignature: before && before.count ? String(before.signature || "") : "",
      alreadyOnSearch: alreadyOnSearch && boxReady,
      emptyHoldMs: 400,
    });
  }
  if (!settled && remaining() > 1000) {
    await showFollowupHash(page, index, hash, isStopped, { forceLoad: true });
    while (!boxReady && remaining() > 0) {
      checkStop(isStopped);
      boxReady = await page.evaluate(warmupSearchBoxReadyInPage, token, scope).catch(() => false);
      if (!boxReady) await delay(Math.min(400, remaining() || 400));
    }
    if (remaining() > 0) {
      settled = await waitForFollowupSearchResults(page, isStopped, remaining(), {
        query,
        previousSignature: "",
        alreadyOnSearch: false,
        emptyHoldMs: 400,
      });
    }
  }
  await page.evaluate(searchScopeReadyInPage, token, scope).catch(() => false);
  await page.evaluate(() => {
    const scroller = document.querySelector(".Tm.aeJ") || document.querySelector("div.aeF");
    if (scroller) scroller.scrollTop = 0;
  }).catch(() => {});
  return { query, ready: Boolean(boxReady || settled) };
}

async function scrollThreadList(page) {
  return page.evaluate(() => {
    const scroller = document.querySelector(".Tm.aeJ") || document.querySelector("div.aeF");
    if (!scroller) return false;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + Math.max(240, Math.round(scroller.clientHeight * 0.8));
    return scroller.scrollTop > before + 8;
  }).catch(() => false);
}

function warmupThreadListInPage(marker, mailbox, options) {
  const needle = String(marker || "(w-u)")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const own = String(mailbox || "").replace(/\s+/g, " ").trim().toLowerCase();
  const opts = options && typeof options === "object" ? options : {};
  const wantedCount = Number(opts.messageCount);
  const hasWanted = Number.isFinite(wantedCount) && wantedCount > 0;
  const includeSent = opts.includeSent === true;
  function plain(value) {
    return String(value || "")
      .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
      .replace(/\s+/g, " ")
      .trim();
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== "function") return "";
    return String(node.getAttribute(name) || "");
  }
  function messageCount(label) {
    const words = String(label || "").match(/(\d+)\s+messages?/i);
    if (!words) return 0;
    const count = Number(words[1]);
    return count > 1 ? count : 1;
  }
  function threadCount(row) {
    const badge = row.querySelector(".bx0");
    if (badge) {
      const fromLabel = messageCount(`${attr(badge, "aria-label")} ${badge.textContent || ""}`);
      if (fromLabel > 1) return fromLabel;
      const digits = String(badge.textContent || "").replace(/\s+/g, " ").trim().match(/^(\d+)$/);
      if (digits && Number(digits[1]) > 1) return Number(digits[1]);
    }
    const labeled = row.querySelector("[aria-label*='message'], [aria-label*='Message']");
    const fromAria = messageCount(`${attr(labeled, "aria-label")} ${labeled ? labeled.textContent : ""}`);
    if (fromAria > 1) return fromAria;
    // Gmail often puts "2 messages" only on the row aria-label.
    const fromRow = messageCount(attr(row, "aria-label"));
    return fromRow > 1 ? fromRow : 1;
  }
  function threadId(row) {
    const direct = plain(attr(row, "data-legacy-thread-id") || attr(row, "data-thread-id")).replace(/^#/, "");
    if (direct) return direct;
    const nested = row.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const nestedId = plain(attr(nested, "data-legacy-thread-id") || attr(nested, "data-thread-id")).replace(/^#/, "");
    if (nestedId) return nestedId;
    const box = row.querySelector("input[type='checkbox'][value], input[name='t'][value]");
    return plain(attr(box, "value")).replace(/^#/, "");
  }
  function isSentRow(row) {
    const who = row.querySelector(".yW");
    const label = plain(who ? who.innerText || who.textContent : "").toLowerCase();
    return label.startsWith("to:") || label.startsWith("to :");
  }
  if (!needle) return [];
  const listed = [...document.querySelectorAll("tr.zA")];
  const source = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
  return source.map((row, index) => {
    const rect = row.getBoundingClientRect();
    const subjectNode = row.querySelector(".bog") || row.querySelector(".bqe") || row.querySelector(".y6");
    const subject = plain(subjectNode ? subjectNode.textContent : "");
    const subjectTitle = plain(attr(subjectNode, "title"));
    const snippetNode = row.querySelector(".y2") || row.querySelector(".xT .y2");
    const snippet = plain(snippetNode ? snippetNode.textContent : "");
    const rowText = plain(row.innerText || row.textContent || "");
    const rowLabel = plain(attr(row, "aria-label"));
    const addressNode = row.querySelector("[email]")
      || row.querySelector(".yW [email]")
      || row.querySelector("[data-hovercard-id]");
    const email = String(
      (addressNode && (attr(addressNode, "email") || attr(addressNode, "data-hovercard-id"))) || ""
    ).trim();
    const who = row.querySelector(".yW");
    const name = plain(who ? who.innerText || who.textContent : "").replace(/^to\s*:\s*/i, "");
    return {
      subject,
      subjectTitle,
      snippet,
      email,
      name,
      threadId: threadId(row),
      listIndex: index,
      sent: isSentRow(row),
      count: threadCount(row),
      x: Math.round(rect.left + Math.min(80, rect.width / 3)),
      y: Math.round(rect.top + rect.height / 2),
      rowText,
      rowLabel,
      visible: rect.width >= 20 && rect.height >= 8,
    };
  }).filter((row) => {
    if (!row.visible) return false;
    if (!includeSent && row.sent) return false;
    if (opts.anyCount !== true) {
      if (hasWanted) {
        // minCount: finished warm-up = at least one reply (2+ messages).
        if (opts.minCount === true) {
          if (row.count < wantedCount) return false;
        } else if (row.count !== wantedCount) {
          return false;
        }
      } else if (row.count !== 1) {
        return false;
      }
    }
    if (!includeSent && own && row.email.toLowerCase() === own) return false;
    const blob = `${row.subject} ${row.subjectTitle} ${row.snippet} ${row.rowLabel} ${row.rowText}`.toLowerCase();
    return blob.includes(needle);
  }).map((row) => {
    const copy = { ...row };
    delete copy.rowText;
    delete copy.rowLabel;
    delete copy.subjectTitle;
    return copy;
  });
}

function openedFromAddressInPage() {
  function isShown(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.getBoundingClientRect !== "function") return true;
    try {
      const rect = node.getBoundingClientRect();
      if (rect && (rect.width < 8 || rect.height < 8)) return false;
    } catch (error) {
      return true;
    }
    return true;
  }
  const messages = [...document.querySelectorAll("div.adn")].filter(isShown);
  const last = messages[messages.length - 1];
  const root = last || document;
  const node = (typeof root.querySelector === "function" && (
    root.querySelector("span.gD[email]") || root.querySelector(".gE span[email]")
  )) || document.querySelector("span.gD[email]") || document.querySelector(".gE span[email]");
  return String((node && node.getAttribute("email")) || "").trim();
}

function openedSubjectHasMarkerInPage(marker) {
  const wanted = String(marker || "")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const heading = document.querySelector("h2.hP");
  const text = String(heading ? heading.textContent : "")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return Boolean(wanted) && text.includes(wanted);
}

function openedTextHasMarkerInPage(marker) {
  const wanted = String(marker || "")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!wanted) return false;
  const heading = document.querySelector("h2.hP");
  const subject = String(heading ? heading.textContent : "")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (subject.includes(wanted)) return true;
  const bodies = [...document.querySelectorAll("div.a3s, div.adn")];
  const text = bodies.map((node) => node.innerText || node.textContent || "").join("\n")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .toLowerCase();
  return text.includes(wanted);
}

function openedMessageCountInPage() {
  function classText(node) {
    return `${node.className || ""} ${typeof node.getAttribute === "function" ? node.getAttribute("class") || "" : ""}`;
  }
  function shown(node) {
    if (!node) return false;
    if (node.nodeType && node.nodeType !== 1) return false;
    const cls = classText(node);
    if (/\badf\b/.test(cls) && !/\bads\b/.test(cls)) return false;
    if (typeof node.getAttribute === "function" && String(node.getAttribute("aria-hidden") || "") === "true") return false;
    if (typeof node.getBoundingClientRect !== "function") return true;
    try {
      const rect = node.getBoundingClientRect();
      if (rect && rect.width < 2 && rect.height < 2) return false;
    } catch (error) {
      return true;
    }
    return true;
  }
  const nodes = [...document.querySelectorAll("div.adn")].filter(shown);
  if (nodes.length) return nodes.length;
  const ids = [...document.querySelectorAll("[data-message-id], [data-legacy-message-id]")].filter(shown);
  if (ids.length) return ids.length;
  return 1;
}

async function replyToSender({ debugPort, browserWSEndpoint, targetId, gmailIndex, fromEmail, subject, bodyText, content, mailboxEmail, isStopped }) {
  checkStop(isStopped);
  const index = Number(gmailIndex) || 0;
  const sender = String(fromEmail || "").trim();
  const title = String(subject || "").trim();
  return withBrowser(debugPort, async (browser) => {
    const { page } = await openGmailPage(browser, index, true, { focus: Boolean(targetId), email: mailboxEmail || "" });
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    if (mailboxEmail) {
      const openEmail = await Promise.race([
        readOpenMailbox(page, index),
        delay(5000).then(() => ""),
      ]);
      if (openEmail && !mailboxMatches(openEmail, mailboxEmail)) {
        throw fatal(`This window is signed in as ${openEmail}. Mail Carrier only opens the selected Gmail ${mailboxEmail}.`);
      }
    }
    checkStop(isStopped);
    const receiver = String(mailboxEmail || "").trim();
    const query = exactReplyQuery(content) || exactReplyQuery(title);
    if (!query || !title || !receiver) return { found: false };
    await page.keyboard.press("Escape").catch(() => {});
    let found = "";
    let foundFolder = "";
    for (const folder of ["inbox", "spam"]) {
      checkStop(isStopped);
      await waitForGmailFolder(page, index, folder, isStopped);
      const typedQuery = folder === "spam" ? `${query} in:spam` : query;
      await submitExactSearch(page, typedQuery, isStopped);
      await pause(4000, isStopped);
      found = "";
      const started = Date.now();
      while (Date.now() - started < 20000) {
        checkStop(isStopped);
        found = await page.evaluate(searchHasResultInPage, sender, title, query);
        if (found === "row") break;
        await delay(700);
      }
      if (found !== "row") {
        const listed = await page.evaluate(exactThreadPointInPage, sender, title);
        if (listed) found = "row";
      }
      if (found !== "row" && folder === "spam") {
        await waitForGmailFolder(page, index, "spam", isStopped);
        const listed = await page.evaluate(exactThreadPointInPage, sender, title);
        if (listed) found = "row";
      }
      if (found === "row") {
        foundFolder = folder;
        break;
      }
    }
    if (found !== "row") return { found: false };
    const point = await page.evaluate(exactThreadPointInPage, sender, title);
    if (!point) return { found: false };
    await landInput(page);
    await cdpClick(page, point.x, point.y);
    let openedExact = false;
    const opened = Date.now();
    while (!openedExact && Date.now() - opened < 20000) {
      checkStop(isStopped);
      openedExact = await page.evaluate(openedSubjectMatchesInPage, title);
      if (!openedExact) await delay(400);
    }
    if (!openedExact) return { found: false };
    const stillExact = await page.evaluate(openedSubjectMatchesInPage, title);
    if (!stillExact) return { found: false };
    const openedReply = await clickGmailReplyButton(page, isStopped, {
      stillOpen: async () => page.evaluate(openedSubjectMatchesInPage, title),
    });
    if (!openedReply) return { found: false };
    checkStop(isStopped);
    await fillReplyBody(page, bodyText);
    await clickSend(page, fromEmail);
    await confirmReplySent(page);
    if (foundFolder === "spam") await reportNotSpam(page, title, isStopped);
    return { found: true, folder: foundFolder };
  }, { targetId: targetId || "", browserWSEndpoint: browserWSEndpoint || "" });
}

function warmupDeliveryMatches(row, wanted) {
  const from = String(row?.fromEmail || row?.email || "").trim().toLowerCase();
  const subject = String(row?.subject || "").replace(/\s+/g, " ").trim().toLowerCase();
  const wantedFrom = String(wanted?.fromEmail || wanted?.email || "").trim().toLowerCase();
  const wantedSubject = String(wanted?.subject || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!wantedFrom && !wantedSubject) return false;
  if (wantedFrom && from !== wantedFrom) return false;
  if (!wantedSubject) return true;
  if (!subject) return false;
  return subject === wantedSubject || subject.includes(wantedSubject) || wantedSubject.includes(subject);
}

function warmupListKey(row) {
  const id = String(row?.threadId || "").trim().replace(/^#/, "");
  if (id) return `id:${id}`;
  const email = String(row?.email || "").trim().toLowerCase();
  const named = mailboxNameKey(email, row?.name) || email;
  const subject = String(row?.subject || "").trim().toLowerCase();
  const snippet = String(row?.snippet || "").trim().toLowerCase();
  if (!named && !subject && !snippet) return "";
  return `row:${named}|${subject}|${snippet}`;
}

function warmupRowPointInPage(threadId, email, subject, name) {
  // Keep this self-contained for page.evaluate (no outer helpers).
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== "function") return "";
    return String(node.getAttribute(name) || "");
  }
  const wantedId = plain(threadId).replace(/^#/, "");
  const wantedEmail = plain(email);
  const wantedSubject = plain(subject);
  const wantedFirst = plain(String(name || "").split(" ")[0] || "");
  const listed = [...document.querySelectorAll("tr.zA")];
  const rows = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
  const row = rows.find((item) => {
    const nested = item.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const id = plain(
      attr(item, "data-legacy-thread-id")
      || attr(item, "data-thread-id")
      || attr(nested, "data-legacy-thread-id")
      || attr(nested, "data-thread-id")
    ).replace(/^#/, "");
    if (wantedId && id && id === wantedId) return true;
    if (!wantedEmail && !wantedSubject) return false;
    const addressNode = item.querySelector("[email]") || item.querySelector("[data-hovercard-id]");
    const rowEmail = plain(attr(addressNode, "email") || attr(addressNode, "data-hovercard-id"));
    const who = item.querySelector(".yW");
    const rowFirst = plain(who ? who.textContent : "").replace(/^to\s*:\s*/i, "").split(" ")[0] || "";
    const subjectNode = item.querySelector(".bog") || item.querySelector(".bqe") || item.querySelector(".y6");
    const rowSubject = plain(subjectNode ? subjectNode.textContent : "");
    const emailOk = !wantedEmail || rowEmail === wantedEmail;
    const nameOk = !wantedFirst || rowFirst === wantedFirst;
    const subjectOk = !wantedSubject || rowSubject === wantedSubject || rowSubject.includes(wantedSubject);
    if (wantedEmail && !rowEmail && wantedFirst) return nameOk && subjectOk;
    return emailOk && nameOk && subjectOk;
  });
  if (!row) return null;
  const target = row.querySelector(".bog") || row.querySelector(".y6") || row;
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "center", inline: "nearest" });
  const rect = target.getBoundingClientRect();
  if (!rect || rect.width < 4 || rect.height < 4) return null;
  return {
    x: Math.round(rect.left + Math.min(80, rect.width / 2)),
    y: Math.round(rect.top + rect.height / 2),
  };
}

function warmupRowCheckboxPointInPage(threadId, email, subject, name) {
  // Self-contained for page.evaluate: click the row checkbox, not the subject.
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== "function") return "";
    return String(node.getAttribute(name) || "");
  }
  const wantedId = plain(threadId).replace(/^#/, "");
  const wantedEmail = plain(email);
  const wantedSubject = plain(subject);
  const wantedFirst = plain(String(name || "").split(" ")[0] || "");
  const listed = [...document.querySelectorAll("tr.zA")];
  const rows = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
  const row = rows.find((item) => {
    const nested = item.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const id = plain(
      attr(item, "data-legacy-thread-id")
      || attr(item, "data-thread-id")
      || attr(nested, "data-legacy-thread-id")
      || attr(nested, "data-thread-id")
    ).replace(/^#/, "");
    if (wantedId && id && id === wantedId) return true;
    if (!wantedEmail && !wantedSubject) return false;
    const addressNode = item.querySelector("[email]") || item.querySelector("[data-hovercard-id]");
    const rowEmail = plain(attr(addressNode, "email") || attr(addressNode, "data-hovercard-id"));
    const who = item.querySelector(".yW");
    const rowFirst = plain(who ? who.textContent : "").replace(/^to\s*:\s*/i, "").split(" ")[0] || "";
    const subjectNode = item.querySelector(".bog") || item.querySelector(".bqe") || item.querySelector(".y6");
    const rowSubject = plain(subjectNode ? subjectNode.textContent : "");
    const emailOk = !wantedEmail || rowEmail === wantedEmail;
    const nameOk = !wantedFirst || rowFirst === wantedFirst;
    const subjectOk = !wantedSubject || rowSubject === wantedSubject || rowSubject.includes(wantedSubject);
    if (wantedEmail && !rowEmail && wantedFirst) return nameOk && subjectOk;
    return emailOk && nameOk && subjectOk;
  });
  if (!row) return null;
  if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "center", inline: "nearest" });
  const box = row.querySelector('[role="checkbox"]')
    || row.querySelector("input[type='checkbox']")
    || row.querySelector("td.oZ-x3")
    || row.querySelector(".oZ-jc");
  const target = box || row;
  const rect = target.getBoundingClientRect();
  if (!rect || rect.width < 4 || rect.height < 4) return null;
  return {
    x: Math.round(rect.left + Math.min(14, Math.max(6, rect.width / 2))),
    y: Math.round(rect.top + rect.height / 2),
  };
}

function warmupThreadStillListedInPage(threadId, email, subject, name) {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== "function") return "";
    return String(node.getAttribute(name) || "");
  }
  const wantedId = plain(threadId).replace(/^#/, "");
  const wantedEmail = plain(email);
  const wantedSubject = plain(subject);
  const wantedFirst = plain(String(name || "").split(" ")[0] || "");
  const listed = [...document.querySelectorAll("tr.zA")];
  const rows = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
  return rows.some((item) => {
    const nested = item.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const id = plain(
      attr(item, "data-legacy-thread-id")
      || attr(item, "data-thread-id")
      || attr(nested, "data-legacy-thread-id")
      || attr(nested, "data-thread-id")
    ).replace(/^#/, "");
    if (wantedId && id && id === wantedId) return true;
    if (!wantedEmail && !wantedSubject) return false;
    const addressNode = item.querySelector("[email]") || item.querySelector("[data-hovercard-id]");
    const rowEmail = plain(attr(addressNode, "email") || attr(addressNode, "data-hovercard-id"));
    const who = item.querySelector(".yW");
    const rowFirst = plain(who ? who.textContent : "").replace(/^to\s*:\s*/i, "").split(" ")[0] || "";
    const subjectNode = item.querySelector(".bog") || item.querySelector(".bqe") || item.querySelector(".y6");
    const rowSubject = plain(subjectNode ? subjectNode.textContent : "");
    const emailOk = !wantedEmail || rowEmail === wantedEmail;
    const nameOk = !wantedFirst || rowFirst === wantedFirst;
    const subjectOk = !wantedSubject || rowSubject === wantedSubject || rowSubject.includes(wantedSubject);
    if (wantedEmail && !rowEmail && wantedFirst) return nameOk && subjectOk;
    return emailOk && nameOk && subjectOk;
  });
}

function warmupThreadsStillListedInPage(targets) {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== "function") return "";
    return String(node.getAttribute(name) || "");
  }
  function matches(item, target) {
    const wantedId = plain(target?.threadId).replace(/^#/, "");
    const wantedEmail = plain(target?.email);
    const wantedSubject = plain(target?.subject);
    const wantedFirst = plain(String(target?.name || "").split(" ")[0] || "");
    const nested = item.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const id = plain(
      attr(item, "data-legacy-thread-id")
      || attr(item, "data-thread-id")
      || attr(nested, "data-legacy-thread-id")
      || attr(nested, "data-thread-id")
    ).replace(/^#/, "");
    if (wantedId && id && id === wantedId) return true;
    if (!wantedEmail && !wantedSubject) return false;
    const addressNode = item.querySelector("[email]") || item.querySelector("[data-hovercard-id]");
    const rowEmail = plain(attr(addressNode, "email") || attr(addressNode, "data-hovercard-id"));
    const who = item.querySelector(".yW");
    const rowFirst = plain(who ? who.textContent : "").replace(/^to\s*:\s*/i, "").split(" ")[0] || "";
    const subjectNode = item.querySelector(".bog") || item.querySelector(".bqe") || item.querySelector(".y6");
    const rowSubject = plain(subjectNode ? subjectNode.textContent : "");
    const emailOk = !wantedEmail || rowEmail === wantedEmail;
    const nameOk = !wantedFirst || rowFirst === wantedFirst;
    const subjectOk = !wantedSubject || rowSubject === wantedSubject || rowSubject.includes(wantedSubject);
    if (wantedEmail && !rowEmail && wantedFirst) return nameOk && subjectOk;
    return emailOk && nameOk && subjectOk;
  }
  const listed = [...document.querySelectorAll("tr.zA")];
  const rows = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
  const wanted = Array.isArray(targets) ? targets : [];
  return wanted.map((target) => rows.some((item) => matches(item, target)));
}

function warmupRowCheckboxPointsInPage(targets) {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== "function") return "";
    return String(node.getAttribute(name) || "");
  }
  function findRow(target) {
    const wantedId = plain(target?.threadId).replace(/^#/, "");
    const wantedEmail = plain(target?.email);
    const wantedSubject = plain(target?.subject);
    const wantedFirst = plain(String(target?.name || "").split(" ")[0] || "");
    const listed = [...document.querySelectorAll("tr.zA")];
    const rows = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
    return rows.find((item) => {
      const nested = item.querySelector("[data-legacy-thread-id], [data-thread-id]");
      const id = plain(
        attr(item, "data-legacy-thread-id")
        || attr(item, "data-thread-id")
        || attr(nested, "data-legacy-thread-id")
        || attr(nested, "data-thread-id")
      ).replace(/^#/, "");
      if (wantedId && id && id === wantedId) return true;
      if (!wantedEmail && !wantedSubject) return false;
      const addressNode = item.querySelector("[email]") || item.querySelector("[data-hovercard-id]");
      const rowEmail = plain(attr(addressNode, "email") || attr(addressNode, "data-hovercard-id"));
      const who = item.querySelector(".yW");
      const rowFirst = plain(who ? who.textContent : "").replace(/^to\s*:\s*/i, "").split(" ")[0] || "";
      const subjectNode = item.querySelector(".bog") || item.querySelector(".bqe") || item.querySelector(".y6");
      const rowSubject = plain(subjectNode ? subjectNode.textContent : "");
      const emailOk = !wantedEmail || rowEmail === wantedEmail;
      const nameOk = !wantedFirst || rowFirst === wantedFirst;
      const subjectOk = !wantedSubject || rowSubject === wantedSubject || rowSubject.includes(wantedSubject);
      if (wantedEmail && !rowEmail && wantedFirst) return nameOk && subjectOk;
      return emailOk && nameOk && subjectOk;
    }) || null;
  }
  const wanted = Array.isArray(targets) ? targets : [];
  return wanted.map((target, index) => {
    const row = findRow(target);
    if (!row) return { index, ok: false };
    if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest", inline: "nearest" });
    const box = row.querySelector('[role="checkbox"]')
      || row.querySelector("input[type='checkbox']")
      || row.querySelector("td.oZ-x3")
      || row.querySelector(".oZ-jc");
    const targetNode = box || row;
    const rect = targetNode.getBoundingClientRect();
    if (!rect || rect.width < 4 || rect.height < 4) return { index, ok: false };
    return {
      index,
      ok: true,
      x: Math.round(rect.left + Math.min(14, Math.max(6, rect.width / 2))),
      y: Math.round(rect.top + rect.height / 2),
    };
  });
}

async function openOlderWarmupPage(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll("[aria-label], [data-tooltip]")];
    const next = nodes.find((node) => {
      const label = String(node.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().toLowerCase();
      const tip = String(node.getAttribute("data-tooltip") || "").replace(/\s+/g, " ").trim().toLowerCase();
      return label === "older" || tip === "older";
    });
    if (!next || typeof next.click !== "function") return false;
    next.click();
    return true;
  }).catch(() => false);
}

async function collectWarmupThreads(page, token, mailbox, isStopped, options) {
  const found = new Map();
  let idle = 0;
  let staleMoves = 0;
  let pages = 0;
  const listOptions = options && typeof options === "object" ? options : null;
  for (let step = 0; step < 200 && found.size < 500; step += 1) {
    checkStop(isStopped);
    const before = found.size;
    const rows = await page.evaluate(warmupThreadListInPage, token, mailbox || "", listOptions).catch(() => []);
    for (const row of Array.isArray(rows) ? rows : []) {
      const key = warmupListKey(row);
      if (!key || found.has(key)) continue;
      found.set(key, row);
    }
    if (!found.size && step < 2) {
      idle = 0;
      staleMoves = 0;
      await delay(120);
      continue;
    }
    const moved = await scrollThreadList(page);
    if (found.size !== before) {
      idle = 0;
      staleMoves = 0;
      await delay(moved ? 80 : 40);
      continue;
    }
    if (moved) {
      staleMoves += 1;
      if (staleMoves < 3) {
        await delay(80);
        continue;
      }
    } else {
      idle += 1;
      if (idle < 2) {
        await delay(80);
        continue;
      }
    }
    // Gmail shows one page at a time. Four extra pages stop around 50 threads, so a 60-email search was cut off.
    if (pages >= 40 || !(await openOlderWarmupPage(page))) break;
    pages += 1;
    idle = 0;
    staleMoves = 0;
    await delay(180);
  }
  return [...found.values()];
}

async function openOneWarmupThread(page, index, row, token, tag, isStopped, folder = "anywhere") {
  const waitForMarker = async (timeoutMs) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      checkStop(isStopped);
      const heading = await page.evaluate(() => {
        const node = document.querySelector("h2.hP");
        return String(node ? node.textContent : "");
      }).catch(() => "");
      if (subject && warmupSubjectMatch(heading, subject, "")) return true;
      if (!subject && warmupSubjectMatch(heading, "", token)) return true;
      await delay(80);
    }
    return false;
  };
  const threadId = String(row?.threadId || "").trim().replace(/^#/, "");
  const email = String(row?.email || "");
  const subject = String(row?.subject || "");
  const name = String(row?.name || "");
  const clickListedRow = async () => {
    const point = await page.evaluate(warmupRowPointInPage, threadId, email, subject, name).catch(() => null);
    if (!point) return false;
    await landInput(page);
    await cdpClick(page, point.x, point.y);
    return waitForMarker(4000);
  };
  if (/^[a-zA-Z0-9_-]{10,}$/.test(threadId)) {
    const openedHash = await page.evaluate(openFollowupThreadHashInPage, threadId, folder).catch(() => "");
    if (openedHash && await waitForMarker(4000)) return true;
  }
  if (await clickListedRow()) return true;
  await openWarmupSearch(page, index, folder === "spam" ? "spam" : "inbox", tag, isStopped);
  const started = Date.now();
  while (Date.now() - started < 5000) {
    checkStop(isStopped);
    if (await clickListedRow()) return true;
    await delay(80);
  }
  return false;
}

function deleteThreadPointInPage() {
  // Self-contained for page.evaluate: top toolbar Delete trash icon.
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  function labelOf(button) {
    return `${button.getAttribute("aria-label") || ""} ${button.getAttribute("data-tooltip") || ""} ${button.getAttribute("title") || ""} ${button.innerText || button.textContent || ""}`
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }
  function isDelete(button) {
    if (String(button.getAttribute("act") || "") === "10") return true;
    const label = labelOf(button);
    if (!label) return false;
    if (label.includes("delete forever") || label.includes("delete draft")) return false;
    return label === "delete"
      || label === "move to trash"
      || label.startsWith("delete ")
      || label.includes("move to trash");
  }
  function inTopToolbar(button) {
    if (button.closest && (button.closest('[gh="mtb"]') || button.closest('[role="toolbar"]'))) return true;
    return button.getBoundingClientRect().top < 180;
  }
  const roots = [
    ...document.querySelectorAll('[gh="mtb"]'),
    ...document.querySelectorAll('[role="toolbar"]'),
    document.body,
  ].filter(Boolean);
  const seen = new Set();
  const buttons = [];
  for (const root of roots) {
    const nodes = root.querySelectorAll('[role="button"], button, [act="10"], [aria-label], [data-tooltip]');
    for (const node of nodes) {
      if (seen.has(node) || !isVisible(node) || !isDelete(node)) continue;
      seen.add(node);
      buttons.push(node);
    }
  }
  buttons.sort((left, right) => {
    const leftLabel = labelOf(left);
    const rightLabel = labelOf(right);
    const leftToolbar = inTopToolbar(left) ? 0 : 1;
    const rightToolbar = inTopToolbar(right) ? 0 : 1;
    if (leftToolbar !== rightToolbar) return leftToolbar - rightToolbar;
    const leftAct = String(left.getAttribute("act") || "") === "10" ? 0 : 1;
    const rightAct = String(right.getAttribute("act") || "") === "10" ? 0 : 1;
    if (leftAct !== rightAct) return leftAct - rightAct;
    const leftExact = leftLabel === "delete" || leftLabel === "move to trash" ? 0 : 1;
    const rightExact = rightLabel === "delete" || rightLabel === "move to trash" ? 0 : 1;
    if (leftExact !== rightExact) return leftExact - rightExact;
    return left.getBoundingClientRect().top - right.getBoundingClientRect().top;
  });
  const button = buttons[0];
  if (!button) return null;
  const rect = button.getBoundingClientRect();
  return {
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
  };
}

function clickDeleteToolbarButtonInPage() {
  // Self-contained for page.evaluate: fire a full pointer/mouse click on top Delete.
  // Do not focus-only — Gmail ignores bare .click()/focus on the trash icon.
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none";
  }
  function labelOf(button) {
    return `${button.getAttribute("aria-label") || ""} ${button.getAttribute("data-tooltip") || ""} ${button.getAttribute("title") || ""} ${button.innerText || button.textContent || ""}`
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }
  function isDelete(button) {
    if (String(button.getAttribute("act") || "") === "10") return true;
    const label = labelOf(button);
    if (!label) return false;
    if (label.includes("delete forever") || label.includes("delete draft")) return false;
    return label === "delete"
      || label === "move to trash"
      || label.startsWith("delete ")
      || label.includes("move to trash");
  }
  function inTopToolbar(button) {
    if (button.closest && (button.closest('[gh="mtb"]') || button.closest('[role="toolbar"]'))) return true;
    return button.getBoundingClientRect().top < 180;
  }
  function fire(target, type, x, y, pressed) {
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons: pressed ? 1 : 0,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    try {
      if (typeof PointerEvent === "function" && type.startsWith("pointer")) {
        target.dispatchEvent(new PointerEvent(type, opts));
        return;
      }
    } catch (error) {}
    target.dispatchEvent(new MouseEvent(type.startsWith("pointer") ? type.replace("pointer", "mouse") : type, opts));
  }
  const roots = [
    ...document.querySelectorAll('[gh="mtb"]'),
    ...document.querySelectorAll('[role="toolbar"]'),
    document.body,
  ].filter(Boolean);
  const seen = new Set();
  const buttons = [];
  for (const root of roots) {
    const nodes = root.querySelectorAll('[role="button"], button, [act="10"], [aria-label], [data-tooltip]');
    for (const node of nodes) {
      if (seen.has(node) || !isVisible(node) || !isDelete(node)) continue;
      seen.add(node);
      buttons.push(node);
    }
  }
  buttons.sort((left, right) => {
    const leftLabel = labelOf(left);
    const rightLabel = labelOf(right);
    const leftToolbar = inTopToolbar(left) ? 0 : 1;
    const rightToolbar = inTopToolbar(right) ? 0 : 1;
    if (leftToolbar !== rightToolbar) return leftToolbar - rightToolbar;
    const leftAct = String(left.getAttribute("act") || "") === "10" ? 0 : 1;
    const rightAct = String(right.getAttribute("act") || "") === "10" ? 0 : 1;
    if (leftAct !== rightAct) return leftAct - rightAct;
    const leftExact = leftLabel === "delete" || leftLabel === "move to trash" ? 0 : 1;
    const rightExact = rightLabel === "delete" || rightLabel === "move to trash" ? 0 : 1;
    if (leftExact !== rightExact) return leftExact - rightExact;
    return left.getBoundingClientRect().top - right.getBoundingClientRect().top;
  });
  const button = buttons[0];
  if (!button) return false;
  const rect = button.getBoundingClientRect();
  const x = Math.round(rect.left + rect.width / 2);
  const y = Math.round(rect.top + rect.height / 2);
  const target = (typeof document.elementFromPoint === "function" && document.elementFromPoint(x, y)) || button;
  fire(target, "pointerdown", x, y, true);
  fire(target, "mousedown", x, y, true);
  fire(target, "pointerup", x, y, false);
  fire(target, "mouseup", x, y, false);
  fire(target, "click", x, y, false);
  return { x, y, ok: true };
}

function blurActiveFieldInPage() {
  const active = document.activeElement;
  if (!active || active === document.body) return false;
  const tag = String(active.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || active.isContentEditable) {
    try {
      active.blur();
    } catch (error) {}
    return true;
  }
  return false;
}

function openedSubjectTextInPage() {
  const heading = document.querySelector("h2.hP");
  return String(heading ? heading.textContent : "").replace(/\s+/g, " ").trim();
}

async function clickDeleteAtPoint(page, point) {
  if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return false;
  await landInput(page);
  await cdpClick(page, point.x, point.y);
  return true;
}

async function pressDeleteShortcut(page) {
  await page.evaluate(blurActiveFieldInPage).catch(() => false);
  await landInput(page);
  await page.keyboard.press("#").catch(() => {});
}

async function deleteOpenWarmupThread(page, subject, isStopped) {
  checkStop(isStopped);
  // Prefer a real CDP mouse click on the trash icon. DOM focus/.click() only
  // highlights Delete and Gmail does not move the thread to Trash.
  const clickDelete = async () => {
    const point = await page.evaluate(deleteThreadPointInPage).catch(() => null);
    if (point && await clickDeleteAtPoint(page, point)) return true;
    const dom = await page.evaluate(clickDeleteToolbarButtonInPage).catch(() => null);
    if (dom && dom.ok && await clickDeleteAtPoint(page, dom)) return true;
    return false;
  };
  const started = Date.now();
  let clicked = false;
  while (!clicked && Date.now() - started < 10000) {
    checkStop(isStopped);
    clicked = await clickDelete();
    if (clicked) break;
    await delay(150);
  }
  if (!clicked) await pressDeleteShortcut(page);
  const wanted = String(subject || "").replace(/\s+/g, " ").trim().toLowerCase();
  const cleared = Date.now();
  while (Date.now() - cleared < 12000) {
    checkStop(isStopped);
    const open = String(await page.evaluate(openedSubjectTextInPage).catch(() => "") || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!open) return true;
    if (wanted && open !== wanted && !open.includes(wanted) && !wanted.includes(open)) return true;
    // Subject still open — click Delete again with a real mouse event.
    if (Date.now() - cleared > 800) {
      if (!(await clickDelete())) await pressDeleteShortcut(page);
    }
    await delay(160);
  }
  return false;
}

async function selectWarmupThreadCheckboxes(page, rows, isStopped) {
  checkStop(isStopped);
  const wanted = (rows || []).filter(Boolean);
  if (!wanted.length) return [];
  const selected = [];
  const started = Date.now();
  while (selected.length < wanted.length && Date.now() - started < 5000) {
    checkStop(isStopped);
    const pending = wanted.filter((row) => !selected.includes(row));
    const points = await page.evaluate(
      warmupRowCheckboxPointsInPage,
      pending.map((row) => ({
        threadId: row?.threadId || "",
        email: row?.email || "",
        subject: row?.subject || "",
        name: row?.name || "",
      }))
    ).catch(() => []);
    let clicked = 0;
    await landInput(page);
    for (const point of Array.isArray(points) ? points : []) {
      if (!point?.ok) continue;
      const row = pending[Number(point.index) || 0];
      if (!row || selected.includes(row)) continue;
      await cdpClick(page, point.x, point.y);
      selected.push(row);
      clicked += 1;
      await delay(40);
    }
    if (clicked) continue;
    if (!(await scrollThreadList(page))) await delay(80);
    else await delay(50);
  }
  return selected;
}

async function clickToolbarDelete(page, isStopped) {
  checkStop(isStopped);
  const started = Date.now();
  while (Date.now() - started < 5000) {
    checkStop(isStopped);
    const point = await page.evaluate(deleteThreadPointInPage).catch(() => null);
    if (point && await clickDeleteAtPoint(page, point)) return true;
    const dom = await page.evaluate(clickDeleteToolbarButtonInPage).catch(() => null);
    if (dom && dom.ok && await clickDeleteAtPoint(page, dom)) return true;
    await delay(80);
  }
  await pressDeleteShortcut(page);
  return true;
}

async function waitWarmupThreadsGone(page, rows, isStopped) {
  const wanted = (rows || []).filter(Boolean);
  if (!wanted.length) return true;
  const started = Date.now();
  while (Date.now() - started < 6000) {
    checkStop(isStopped);
    const listed = await page.evaluate(
      warmupThreadsStillListedInPage,
      wanted.map((row) => ({
        threadId: row?.threadId || "",
        email: row?.email || "",
        subject: row?.subject || "",
        name: row?.name || "",
      }))
    ).catch(() => wanted.map(() => true));
    if (!(Array.isArray(listed) ? listed : []).some(Boolean)) return true;
    await delay(80);
  }
  return false;
}

const DELETE_WARMUP_MAX_ATTEMPTS = 3;

async function deleteWarmupThreads({ debugPort, browserWSEndpoint, targetId, gmailIndex, mailboxEmail, marker, isStopped }) {
  checkStop(isStopped);
  const index = Number(gmailIndex) || 0;
  const tag = String(marker || "(w-u)").trim() || "(w-u)";
  const token = warmupSearchToken(tag);
  return withBrowser(debugPort, async (browser) => {
    const { page } = await openGmailPage(browser, index, true, { focus: Boolean(targetId), email: mailboxEmail || "" });
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    if (mailboxEmail) {
      const openEmail = await Promise.race([
        readOpenMailbox(page, index),
        delay(4000).then(() => ""),
      ]);
      if (openEmail && !mailboxMatches(openEmail, mailboxEmail)) {
        throw fatal(`This window is signed in as ${openEmail}. Mail Carrier only opens the selected Gmail ${mailboxEmail}.`);
      }
    }
    checkStop(isStopped);
    // Delete only from Inbox — open each finished thread, then click toolbar Delete.
    await openWarmupSearch(page, index, "inbox", tag, isStopped);
    const deleted = [];
    const skipped = [];
    const deletedKeys = new Set();
    const attempts = new Map();
    let emptyRounds = 0;
    let pages = 0;
    let needSearch = false;
    for (let round = 0; round < 500; round += 1) {
      checkStop(isStopped);
      await page.keyboard.press("Escape").catch(() => {});
      if (needSearch) {
        await openWarmupSearch(page, index, "inbox", tag, isStopped);
        needSearch = false;
      }
      const visible = await page.evaluate(
        warmupThreadListInPage,
        token,
        mailboxEmail || "",
        // Finished = index + at least one reply (2+ messages), including Sent-style rows in Inbox results.
        { messageCount: 2, minCount: true, includeSent: true }
      ).catch(() => []);
      let next = null;
      for (const row of Array.isArray(visible) ? visible : []) {
        const key = warmupListKey(row);
        if (!key || deletedKeys.has(key)) continue;
        if ((attempts.get(key) || 0) >= DELETE_WARMUP_MAX_ATTEMPTS) continue;
        next = row;
        break;
      }
      if (!next) {
        emptyRounds += 1;
        if (await scrollThreadList(page)) {
          await delay(100);
          continue;
        }
        if (pages < 40 && await openOlderWarmupPage(page)) {
          pages += 1;
          emptyRounds = 0;
          await delay(200);
          continue;
        }
        // After deletes, Gmail may need a fresh Inbox search before more matches appear.
        if (emptyRounds < 4) {
          needSearch = true;
          await delay(150);
          continue;
        }
        break;
      }
      emptyRounds = 0;
      const key = warmupListKey(next);
      attempts.set(key, (attempts.get(key) || 0) + 1);
      const opened = await openOneWarmupThread(page, index, next, token, tag, isStopped, "inbox");
      if (!opened) {
        skipped.push({ subject: next.subject, email: next.email, reason: "open" });
        needSearch = true;
        continue;
      }
      // Let the open-thread toolbar (Archive / Report spam / Delete) appear.
      await delay(250);
      const removed = await deleteOpenWarmupThread(page, String(next.subject || "").trim(), isStopped);
      if (!removed) {
        skipped.push({ subject: next.subject, email: next.email, reason: "delete" });
        needSearch = true;
        continue;
      }
      deletedKeys.add(key);
      deleted.push({
        subject: next.subject,
        email: next.email,
        threadId: next.threadId,
      });
      // Always return to the Inbox search before the next match — do not walk a stale batch.
      needSearch = true;
      await delay(120);
    }
    await closeExtraGmailPages(browser, page);
    return { deleted, skipped, found: deletedKeys.size || deleted.length };
  }, { targetId: targetId || "", browserWSEndpoint: browserWSEndpoint || "" });
}

async function clearWarmupSpamThreads(page, index, token, tag, mailboxEmail, isStopped) {
  // Open every Spam result with the warm-up index and click Report not spam.
  const cleared = [];
  const doneKeys = new Set();
  const attempts = new Map();
  let pages = 0;
  let needSearch = true;
  for (let round = 0; round < 300; round += 1) {
    checkStop(isStopped);
    await page.keyboard.press("Escape").catch(() => {});
    if (needSearch) {
      await openWarmupSearch(page, index, "spam", tag, isStopped);
      needSearch = false;
    }
    const visible = await page.evaluate(
      warmupThreadListInPage,
      token,
      mailboxEmail || "",
      { anyCount: true, includeSent: true }
    ).catch(() => []);
    let next = null;
    for (const row of Array.isArray(visible) ? visible : []) {
      const key = warmupListKey(row);
      if (!key || doneKeys.has(key)) continue;
      if ((attempts.get(key) || 0) >= 3) continue;
      next = row;
      break;
    }
    if (!next) {
      if (await scrollThreadList(page)) {
        await delay(100);
        continue;
      }
      if (pages < 40 && await openOlderWarmupPage(page)) {
        pages += 1;
        await delay(200);
        continue;
      }
      break;
    }
    const key = warmupListKey(next);
    attempts.set(key, (attempts.get(key) || 0) + 1);
    const opened = await openOneWarmupThread(page, index, next, token, tag, isStopped, "spam");
    if (!opened) {
      needSearch = true;
      continue;
    }
    await delay(250);
    const subject = String(next.subject || "").trim();
    try {
      await reportNotSpam(page, subject, isStopped, { afterReply: false });
    } catch (error) {
      if (error && (error.code === "STOP" || error.fatal)) throw error;
      needSearch = true;
      continue;
    }
    const fromAddress = await page.evaluate(openedFromAddressInPage).catch(() => "");
    const fromEmail = String(fromAddress || next.email || "").trim();
    doneKeys.add(key);
    cleared.push({
      fromEmail: fromEmail || next.email,
      subject,
      folder: "spam",
    });
    needSearch = true;
    await delay(200);
  }
  return cleared;
}

async function replyAllWarmupThreads({ debugPort, browserWSEndpoint, targetId, gmailIndex, mailboxEmail, marker, threads, pickBody, isStopped }) {
  checkStop(isStopped);
  const index = Number(gmailIndex) || 0;
  const tag = String(marker || "(w-u)").trim() || "(w-u)";
  const token = warmupSearchToken(tag);
  const expected = Array.isArray(threads) ? threads : [];
  return withBrowser(debugPort, async (browser) => {
    const { page } = await openGmailPage(browser, index, true, { focus: Boolean(targetId), email: mailboxEmail || "" });
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    if (mailboxEmail) {
      let openEmail = await visibleMailboxEmail(page);
      if (!openEmail) {
        openEmail = await Promise.race([
          readOpenMailbox(page, index),
          delay(5000).then(() => ""),
        ]);
      }
      if (openEmail && !mailboxMatches(openEmail, mailboxEmail)) {
        throw fatal(`This window is signed in as ${openEmail}. Mail Carrier only opens the selected Gmail ${mailboxEmail}.`);
      }
    }
    // 1) Spam first: move every index match out of Spam.
    checkStop(isStopped);
    const spamCleared = await clearWarmupSpamThreads(page, index, token, tag, mailboxEmail || "", isStopped);
    const replied = [];
    const answerRows = async (queued) => {
      const failed = [];
      for (const next of queued) {
        checkStop(isStopped);
        if (next.sent) continue;
        let fromEmail = String(next.email || "").trim();
        let sentThis = false;
        try {
          await page.keyboard.press("Escape").catch(() => {});
          const opened = await openOneWarmupThread(page, index, next, token, tag, isStopped, "inbox");
          if (!opened) {
            failed.push(next);
            continue;
          }
          const openedHeading = await page.evaluate(() => {
            const heading = document.querySelector("h2.hP");
            return String(heading ? heading.textContent : "");
          }).catch(() => "");
          if (next.subject && !warmupSubjectMatch(openedHeading, next.subject, token)) {
            failed.push(next);
            continue;
          }
          await page.evaluate(expandOpenedWarmupMessageInPage).catch(() => false);
          if (await page.evaluate(threadHasDraftInPage).catch(() => false)) {
            await discardFollowupDraft(page, isStopped);
          }
          let messages = 0;
          let lastCount = -1;
          let stable = 0;
          const counted = Date.now();
          while (Date.now() - counted < 12000) {
            checkStop(isStopped);
            const info = await page.evaluate(openedMessagesFromMailboxInPage, mailboxEmail || "").catch(() => null);
            const countedNow = Number(info && info.count);
            const count = Number.isFinite(countedNow) && countedNow > 0
              ? countedNow
              : Number(await page.evaluate(openedMessageCountInPage)) || 0;
            if (count > 0 && count === lastCount) stable += 1;
            else stable = 0;
            lastCount = count;
            if (count === 1) {
              messages = 1;
              break;
            }
            if (count > 1 && stable >= 3) {
              messages = count;
              break;
            }
            await delay(80);
          }
          if (messages > 1) continue;
          if (messages !== 1) {
            failed.push(next);
            continue;
          }
          const fromAddress = await page.evaluate(openedFromAddressInPage).catch(() => "");
          fromEmail = String(fromAddress || next.email || "").trim();
          if (fromEmail && mailboxEmail && mailboxMatches(fromEmail, mailboxEmail)) continue;
          const bodyText = typeof pickBody === "function" ? pickBody({ fromEmail: fromEmail || next.email, subject: next.subject }) : "";
          const openedReply = await clickGmailReplyButton(page, isStopped, {
            stillOpen: async () => {
              const heading = await page.evaluate(() => {
                const node = document.querySelector("h2.hP");
                return String(node ? node.textContent : "");
              }).catch(() => "");
              if (heading && next.subject && !warmupSubjectMatch(heading, next.subject, token)) return false;
              return true;
            },
          });
          if (!openedReply) {
            failed.push(next);
            continue;
          }
          checkStop(isStopped);
          await fillReplyBody(page, bodyText);
          await clickSend(page, fromEmail || next.email);
          sentThis = true;
          await confirmReplySent(page);
          const openedSubject = await page.evaluate(() => {
            const heading = document.querySelector("h2.hP");
            return String(heading ? heading.textContent : "").replace(/\s+/g, " ").trim();
          }).catch(() => "");
          replied.push({
            fromEmail: fromEmail || next.email,
            subject: openedSubject || next.subject,
            folder: "inbox",
          });
        } catch (error) {
          if (error && (error.code === "STOP" || error.fatal)) throw error;
          if (sentThis || (error && error.replied)) {
            replied.push({
              fromEmail: fromEmail || next.email,
              subject: String(next.subject || "").trim(),
              folder: "inbox",
            });
          } else {
            failed.push(next);
          }
        }
        if (sentThis || (replied.length && warmupDeliveryMatches(replied[replied.length - 1], next))) {
          const later = queued.slice(queued.indexOf(next) + 1).some((row) => !row.sent);
          if (later) await pause(5000, isStopped);
        }
      }
      return failed;
    };
    const missingDeliveries = () => expected.filter((item) => !replied.some((hit) => warmupDeliveryMatches(hit, item)));
    const unreplied = (row) => !row.sent && !replied.some((hit) => warmupDeliveryMatches(hit, row));
    const collectInbox = (options) => collectWarmupThreads(page, token, mailboxEmail || "", isStopped, options);
    const rowsForMissing = (rows) => {
      const missing = missingDeliveries();
      if (!missing.length) return [];
      return rows.filter((row) => unreplied(row) && missing.some((item) => warmupDeliveryMatches(row, item)));
    };
    const replyListed = async (rows) => {
      const failed = await answerRows(rows);
      if (!failed.length) return;
      await openWarmupSearch(page, index, "inbox", tag, isStopped);
      const again = await collectInbox({ anyCount: true });
      await answerRows(again.filter((row) => failed.some((item) => warmupDeliveryMatches(row, item) || warmupListKey(row) === warmupListKey(item))));
    };
    // 2) Inbox next: reply to one-message warm-up emails.
    checkStop(isStopped);
    await openWarmupSearch(page, index, "inbox", tag, isStopped);
    await replyListed(await collectInbox());
    await openWarmupSearch(page, index, "inbox", tag, isStopped);
    const leftover = (await collectInbox()).filter(unreplied);
    if (leftover.length) await replyListed(leftover);
    else if (missingDeliveries().length) {
      const missingRows = rowsForMissing(await collectInbox({ anyCount: true }));
      if (missingRows.length) await replyListed(missingRows);
    }
    for (let pass = 0; pass < 2 && missingDeliveries().length; pass += 1) {
      checkStop(isStopped);
      await openWarmupSearch(page, index, "inbox", tag, isStopped);
      const again = await collectInbox();
      let pendingRows = again.filter(unreplied);
      if (!pendingRows.length) {
        pendingRows = rowsForMissing(await collectInbox({ anyCount: true }));
      }
      if (!pendingRows.length) continue;
      await replyListed(pendingRows);
    }
    await closeExtraGmailPages(browser, page);
    return { replied, missed: missingDeliveries(), spamCleared };
  }, { targetId: targetId || "", browserWSEndpoint: browserWSEndpoint || "" });
}

function followupRowIdentity(row) {
  const threadId = String(row?.threadId || "").trim();
  if (threadId) return `id:${threadId}`;
  const email = String(row?.email || "").trim().toLowerCase();
  const toLabel = String(row?.toLabel || "").trim().toLowerCase();
  const subject = String(row?.subject || "").trim().toLowerCase();
  const snippet = String(row?.snippet || "").trim().toLowerCase();
  const key = `${email}|${toLabel}|${subject}|${snippet}`;
  if (!key.replace(/\|/g, "")) return "";
  return `row:${key}`;
}

function followupThreadListInPage() {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }
  function threadCount(row) {
    function attr(node, name) {
      if (!node || typeof node.getAttribute !== "function") return "";
      return String(node.getAttribute(name) || "");
    }
    function messageCount(label) {
      const words = String(label || "").match(/(\d+)\s+messages?/i);
      if (!words) return 0;
      const count = Number(words[1]);
      return count > 1 ? count : 1;
    }
    const badge = row.querySelector(".bx0");
    if (badge) {
      const fromLabel = messageCount(`${attr(badge, "aria-label")} ${badge.textContent || ""}`);
      if (fromLabel > 1) return fromLabel;
      const digits = String(badge.textContent || "").replace(/\s+/g, " ").trim().match(/^(\d+)$/);
      if (digits && Number(digits[1]) > 1) return Number(digits[1]);
    }
    const labeled = row.querySelector("[aria-label*='message'], [aria-label*='Message']");
    const fromAria = messageCount(`${attr(labeled, "aria-label")} ${labeled ? labeled.textContent : ""}`);
    return fromAria > 1 ? fromAria : 1;
  }
  function threadId(row) {
    const direct = plain(
      row.getAttribute("data-legacy-thread-id")
      || row.getAttribute("data-thread-id")
      || ""
    ).replace(/^#/, "");
    if (direct) return direct;
    const nested = row.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const nestedId = plain(
      (nested && (nested.getAttribute("data-legacy-thread-id") || nested.getAttribute("data-thread-id"))) || ""
    ).replace(/^#/, "");
    if (nestedId) return nestedId;
    const box = row.querySelector("input[type='checkbox'][value], input[name='t'][value]");
    return plain((box && box.value) || "");
  }
  function isSentRow(row) {
    const who = row.querySelector(".yW");
    const label = plain(who ? who.innerText || who.textContent : "").toLowerCase();
    return label.startsWith("to:") || label === "me" || label.startsWith("me,") || label.includes(" to ");
  }
  // in:sent already limits to mail you sent; only one-message threads get a follow-up.
  const nodes = [...document.querySelectorAll("tr.zA")];
  const source = nodes.length ? nodes : [...document.querySelectorAll('[role="main"] [role="row"]')];
  return source.map((row, index) => {
    const rect = row.getBoundingClientRect();
    const subjectNode = row.querySelector(".bog") || row.querySelector(".bqe") || row.querySelector(".y6");
    const subject = plain(subjectNode ? subjectNode.textContent : "");
    const subjectRect = subjectNode && typeof subjectNode.getBoundingClientRect === "function"
      ? subjectNode.getBoundingClientRect()
      : null;
    const addressNode = row.querySelector(".yW [email]") || row.querySelector("[email]");
    const email = String((addressNode && addressNode.getAttribute("email")) || "").trim();
    const who = row.querySelector(".yW");
    const toLabel = plain(who ? who.innerText || who.textContent : "");
    const snippetNode = row.querySelector(".y2") || row.querySelector(".xT .y2");
    const snippet = plain(snippetNode ? snippetNode.textContent : "");
    const count = threadCount(row);
    const sent = isSentRow(row);
    const id = threadId(row);
    return {
      subject,
      email,
      toLabel,
      snippet,
      threadId: id,
      listIndex: index,
      sent,
      count,
      x: Math.round((subjectRect && subjectRect.width >= 4 ? subjectRect.left + subjectRect.width / 2 : rect.left + Math.min(rect.width * 0.62, Math.max(rect.width - 24, 0)))),
      y: Math.round((subjectRect && subjectRect.width >= 4 ? subjectRect.top + subjectRect.height / 2 : rect.top + rect.height / 2)),
      visible: rect.width >= 20 && rect.height >= 8,
    };
  }).filter((row) => row.visible && row.count === 1);
}

function openedMessagesFromMailboxInPage(mailbox) {
  const own = String(mailbox || "").trim().toLowerCase();
  function senderInfo(node) {
    const mark = node.querySelector("span.gD[email]")
      || node.querySelector("span.gD")
      || node.querySelector("[email]");
    const email = String((mark && mark.getAttribute("email")) || "").trim().toLowerCase();
    const name = String((mark && (mark.getAttribute("name") || mark.textContent)) || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    return { email, name };
  }
  function isMine(info) {
    if (!own) return Boolean(info.email || info.name);
    if (info.email && info.email === own) return true;
    if (info.name === "me" || info.name.startsWith("me ")) return true;
    return false;
  }
  function isShown(node) {
    if (!node) return false;
    if (node.nodeType && node.nodeType !== 1) return false;
    const cls = `${node.className || ""} ${typeof node.getAttribute === "function" ? node.getAttribute("class") || "" : ""}`;
    if (/\badf\b/.test(cls) && !/\bads\b/.test(cls)) return false;
    if (typeof node.getAttribute === "function" && String(node.getAttribute("aria-hidden") || "") === "true") return false;
    if (typeof node.getBoundingClientRect !== "function") return true;
    try {
      const rect = node.getBoundingClientRect();
      if (rect && rect.width < 2 && rect.height < 2) return false;
    } catch (error) {
      return true;
    }
    return true;
  }
  function messageIsDraft(node) {
    if (!node || typeof node.querySelector !== "function") return false;
    const discard = node.querySelector('[aria-label*="Discard draft"], [data-tooltip*="Discard draft"]');
    if (discard && typeof discard.getAttribute === "function") {
      const label = `${discard.getAttribute("aria-label") || ""} ${discard.getAttribute("data-tooltip") || ""}`;
      if (/discard draft/i.test(label)) return true;
    }
    if (typeof node.querySelectorAll !== "function") return false;
    return [...node.querySelectorAll(".bA4, .bAq")].some((chip) => (
      /^draft$/i.test(String(chip.textContent || "").replace(/\s+/g, " ").trim())
    ));
  }
  const nodes = [...document.querySelectorAll("div.adn")].filter(isShown);
  const messages = nodes.filter((node) => !messageIsDraft(node));
  if (!nodes.length) {
    const heading = document.querySelector("span.gD[email]") || document.querySelector(".gE span[email]") || document.querySelector("span.gD");
    const info = {
      email: String((heading && heading.getAttribute("email")) || "").trim().toLowerCase(),
      name: String((heading && (heading.getAttribute("name") || heading.textContent)) || "").replace(/\s+/g, " ").trim().toLowerCase(),
    };
    const known = Boolean(info.email || info.name);
    return {
      count: known ? 1 : 0,
      allMine: known && isMine(info),
      ready: known,
      emails: info.email ? [info.email] : [],
    };
  }
  if (!messages.length) {
    return { count: 0, drafts: nodes.length, allMine: false, ready: true, emails: [] };
  }
  const infos = messages.map(senderInfo);
  const known = infos.filter((info) => info.email || info.name);
  const emails = infos.map((info) => info.email).filter(Boolean);
  const ready = known.length === messages.length;
  const allMine = ready && infos.every((info) => isMine(info));
  return { count: messages.length, drafts: nodes.length - messages.length, allMine, ready, emails };
}

function threadHasDraftInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.getBoundingClientRect === "function") {
      const rect = node.getBoundingClientRect();
      if (!rect || rect.width < 8 || rect.height < 8) return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none") return false;
    }
    return true;
  }
  const discard = [...document.querySelectorAll('[aria-label*="Discard draft"], [data-tooltip*="Discard draft"]')].some(isVisible);
  if (discard) return true;
  return [...document.querySelectorAll(".bA4, .bAq, [aria-label='Draft'], [data-tooltip='Draft']")].some((node) => {
    if (!isVisible(node)) return false;
    const parts = [
      node.getAttribute("aria-label") || "",
      node.getAttribute("data-tooltip") || "",
      node.textContent || "",
    ];
    return parts.some((part) => /^draft$/i.test(String(part).replace(/\s+/g, " ").trim()));
  });
}

function discardOpenDraftInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.getBoundingClientRect === "function") {
      const rect = node.getBoundingClientRect();
      if (!rect || rect.width < 8 || rect.height < 8) return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none") return false;
    }
    return true;
  }
  const buttons = [...document.querySelectorAll('[aria-label*="Discard draft"], [data-tooltip*="Discard draft"]')].filter(isVisible);
  const button = buttons.find((item) => {
    const host = typeof item.closest === "function" ? item.closest('[role="dialog"]') : null;
    const label = String((host && host.getAttribute("aria-label")) || "").toLowerCase();
    return !label.includes("new message");
  }) || buttons[0];
  if (!button || typeof button.click !== "function") return false;
  button.click();
  return true;
}

function confirmDiscardDraftInPage() {
  const dialogs = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')];
  for (const dialog of dialogs) {
    const text = String(dialog.innerText || dialog.textContent || "").toLowerCase();
    if (!text.includes("discard")) continue;
    const button = [...dialog.querySelectorAll("button, [role='button']")].find((node) => {
      const label = String(node.innerText || node.textContent || node.getAttribute("aria-label") || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      return label === "discard" || label === "ok" || label === "delete";
    });
    if (!button || typeof button.click !== "function") continue;
    button.click();
    return true;
  }
  return false;
}

function expandCollapsedDraftInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.getBoundingClientRect === "function") {
      const rect = node.getBoundingClientRect();
      if (!rect || rect.width < 8 || rect.height < 8) return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none") return false;
    }
    return true;
  }
  const chips = [...document.querySelectorAll(".bA4, .bAq, [aria-label='Draft'], [data-tooltip='Draft']")];
  const chip = chips.find((node) => {
    if (!isVisible(node)) return false;
    const parts = [
      node.getAttribute("aria-label") || "",
      node.getAttribute("data-tooltip") || "",
      node.textContent || "",
    ];
    return parts.some((part) => /^draft$/i.test(String(part).replace(/\s+/g, " ").trim()));
  });
  if (!chip) return false;
  const target = (typeof chip.closest === "function" && chip.closest("[role='button'], .adn, .kv")) || chip;
  if (typeof target.click !== "function") return false;
  target.click();
  return true;
}

async function discardFollowupDraft(page, isStopped) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    checkStop(isStopped);
    const hasDraft = await page.evaluate(threadHasDraftInPage).catch(() => false);
    if (!hasDraft) return true;
    const discarded = await page.evaluate(discardOpenDraftInPage).catch(() => false);
    if (!discarded) {
      const expanded = await page.evaluate(expandCollapsedDraftInPage).catch(() => false);
      if (!expanded) return false;
      await delay(400);
      continue;
    }
    await delay(350);
    await page.evaluate(confirmDiscardDraftInPage).catch(() => false);
    await delay(450);
  }
  return !(await page.evaluate(threadHasDraftInPage).catch(() => false));
}

function followupSearchSettledInPage() {
  const snap = followupSearchSnapshotInPage();
  return snap.state;
}

function followupSearchSnapshotInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }
  const listed = document.querySelectorAll("tr.zA");
  const rows = listed && listed.length ? [...listed] : [];
  const signature = rows.slice(0, 5).map((row) => {
    const id = String(row.getAttribute("data-legacy-thread-id") || row.getAttribute("data-thread-id") || "").replace(/^#/, "");
    const subjectNode = row.querySelector(".bog") || row.querySelector(".bqe") || row.querySelector(".y6");
    const subject = String(subjectNode ? subjectNode.textContent : "").replace(/\s+/g, " ").trim().toLowerCase();
    return `${id}:${subject}`;
  }).join("|");
  const busy = [...document.querySelectorAll('[role="progressbar"], [aria-busy="true"]')]
    .some((node) => isVisible(node));
  const box = document.querySelector('input[name="q"], input[aria-label="Search mail"]');
  const queryText = String((box && box.value) || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (rows.length) return { state: "rows", signature, count: rows.length, busy, queryText };
  if (busy) return { state: "loading", signature, count: 0, busy: true, queryText };
  const main = document.querySelector('[role="main"]');
  const sampleSource = (main && (main.innerText || main.textContent))
    || (document.body && (document.body.innerText || document.body.textContent))
    || "";
  const text = String(sampleSource).slice(0, 500);
  if (/No messages matched your search/i.test(text)) return { state: "empty", signature, count: 0, busy: false, queryText };
  if (/Loading|Searching|Still working|Getting messages|Loading the conversation/i.test(text)) {
    return { state: "loading", signature, count: 0, busy: true, queryText };
  }
  return { state: "waiting", signature, count: 0, busy: false, queryText };
}

function followupResultsAlreadyOpen(url, query) {
  const needle = String(query || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) return false;
  const raw = String(url || "");
  const hash = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1) : "";
  let decoded = hash;
  try {
    decoded = decodeURIComponent(hash);
  } catch (error) {
    decoded = hash;
  }
  const text = decoded.replace(/\+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return text === `search/${needle}`;
}

async function showFollowupHash(page, index, hash, isStopped, options = {}) {
  const account = Number(index) || 0;
  const nextHash = String(hash || "");
  const current = pageUrl(page);
  const onAccount = !options.forceLoad
    && current.includes("mail.google.com/mail")
    && gmailAccountIndex(current) === account
    && !isLoginUrl(current);
  if (onAccount) {
    checkStop(isStopped);
    await page.evaluate((wanted) => {
      if (location.hash !== wanted) location.hash = wanted;
    }, nextHash).catch(() => {});
    return;
  }
  const url = `https://mail.google.com/mail/u/${account}/${nextHash}`;
  const onDialog = (dialog) => {
    dialog.accept().catch(() => {});
  };
  if (typeof page.on === "function") page.on("dialog", onDialog);
  try {
    checkStop(isStopped);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
  } finally {
    if (typeof page.off === "function") page.off("dialog", onDialog);
  }
}

async function waitForFollowupQuery(page, hash, query, isStopped, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    checkStop(isStopped);
    if (followupResultsAlreadyOpen(pageUrl(page), query)) return true;
    const ready = await page.evaluate((wanted) => {
      const needle = String(wanted || "").replace(/\s+/g, " ").trim().toLowerCase();
      const box = document.querySelector('input[name="q"], input[aria-label="Search mail"]');
      const queryText = String((box && box.value) || "").replace(/\s+/g, " ").trim().toLowerCase();
      let hashText = "";
      try {
        hashText = decodeURIComponent(String(location.hash || "")).replace(/\+/g, " ").toLowerCase();
      } catch (error) {
        hashText = String(location.hash || "").replace(/\+/g, " ").toLowerCase();
      }
      const source = `${queryText} ${hashText}`.replace(/\s+/g, " ");
      return Boolean(needle) && (queryText.includes("in:sent") || source.includes("in:sent"))
        && (queryText.includes(needle) || hashText.includes(`search/${needle}`) || source.includes(needle));
    }, query).catch(() => false);
    if (ready) return true;
    await page.evaluate((nextHash) => {
      if (location.hash !== nextHash) location.hash = nextHash;
    }, hash).catch(() => {});
    await delay(200);
  }
  return false;
}

async function waitForFollowupSearchResults(page, isStopped, timeoutMs = 60000, options = {}) {
  const needle = String(options.query || "").replace(/\s+/g, " ").trim().toLowerCase();
  const previousSignature = String(options.previousSignature || "");
  const alreadyOnSearch = Boolean(options.alreadyOnSearch);
  const emptyHoldMs = Number(options.emptyHoldMs) > 0 ? Number(options.emptyHoldMs) : 2000;
  const started = Date.now();
  let stableKey = "";
  let stableAt = 0;
  let emptyPolls = 0;
  let cleared = false;
  let sawBusy = false;
  let staleSignature = "";
  while (Date.now() - started < timeoutMs) {
    checkStop(isStopped);
    const snap = await page.evaluate(followupSearchSnapshotInPage).catch(() => null);
    const state = snap && snap.state ? snap.state : "loading";
    const signature = snap ? String(snap.signature || "") : "";
    const count = snap ? Number(snap.count) || 0 : 0;
    const queryText = snap ? String(snap.queryText || "") : "";
    const boxReady = searchBoxHasQuery(queryText, needle);
    if (snap && snap.busy) sawBusy = true;
    if (!boxReady && signature && !staleSignature) staleSignature = signature;
    if (!count) emptyPolls += 1;
    else emptyPolls = 0;
    // One empty paint can be the old list redrawing. Two polls means the list actually cleared.
    if (emptyPolls >= 2) cleared = true;
    const signatureChanged = Boolean(previousSignature) && Boolean(signature) && signature !== previousSignature;
    const refreshed = sawBusy && !(snap && snap.busy);
    const notStale = !staleSignature || signature !== staleSignature;
    const confirmed = alreadyOnSearch
      || signatureChanged
      || (boxReady && refreshed && notStale)
      || (boxReady && cleared && count > 0 && notStale)
      || (boxReady && state === "empty" && (cleared || refreshed));
    // Use the first exact rows once this search has replaced the previous list.
    if ((state === "rows" || state === "empty") && confirmed) {
      const key = `${state}:${signature}`;
      const hold = state === "rows" ? 250 : emptyHoldMs;
      if (key === stableKey) {
        if (Date.now() - stableAt >= hold) return state;
      } else {
        stableKey = key;
        stableAt = Date.now();
      }
    } else {
      stableKey = "";
      stableAt = 0;
    }
    await delay(200);
  }
  return "";
}

async function openFollowupSearch(page, index, query, isStopped) {
  const url = gmailSearchUrl(index, query);
  const hash = url.slice(url.indexOf("#"));
  const beforeUrl = pageUrl(page);
  const alreadyOnSearch = followupResultsAlreadyOpen(beforeUrl, query);
  const before = alreadyOnSearch
    ? null
    : await page.evaluate(followupSearchSnapshotInPage).catch(() => null);
  await showFollowupHash(page, index, hash, isStopped);
  if (isLoginUrl(pageUrl(page))) {
    throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
  }
  let ready = await waitForFollowupQuery(page, hash, query, isStopped, 8000);
  if (!ready) {
    await showFollowupHash(page, index, hash, isStopped, { forceLoad: true });
    if (isLoginUrl(pageUrl(page))) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    ready = await waitForFollowupQuery(page, hash, query, isStopped, 15000);
  }
  if (!ready) return { query, ready: false, settled: "" };
  const settled = await waitForFollowupSearchResults(page, isStopped, 60000, {
    query,
    previousSignature: before && before.count ? String(before.signature || "") : "",
    alreadyOnSearch,
  });
  return { query, ready: true, settled };
}

function followupOpenPointInPage(threadId, listIndex) {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }
  const listed = [...document.querySelectorAll("tr.zA")];
  const rows = listed.length ? listed : [...document.querySelectorAll('[role="main"] [role="row"]')];
  const wanted = plain(threadId).replace(/^#/, "");
  let row = null;
  if (wanted) {
    row = rows.find((item) => {
      const own = plain(item.getAttribute("data-legacy-thread-id") || item.getAttribute("data-thread-id") || "").replace(/^#/, "");
      if (own && own === wanted) return true;
      const nested = item.querySelector("[data-legacy-thread-id], [data-thread-id]");
      const nestedId = plain((nested && (nested.getAttribute("data-legacy-thread-id") || nested.getAttribute("data-thread-id"))) || "").replace(/^#/, "");
      return Boolean(nestedId) && nestedId === wanted;
    }) || null;
  }
  if (!row && rows[Number(listIndex)]) row = rows[Number(listIndex)];
  if (!row) return null;
  const subject = row.querySelector(".bog") || row.querySelector(".bqe") || row.querySelector(".y6");
  const target = subject || row;
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "center", inline: "nearest" });
  const rect = target.getBoundingClientRect();
  if (!rect || rect.width < 4 || rect.height < 4) return null;
  return {
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
  };
}

function openFollowupThreadHashInPage(threadId, folder) {
  const id = String(threadId || "").trim().replace(/^#/, "");
  if (!/^[a-zA-Z0-9_-]{10,}$/.test(id)) return "";
  const raw = String(location.hash || "");
  const search = raw.match(/^#search\/([^/]+)/i);
  let next = "";
  if (search) {
    next = `#search/${search[1]}/${id}`;
  } else {
    const scope = String(folder || "").trim().toLowerCase();
    if (scope === "inbox") next = `#inbox/${id}`;
    else if (scope === "spam") next = `#spam/${id}`;
    else if (scope === "sent") next = `#sent/${id}`;
    else if (scope === "anywhere" || scope === "all") next = `#all/${id}`;
    else next = `#sent/${id}`;
  }
  if (location.hash !== next) location.hash = next;
  return next;
}

async function followupThreadIsOpen(page) {
  return page.evaluate(() => {
    const node = document.querySelector("h2.hP");
    return Boolean(String(node ? node.textContent : "").replace(/\s+/g, " ").trim());
  }).catch(() => false);
}

async function waitForFollowupThread(page, isStopped, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    checkStop(isStopped);
    if (await followupThreadIsOpen(page)) return true;
    await delay(400);
  }
  return false;
}

async function openListedFollowupThread(page, index, row, isStopped) {
  const threadId = String(row?.threadId || "").trim();
  const listIndex = Number(row?.listIndex);
  const point = await page.evaluate(followupOpenPointInPage, threadId, listIndex).catch(() => null);
  if (point) {
    await landInput(page);
    await cdpClick(page, point.x, point.y);
    if (await waitForFollowupThread(page, isStopped, 5000)) return true;
  }
  await page.keyboard.press("Escape").catch(() => {});
  const openedHash = await page.evaluate(openFollowupThreadHashInPage, threadId).catch(() => "");
  if (openedHash && await waitForFollowupThread(page, isStopped, 12000)) return true;
  const id = threadId.replace(/^#/, "");
  if (/^[a-zA-Z0-9_-]{10,}$/.test(id)) {
    await page.goto(`https://mail.google.com/mail/u/${Number(index) || 0}/#sent/${id}`, {
      waitUntil: "domcontentloaded",
      timeout: 20000,
    }).catch(() => {});
    if (await waitForFollowupThread(page, isStopped, 12000)) return true;
  }
  return false;
}

const followupThreadQueue = new Map();

async function openFollowupThreadDirect(page, index, query, threadId, isStopped) {
  const id = String(threadId || "").trim().replace(/^#/, "");
  if (!/^[a-zA-Z0-9_-]{10,}$/.test(id)) return false;
  const url = gmailSearchUrl(index, query);
  const hash = `${url.slice(url.indexOf("#"))}/${id}`;
  await showFollowupHash(page, index, hash, isStopped);
  if (await waitForFollowupThread(page, isStopped, 8000)) return true;
  await page.goto(`https://mail.google.com/mail/u/${Number(index) || 0}/#sent/${id}`, {
    waitUntil: "domcontentloaded",
    timeout: 20000,
  }).catch(() => {});
  return waitForFollowupThread(page, isStopped, 8000);
}

function gmailSchedulePointInPage(step) {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function labelOf(node) {
    return plain(`${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-tooltip") || ""} ${node.innerText || node.textContent || ""}`);
  }
  function pointOf(node) {
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "center", inline: "nearest" });
    const rect = node.getBoundingClientRect();
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
    };
  }
  const buttons = [...document.querySelectorAll('[role="button"], button, [role="menuitem"], [role="option"]')].filter(isVisible);
  if (step === "more-send") {
    const labeled = buttons.find((node) => labelOf(node).startsWith("more send options"));
    if (labeled) return pointOf(labeled);
    const send = buttons.find((node) => {
      const label = labelOf(node);
      return label.startsWith("send") && !/more send|schedule|feedback/.test(label);
    });
    if (!send) return null;
    const sendRect = send.getBoundingClientRect();
    const beside = buttons
      .filter((node) => node !== send)
      .map((node) => ({ node, rect: node.getBoundingClientRect() }))
      .filter(({ rect }) => rect.left >= sendRect.right - 6 && Math.abs(rect.top - sendRect.top) < 20)
      .sort((left, right) => left.rect.left - right.rect.left)[0];
    return beside ? pointOf(beside.node) : null;
  }
  if (step === "schedule-menu") {
    const item = buttons.find((node) => {
      const role = plain(node.getAttribute("role"));
      return (role === "menuitem" || role === "option") && labelOf(node).startsWith("schedule send");
    });
    return item ? pointOf(item) : null;
  }
  if (step === "pick-date") {
    const wantsDate = (node) => {
      const label = labelOf(node);
      return label.startsWith("pick date") || label.startsWith("select date") || label.includes("date and time");
    };
    const item = buttons.find(wantsDate);
    if (item) return pointOf(item);
    const menus = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]')].filter(isVisible);
    const menu = menus.find((node) => /schedule send|select date|pick date/i.test(node.innerText || ""));
    if (!menu) return null;
    const rows = [...menu.querySelectorAll("div, span, button")].filter((node) => isVisible(node) && wantsDate(node));
    rows.sort((left, right) => labelOf(left).length - labelOf(right).length);
    return rows[0] ? pointOf(rows[0]) : null;
  }
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(isVisible);
  const dialog = dialogs.find((node) => /pick date|select date/i.test(node.innerText || "")) || null;
  const pool = dialog
    ? [...dialog.querySelectorAll('[role="button"], button')].filter(isVisible)
    : buttons.filter((node) => plain(node.getAttribute("role")) !== "menuitem");
  const confirm = pool.find((node) => labelOf(node) === "schedule send");
  return confirm ? pointOf(confirm) : null;
}

function scheduleFieldPointsInPage() {
  function isVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(isVisible);
  const dialog = dialogs.find((node) => /pick date|select date/i.test(node.innerText || "")) || null;
  if (!dialog) return null;
  const controls = [...dialog.querySelectorAll('input, textarea, [contenteditable="true"]')].filter((node) => {
    if (!isVisible(node)) return false;
    const type = String(node.getAttribute("type") || "text").toLowerCase();
    return type !== "hidden" && type !== "checkbox" && type !== "radio";
  });
  const labeled = (word) => controls.find((node) => String(node.getAttribute("aria-label") || "").toLowerCase().includes(word));
  const dateBox = labeled("date") || controls[0];
  const timeBox = labeled("time") || controls.find((node) => node !== dateBox);
  if (!dateBox || !timeBox) return null;
  function point(node) {
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "center", inline: "nearest" });
    const rect = node.getBoundingClientRect();
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      sample: String(node.value || node.textContent || "").trim(),
    };
  }
  return { date: point(dateBox), time: point(timeBox) };
}

function setScheduleFieldInPage(x, y, value) {
  const hit = document.elementFromPoint(x, y);
  const node = hit && hit.closest ? (hit.closest('input, textarea, [contenteditable="true"]') || hit) : hit;
  if (!node) return "";
  node.focus();
  const text = String(value || "");
  if (node.isContentEditable) {
    node.textContent = text;
  } else if ("value" in node) {
    const prototype = node.tagName === "TEXTAREA" ? window.HTMLTextAreaElement : window.HTMLInputElement;
    const setter = prototype && Object.getOwnPropertyDescriptor(prototype.prototype, "value");
    if (setter && setter.set) setter.set.call(node, text);
    else node.value = text;
  }
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
  return String(node.value || node.textContent || "").replace(/\s+/g, " ").trim();
}

async function waitForSchedulePoint(page, step, timeoutMs, isStopped) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    checkStop(isStopped);
    const point = await page.evaluate(gmailSchedulePointInPage, step).catch(() => null);
    if (point) return point;
    await delay(200);
  }
  return null;
}

async function commitScheduleField(page, point, text) {
  const written = await page.evaluate(setScheduleFieldInPage, point.x, point.y, text).catch(() => "");
  if (String(written || "").replace(/\s+/g, " ").trim() === text) return;
  await cdpClick(page, point.x, point.y);
  await delay(120);
  await page.keyboard.down(SEND_MODIFIER);
  try {
    await page.keyboard.press("KeyA");
  } finally {
    await page.keyboard.up(SEND_MODIFIER);
  }
  await page.keyboard.type(text, { delay: 18 });
}

async function confirmReplyScheduled(page) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const state = await page.evaluate(() => {
      function isVisible(node) {
        if (!node || node.nodeType !== 1) return false;
        const rect = node.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) return false;
        const style = window.getComputedStyle(node);
        return style.visibility !== "hidden" && style.display !== "none";
      }
      const alert = [...document.querySelectorAll('div[role="alertdialog"]')].find(isVisible);
      if (alert && /schedule|time|future/i.test(alert.innerText || "")) {
        return { state: "alert", text: (alert.innerText || "").trim().slice(0, 300) };
      }
      const picker = [...document.querySelectorAll('[role="dialog"]')].some((dialog) => {
        return isVisible(dialog) && /pick date|select date|schedule send/i.test(dialog.innerText || "");
      });
      if (picker) return { state: "open" };
      const text = (document.body && document.body.innerText) || "";
      const open = [...document.querySelectorAll('div[role="textbox"]')].some((box) => {
        const label = (box.getAttribute("aria-label") || "").toLowerCase();
        return isVisible(box) && (label.includes("message body") || box.getAttribute("g_editable") === "true");
      });
      if (!open || /scheduled/i.test(text)) return { state: "closed" };
      return { state: "open" };
    }).catch(() => ({ state: "open" }));
    if (state.state === "alert") throw new Error(state.text || "Gmail did not accept that schedule time.");
    if (state.state === "scheduled" || state.state === "closed") return;
    await delay(300);
  }
  throw new Error("Gmail did not confirm the scheduled send. Check the message, then press Resume.");
}

async function closeScheduleOverlay(page) {
  const open = await page.evaluate(() => {
    function isVisible(node) {
      if (!node || node.nodeType !== 1) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }
    const menu = [...document.querySelectorAll('[role="menu"], [role="menuitem"]')].some(isVisible);
    const dialog = [...document.querySelectorAll('[role="dialog"]')].some((node) => {
      return isVisible(node) && /pick date|select date|schedule send/i.test(node.innerText || "");
    });
    return menu || dialog;
  }).catch(() => false);
  if (!open) return;
  await page.keyboard.press("Escape").catch(() => {});
  await delay(300);
}

async function openSchedulePicker(page, isStopped) {
  const attempts = 4;
  let lastError = "Gmail's date and time picker did not appear.";
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    checkStop(isStopped);
    if (attempt > 0) await closeScheduleOverlay(page);
    const more = await waitForSchedulePoint(page, "more-send", attempt === 0 ? 8000 : 4000, isStopped);
    if (!more) {
      lastError = "Gmail's send options did not appear. Set Gmail's display language to English.";
      continue;
    }
    await cdpClick(page, more.x, more.y);
    await delay(400);
    const menu = await waitForSchedulePoint(page, "schedule-menu", 5000, isStopped);
    if (!menu) {
      lastError = "Gmail's Schedule send menu did not appear. Set Gmail's display language to English.";
      continue;
    }
    await cdpClick(page, menu.x, menu.y);
    await delay(500);
    const pick = await waitForSchedulePoint(page, "pick-date", 5000, isStopped);
    if (!pick) {
      lastError = "Gmail's date and time picker did not appear.";
      continue;
    }
    await cdpClick(page, pick.x, pick.y);
    await delay(500);
    let fields = null;
    const fieldsStarted = Date.now();
    while (!fields && Date.now() - fieldsStarted < 5000) {
      checkStop(isStopped);
      fields = await page.evaluate(scheduleFieldPointsInPage).catch(() => null);
      if (!fields) await delay(200);
    }
    if (!fields) {
      lastError = "Gmail's date and time picker did not appear.";
      continue;
    }
    return fields;
  }
  throw new Error(lastError);
}

async function scheduleGmailReply(page, whenMs, isStopped) {
  checkStop(isStopped);
  await landInput(page);
  const fields = await openSchedulePicker(page, isStopped);
  const text = gmailScheduleFieldText(whenMs, fields.date.sample, fields.time.sample);
  await commitScheduleField(page, fields.date, text.dateText);
  await delay(200);
  const timeFields = await page.evaluate(scheduleFieldPointsInPage).catch(() => fields);
  await commitScheduleField(page, timeFields?.time || fields.time, text.timeText);
  await delay(250);
  const confirm = await waitForSchedulePoint(page, "schedule-confirm", 8000, isStopped);
  if (!confirm) throw new Error("Gmail's Schedule send button did not appear.");
  await cdpClick(page, confirm.x, confirm.y);
  await confirmReplyScheduled(page);
}

async function replyFollowupThreads({
  debugPort,
  browserWSEndpoint,
  targetId,
  gmailIndex,
  mailboxEmail,
  query,
  limit,
  bodyText,
  scheduleAt = 0,
  scheduleGapMinutes = 5,
  scheduleCursor = 0,
  scheduleSent = 0,
  skipEmails = [],
  checkReplies = true,
  isStopped,
}) {
  checkStop(isStopped);
  const index = Number(gmailIndex) || 0;
  const max = Math.max(0, Math.min(500, Math.round(Number(limit) || 0)));
  const search = String(query || "").replace(/\s+/g, " ").trim();
  if (!search || !max) return { replied: [] };
  return withBrowser(debugPort, async (browser) => {
    const { page } = await openGmailPage(browser, index, false, { focus: Boolean(targetId), skipInbox: true });
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    if (mailboxEmail && pageUrl(page).includes("mail.google.com/mail")) {
      const openEmail = await Promise.race([
        readOpenMailbox(page, index),
        delay(2500).then(() => ""),
      ]);
      if (openEmail && !mailboxMatches(openEmail, mailboxEmail)) {
        throw fatal(`This window is signed in as ${openEmail}. Mail Carrier only opens the selected Gmail ${mailboxEmail}.`);
      }
    }
    const replied = [];
    const replies = [];
    const skipped = [];
    let stopped = false;
    let stopReason = "";
    let scheduleCursorAt = Math.round(Number(scheduleCursor) || 0);
    if (!scheduleCursorAt && Number(scheduleSent) > 0 && Number(scheduleAt) > 0) {
      const gap = Math.max(3, Math.min(180, Math.round(Number(scheduleGapMinutes) || 5)));
      scheduleCursorAt = Math.round(Number(scheduleAt)) + Number(scheduleSent) * gap * 60 * 1000;
    }
    const handled = new Set();
    const skip = new Set(
      (Array.isArray(skipEmails) ? skipEmails : [])
        .map((email) => String(email || "").trim().toLowerCase())
        .filter((email) => email.includes("@"))
    );
    const queueKey = `${String(mailboxEmail || "").trim().toLowerCase()}|${search.toLowerCase()}`;
    let queued = followupThreadQueue.get(queueKey);
    if (!Array.isArray(queued)) {
      queued = [];
      followupThreadQueue.set(queueKey, queued);
    }
    const rememberRows = (rows) => {
      const list = Array.isArray(rows) ? rows : [];
      const oneMessage = list.filter((row) => Number(row.count) === 1);
      const sentRows = oneMessage.filter((row) => row.sent);
      const source = sentRows.length ? sentRows : oneMessage;
      const seen = new Set(queued);
      for (const row of source) {
        const id = String(row.threadId || "").trim().replace(/^#/, "");
        if (!/^[a-zA-Z0-9_-]{10,}$/.test(id) || handled.has(`id:${id}`) || seen.has(id)) continue;
        seen.add(id);
        queued.push(id);
      }
    };
    const takeQueued = () => {
      while (queued.length) {
        const id = String(queued.shift() || "").trim().replace(/^#/, "");
        if (!/^[a-zA-Z0-9_-]{10,}$/.test(id) || handled.has(`id:${id}`)) continue;
        handled.add(`id:${id}`);
        return id;
      }
      return "";
    };
    const returnToList = async () => {
      const listed = await openFollowupSearch(page, index, search, isStopped);
      if (!listed.settled) throw new Error("Gmail search did not show sent mail for that day.");
      return listed.settled === "rows";
    };
    let resultsOpen = false;
    if (!queued.length) {
      if (!(await returnToList())) return { replied, skipped };
      resultsOpen = true;
    }
    let guard = 0;
    let stalled = 0;
    let emptyPasses = 0;
    const reopenResults = async () => {
      if (queued.length) return true;
      const listed = await returnToList();
      resultsOpen = listed;
      return listed;
    };
    while (guard < 80 && replied.length < max) {
      guard += 1;
      checkStop(isStopped);
      const queuedId = takeQueued();
      let next = null;
      if (queuedId) {
        const openedQueued = await openFollowupThreadDirect(page, index, search, queuedId, isStopped);
        if (!openedQueued) continue;
        resultsOpen = false;
        next = { threadId: queuedId, subject: "", email: "" };
      } else {
        if (!resultsOpen) {
          if (!(await returnToList())) break;
          resultsOpen = true;
        }
        const rows = await page.evaluate(followupThreadListInPage).catch(() => []);
        rememberRows(rows);
        const pending = (Array.isArray(rows) ? rows : []).filter((row) => {
          if (Number(row.count) !== 1) return false;
          const identity = followupRowIdentity(row);
          return Boolean(identity) && !handled.has(identity);
        });
        next = pending.find((row) => row.sent) || pending[0];
        if (!next) {
          // List can lag right after a reply; wait once before scrolling or giving up.
          if (emptyPasses < 2) {
            emptyPasses += 1;
            await delay(400);
            const again = await page.evaluate(followupThreadListInPage).catch(() => []);
            rememberRows(again);
            if ((Array.isArray(again) ? again : []).some((row) => {
              if (Number(row.count) !== 1) return false;
              const identity = followupRowIdentity(row);
              return Boolean(identity) && !handled.has(identity);
            })) {
              continue;
            }
          }
          const moved = await scrollThreadList(page);
          if (moved && stalled < 8) {
            stalled += 1;
            emptyPasses = 0;
            await delay(350);
            continue;
          }
          break;
        }
        stalled = 0;
        emptyPasses = 0;
        const listedIdentity = followupRowIdentity(next);
        handled.add(listedIdentity);
        let opened = false;
        const listedId = String(next.threadId || "").trim().replace(/^#/, "");
        if (/^[a-zA-Z0-9_-]{10,}$/.test(listedId)) {
          handled.add(`id:${listedId}`);
          const listedAt = queued.indexOf(listedId);
          if (listedAt >= 0) queued.splice(listedAt, 1);
          opened = await openFollowupThreadDirect(page, index, search, listedId, isStopped);
        }
        if (!opened) opened = await openListedFollowupThread(page, index, next, isStopped);
        if (!opened) {
          skipped.push({ subject: next.subject, reason: "could-not-open" });
          if (!(await reopenResults())) break;
          continue;
        }
      }
      const identity = followupRowIdentity(next);
      handled.add(identity);
      const openedThreadId = await page.evaluate(() => {
        try {
          const hash = decodeURIComponent(String(location.hash || ""));
          const match = hash.match(/\/([a-zA-Z0-9]+)(?:\?|$)/);
          return match ? String(match[1] || "").trim() : "";
        } catch (error) {
          return "";
        }
      }).catch(() => "");
      if (openedThreadId) handled.add(`id:${openedThreadId}`);
      let info = { count: 0, allMine: false, ready: false };
      const counted = Date.now();
      while (Date.now() - counted < 20000) {
        checkStop(isStopped);
        info = await page.evaluate(openedMessagesFromMailboxInPage, mailboxEmail || "").catch(() => info);
        if (info.ready && info.count >= 1) break;
        await delay(500);
      }
      if (!info.ready) {
        skipped.push({ subject: next.subject, reason: "messages-not-ready", messageCount: info.count });
        if (!(await reopenResults())) break;
        continue;
      }
      if (info.count !== 1) {
        skipped.push({ subject: next.subject, reason: "not-one-message", messageCount: info.count });
        if (!(await reopenResults())) break;
        continue;
      }
      const foreignSender = Boolean(mailboxEmail) && Array.isArray(info.emails)
        && info.emails.some((email) => email && !mailboxMatches(email, mailboxEmail));
      if (foreignSender) {
        skipped.push({ subject: next.subject, reason: "not-from-me", messageCount: info.count });
        if (!(await reopenResults())) break;
        continue;
      }
      const recipient = String(next.email || "").trim().toLowerCase();
      if (recipient && skip.has(recipient)) {
        skipped.push({ subject: next.subject, email: recipient, reason: "bounced" });
        if (!(await reopenResults())) break;
        continue;
      }
      const draftCleared = await discardFollowupDraft(page, isStopped);
      if (!draftCleared) {
        skipped.push({ subject: next.subject, reason: "draft-not-deleted", messageCount: info.count });
        if (!(await reopenResults())) break;
        continue;
      }
      // A sent thread with one message has not been answered. Stay on it and reply.
      const openedReply = await clickGmailReplyButton(page, isStopped, { timeout: 30000 });
      if (!openedReply) {
        skipped.push({ subject: next.subject, reason: "no-reply-button", messageCount: info.count });
        if (!(await reopenResults())) break;
        continue;
      }
      checkStop(isStopped);
      await fillReplyBody(page, bodyText);
      let when = 0;
      if (Number(scheduleAt) > 0) {
        when = scheduleCursorAt
          ? nextFollowupScheduleAt(scheduleCursorAt, scheduleGapMinutes, Math.random())
          : Math.round(Number(scheduleAt));
        scheduleCursorAt = when;
      }
      try {
        if (when && when < Date.now() + 60 * 1000) {
          const error = new Error("That schedule time has passed. Pick a later time and run the schedule again.");
          error.scheduleStopped = true;
          throw error;
        }
        if (when) await scheduleGmailReply(page, when, isStopped);
        else {
          await clickSend(page, next.email || mailboxEmail || "");
          await confirmReplySent(page);
        }
      } catch (error) {
        if (error && (error.code === "STOP" || error.fatal)) throw error;
        if (!replied.length) throw error;
        stopped = error.scheduleStopped === true;
        stopReason = error.message || String(error);
        skipped.push({ subject: next.subject, reason: stopReason });
        break;
      }
      const openedSubject = await page.evaluate(() => {
        const heading = document.querySelector("h2.hP");
        return String(heading ? heading.textContent : "").replace(/\s+/g, " ").trim();
      }).catch(() => "");
      const finalSubject = openedSubject || next.subject;
      handled.add(identity);
      if (openedThreadId) handled.add(`id:${openedThreadId}`);
      if (next.threadId) {
        const sentId = String(next.threadId).trim().replace(/^#/, "");
        const sentAt = queued.indexOf(sentId);
        if (sentAt >= 0) queued.splice(sentAt, 1);
      }
      replied.push({
        toEmail: next.email || "",
        subject: finalSubject,
        messageCount: 1,
        threadId: next.threadId || openedThreadId || "",
        scheduledFor: when || 0,
      });
      if (replied.length >= max) break;
      if (!when) await pause(5000, isStopped);
      if (!(await reopenResults())) break;
    }
    return { replied, skipped, replies, stopped, stopReason };
  }, { targetId: targetId || "", browserWSEndpoint: browserWSEndpoint || "" });
}

function sentThreadListInPage() {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }
  function threadId(row) {
    const direct = plain(
      row.getAttribute("data-legacy-thread-id")
      || row.getAttribute("data-thread-id")
      || ""
    ).replace(/^#/, "");
    if (direct) return direct;
    const nested = row.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const nestedId = plain(
      (nested && (nested.getAttribute("data-legacy-thread-id") || nested.getAttribute("data-thread-id"))) || ""
    ).replace(/^#/, "");
    if (nestedId) return nestedId;
    const box = row.querySelector("input[type='checkbox'][value], input[name='t'][value]");
    return plain((box && box.value) || "");
  }
  const nodes = [...document.querySelectorAll("tr.zA")];
  const source = nodes.length ? nodes : [...document.querySelectorAll('[role="main"] [role="row"]')];
  return source.map((row, index) => {
    const rect = row.getBoundingClientRect();
    const subjectNode = row.querySelector(".bog") || row.querySelector(".bqe") || row.querySelector(".y6");
    const subject = plain(subjectNode ? subjectNode.textContent : "");
    return {
      subject,
      threadId: threadId(row),
      listIndex: index,
      visible: rect.width >= 20 && rect.height >= 8,
    };
  }).filter((row) => row.visible && row.threadId);
}

function expandDeliveryThreadInPage() {
  const clicks = [
    ...document.querySelectorAll(".ajR, [data-tooltip='Show trimmed content'], [aria-label='Show trimmed content']"),
    ...document.querySelectorAll("div.kv, .adf.ads, .iA.g6"),
  ].slice(0, 12);
  clicks.forEach((node) => {
    if (typeof node.click === "function") node.click();
  });
  return clicks.length;
}

function deliveryReportsInPage() {
  function plain(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }
  return [...document.querySelectorAll("div.adn")].map((node) => {
    const mark = node.querySelector("span.gD[email]") || node.querySelector("[email]");
    const email = String((mark && mark.getAttribute("email")) || "").trim();
    const name = plain((mark && (mark.getAttribute("name") || mark.textContent)) || "");
    const bodyNode = node.querySelector(".a3s");
    const body = plain(bodyNode ? (bodyNode.innerText || bodyNode.textContent) : (node.innerText || "")).slice(0, 8000);
    return { email, name, body };
  }).filter((item) => item.body || item.email);
}

async function analyseSentThreads({
  debugPort,
  browserWSEndpoint,
  targetId,
  gmailIndex,
  mailboxEmail,
  query,
  limit,
  seenIds,
  isStopped,
}) {
  checkStop(isStopped);
  const index = Number(gmailIndex) || 0;
  const max = Math.max(0, Math.min(200, Math.round(Number(limit) || 0)));
  const search = String(query || "").replace(/\s+/g, " ").trim();
  if (!search || !max) return { opened: [], reports: [], exhausted: true, seen: [] };
  return withBrowser(debugPort, async (browser) => {
    const { page } = await openGmailPage(browser, index, false, { focus: Boolean(targetId), skipInbox: true });
    if (isLoginUrl(page.url())) {
      throw fatal("Gmail is not signed in. Sign in inside this browser, then press Resume.");
    }
    if (mailboxEmail && pageUrl(page).includes("mail.google.com/mail")) {
      const openEmail = await Promise.race([
        readOpenMailbox(page, index),
        delay(2500).then(() => ""),
      ]);
      if (openEmail && !mailboxMatches(openEmail, mailboxEmail)) {
        throw fatal(`This window is signed in as ${openEmail}. Mail Carrier only opens the selected Gmail ${mailboxEmail}.`);
      }
    }
    const handled = new Set((seenIds || []).map((id) => String(id || "").trim().replace(/^#/, "")).filter(Boolean));
    const queued = [];
    const opened = [];
    const reports = [];
    const listed = await openFollowupSearch(page, index, search, isStopped);
    if (!listed.settled) throw new Error("Gmail search did not show sent mail for that period.");
    if (listed.settled === "empty") {
      return { opened, reports, exhausted: true, seen: [...handled] };
    }
    const collect = async () => {
      const rows = await page.evaluate(sentThreadListInPage).catch(() => []);
      let added = 0;
      const waiting = new Set(queued.map((row) => row.threadId));
      for (const row of Array.isArray(rows) ? rows : []) {
        const id = String(row.threadId || "").trim().replace(/^#/, "");
        if (!/^[a-zA-Z0-9_-]{10,}$/.test(id) || handled.has(id) || waiting.has(id)) continue;
        waiting.add(id);
        queued.push({ threadId: id, subject: row.subject || "", listIndex: row.listIndex });
        added += 1;
      }
      return added;
    };
    await collect();
    let stalled = 0;
    while (opened.length < max) {
      checkStop(isStopped);
      if (!queued.length) {
        const moved = await scrollThreadList(page);
        await delay(500);
        const added = await collect();
        if (added) {
          stalled = 0;
          continue;
        }
        stalled += 1;
        if (!moved || stalled >= 3) break;
        continue;
      }
      const row = queued.shift();
      handled.add(row.threadId);
      let open = await openFollowupThreadDirect(page, index, search, row.threadId, isStopped);
      if (!open) {
        await openFollowupSearch(page, index, search, isStopped);
        open = await openListedFollowupThread(page, index, row, isStopped);
      }
      if (!open) continue;
      await page.evaluate(expandDeliveryThreadInPage).catch(() => 0);
      await delay(400);
      const raw = await page.evaluate(deliveryReportsInPage).catch(() => []);
      opened.push(row.threadId);
      for (const item of Array.isArray(raw) ? raw : []) {
        reports.push({
          email: item.email || "",
          name: item.name || "",
          body: item.body || "",
          subject: row.subject || "",
          threadId: row.threadId,
        });
      }
      stalled = 0;
    }
    return {
      opened,
      reports,
      exhausted: opened.length < max && queued.length === 0,
      seen: [...handled],
    };
  }, { targetId: targetId || "", browserWSEndpoint: browserWSEndpoint || "" });
}

module.exports = {
  setProtectedTargetLookup,
  detectGmailAccounts,
  focusGmailInbox,
  sendGmail,
  replyToSender,
  replyAllWarmupThreads,
  deleteWarmupThreads,
  deleteThreadPointInPage,
  clickDeleteToolbarButtonInPage,
  warmupRowCheckboxPointInPage,
  closeExtraGmailPages,
  goToInbox,
  openGmailPage,
  replyFollowupThreads,
  analyseSentThreads,
  followupRowIdentity,
  followupThreadListInPage,
  followupOpenPointInPage,
  openFollowupThreadHashInPage,
  followupSearchSettledInPage,
  followupSearchSnapshotInPage,
  followupResultsAlreadyOpen,
  openedMessagesFromMailboxInPage,
  threadHasDraftInPage,
  discardOpenDraftInPage,
  confirmDiscardDraftInPage,
  expandCollapsedDraftInPage,
  warmupThreadListInPage,
  openedFromAddressInPage,
  openedSubjectHasMarkerInPage,
  openedMessageCountInPage,
  exactReplyQuery,
  exactThreadPointInPage,
  openedSubjectMatchesInPage,
  reportNotSpamPointInPage,
  replySendPointInPage,
  replyButtonPointInPage,
  replyBodyReadyInPage,
  expandOpenedWarmupMessageInPage,
  notSpamClearedInPage,
  searchHasResultInPage,
  searchScopeReadyInPage,
  searchBoxHasQuery,
  waitForFollowupSearchResults,
  gmailSearchUrl,
  warmupSearchQuery,
  warmupSearchToken,
  warmupSubjectMatch,
  WARMUP_SEARCH_TIMEOUT_MS,
  attachAccountNames,
  accountsFromListRows,
  accountsFromListPayloads,
  atomMailboxFromFeed,
  mailboxesFromFeeds,
  probeAllInPage,
  signedInMailboxes,
  withKnownIndex,
  mailboxesFromHints,
  MAILBOX_PROBE_LIMIT,
  feedProbeSettled,
  combineDetectedMailboxes,
  mergeMailboxAccounts,
  firstPersonalName,
  mailboxNameKey,
  isLoginUrl,
  gmailAccountIndex,
  mailboxMatches,
  inboxNavigationPlan,
  inboxReady,
  clickComposeButtonInPage,
  composeButtonPointInPage,
  composeOpenPlan,
  openComposeRouteInPage,
  focusInspectedFieldInPage,
  insertIntoInspectedField,
  readInspectedComposeInPage,
  writeInspectedComposeInPage,
  expandCollapsedComposeInPage,
  nameFromAccountLabel,
  pickAccountName,
  plainFromHtml,
};
