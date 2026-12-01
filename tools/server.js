"use strict";
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const GRIE = require("../js/nlp.js");

const ROOT = path.join(__dirname, "..");
const ANALYSE_PATH = "/api/complaints/analyze";
const MAX_BODY_BYTES = 16 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_TRACKED_CLIENTS = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const HEADERS_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
const MAX_REQUESTS_PER_SOCKET = 100;
const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};
const HIGH_URGENCY_TERMS =
  /\b(emergency|urgent|danger|ill|sick|poison(?:ed)?|contaminated|unsafe)\b|आपात|तत्काल|खतरनाक|बीमार|जहरीला|दूषित/i;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(new HttpError(413, "Request body is too large."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Request body must be valid JSON."));
      }
    });
    req.on("error", () => reject(new HttpError(400, "Could not read request body.")));
  });
}

function analyseComplaint(text) {
  const { service } = GRIE.classify(text);
  const details = GRIE.TAX[service];
  const hindi = /[\u0900-\u097F]/.test(text);
  const likelyCause = details
    ? hindi
      ? details.causeHi
      : details.cause
    : hindi
      ? "यह शिकायत उपलब्ध सेवा-श्रेणी के शब्दों से मेल नहीं खाती, इसलिए कारण का अनुमान नहीं लगाया जा सकता।"
      : "The complaint does not match a known service category, so its cause cannot be estimated from the available keywords.";
  const suggestedAction = details
    ? hindi
      ? details.actHi
      : details.act
    : hindi
      ? "अधिकारी शिकायत की समीक्षा करें, सेवा-श्रेणी की पुष्टि करें और आगे की कार्रवाई तय करें।"
      : "Have an officer review the complaint, confirm the service category and determine next steps.";
  return {
    service,
    summary: text.slice(0, 500),
    likely_cause: likelyCause,
    suggested_action: suggestedAction,
    urgency: HIGH_URGENCY_TERMS.test(text) ? "high" : details ? "medium" : "low",
  };
}

function addSecurityHeaders(res) {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cache-Control", "no-store");
}

function createServer({ root = ROOT, rateLimitMax = 5 } = {}) {
  const serverRoot = path.resolve(root);
  const requestsByIp = new Map();
  const server = http.createServer(async (req, res) => {
    addSecurityHeaders(res);
    let pathname;
    try {
      pathname = new URL(req.url, "http://localhost").pathname;
    } catch {
      return sendJson(res, 400, { error: "Invalid request URL." });
    }

    if (pathname === ANALYSE_PATH) {
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return sendJson(res, 405, { error: "Method not allowed." });
      }
      const now = Date.now();
      const ip = req.socket.remoteAddress || "local";
      let previous = requestsByIp.get(ip);
      if (requestsByIp.size >= MAX_TRACKED_CLIENTS && !previous) {
        for (const [key, entry] of requestsByIp) {
          if (now - entry.start >= RATE_LIMIT_WINDOW_MS) requestsByIp.delete(key);
        }
        if (requestsByIp.size >= MAX_TRACKED_CLIENTS) {
          return sendJson(res, 429, { error: "Too many clients are analyzing complaints. Try again shortly." });
        }
      }
      if (previous && now - previous.start < RATE_LIMIT_WINDOW_MS && previous.count >= rateLimitMax) {
        return sendJson(res, 429, { error: "Too many analysis requests. Please wait a minute and try again." });
      }
      if (!previous || now - previous.start >= RATE_LIMIT_WINDOW_MS) {
        requestsByIp.set(ip, { start: now, count: 1 });
      } else {
        previous.count++;
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
        return sendJson(res, 415, { error: "Content-Type must be application/json." });
      }
      try {
        const body = await readJsonBody(req);
        if (!body || typeof body.text !== "string" || body.text.length > GRIE.CONFIG.maxTextLength) {
          throw new HttpError(400, "Provide complaint text of up to 600 characters.");
        }
        const text = GRIE.redact(body.text).trim();
        if (!text) throw new HttpError(400, "Complaint text is required.");
        const analysis = analyseComplaint(text);
        return sendJson(res, 200, { analysis });
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        const message = error instanceof HttpError ? error.message : "Complaint analysis failed.";
        if (status === 500) console.error("Complaint analysis failed unexpectedly.");
        return sendJson(res, status, { error: message });
      }
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      return sendJson(res, 405, { error: "Method not allowed." });
    }
    let filePath;
    try {
      const decodedPath = decodeURIComponent(pathname);
      if (decodedPath.split("/").some((part) => part.startsWith("."))) {
        return sendJson(res, 404, { error: "Not found." });
      }
      filePath = path.resolve(serverRoot, decodedPath === "/" ? "index.html" : `.${decodedPath}`);
    } catch {
      return sendJson(res, 400, { error: "Invalid request path." });
    }
    const relativePath = path.relative(serverRoot, filePath);
    if (
      relativePath === ".." ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)
    ) {
      return sendJson(res, 403, { error: "Forbidden." });
    }
    fs.readFile(filePath, (error, content) => {
      if (error) {
        res.writeHead(error.code === "ENOENT" ? 404 : 500);
        return res.end("Not found");
      }
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream",
      });
      res.end(req.method === "HEAD" ? undefined : content);
    });
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.maxRequestsPerSocket = MAX_REQUESTS_PER_SOCKET;
  return server;
}

function start() {
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer from 0 to 65535.");
  }
  const host = process.env.HOST || "127.0.0.1";
  createServer().listen(port, host, () => {
    console.log(`Grievance site running at http://${host}:${port}`);
  });
}

if (require.main === module) start();

module.exports = { createServer };
