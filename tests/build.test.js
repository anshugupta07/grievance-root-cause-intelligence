"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { build } = require("../tools/build.js");

test("portable build embeds assets with matching CSP hashes", () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-build-"));
  try {
    const { outputPath } = build({ outputDir });
    const html = fs.readFileSync(outputPath, "utf8");
    const policyMatch = html.match(/http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/);
    assert.ok(policyMatch, "build must contain a CSP meta policy");
    const policy = policyMatch[1];
    const hash = (content) => `'sha256-${crypto.createHash("sha256").update(content).digest("base64")}'`;
    const scripts = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)];
    const styles = [...html.matchAll(/<style>\n([\s\S]*?)<\/style>/g)];
    assert.equal(scripts.length, 2);
    assert.equal(styles.length, 1);
    for (const [, content] of scripts) assert.ok(policy.includes(hash(content)));
    for (const [, content] of styles) assert.ok(policy.includes(hash(content)));
    assert.doesNotMatch(policy, /unsafe-inline/);
    assert.doesNotMatch(html, /<link\b[^>]*rel="stylesheet"/);
  } finally {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});

test("build fails loudly when the page has no inlineable assets or CSP", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-bad-build-"));
  try {
    fs.writeFileSync(path.join(root, "index.html"), "<html><body>no assets</body></html>");
    assert.throws(() => build({ root, outputDir: path.join(root, "dist") }), /Could not inline/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
