"use strict";
/** Inline css/ and js/ into one portable file: dist/grievance-root-cause-intelligence.html */
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");

function build({ root = path.join(__dirname, ".."), outputDir = path.join(root, "dist") } = {}) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  let html = read("index.html");
  let stylesheetCount = 0;
  let scriptCount = 0;
  html = html.replace(/<link\b(?=[^>]*\brel="stylesheet")(?=[^>]*\bhref="(css\/[^"]+)")[^>]*>/i, (_, file) => {
    stylesheetCount++;
    return `<style>\n${read(file)}</style>`;
  });
  html = html.replace(/<script\s+src="(js\/[^"]+)"><\/script>/g, (_, file) => {
    scriptCount++;
    return `<script>\n${read(file)}</script>`;
  });
  if (stylesheetCount !== 1 || scriptCount !== 2) {
    throw new Error("Could not inline the expected stylesheet and scripts.");
  }
  const cspHash = (content) => `'sha256-${crypto.createHash("sha256").update(content).digest("base64")}'`;
  const scriptHashes = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map(([, content]) => cspHash(content));
  const styleHashes = [...html.matchAll(/<style>\n([\s\S]*?)<\/style>/g)].map(([, content]) => cspHash(content));
  const sourcePolicy = "script-src 'self'; style-src 'self'";
  if (!html.includes(sourcePolicy)) throw new Error("Could not update the content security policy.");
  html = html.replace(sourcePolicy, `script-src ${scriptHashes.join(" ")}; style-src ${styleHashes.join(" ")}`);

  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, "grievance-root-cause-intelligence.html");
  fs.writeFileSync(outputPath, html);
  return { outputPath, size: Buffer.byteLength(html) };
}

if (require.main === module) {
  const result = build();
  console.log(`Built dist/grievance-root-cause-intelligence.html (${result.size} bytes)`);
}

module.exports = { build };
