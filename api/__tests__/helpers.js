"use strict";
/* Shared test fakes for the demo server endpoints (M-1 fix).
   No real network, no real GitHub, no real Resend, no PII: every
   guest in these tests is synthetic (example.com addresses). */

const crypto = require("crypto");

function resp(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => (typeof data === "string" ? data : JSON.stringify(data))
  };
}

/* In-memory GitHub Contents API + Resend + Office activity ingest.
   `initialAccounts` seeds the registry document. `store` exposes the
   live registry object for assertions; `sent` collects Resend sends;
   `forwarded` collects Office activity records. */
function makeFakeGithub(initialAccounts) {
  const store = {
    registry: { version: 1, accounts: JSON.parse(JSON.stringify(initialAccounts || [])) },
    sha: "sha-1",
    puts: 0
  };
  const sent = [];
  const forwarded = [];
  const calls = [];

  function ghPath(url) {
    const m = String(url).match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/);
    return m ? { repo: m[1], path: decodeURIComponent(m[2]) } : null;
  }

  async function fetchImpl(url, opts) {
    const method = (opts && opts.method) || "GET";
    calls.push({ url, method });
    const gh = ghPath(url);
    if (gh) {
      if (method === "GET") {
        if (!store.registry) return resp(404, { message: "Not Found" });
        return resp(200, {
          content: Buffer.from(JSON.stringify(store.registry, null, 2) + "\n", "utf8").toString("base64"),
          sha: store.sha
        });
      }
      if (method === "PUT") {
        const body = JSON.parse(String((opts && opts.body) || "{}"));
        if (body.sha && body.sha !== store.sha) return resp(409, { message: "sha conflict" });
        store.registry = JSON.parse(Buffer.from(String(body.content || ""), "base64").toString("utf8"));
        store.sha = `sha-${++store.puts + 1}`;
        return resp(200, { content: { sha: store.sha } });
      }
      return resp(405, { message: "method_not_allowed" });
    }
    if (String(url) === "https://api.resend.com/emails" && method === "POST") {
      const body = JSON.parse(String((opts && opts.body) || "{}"));
      sent.push(body);
      return resp(200, { id: "re_test_" + sent.length });
    }
    if (String(url) === "https://iecincglobal.com/api/demo-activity" && method === "POST") {
      forwarded.push(JSON.parse(String((opts && opts.body) || "{}")));
      return resp(200, { ok: true });
    }
    return resp(404, { message: "not_found" });
  }

  return { fetch: fetchImpl, store, sent, forwarded, calls };
}

/* Mock req/res pair. Handlers use the Express-style res.status().json()
   path when present; capture both the code and the parsed body. */
function mockReqRes({ method, url, headers, body }) {
  const req = {
    method: method || "GET",
    url: url || "/",
    headers: headers || {},
    body: body === undefined ? undefined : body
  };
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
    setHeader() {},
    end(text) { try { this.body = JSON.parse(String(text)); } catch (e) { this.body = text; } }
  };
  return { req, res };
}

/* Set env vars for the duration of a test, restoring after. */
function withEnv(t, vars) {
  const prev = {};
  for (const k of Object.keys(vars)) {
    prev[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    process.env[k] = vars[k];
  }
  t.after(() => {
    for (const k of Object.keys(vars)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  });
}

/* Swap global fetch for the duration of a test, restoring after. */
function withFetch(t, fetchImpl) {
  const prev = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  t.after(() => { globalThis.fetch = prev; });
}

const TEST_ENVS = {
  DEMO_PROVISION_GITHUB_TOKEN: "gh_test_token",
  DEMO_SESSION_SECRET: "test-session-secret-0123456789",
  DEMO_PROVISION_SECRET: "test-provision-secret",
  RESEND_API_KEY: "re_test_key",
  DEMO_SEED_PASSWORD: "Seed-Test-Password-1"
};

function syntheticAccount(overrides) {
  return {
    email: "guest-a@example.com",
    name: "Guest A",
    token: "tok_" + crypto.randomBytes(12).toString("hex"),
    status: "invited",
    issuedAt: "2026-12-09T08:00:00-05:00",
    ...(overrides || {})
  };
}

module.exports = { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount };
