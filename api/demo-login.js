"use strict";
/* =====================================================================
   CURAVIA Demo Portal — sign-in, server-side (same server-side registry fix as MEDEXEC M-1, 2026-12-11).

   Replaces the client-side login in demo/index.html, which compared
   the password against a copy stored in the visitor's own browser
   localStorage and trusted the public demo/provisioning.js allowlist.
   The password hash lives ONLY in the server-side registry; the
   password itself is never stored, never logged, never returned.

   POST /api/demo-login  { email, password }
     → { ok, account: { name, email }, session }
     invited (not yet activated) → 403 "not_activated"
     paused / revoked            → 403 "paused" / "revoked"
     unknown email / wrong pwd   → 401 "invalid_credentials"
                                   (one generic answer — the server
                                   never says which half was wrong)
   The internal seed account (demo@curavia.example) signs in against
   DEMO_SEED_PASSWORD (server env only). Unset → seed sign-in is
   disabled. Its password was previously hardcoded in the public
   demo page — rotate it when this ships (see REGISTRY-MIGRATION.md).

   The client still reports the outcome to /api/demo-notify, exactly
   as before — that endpoint emails DrMorgan on a successful login
   and forwards the event to the IEC Office feed.

   Env: DEMO_PROVISION_GITHUB_TOKEN (registry read),
        DEMO_REGISTRY_REPO / DEMO_REGISTRY_PATH,
        DEMO_SESSION_SECRET (unset → 503),
        DEMO_SEED_PASSWORD (seed account; unset → seed disabled).
   ===================================================================== */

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

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return reply(res, 405, { ok: false, error: "method_not_allowed" });

  const sessionSecret = process.env.DEMO_SESSION_SECRET || "";
  if (!sessionSecret) {
    console.log("[demo-login] NO-OP — DEMO_SESSION_SECRET is not configured; sessions cannot be minted.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }
  const ghToken = process.env.DEMO_PROVISION_GITHUB_TOKEN || "";
  if (!ghToken) {
    console.log("[demo-login] NO-OP — DEMO_PROVISION_GITHUB_TOKEN is not configured; the registry cannot be read.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }

  const body = await readBody(req);
  const email = registry.normalizeEmail(body.email);
  const password = String(body.password || "");
  if (!email || !password) return reply(res, 401, { ok: false, error: "invalid_credentials" });

  /* Internal seed account: env password only, never the repo or page. */
  if (registry.isSeedEmail(email)) {
    const seedPassword = process.env.DEMO_SEED_PASSWORD || "";
    if (seedPassword && registry.timingSafeEqual(password, seedPassword)) {
      const session = registry.mintSession({ email, name: "Demo Reviewer" }, sessionSecret);
      return reply(res, 200, { ok: true, account: { name: "Demo Reviewer", email }, session });
    }
    return reply(res, 401, { ok: false, error: "invalid_credentials" });
  }

  let entry = null;
  try {
    const { registry: reg } = await registry.loadRegistry();
    entry = registry.findByEmail(reg, email);
  } catch (e) {
    console.error(`[demo-login] registry read FAILED: ${e && e.message}`);
    return reply(res, 502, { ok: false, error: "registry_unavailable" });
  }

  if (!entry) return reply(res, 401, { ok: false, error: "invalid_credentials" });
  const status = String(entry.status || "invited").toLowerCase();
  if (status === "paused") return reply(res, 403, { ok: false, error: "paused" });
  if (status === "revoked") return reply(res, 403, { ok: false, error: "revoked" });
  if (status !== "active") return reply(res, 403, { ok: false, error: "not_activated" });
  if (!entry.passwordHash || !registry.verifyPassword(password, entry.passwordHash)) {
    return reply(res, 401, { ok: false, error: "invalid_credentials" });
  }

  const session = registry.mintSession({ email: entry.email, name: entry.name || "" }, sessionSecret);
  return reply(res, 200, {
    ok: true,
    account: { name: entry.name || "", email: entry.email },
    session
  });
};
