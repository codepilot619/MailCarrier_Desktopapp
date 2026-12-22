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

function scheduleGapMinutes(value) {
  const gap = Math.round(Number(value));
  return gap >= 3 && gap <= 180 ? gap : 0;
}

function scheduleJitterMinutes(randomUnit) {
  const roll = Number(randomUnit);
  const unit = Number.isFinite(roll) ? Math.min(0.999999, Math.max(0, roll)) : Math.random();
  return Math.floor(unit * 7) - 3;
}

function nextFollowupScheduleAt(previousMs, gapMinutes, randomUnit) {
  const previous = Math.round(Number(previousMs) || 0);
  const gap = scheduleGapMinutes(gapMinutes);
  if (!previous || !gap) return 0;
  const minutes = Math.max(1, gap + scheduleJitterMinutes(randomUnit));
  return previous + minutes * 60 * 1000;
}

const SCHEDULE_MINUTE_GAP = 10;

function scheduleWindowSlots(startMs, endMs, count, random) {
  const start = Math.floor(Math.round(Number(startMs) || 0) / 60000) * 60000;
  const end = Math.floor(Math.round(Number(endMs) || 0) / 60000) * 60000;
  const total = Math.max(0, Math.round(Number(count) || 0));
  if (!start || !end || end < start || total < 1) return [];
  const minutes = Math.floor((end - start) / 60000) + 1;
  const poolSize = minutes - (total - 1) * (SCHEDULE_MINUTE_GAP - 1);
  if (poolSize < total) return null;
  const roll = () => {
    const value = Number(typeof random === "function" ? random() : Math.random());
    return Number.isFinite(value) ? Math.min(0.999999, Math.max(0, value)) : Math.random();
  };
  const picked = [];
  if (poolSize > 100000) {
    const used = new Set();
    let guard = 0;
    while (picked.length < total && guard < total * 40) {
      guard += 1;
      const offset = Math.floor(roll() * poolSize);
      if (used.has(offset)) continue;
      used.add(offset);
      picked.push(offset);
    }
    if (picked.length < total) return null;
  } else {
    const pool = Array.from({ length: poolSize }, (_, index) => index);
    for (let index = 0; index < total; index += 1) {
      const swapAt = index + Math.floor(roll() * (poolSize - index));
      const current = pool[index];
      pool[index] = pool[swapAt];
      pool[swapAt] = current;
      picked.push(pool[index]);
    }
  }
  picked.sort((left, right) => left - right);
  return picked.map((offset, index) => start + (offset + index * (SCHEDULE_MINUTE_GAP - 1)) * 60000);
}

function parseScheduleLocal(date, time) {
  const day = normalizeFollowupDay(date);
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(time || "").trim());
  if (!day || !match) return 0;
  const [year, month, dateNumber] = day.split("-").map((part) => Number(part));
  const stamp = new Date(year, month - 1, dateNumber, Number(match[1]), Number(match[2]), 0, 0).getTime();
  return Number.isFinite(stamp) ? stamp : 0;
}

function formatScheduleLabel(stamp) {
  const time = Number(stamp);
  if (!(time > 0)) return "";
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  let hours = date.getHours();
  const suffix = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}, ${hours}:${minutes} ${suffix}`;
}

function gmailScheduleFieldText(whenMs, dateSample, timeSample) {
  const date = new Date(whenMs);
  if (!Number.isFinite(date.getTime())) return { dateText: "", timeText: "" };
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthNumber = String(month + 1).padStart(2, "0");
  const dayNumber = String(day).padStart(2, "0");
  const dateSampleText = String(dateSample || "").trim();
  let dateText = `${months[month]} ${day}, ${year}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateSampleText)) {
    dateText = `${year}-${monthNumber}-${dayNumber}`;
  } else if (/^\d{1,2}\s+[A-Za-z]{3,}\.?\s+\d{4}$/.test(dateSampleText)) {
    dateText = `${day} ${months[month]} ${year}`;
  } else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateSampleText)) {
    const first = Number(dateSampleText.split("/")[0]);
    dateText = first > 12
      ? `${day}/${month + 1}/${year}`
      : `${month + 1}/${day}/${year}`;
  }
  const timeSampleText = String(timeSample || "");
  const minuteText = String(minutes).padStart(2, "0");
  const timeText = /am|pm/i.test(timeSampleText) || !timeSampleText.trim()
    ? `${hours % 12 || 12}:${minuteText} ${hours >= 12 ? "PM" : "AM"}`
    : `${String(hours).padStart(2, "0")}:${minuteText}`;
  return { dateText, timeText };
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
  formatScheduleLabel,
  nextFollowupScheduleAt,
  scheduleWindowSlots,
  scheduleGapMinutes,
  scheduleJitterMinutes,
  gmailScheduleFieldText,
  normalizeFollowupDay,
  nextCalendarDay,
  parseScheduleLocal,
  validateFollowupInput,
};
