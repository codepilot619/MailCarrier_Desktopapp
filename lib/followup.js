function isEmailAddress(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
}

function firstPersonalName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (!name) return "";
  return name.split(" ")[0].slice(0, 80);
}

function normalizeFollowupDay(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const [year, month, day] = text.split("-").map((part) => Number(part));
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) return "";
  return text;
}

function followupDayParts(day) {
  const key = normalizeFollowupDay(day);
  if (!key) return null;
  const [year, month, date] = key.split("-").map((part) => Number(part));
  return { year, month, date };
}

function gmailDayToken({ year, month, date }) {
  return `${year}/${month}/${date}`;
}

function nextCalendarDay(day) {
  const parts = followupDayParts(day);
  if (!parts) return "";
  const date = new Date(parts.year, parts.month - 1, parts.date + 1);
  return normalizeFollowupDay([
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-"));
}

function followupPeriod(from, to) {
  const start = normalizeFollowupDay(from);
  if (!start) return null;
  if (to == null || String(to).trim() === "") return { from: start, to: start };
  const end = normalizeFollowupDay(to);
  if (!end || end < start) return null;
  return { from: start, to: end };
}

function followupSentQuery(from, to) {
  const period = followupPeriod(from, to);
  if (!period) return "";
  const start = followupDayParts(period.from);
  const end = followupDayParts(nextCalendarDay(period.to));
  if (!start || !end) return "";
  return `in:sent after:${gmailDayToken(start)} before:${gmailDayToken(end)}`;
}

function accountFollowupPeriod(account, globalFrom, globalTo) {
  const ownFrom = normalizeFollowupDay(account?.followupFrom) || normalizeFollowupDay(account?.followupDate);
  const ownToText = String(account?.followupTo || "").trim();
  if (ownFrom || ownToText) return followupPeriod(ownFrom, ownToText);
  return followupPeriod(globalFrom, globalTo);
}

function applyFollowupTemplate(body, senderName) {
  const first = firstPersonalName(senderName);
  return String(body || "").replace(/\{sender\}/gi, first);
}

function validateFollowupInput(input) {
  const errors = [];
  const accounts = Array.isArray(input?.accounts) ? input.accounts : [];
  if (!accounts.length) errors.push("Select at least one Gmail account.");
  const globalFrom = normalizeFollowupDay(input?.from) || normalizeFollowupDay(input?.date);
  const globalToText = String(input?.to || "").trim();
  const globalTo = globalToText ? normalizeFollowupDay(globalToText) : globalFrom;
  const seen = new Set();
  let missingDate = false;
  let badRange = false;
  for (const account of accounts) {
    const label = account?.envName || account?.email || "a Gmail";
    const email = String(account?.email || "").trim().toLowerCase();
    if (!isEmailAddress(email)) errors.push(`Read the Gmail address for ${label} before following up.`);
    if (!String(account?.senderName || "").trim()) errors.push(`Enter your name for ${label}.`);
    const ownFrom = normalizeFollowupDay(account?.followupFrom) || normalizeFollowupDay(account?.followupDate);
    const ownToText = String(account?.followupTo || "").trim();
    const ownTo = ownToText ? normalizeFollowupDay(ownToText) : "";
    if (ownFrom || ownToText) {
      if (!ownFrom || (ownToText && (!ownTo || ownTo < ownFrom))) badRange = true;
    } else if (!globalFrom) {
      missingDate = true;
    } else if (globalToText && (!globalTo || globalTo < globalFrom)) {
      badRange = true;
    }
    const limit = Number(account?.limit);
    if (!(limit >= 1) || limit > 500) errors.push(`Follow-up count for ${label} must be between 1 and 500.`);
    if (email && seen.has(email)) errors.push(`${email} is selected twice.`);
    if (email) seen.add(email);
  }
  if (badRange) errors.push("The end date must be on or after the start date.");
  if (missingDate) {
    errors.push(globalFrom ? "Choose a sent date for each selected Gmail." : "Choose the sent date.");
  }
  const interval = Number(input?.intervalSeconds);
  if (!(interval >= 10) || interval > 86400) errors.push("Seconds between Gmail accounts must be between 10 and 86400.");
  const body = String(input?.body || "");
  const followups = Array.isArray(input?.customFollowups) ? input.customFollowups : [];
  const useFollowups = input?.useCustomFollowups === true;
  const hasFollowup = followups.some((item) => String(item || "").trim());
  if (useFollowups && !hasFollowup) errors.push("Add at least one follow-up email.");
  if (!useFollowups && !body.trim()) errors.push("Write the follow-up email.");
  if (body.length > 20000) errors.push("Follow-up email is too long.");
  return errors;
}

module.exports = {
  applyFollowupTemplate,
  firstPersonalName,
  accountFollowupPeriod,
  followupPeriod,
  followupSentQuery,
  normalizeFollowupDay,
  nextCalendarDay,
  validateFollowupInput,
};
