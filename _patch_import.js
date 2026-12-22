const fs = require("fs");
const path = "test/app.test.js";
const text = fs.readFileSync(path, "utf8");
const i = text.indexOf('require("../lib/gmail")');
const start = text.lastIndexOf("const {", i);
const chunk = text.slice(start, i);
console.log("clickDelete in import:", chunk.includes("clickDeleteToolbarButtonInPage"));
console.log("deleteThread in import:", chunk.includes("deleteThreadPointInPage"));
if (!chunk.includes("clickDeleteToolbarButtonInPage")) {
  if (!chunk.includes("deleteThreadPointInPage")) {
    throw new Error("deleteThreadPointInPage missing from import");
  }
  const next = text.slice(0, start) + chunk.replace(
    "deleteThreadPointInPage",
    "deleteThreadPointInPage, clickDeleteToolbarButtonInPage"
  ) + text.slice(i);
  fs.writeFileSync(path, next);
  console.log("patched import");
} else {
  console.log("import ok");
}
