"use strict";
/* =====================================================================
   CURAVIA Demo Portal — SERVER-SIDE registry (same server-side registry fix as MEDEXEC M-1, 2026-12-11).

   The demo registry (provisioned accounts: email, name, one-time
   activation token, status, password hash) lives in a PRIVATE GitHub
   repo as JSON and is read/written ONLY by these serverless
   functions through the GitHub Contents API. It is NEVER served to
   browsers: the old public file demo/provisioning.js (guest names,
   emails and live activation tokens, fetchable by anyone at
   https://getcuravia.com/demo/provisioning.js — and from the public
   getcuravia-site repo itself) is deleted by this fix.

   Registry entry:
     { email, name, token, status, issuedAt,
       passwordHash,   // scrypt hash, set at activation; never plaintext
       activatedAt,    // set at activation
       seed }          // true only for the internal demo seed account

   Status ladder (unchanged): invited → active, with administrative
   paused / revoked. A token is consumed at activation (set to null):
   an activation link works exactly once.

   Sessions are stateless HMAC-signed tokens (DEMO_SESSION_SECRET):
   the server is the authority on every validation — /api/demo-session
   re-checks the registry status, so a paused/revoked account loses
   access at its next validation even inside a session's lifetime.

   Env (this Vercel project — getcuravia-site):
     DEMO_REGISTRY_REPO       private registry repo
                              (default DrMorgan73/curavia-demo-registry)
     DEMO_REGISTRY_PATH       registry file in that repo
                              (default demo-registry.json)
     DEMO_PROVISION_GITHUB_TOKEN
                              fine-grained GitHub token, Contents
                              read/write on the registry repo ONLY.
                              (Shared with /api/demo-provision.)
     DEMO_SESSION_SECRET      HMAC secret for session tokens.
                              Sessions cannot be minted or verified
                              without it (fail-closed).
     DEMO_SEED_PASSWORD       password for the internal seed demo
                              account (demo@curavia.example). Server
                              env only — never in the repo or the page.
                              Unset → seed sign-in disabled.
   ===================================================================== */

const crypto = require("crypto");

const REGISTRY_REPO = process.env.DEMO_REGISTRY_REPO || "DrMorgan73/curavia-demo-registry";
const REGISTRY_PATH = process.env.DEMO_REGISTRY_PATH || "demo-registry.json";
const SEED_EMAIL = "demo@curavia.example";
const SESSION_VERSION = "v1";
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function ghHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
    "User-Agent": "curavia-demo-registry"
  };
}

function registryRef(opts) {
  return {
    repo: (opts && opts.repo) || process.env.DEMO_REGISTRY_REPO || REGISTRY_REPO,
    path: (opts && opts.path) || process.env.DEMO_REGISTRY_PATH || REGISTRY_PATH,
    token: (opts && opts.token) || process.env.DEMO_PROVISION_GITHUB_TOKEN || "",
    fetchImpl: (opts && opts.fetchImpl) || fetch
  };
}

function emptyRegistry() {
  return { version: 1, accounts: [] };
}

function parseRegistry(source) {
  let data;
  try {
    data = JSON.parse(String(source || ""));
  } catch (e) {
    throw new Error("registry_parse_failed");
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.accounts)) {
    throw new Error("registry_shape_unexpected");
  }
  return data;
}

async function ghGetFile(ref) {
  const r = await ref.fetchImpl(
    `https://api.github.com/repos/${ref.repo}/contents/${ref.path}`,
    { headers: ghHeaders(ref.token) }
  );
  if (r.status === 404) return { registry: emptyRegistry(), sha: null };
  if (!r.ok) throw new Error(`github_get_${r.status}`);
  const data = await r.json();
  const source = Buffer.from(String(data.content || ""), "base64").toString("utf8");
  return { registry: parseRegistry(source), sha: data.sha };
}

async function ghPutFile(ref, sha, source, message) {
  const body = {
    message,
    content: Buffer.from(source, "utf8").toString("base64"),
    committer: { name: "DrMorgan73", email: "DrMorgan73@users.noreply.github.com" },
    author: { name: "DrMorgan73", email: "DrMorgan73@users.noreply.github.com" }
  };
  if (sha) body.sha = sha; // omitted on create (file does not exist yet)
  const r = await ref.fetchImpl(
    `https://api.github.com/repos/${ref.repo}/contents/${ref.path}`,
    { method: "PUT", headers: ghHeaders(ref.token), body: JSON.stringify(body) }
  );
  if (!r.ok) {
    const err = new Error(`github_put_${r.status}`);
    err.status = r.status;
    throw err;
  }
  const data = await r.json().catch(() => ({}));
  return (data && data.content && data.content.sha) || null;
}

/* Load the registry. Throws on GitHub errors (callers map to 502);
   a missing file reads as an empty registry (first provisioning). */
async function loadRegistry(opts) {
  const ref = registryRef(opts);
  if (!ref.token) throw new Error("registry_token_missing");
  return ghGetFile(ref);
}

/* Save the whole registry document. Returns the new sha. */
async function saveRegistry(registry, sha, message, opts) {
  const ref = registryRef(opts);
  if (!ref.token) throw new Error("registry_token_missing");
  const source = JSON.stringify(registry, null, 2) + "\n";
  return ghPutFile(ref, sha, source, message);
}

/* Read-modify-write with one retry on a sha conflict. `mutate` gets
   the registry and returns { registry, result } — the mutation must
   re-check its own idempotency from the fresh document on retry. */
async function updateRegistry(mutate, message, opts) {
  const ref = registryRef(opts);
  if (!ref.token) throw new Error("registry_token_missing");
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { registry, sha } = await ghGetFile(ref);
    const out = mutate(registry);
    if (out && out.skip) return { skipped: true, result: out.result };
    try {
      const nextSha = await ghPutFile(ref, sha, JSON.stringify(out.registry, null, 2) + "\n", message);
      return { registry: out.registry, sha: nextSha, result: out.result };
    } catch (e) {
      if ((e.status === 409 || e.status === 422) && attempt === 0) { lastErr = e; continue; }
      throw e;
    }
  }
  throw lastErr || new Error("registry_conflict");
}

function findByEmail(registry, email) {
  const e = normalizeEmail(email);
  return (registry.accounts || []).find(a => normalizeEmail(a.email) === e) || null;
}

function findByToken(registry, token) {
  const t = String(token || "");
  if (!t) return null;
  return (registry.accounts || []).find(a => a.token && a.token === t) || null;
}

/* Consumed activation tokens are remembered ONLY as a sha256 hash
   plus the account identity — enough for the activation page to
   tell a re-opened used link ("already used — sign in") from a
   link that never existed, without keeping the token itself. */
function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function findConsumed(registry, token) {
  const h = tokenHash(token);
  return (registry.consumedTokens || []).find(c => c.tokenHash === h) || null;
}

function recordConsumed(registry, token, entry) {
  if (!Array.isArray(registry.consumedTokens)) registry.consumedTokens = [];
  registry.consumedTokens.push({
    tokenHash: tokenHash(token),
    email: entry.email,
    name: entry.name || ""
  });
}

/* ---- Passwords: scrypt, never plaintext, never logged ---- */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$v1$${salt}$${key.toString("hex")}`;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 4 || parts[0] !== "scrypt" || parts[1] !== "v1") return false;
    const key = crypto.scryptSync(String(password || ""), parts[2], 64, { N: 16384, r: 8, p: 1 });
    return timingSafeEqual(key.toString("hex"), parts[3]);
  } catch (e) {
    return false;
  }
}

/* ---- Sessions: HMAC-signed, stateless, 12h ---- */

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToBuffer(s) {
  const b64 = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  return Buffer.from(b64 + pad, "base64");
}

function mintSession(identity, secret, ttlSeconds) {
  if (!secret) throw new Error("session_secret_missing");
  const payload = {
    email: normalizeEmail(identity.email),
    name: String(identity.name || ""),
    exp: Math.floor(Date.now() / 1000) + (ttlSeconds || SESSION_TTL_SECONDS)
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret).update(`${SESSION_VERSION}.${payloadB64}`).digest();
  return `${SESSION_VERSION}.${payloadB64}.${b64url(sig)}`;
}

function verifySession(token, secret) {
  try {
    if (!secret) return null;
    const parts = String(token || "").split(".");
    if (parts.length !== 3 || parts[0] !== SESSION_VERSION) return null;
    const expect = crypto.createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
    if (!timingSafeEqual(b64url(expect), parts[2])) return null;
    const payload = JSON.parse(b64urlToBuffer(parts[1]).toString("utf8"));
    if (!payload || !payload.email) return null;
    if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return { email: normalizeEmail(payload.email), name: String(payload.name || "") };
  } catch (e) {
    return null;
  }
}

function isSeedEmail(email) {
  return normalizeEmail(email) === SEED_EMAIL;
}

module.exports = {
  REGISTRY_REPO,
  REGISTRY_PATH,
  SEED_EMAIL,
  SESSION_TTL_SECONDS,
  normalizeEmail,
  timingSafeEqual,
  loadRegistry,
  saveRegistry,
  updateRegistry,
  findByEmail,
  findByToken,
  tokenHash,
  findConsumed,
  recordConsumed,
  hashPassword,
  verifyPassword,
  mintSession,
  verifySession,
  isSeedEmail
};

module.exports._internals = {
  parseRegistry,
  emptyRegistry,
  ghGetFile,
  ghPutFile,
  b64url,
  b64urlToBuffer
};
