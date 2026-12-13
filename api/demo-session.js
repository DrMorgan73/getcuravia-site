"use strict";
/* =====================================================================
   CURAVIA Demo Portal — session validation, server-side (same server-side registry fix as MEDEXEC M-1, 2026-12-11).

   GET /api/demo-session
     Authorization: Bearer <session token>
     → { ok, account: { name, email } }  or  401 / 503

   The token is HMAC-verified here AND the registry is re-checked:
   a paused/revoked account loses access at its next validation even
   inside a session's lifetime. A signature failure, an expired
   token, an unprovisioned email, or a paused/revoked status all
   answer 401. A registry outage answers 502 (fail-closed).

   Used by the portal (demo/index.html) to restore a session on load
   and by the demo app (demo/app/) to gate the dashboard. No registry
   content is ever returned — only the caller's own identity.

   Env: DEMO_PROVISION_GITHUB_TOKEN (registry read),
        DEMO_REGISTRY_REPO / DEMO_REGISTRY_PATH,
        DEMO_SESSION_SECRET (unset → 503).
   ===================================================================== */

const registry = require("./_registry");

function reply(res, code, obj) {
  if (typeof res.status === "function" && typeof res.json === "function") {
    return res.status(code).json(obj);
  }
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(obj));
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return reply(res, 405, { ok: false, error: "method_not_allowed" });

  const sessionSecret = process.env.DEMO_SESSION_SECRET || "";
  if (!sessionSecret) return reply(res, 503, { ok: false, error: "not_configured" });

  const auth = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  const token = String(auth).replace(/^Bearer\s+/i, "").trim();
  const identity = registry.verifySession(token, sessionSecret);
  if (!identity) return reply(res, 401, { ok: false, error: "invalid_session" });

  /* The seed account is server-known; it never needs a registry row. */
  if (registry.isSeedEmail(identity.email)) {
    return reply(res, 200, { ok: true, account: { name: "Demo Reviewer", email: identity.email } });
  }

  let entry = null;
  try {
    const { registry: reg } = await registry.loadRegistry();
    entry = registry.findByEmail(reg, identity.email);
  } catch (e) {
    console.error(`[demo-session] registry read FAILED: ${e && e.message}`);
    return reply(res, 502, { ok: false, error: "registry_unavailable" });
  }
  if (!entry) return reply(res, 401, { ok: false, error: "invalid_session" });
  const status = String(entry.status || "invited").toLowerCase();
  if (status !== "active") return reply(res, 401, { ok: false, error: "invalid_session" });

  return reply(res, 200, {
    ok: true,
    account: { name: entry.name || "", email: entry.email }
  });
};
