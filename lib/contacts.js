const EMAIL_KEYS = ["email", "email address", "e-mail"];
const NAME_KEYS = ["first name", "name", "full name"];
const COMPANY_KEYS = ["company name for emails", "company name", "company"];
const COUNTRY_KEYS = ["country", "country name"];

function contactCountry(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function cell(row, keys) {
  const wanted = new Set(keys);
  for (const [key, value] of Object.entries(row || {})) {
    if (!wanted.has(String(key).trim().toLowerCase())) continue;
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return "";
}

function mapContactRows(rows) {
  let skipped = 0;
  const contacts = [];
  for (const row of rows || []) {
    const email = cell(row, EMAIL_KEYS);
    if (!email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      skipped += 1;
      continue;
    }
    contacts.push({
      name: cell(row, NAME_KEYS),
      email,
      company: cell(row, COMPANY_KEYS),
      country: contactCountry(cell(row, COUNTRY_KEYS)),
    });
  }
  return { contacts, skipped };
}

function filterContactsByCountry(contacts, countries) {
  const selected = [];
  const seen = new Set();
  for (const item of countries || []) {
    const key = contactCountry(item).toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    selected.push(key);
  }
  if (!selected.length) return contacts || [];
  const want = new Set(selected);
  return (contacts || []).filter((contact) => want.has(contactCountry(contact?.country).toLowerCase()));
}

function csvCell(value) {
  const text = String(value || "");
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function contactCsv(contacts) {
  const lines = ["First Name,Email,Company Name for Emails,Country"];
  for (const contact of contacts || []) {
    const email = String(contact?.email || "").trim();
    if (!email) continue;
    lines.push([contact?.name, email, contact?.company, contactCountry(contact?.country)].map(csvCell).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function parseContactFile(filePath) {
  const XLSX = require("xlsx");
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return { contacts: [], skipped: 0 };
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: "" });
  return mapContactRows(rows);
}

module.exports = { contactCountry, filterContactsByCountry, mapContactRows, parseContactFile, contactCsv };
