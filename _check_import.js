const fs = require("fs");
const t = fs.readFileSync("test/app.test.js", "utf8");
const i = t.indexOf('require("../lib/gmail")');
const start = t.lastIndexOf("const {", i);
const chunk = t.slice(start, i + 30);
console.log("deleteThreadPointInPage", chunk.includes("deleteThreadPointInPage"));
console.log("closeExtraGmailPages", chunk.includes("closeExtraGmailPages"));
console.log("warmupRowCheckboxPointInPage", chunk.includes("warmupRowCheckboxPointInPage"));
if (!chunk.includes("warmupRowCheckboxPointInPage")) {
  const next = t.replace(
    "deleteThreadPointInPage, closeExtraGmailPages",
    "deleteThreadPointInPage, warmupRowCheckboxPointInPage, closeExtraGmailPages"
  );
  if (next === t) {
    const next2 = t.replace(
      "closeExtraGmailPages,",
      "warmupRowCheckboxPointInPage, closeExtraGmailPages,"
    );
    fs.writeFileSync("test/app.test.js", next2);
    console.log("patched via closeExtraGmailPages");
  } else {
    fs.writeFileSync("test/app.test.js", next);
    console.log("patched via deleteThreadPair");
  }
}
