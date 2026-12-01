"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("../tools/server.js");

async function withServer(options, run) {
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function post(base, body) {
  return fetch(`${base}/api/complaints/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("complaint analysis works offline, classifies Hindi and redacts identifiers", async () => {
  await withServer({}, async (base) => {
    const response = await post(base, { text: "हैंडपंप खराब है, संपर्क 9876543210" });
    assert.equal(response.status, 200);
    const { analysis } = await response.json();
    assert.equal(analysis.service, "handpump");
    assert.match(analysis.summary, /\[PHONE\]/);
    assert.doesNotMatch(analysis.summary, /9876543210/);
    assert.match(analysis.likely_cause, /संभावित कारण: मरम्मत बंद/);
    assert.match(analysis.suggested_action, /पुर्ज़ों का स्टॉक/);
    assert.equal(analysis.urgency, "medium");
  });
});

test("local analysis flags explicit danger terms and safely handles unknown categories", async () => {
  await withServer({}, async (base) => {
    const urgent = await post(base, { text: "Unsafe water makes residents sick" });
    assert.equal((await urgent.json()).analysis.urgency, "high");

    const urgentHindi = await post(base, { text: "दूषित पानी से लोग बीमार हैं" });
    const hindiAnalysis = (await urgentHindi.json()).analysis;
    assert.equal(hindiAnalysis.service, "quality");
    assert.equal(hindiAnalysis.urgency, "high");
    assert.match(hindiAnalysis.likely_cause, /संभावित कारण/);

    const unknown = await post(base, { text: "Please review this unresolved issue" });
    const { analysis } = await unknown.json();
    assert.equal(analysis.service, "other");
    assert.equal(analysis.urgency, "low");
    assert.match(analysis.likely_cause, /does not match a known service category/);
  });
});

test("static server does not expose dotfiles such as the local env file", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-static-"));
  const directory = path.join(parent, "public");
  try {
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "index.html"), "test page");
    fs.writeFileSync(path.join(directory, ".env"), "private configuration");
    fs.writeFileSync(path.join(parent, "secret.txt"), "sensitive outside content");
    await withServer({ root: directory }, async (base) => {
      const home = await fetch(base);
      assert.equal(home.status, 200);
      assert.match(home.headers.get("content-security-policy"), /frame-ancestors 'none'/);
      assert.match(home.headers.get("content-security-policy"), /connect-src 'none'/);
      assert.equal(home.headers.get("x-content-type-options"), "nosniff");
      assert.equal(home.headers.get("x-frame-options"), "DENY");
      assert.equal(home.headers.get("cross-origin-opener-policy"), "same-origin");
      assert.equal(home.headers.get("cross-origin-resource-policy"), "same-origin");
      assert.match(home.headers.get("permissions-policy"), /camera=\(\)/);

      const response = await fetch(`${base}/.env`);
      assert.equal(response.status, 404);
      assert.doesNotMatch(await response.text(), /private-key/);

      const traversalPath = ["assets", "..", "..", "secret.txt"].join(path.sep);
      const traversal = await fetch(`${base}/${encodeURIComponent(traversalPath)}`);
      assert.ok([403, 404].includes(traversal.status));
      assert.doesNotMatch(await traversal.text(), /sensitive outside content/);
    });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("server sets bounded HTTP connection timeouts", () => {
  const server = createServer();
  assert.equal(server.requestTimeout, 30_000);
  assert.equal(server.headersTimeout, 10_000);
  assert.equal(server.keepAliveTimeout, 5_000);
  assert.equal(server.maxRequestsPerSocket, 100);
});

test("analysis endpoint rejects unsupported methods, content types and malformed JSON", async () => {
  await withServer({}, async (base) => {
    const endpoint = `${base}/api/complaints/analyze`;
    const method = await fetch(endpoint);
    assert.equal(method.status, 405);
    assert.equal(method.headers.get("allow"), "POST");

    const contentType = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "handpump broken",
    });
    assert.equal(contentType.status, 415);

    const malformed = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    assert.equal(malformed.status, 400);
    assert.match((await malformed.json()).error, /valid JSON/);
  });
});

test("analysis endpoint rate-limits repeated requests from the same client", async () => {
  await withServer({ rateLimitMax: 1 }, async (base) => {
    const first = await post(base, { text: "handpump broken" });
    assert.equal(first.status, 200);
    const second = await post(base, { text: "handpump still broken" });
    assert.equal(second.status, 429);
  });
});

test("analysis endpoint rejects empty and oversized complaints", async () => {
  await withServer({}, async (base) => {
    const empty = await post(base, { text: "   " });
    assert.equal(empty.status, 400);
    const oversized = await post(base, { text: "x".repeat(601) });
    assert.equal(oversized.status, 400);

    const oversizedBody = await post(base, { text: "x".repeat(20_000) });
    assert.equal(oversizedBody.status, 413);
  });
});

test("static files carry an ETag and revalidate with 304; HEAD has no body; missing files 404", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-etag-"));
  try {
    fs.writeFileSync(path.join(directory, "index.html"), "<p>cached page</p>");
    await withServer({ root: directory }, async (base) => {
      const first = await fetch(base);
      assert.equal(first.status, 200);
      const etag = first.headers.get("etag");
      assert.match(etag, /^"[\w-]{27}"$/);
      assert.equal(first.headers.get("cache-control"), "no-cache");
      assert.equal(await first.text(), "<p>cached page</p>");

      const second = await fetch(base, { headers: { "If-None-Match": etag } });
      assert.equal(second.status, 304);

      const head = await fetch(base, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");

      assert.equal((await fetch(`${base}/missing.js`)).status, 404);
      assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 405);
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("changed files are re-read after their mtime changes", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-mtime-"));
  const file = path.join(directory, "index.html");
  try {
    fs.writeFileSync(file, "one");
    await withServer({ root: directory }, async (base) => {
      assert.equal(await (await fetch(base)).text(), "one");
      fs.writeFileSync(file, "two");
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(file, future, future);
      assert.equal(await (await fetch(base)).text(), "two");
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("static server rejects malformed escapes and does not serve directories", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-bad-path-"));
  try {
    fs.mkdirSync(path.join(directory, "folder"));
    fs.writeFileSync(path.join(directory, "index.html"), "ok");
    await withServer({ root: directory }, async (base) => {
      assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
      assert.equal((await fetch(`${base}/folder`)).status, 404);
      assert.equal((await fetch(`${base}/api/complaints/analyze`, { method: "PUT" })).status, 405);
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
