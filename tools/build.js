"use strict";
/** Inline css/ and js/ into one portable file: dist/grievance-root-cause-intelligence.html */
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

const html = read("index.html")
  .replace(/<link rel="stylesheet" href="(css\/[^"]+)">/, (_, f) => `<style>\n${read(f)}</style>`)
  .replace(/<script src="(js\/[^"]+)"><\/script>/g, (_, f) => `<script>\n${read(f)}</script>`)
  .replace("script-src 'self'", "script-src 'unsafe-inline'")
  .replace("style-src 'self'", "style-src 'unsafe-inline'");

fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.writeFileSync(path.join(root, "dist", "grievance-root-cause-intelligence.html"), html);
console.log("Built dist/grievance-root-cause-intelligence.html (" + html.length + " bytes)");
