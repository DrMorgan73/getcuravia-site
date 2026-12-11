"use strict";
/* =====================================================================
   CURAVIA Demo Portal — automatic provisioning on a website NDA
   signing (DrMorgan's order, 2026-11-04 18:50 EST, via the MEDEXEC
   app: the public website is the DEFAULT trigger; every VERIFIED
   countersigned CURAVIA NDA gets demo access provisioned and the
   activation email sent automatically).

   POST /api/demo-provision
     Headers: x-demo-provision-secret: <DEMO_PROVISION_SECRET>
     Body:    { name, email, source, product }
              (source is informational; product gates the call —
              see below)

   Called by the MEDEXEC app (POST /api/cnda/submit, after() trigger,
   and the durable provisioning sweep) AFTER a CURAVIA CNDA signing
   has been recorded — that signing record is the verification for
   this path. It is never called for another product's signings, and
   never by a browser.

   CURAVIA SIGNINGS ONLY: a call carrying a `product` field that is
   not "curavia" is refused (403 wrong_product). A caller for another
   IEC product must never be able to provision CURAVIA demo accounts
   with this endpoint.

   SERVER-SIDE REGISTRY (same fix as MEDEXEC M-1, 2026-12-11): the
   registry is a JSON document in a PRIVATE GitHub repo, read/written
   ONLY here through the GitHub Contents API (api/_registry.js). The
   old design committed guest names, emails and live activation
   tokens to the PUBLIC file demo/provisioning.js and served it to
   anyone at https://getcuravia.com/demo/provisioning.js — that file
   is deleted by this fix and nothing in this endpoint (or any
   endpoint) ever returns registry contents to a caller.

   WHAT IT DOES
   1. Idempotency by signer email (the stated rule):
        no entry            → create one (status "invited", fresh
                              one-time token), commit to the registry;
        entry "invited"     → NO duplicate: resend the SAME activation
                              link, but only because this call follows
                              a fresh completed signing;
        entry "active"      → no email (they already have access);
        entry paused/revoked → no email (administrative control wins).
      The seed account has status "active", so it follows that rule.
   2. Verifies the new entry by re-reading the registry after the
      commit, so the activation link works when the email lands, then
      sends the activation email via THIS project's Resend route
      (RESEND_API_KEY) — the approved template, subject "Your CURAVIA
      demo account is ready — activate your access", signed with the
      ORG signature (api/_signature.js — logo + CURAVIA · IEC, Inc.,
      no personal name). Sender is Resend's onboarding address until
      getcuravia.com is verified in Resend (info@getcuravia.com is
      NOT a verified sending identity — never fake it);
      DEMO_PROVISION_FROM then flips the From with no code change.

   FAIL-CLOSED, like /api/demo-notify: with DEMO_PROVISION_SECRET or
   DEMO_PROVISION_GITHUB_TOKEN unset, nothing is provisioned and
   nothing is sent — the endpoint answers 503 { error:
   "not_configured" } and logs a clearly-marked NO-OP line. It never
   fails the NDA signing itself (the caller treats every outcome as
   non-blocking; the signing is already recorded before this runs).

   Env (this Vercel project — getcuravia-site):
     DEMO_PROVISION_SECRET        shared secret the MEDEXEC app sends
     DEMO_PROVISION_GITHUB_TOKEN  fine-grained GitHub token (Contents
                                  read/write on the REGISTRY repo)
     DEMO_REGISTRY_REPO           private registry repo
                                  (default DrMorgan73/curavia-demo-registry)
     DEMO_REGISTRY_PATH           registry file (default demo-registry.json)
     RESEND_API_KEY               the sending key (to be configured)
     DEMO_PROVISION_FROM          optional sender override
   ===================================================================== */

const crypto = require("crypto");
const registry = require("./_registry");
const { SIGNATURE_TEXT, SIGNATURE_HTML } = require("./_signature");

const FROM =
  process.env.DEMO_PROVISION_FROM ||
  process.env.DEMO_NOTIFY_FROM ||
  "CURAVIA Demo Portal <onboarding@resend.dev>";
const ACTIVATION_BASE = "https://getcuravia.com/demo/activate/?token=";

function plausibleEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body) {
    try { return JSON.parse(req.body); } catch (e) { return {}; }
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

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* "2026-11-05T06:14:05-05:00" — America/New_York wall time with its UTC
   offset, matching the format of the hand-provisioned entries. */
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

/* ------------------------------------------------------------------ */
/* Activation email — the approved template, full signature            */
/* ------------------------------------------------------------------ */

function buildActivationEmail(name, email, token) {
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const link = ACTIVATION_BASE + token;
  const subject = "Your CURAVIA demo account is ready — activate your access";
  const text = [
    `Dear ${first},`,
    "",
    "Your CURAVIA demo account has been created. The demo is the CURAVIA Suite and the patient app as live HTML, showing one clinic day end to end — booking, intake, the visit, the scribe's summary, billing review — on a synthetic case only. No real patient data is used.",
    "",
    "Activate your account here:",
    link,
    "",
    "Three steps:",
    "1. Open the link.",
    "2. Set your own password — we never send passwords by email.",
    "3. Sign in at https://getcuravia.com/demo/ with this email address and your new password.",
    "",
    "The activation link is one-time: it stops working once you have set your password. If you need it reissued, or your access changed at any time, contact us at info@getcuravia.com.",
    "",
    SIGNATURE_TEXT
  ].join("\n");
  const html = [
    `<p>Dear ${escapeHtml(first)},</p>`,
    "<p>Your CURAVIA demo account has been created. The demo is the CURAVIA Suite and the patient app as live HTML, showing one clinic day end to end — booking, intake, the visit, the scribe's summary, billing review — on a synthetic case only. No real patient data is used.</p>",
    `<p>Activate your account here:<br><a href="${link}">${link}</a></p>`,
    "<p>Three steps:</p>",
    "<ol>",
    "<li>Open the link.</li>",
    "<li>Set your own password — we never send passwords by email.</li>",
    "<li>Sign in at https://getcuravia.com/demo/ with this email address and your new password.</li>",
    "</ol>",
    "<p>The activation link is one-time: it stops working once you have set your password. If you need it reissued, or your access changed at any time, contact us at info@getcuravia.com.</p>",
    SIGNATURE_HTML
  ].join("\n");
  return { subject, text, html, link };
}

async function sendActivationEmail(key, name, email, token) {
  const mail = buildActivationEmail(name, email, token);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [email], subject: mail.subject, text: mail.text, html: mail.html })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(`resend_${r.status}`);
    err.data = data;
    throw err;
  }
  return data.id || null;
}

/* ------------------------------------------------------------------ */
/* Provisioning decision                                               */
/* ------------------------------------------------------------------ */

/* Returns { entry, created } — commits a new entry when needed. The
   registry module retries once on a sha conflict, re-checking
   idempotency from the fresh document before inserting again. */
async function ensureEntry(name, email) {
  const out = await registry.updateRegistry(reg => {
    const existing = registry.findByEmail(reg, email);
    if (existing) return { registry: reg, skip: true, result: { entry: existing, created: false } };
    const entry = {
      email,
      name,
      token: crypto.randomBytes(24).toString("hex"),
      status: "invited",
      issuedAt: easternIso(new Date())
    };
    reg.accounts.push(entry);
    return { registry: reg, result: { entry, created: true } };
  }, `Demo: provision ${name} (${email}) — website NDA signing`);
  return out.result;
}

/* Post-commit verification: re-read the registry and confirm the
   entry is there, so the activation link works when the email lands.
   Best-effort — the email is sent regardless. */
async function verifyEntryLive(email, token) {
  try {
    const { registry: reg } = await registry.loadRegistry();
    const entry = registry.findByEmail(reg, email);
    return !!entry && entry.token === token;
  } catch (e) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Handler                                                             */
/* ------------------------------------------------------------------ */

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return reply(res, 405, { ok: false, error: "method_not_allowed" });

  const secret = process.env.DEMO_PROVISION_SECRET;
  if (!secret) {
    console.log("[demo-provision] NO-OP — DEMO_PROVISION_SECRET is not configured for this project; no account provisioned, no email sent.");
    return reply(res, 503, { ok: false, error: "not_configured" });
  }
  const given = req.headers && (req.headers["x-demo-provision-secret"] || req.headers["X-Demo-Provision-Secret"]);
  if (!timingSafeEqual(given || "", secret)) {
    return reply(res, 401, { ok: false, error: "unauthorized" });
  }

  const body = await readBody(req);

  /* CURAVIA signings only: a caller identifying itself as another
     product is refused before anything else happens. */
  const product = String(body.product || "").trim().toLowerCase();
  if (product && product !== "curavia") {
    console.log(`[demo-provision] refused a non-CURAVIA signing (product="${product}"); no account provisioned.`);
    return reply(res, 403, { ok: false, error: "wrong_product" });
  }

  const name = String(body.name || "").trim().slice(0, 200);
  const email = registry.normalizeEmail(body.email);
  if (!name || !plausibleEmail(email)) {
    return reply(res, 400, { ok: false, error: "invalid_signer" });
  }

  const ghToken = process.env.DEMO_PROVISION_GITHUB_TOKEN || "";
  if (!ghToken) {
    console.log(`[demo-provision] NO-OP — DEMO_PROVISION_GITHUB_TOKEN is not configured for this project; no account provisioned for a website NDA signer.`);
    return reply(res, 503, { ok: false, error: "not_configured" });
  }

  let outcome;
  try {
    outcome = await ensureEntry(name, email);
  } catch (e) {
    console.error(`[demo-provision] provisioning FAILED for a website NDA signer: ${e && e.message}`);
    return reply(res, 502, { ok: false, error: "provision_failed" });
  }

  const entry = outcome.entry;
  const status = String(entry.status || "invited").toLowerCase();

  if (!outcome.created && status !== "invited") {
    /* Idempotent no-email outcomes: already has access, or an
       administrative status (paused / revoked) controls the account. */
    const reason = status === "active" ? "already_active" : `status_${status}`;
    console.log(`[demo-provision] no email for a website NDA signer: existing account (${reason}).`);
    return reply(res, 200, { ok: true, created: false, emailed: false, reason });
  }

  if (!entry.token) {
    console.error("[demo-provision] provisioned entry carries no token; cannot email an activation link.");
    return reply(res, 500, { ok: false, error: "entry_token_missing" });
  }

  const registryConfirmed = outcome.created ? await verifyEntryLive(email, entry.token) : true;
  if (outcome.created && !registryConfirmed) {
    console.error("[demo-provision] token not yet visible in the registry after the commit; sending the activation email anyway (links do not expire).");
  }

  const key = process.env.RESEND_API_KEY || "";
  if (!key) {
    console.log(`[demo-provision] NO-OP SEND — RESEND_API_KEY is not configured for this project; account ${outcome.created ? "created" : "already invited"} but the activation email was NOT sent.`);
    return reply(res, 200, { ok: true, created: outcome.created, emailed: false, reason: "not_configured", registryConfirmed });
  }

  try {
    const id = await sendActivationEmail(key, entry.name || name, email, entry.token);
    console.log(`[demo-provision] activation email sent for a website NDA signer (created=${outcome.created}, Resend id ${id || "?"}).`);
    return reply(res, 200, {
      ok: true,
      created: outcome.created,
      resent: !outcome.created,
      emailed: true,
      registryConfirmed,
      id
    });
  } catch (e) {
    console.error(`[demo-provision] activation email FAILED for a website NDA signer: ${e && e.message}`);
    return reply(res, 200, { ok: true, created: outcome.created, emailed: false, reason: "send_failed", registryConfirmed });
  }
};

/* Exported for the node test suite; harmless in production. */
module.exports._internals = {
  buildActivationEmail,
  easternIso,
  ensureEntry,
  verifyEntryLive,
  normalizeEmail: registry.normalizeEmail
};
