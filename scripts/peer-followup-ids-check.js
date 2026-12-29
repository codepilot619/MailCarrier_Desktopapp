const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8");
const ids = [
  "peer-interval", "peer-periods", "use-custom-warmup-index", "warmup-index",
  "custom-warmup-index-editor", "custom-reply-input", "custom-reply-editor",
  "use-custom-replies", "use-custom-templates-peer", "use-custom-followups",
  "custom-followup-editor", "followup-from", "followup-to", "followup-clear-dates",
  "followup-body", "followup-interval", "followup-sequence", "peer-show-connections",
  "peer-clear-connections", "peer-warmup-start", "peer-delete-emails",
];
const missing = ids.filter((id) => !html.includes(`id="${id}"`));
const peerPane = html.slice(html.indexOf('id="pane-peer"'), html.indexOf('id="pane-followup"'));
const followupPane = html.slice(html.indexOf('id="pane-followup"'), html.indexOf('id="pane-contacts"'));
console.log(JSON.stringify({
  missing,
  peerHasConnections: peerPane.includes("peer-connections"),
  followupHasBody: followupPane.includes("followup-body"),
  sender: html.includes("{sender}"),
  includingReplies: html.includes("including replies"),
}, null, 2));
if (missing.length) process.exit(1);
