"use strict";
/* =====================================================================
   CURAVIA Demo Portal — IEC Suite handoff, server-side (same server-side registry fix as MEDEXEC M-1, 2026-12-11).

   Replaces the client-side handoff in demo/index.html, which verified
   the Suite's ECDSA token in the browser and then trusted the public
   demo/provisioning.js allowlist to decide access. The signature is
   now verified HERE and the provisioned status is read from the
   server-side registry — a forged localStorage session can no longer
   open the demo.

   POST /api/demo-handoff  { token }
     → { ok, account: { name, email }, session }  or  401 / 403 / 503
     The token is the Suite launcher's short-lived ECDSA-signed token
     (v1.<payload>.<sig>, P-256/SHA-256) for the owner's account only.
     Audience must be "curavia", the email must be the owner's, the
     token must be unexpired. The owner's account must be provisioned
     in the registry and not paused/revoked. (An invited, not-yet-
     activated owner account still passes — the Suite sign-in is the
     identity proof, exactly as the client-side handoff did.)

   The public key below is PUBLIC by design (it is already published
   in the demo page); the private key lives only in the Suite's
   Vercel env.

   Env: DEMO_PROVISION_GITHUB_TOKEN (registry read),
        DEMO_REGISTRY_REPO / DEMO_REGISTRY_PATH,
        DEMO_SESSION_SECRET (unset → 503).
   ===================================================================== */

const crypto = require("crypto");
const registry = require("./_registry");

const HANDOFF_OWNER_EMAIL = "drmohdmorgan@gmail.com";
const HANDOFF_AUD = "curavia";
const HANDOFF_PUBLIC_KEY_JWK = {
  kty: "EC", crv: "P-256",
  x: "NsEwoj6wseX2DFfwFj2tI2U3Rir5IZ08OCacWmxIhmM",
  y: "zp9ZJjWOfB0rVZaeMDaqSR5qm_MDqu2tJK-nPhW7Krg"
};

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

function b64urlToBuffer(s) {
  const b64 = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  return Buffer.from(b64 + pad, "base64");
}

/* publicKeyJwk is injectable for tests; production always uses the
   published Suite key below. The signature is raw IEEE P1363
   (r||s) — the format the Suite mints for WebCrypto verification. */
function verifyHandoffToken(token, publicKeyJwk) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3 || parts[0] !== "v1") return null;
    const key = crypto.createPublicKey({ key: publicKeyJwk || HANDOFF_PUBLIC_KEY_JWK, format: "jwk" });
    const okSig = crypto.verify(
      "sha256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      { key, dsaEncoding: "ieee-p1363" },
      b64urlToBuffer(parts[2])
    );
    if (!okSig) return null;
    const payload = JSON.parse(b64urlToBuffer(parts[1]).toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    if (!payload || payload.v !== 1) return null;
    if (payload.aud !== HANDOFF_AUD) return null;
    if (registry.normalizeEmail(payload.email) !== HANDOFF_OWNER_EMAIL) return null;
    if (typeof payload.exp !== "number" || payload.exp < now) return null;
    if (typeof payload.iat !== "number" || payload.iat > now + 60) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return reply(res, 405, { ok: false, error: "method_not_allowed" });

  const sessionSecret = process.env.DEMO_SESSION_SECRET || "";
  if (!sessionSecret) {
    console.log("[demo-handoff] NO-OP — DEMO_SESSION_SECRET is not configured; sessions cannot be minted.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }
  const ghToken = process.env.DEMO_PROVISION_GITHUB_TOKEN || "";
  if (!ghToken) {
    console.log("[demo-handoff] NO-OP — DEMO_PROVISION_GITHUB_TOKEN is not configured; the registry cannot be read.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }

  const body = await readBody(req);
  const payload = verifyHandoffToken(body.token);
  if (!payload) return reply(res, 401, { ok: false, error: "invalid_handoff" });

  const email = registry.normalizeEmail(payload.email);
  let entry = null;
  try {
    const { registry: reg } = await registry.loadRegistry();
    entry = registry.findByEmail(reg, email);
  } catch (e) {
    console.error(`[demo-handoff] registry read FAILED: ${e && e.message}`);
    return reply(res, 502, { ok: false, error: "registry_unavailable" });
  }
  if (!entry) return reply(res, 403, { ok: false, error: "not_provisioned" });
  const status = String(entry.status || "invited").toLowerCase();
  if (status === "paused") return reply(res, 403, { ok: false, error: "paused" });
  if (status === "revoked") return reply(res, 403, { ok: false, error: "revoked" });

  const session = registry.mintSession({ email: entry.email, name: entry.name || "" }, sessionSecret);
  return reply(res, 200, {
    ok: true,
    account: { name: entry.name || "", email: entry.email },
    session
  });
};

module.exports._internals = { verifyHandoffToken, HANDOFF_OWNER_EMAIL, HANDOFF_AUD, HANDOFF_PUBLIC_KEY_JWK };
