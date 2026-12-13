# CURAVIA demo registry — migration & token-rotation plan

**Weakness fixed:** the same exposure class as MEDEXEC M-1 (MEDEXEC SWOT
brief 29, Dec 9, 2026; fixed there Dec 10, 2026).
`demo/provisioning.js` was a public static file on `getcuravia.com`
(and in the public `DrMorgan73/getcuravia-site` repo, including git
history) carrying live one-time activation tokens. This branch moves
demo provisioning to a server-side registry and rotates every
exposed credential. **Nothing in this document is executed until
DrMorgan gives the word — it is the runbook for that go.**

## 1. What was exposed (structure only, no guest data)

- `demo/provisioning.js`: 8 entries (7 invited, each with a live
  one-time token; the 8th is the seed account), 4,551 bytes, fields
  `email`, `name`, one-time `token`, `status`, `issuedAt`.
  Served at `https://getcuravia.com/demo/provisioning.js` with
  HTTP 200 (verified Dec 11, 2026).
- The same file is fetchable from the public GitHub repo, and every
  past version sits in the repo's git history. Blocking the Vercel
  URL alone does NOT close the exposure.
- Worse than the file alone: the demo login was entirely
  client-side. The seed account's password was hardcoded in the
  public `demo/index.html` (and `demo/activate/index.html`), and
  every activated account's password lived in the visitor's own
  browser localStorage, compared client-side against the public
  allowlist. Anyone holding a token from the public file could
  activate in their own browser; the seed password opened the demo
  to anyone who read the page source. Status (paused / revoked)
  was enforced only in the browser.

## 2. What changed (this branch, `fix/curavia-server-side-registry`)

- **Deleted:** `demo/provisioning.js`.
- **New server-side registry:** a JSON document
  `{ version: 1, accounts: [...] }` in a PRIVATE GitHub repo
  (default `DrMorgan73/curavia-demo-registry`, file
  `demo-registry.json`), read/written ONLY by serverless functions
  via the GitHub Contents API. Passwords are scrypt hashes, never
  plaintext; sessions are HMAC-SHA256 signed, 12h TTL, re-validated
  against the registry on every check (paused/revoked kills the
  session at next validation).
- **New module:** `api/_registry.js` (scrypt hashing, HMAC sessions,
  GitHub read/write with one retry on sha conflict, consumed-token
  memory as sha256 hash + identity only).
- **New endpoints:** `api/demo-activate.js` (GET token state + POST
  one-time activation), `api/demo-login.js` (POST login; generic 401
  for unknown/wrong, 403 for invited/paused/revoked), `api/demo-session.js`
  (GET session validation), `api/demo-handoff.js` (POST; server-side
  ECDSA P-256 verify, raw r||s format).
- **Rewritten:** `api/demo-provision.js` (same external contract —
  POST + secret, same idempotency, same CURAVIA-only product gate —
  but registry-backed; post-commit registry verification replaces
  the public-URL poll),
  `api/demo-notify.js` (fresh per-request registry read; keeps the
  CURAVIA event names `activated`/`login` plus the `activation`
  legacy alias, and adds the missing `logout` event),
  `demo/index.html`, `demo/activate/index.html`, `demo/app/index.html`
  (all server round-trips; no localStorage passwords, no client-side
  allowlist, no client-side signature trust).
- **IEC Office demo admin** (separate branch in `iecincglobal-site`,
  mirroring `fix/m1-demo-admin-registry`): `api/demo-admin.js`
  reads/writes the JSON registry for CURAVIA (per-asset
  `format: "json"`; the sibling assets keep their JS format). The
  CURAVIA entry then points at `DrMorgan73/curavia-demo-registry` /
  `demo-registry.json`.
- **Tests:** `api/__tests__/*.test.js` — 45 pass, 0 fail (registry,
  provision, activate, login, session, handoff, notify, end-to-end
  provision → activate → login → session → revoke → dead,
  no-endpoint-leaks-registry, public-file-closed, plus the CURAVIA
  product gate and the `activated`/`activation` alias). Client smoke
  checks pass. Local static-server probe: `/demo/provisioning.js`
  → 404, demo pages → 200, 0 references to `provisioning.js` in
  served pages.

## 3. Pre-deploy checklist (all need DrMorgan's word)

1. **Create the private registry repo** `DrMorgan73/curavia-demo-registry`
   (private, empty). No file is needed inside it — the first
   provision (or the Office mark-nda-signed) creates
   `demo-registry.json` automatically.
2. **Re-scope the GitHub token** `DEMO_PROVISION_GITHUB_TOKEN`
   (currently fine-grained to `getcuravia-site` only) to the new
   private registry repo, Contents read-and-write. The getcuravia-site
   repo no longer needs it.
3. **Re-scope the Office token** `DEMO_ADMIN_GITHUB_TOKEN_CURAVIA`
   (currently fine-grained to `getcuravia-site` only) to the private
   registry repo, Contents read-and-write.
4. **Set Vercel env on the getcuravia-site project:**
   - `DEMO_SESSION_SECRET` — new random secret (sessions).
   - `DEMO_SEED_PASSWORD` — new seed password (the old one was
     hardcoded in the public page; unset disables the seed account).
   - Registry repo/path + re-scoped GitHub token (see
     `api/_registry.js` for the exact variable names).
   - `DEMO_PROVISION_LIVE_URL` is removed — delete it if set.
   - `DEMO_PROVISION_SECRET` is already set live (verified Dec 11,
     2026: an unauthenticated POST answers 401, not 503) — no change
     needed for the CNDA trigger. Whether the matching
     `DEMO_PROVISION_SECRET_CURAVIA` is set in the MEDEXEC app's env
     could NOT be verified from here (env values are not readable);
     confirm it before relying on the CNDA trigger.
5. **Seed the registry** with the current accounts, minus the
   compromised tokens (see §4 — tokens are rotated, not copied).
   The seed account keeps its email with the new password from (4).
   **Dec 11, 2026 approval: a fresh demo invite is approved for
   DrMorgan ONLY, to be applied to all assets with a similar
   workflow.** Seed DrMorgan's account only. The other invited
   CURAVIA guests are NOT re-issued under this approval — nothing
   is sent to them without a separate word from DrMorgan.

## 4. Token rotation (order matters)

All 7 exposed tokens are compromised (public file + public git
history + CDN/browser caches). Rotate in this order:

1. **Deploy the fix first** (§5) so the old public file is gone
   before new tokens exist — otherwise new tokens would land in
   the same public file.
2. **DrMorgan (approved Dec 11):** issue a fresh token in the
   registry and re-send the activation email from the new
   server-side flow. The old link dies with the old file; he uses
   the new email.
3. **Seed account:** re-issue the seed password (it was hardcoded
   in public HTML). Set `DEMO_SEED_PASSWORD` to the new value.
4. **Other invited guests (7 minus DrMorgan — NOT approved):** do
   NOT re-issue. Their old links die at deploy; they stay without
   access until DrMorgan approves each re-issue.
5. **Active guest(s):** re-issue on next login — their session is
   server-validated, so a registry status flip to `paused` forces
   re-authentication; send a fresh activation link (only on his
   word, per §3.5).
6. **GitHub tokens:** re-scope per §3 (2) and (3). The old
   getcuravia-site-scoped tokens lose their target the moment the
   repo stops being the store.
7. **Guest impact:** DrMorgan uses the new activation email (old
   links stop working at deploy). No guest data is lost — only
   credentials change.

## 5. Deploy verification (live, after deploy)

1. `curl -I https://getcuravia.com/demo/provisioning.js` must
   return **404**.
2. `curl https://getcuravia.com/demo/` returns 200; the page
   contains no `provisioning.js` reference.
3. Live walk: provision → activate → login → session check →
   revoke → session dead. Provision a test guest via the CNDA flow,
   activate with the emailed link, log in, confirm the demo app
   loads, flip the guest to `revoked` from the IEC Office Demo
   Control Portal, confirm the session is dead on next validation.
4. Office check: the Demo Control Portal lists CURAVIA accounts
   from the registry (list, resend, status flip, mark-nda-signed
   all work — they are covered by the demo-admin suite).
5. Suite handoff: verify a Suite handoff into the demo still
   lands (server-side ECDSA verify + registry status gate).
6. CNDA trigger: a fresh CURAVIA CNDA signing provisions an
   account and the activation email arrives (proves
   `DEMO_PROVISION_SECRET_CURAVIA` is set in the MEDEXEC app).

## 6. Rollback

- **Code rollback:** revert the deploy to the previous Vercel
  deployment (the commit before this branch). The public
  `demo/provisioning.js` returns with it — the exposure re-opens,
  so a rollback is a stopgap only, not a fix.
- **Registry rollback:** the registry is a versioned file in a
  private repo — restore any prior `demo-registry.json` commit.
  The old public file is NOT restored by a registry rollback.
- **If the deploy breaks provisioning:** pause new NDA signings,
  keep the old deployment's activation links working for guests
  already provisioned (their tokens live in the old public file
  until the new deploy lands), fix forward on the branch, redeploy.
- **Git history:** old `provisioning.js` versions remain in the
  public `getcuravia-site` repo's history even after this deploy.
  Rewriting that history is a separate decision for DrMorgan — do
  NOT rewrite history without his word. Until then, every token
  that ever appeared in the history is treated as compromised
  (see §4).

## 7. Same exposure class, other assets (NOT fixed here)

- INSNAPP (`inssnap-del/apps/web/public/demo/provisioning.js`,
  5 entries), IEC Docs (`iec-docs/public/demo/provisioning.js`,
  7 entries), plus InSnap live `provisioning.js` per the Office
  demo-admin registry. They need the same fix as separate work.
  (MEDEXEC was fixed Dec 10, 2026.)
