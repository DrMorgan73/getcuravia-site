"use strict";
/* =====================================================================
   CURAVIA Demo Portal — activation, server-side (same server-side registry fix as MEDEXEC M-1, 2026-12-11).

   Replaces the client-side activation in demo/activate/index.html,
   which looked the one-time token up in the public demo/provisioning.js
   and stored the password in the visitor's own browser localStorage.
   The token and the password now never leave this server round-trip.

   GET  /api/demo-activate?token=<one-time token>
     → { ok, state: "ready"|"used"|"paused"|"revoked"|"unknown",
         name?, email? }
     Name/email are returned ONLY to a caller holding a valid token.
   POST /api/demo-activate  { token, password }
     → { ok, account: { name, email }, session }
     Consumes the token (set to null), stores ONLY the scrypt hash,
     flips status invited → active, mints a 12h session. The token
     works exactly once; a second use answers 409 "already_used".

   Status gates, in order: unknown → revoked → paused → used → ready.
   No token or password is ever logged. Passwords must be ≥ 8 chars.
   The client still reports the outcome to /api/demo-notify, exactly
   as before — that endpoint emails DrMorgan on a successful
   activation and forwards the event to the IEC Office feed.

   Env: DEMO_PROVISION_GITHUB_TOKEN (registry read/write),
        DEMO_REGISTRY_REPO / DEMO_REGISTRY_PATH (registry location),
        DEMO_SESSION_SECRET (session minting; unset → 503).
   ===================================================================== */

const crypto = require("crypto");
const registry = require("./_registry");

function readBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  if (typeof req.body === "string" && req.body) {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve({}); }
  }
  return new Promise(resolve => {
    let data = "";
    if (typeof req.on !== "function") return resolve({});
    req.on("data", c => { data += c; });
    req.on("end", () => {
      try { resolve(JSON.parse(data || "{}")); } catch (e) { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function reply(res, code, obj) {
  if (typeof res.status === "function" && typeof res.json === "function") {
    return res.status(code).json(obj);
  }
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(obj));
}

/* "2026-11-04T18:14:05-05:00" — America/New_York wall time, matching
   the format of the hand-provisioned entries. */
function easternIso(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  let offMin = Math.round((asUTC - date.getTime()) / 60000);
  const sign = offMin < 0 ? "-" : "+";
  offMin = Math.abs(offMin);
  const oh = String(Math.floor(offMin / 60)).padStart(2, "0");
  const om = String(offMin % 60).padStart(2, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${sign}${oh}:${om}`;
}

function gateFor(entry) {
  if (!entry) return { state: "unknown" };
  const s = String(entry.status || "invited").toLowerCase();
  if (s === "revoked") return { state: "revoked", entry };
  if (s === "paused") return { state: "paused", entry };
  if (s === "active" || entry.passwordHash || !entry.token) return { state: "used", entry };
  return { state: "ready", entry };
}

module.exports = async function handler(req, res) {
  const sessionSecret = process.env.DEMO_SESSION_SECRET || "";
  if (!sessionSecret) {
    console.log("[demo-activate] NO-OP — DEMO_SESSION_SECRET is not configured; sessions cannot be minted.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }
  const ghToken = process.env.DEMO_PROVISION_GITHUB_TOKEN || "";
  if (!ghToken) {
    console.log("[demo-activate] NO-OP — DEMO_PROVISION_GITHUB_TOKEN is not configured; the registry cannot be read.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }

  if (req.method === "GET") {
    const url = new URL(req.url || "/api/demo-activate", "https://getcuravia.com");
    const token = url.searchParams.get("token") || "";
    let entry = null;
    let consumed = null;
    try {
      const { registry: reg } = await registry.loadRegistry();
      entry = registry.findByToken(reg, token);
      if (!entry) consumed = registry.findConsumed(reg, token);
    } catch (e) {
      console.error(`[demo-activate] registry read FAILED: ${e && e.message}`);
      return reply(res, 502, { ok: false, error: "registry_unavailable" });
    }
    if (consumed) {
      return reply(res, 200, { ok: true, state: "used", name: consumed.name || "", email: consumed.email });
    }
    const gate = gateFor(entry);
    if (gate.state === "unknown") return reply(res, 200, { ok: true, state: "unknown" });
    return reply(res, 200, {
      ok: true,
      state: gate.state,
      name: gate.entry.name || "",
      email: gate.entry.email
    });
  }

  if (req.method !== "POST") return reply(res, 405, { ok: false, error: "method_not_allowed" });

  const body = await readBody(req);
  const token = String(body.token || "");
  const password = String(body.password || "");
  if (!token) return reply(res, 400, { ok: false, error: "invalid_token" });
  if (password.length < 8) return reply(res, 400, { ok: false, error: "password_too_short" });

  let outcome;
  try {
    outcome = await registry.updateRegistry(reg => {
      const entry = registry.findByToken(reg, token);
      if (!entry) {
        const consumed = registry.findConsumed(reg, token);
        if (consumed) return { registry: reg, skip: true, result: { gate: "used", entry: { email: consumed.email, name: consumed.name || "" } } };
        return { registry: reg, skip: true, result: { gate: "unknown", entry: null } };
      }
      const gate = gateFor(entry);
      if (gate.state !== "ready") return { registry: reg, skip: true, result: { gate: gate.state, entry } };
      const now = easternIso(new Date());
      registry.recordConsumed(reg, token, entry);
      entry.token = null; // consumed: the link works exactly once
      entry.status = "active";
      entry.passwordHash = registry.hashPassword(password);
      entry.activatedAt = now;
      return { registry: reg, result: { gate: "ready", entry } };
    }, `Demo: activate account for token ${crypto.createHash("sha256").update(token).digest("hex").slice(0, 12)}`);
  } catch (e) {
    console.error(`[demo-activate] registry update FAILED: ${e && e.message}`);
    return reply(res, 502, { ok: false, error: "registry_unavailable" });
  }

  const gate = outcome.result.gate;
  const entry = outcome.result.entry;
  /* The caller holds the token, so returning the account identity
     with a gated error is safe — and the page needs it to report
     the blocked attempt to /api/demo-notify. */
  const account = entry ? { name: entry.name || "", email: entry.email } : undefined;
  if (gate === "unknown") return reply(res, 401, { ok: false, error: "invalid_token" });
  if (gate === "revoked") return reply(res, 403, { ok: false, error: "revoked", account });
  if (gate === "paused") return reply(res, 403, { ok: false, error: "paused", account });
  if (gate === "used") return reply(res, 409, { ok: false, error: "already_used", account });

  const session = registry.mintSession({ email: entry.email, name: entry.name || "" }, sessionSecret);
  console.log(`[demo-activate] account activated for a website NDA signer.`);
  return reply(res, 200, {
    ok: true,
    account: { name: entry.name || "", email: entry.email },
    session
  });
};

module.exports._internals = { gateFor, easternIso };
