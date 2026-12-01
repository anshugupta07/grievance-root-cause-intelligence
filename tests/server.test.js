"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer, loadEnvFile } = require("../tools/server.js");

const analysis = {
  service: "handpump",
  summary: "A handpump is reported broken.",
  likely_cause: "The repair may not have addressed the underlying fault.",
  suggested_action: "Inspect the pump and verify the repair.",
  urgency: "medium",
};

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

test("complaint analysis keeps the API key server-side and redacts before calling OpenAI", async () => {
  let sent;
  await withServer(
    {
      apiKey: "test-server-key",
      model: "test-model",
      fetchImpl: async (url, options) => {
        sent = { url, headers: options.headers, body: JSON.parse(options.body) };
        return {
          ok: true,
          json: async () => ({
            output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(analysis) }] }],
          }),
        };
      },
    },
    async (base) => {
      const response = await post(base, { text: "हैंडपंप खराब है, संपर्क 9876543210" });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { analysis });
    },
  );
  assert.equal(sent.url, "https://api.openai.com/v1/responses");
  assert.equal(sent.headers.Authorization, "Bearer test-server-key");
  assert.equal(sent.body.store, false);
  assert.match(sent.body.input, /\[PHONE\]/);
  assert.doesNotMatch(sent.body.input, /9876543210/);
  assert.equal(sent.body.model, "test-model");
});

test("analysis uses a structured-output-capable default model", async () => {
  let model;
  await withServer(
    {
      apiKey: "test-server-key",
      fetchImpl: async (_url, options) => {
        model = JSON.parse(options.body).model;
        return {
          ok: true,
          json: async () => ({
            output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(analysis) }] }],
          }),
        };
      },
    },
    async (base) => {
      const response = await post(base, { text: "handpump is broken" });
      assert.equal(response.status, 200);
    },
  );
  assert.equal(model, "gpt-4.1-mini");
});

test("analysis endpoint reports missing server credentials without calling OpenAI", async () => {
  let called = false;
  await withServer({ apiKey: "", fetchImpl: async () => (called = true) }, async (base) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post(base, { text: "handpump is broken" });
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /Set OPENAI_API_KEY/);
    }
  });
  assert.equal(called, false);
});

test("local env config loads supported settings without overriding process environment", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-env-"));
  const filePath = path.join(directory, ".env");
  try {
    fs.writeFileSync(
      filePath,
      '# local settings\nOPENAI_API_KEY=file-key\nexport OPENAI_MODEL="gpt-4.1-mini" # optional override\n',
    );
    const environment = { OPENAI_API_KEY: "process-key" };
    loadEnvFile(filePath, environment);
    assert.deepEqual(environment, { OPENAI_API_KEY: "process-key", OPENAI_MODEL: "gpt-4.1-mini" });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("static server does not expose dotfiles such as the local env file", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "grievance-static-"));
  try {
    fs.writeFileSync(path.join(directory, ".env"), "OPENAI_API_KEY=private-key");
    await withServer({ root: directory }, async (base) => {
      const response = await fetch(`${base}/.env`);
      assert.equal(response.status, 404);
      assert.doesNotMatch(await response.text(), /private-key/);
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("analysis endpoint rejects empty and oversized complaints before calling OpenAI", async () => {
  let called = false;
  await withServer({ apiKey: "test-server-key", fetchImpl: async () => (called = true) }, async (base) => {
    const empty = await post(base, { text: "   " });
    assert.equal(empty.status, 400);
    const oversized = await post(base, { text: "x".repeat(601) });
    assert.equal(oversized.status, 400);
  });
  assert.equal(called, false);
});

test("OpenAI failures are returned without exposing upstream details", async () => {
  await withServer(
    {
      apiKey: "test-server-key",
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        text: async () => "sensitive provider response",
      }),
    },
    async (base) => {
      const response = await post(base, { text: "handpump is broken" });
      const body = await response.text();
      assert.equal(response.status, 502);
      assert.match(body, /OpenAI analysis failed/);
      assert.doesNotMatch(body, /sensitive provider response|test-server-key/);
    },
  );
});
