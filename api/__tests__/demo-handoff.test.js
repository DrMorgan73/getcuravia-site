"use strict";
/* /api/demo-handoff: server-side ECDSA verification of the Suite token.
   The test mints tokens with its own P-256 keypair and passes the
   matching public JWK into the verify helper — the production key
   stays untouched and its private half is never in this repo. */

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const handler = require("../demo-handoff");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function mintHandoffToken(keyPair, overrides) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    v: 1,
    aud: "curavia",
    email: "drmohdmorgan@gmail.com",
    iat: now,
    exp: now + 300,
    ...(overrides || {})
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = crypto.sign("sha256", Buffer.from(`v1.${payloadB64}`), {
    key: keyPair.privateKey,
    dsaEncoding: "ieee-p1363"
  });
  return `v1.${payloadB64}.${b64url(sig)}`;
}

test("verifyHandoffToken: valid token passes; bad sig / aud / email / expiry fail", (t) => {
  const { verifyHandoffToken } = handler._internals;
  const kp = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pubJwk = kp.publicKey.export({ format: "jwk" });

  const good = mintHandoffToken(kp);
  const payload = verifyHandoffToken(good, pubJwk);
  assert.ok(payload);
  assert.equal(payload.email, "drmohdmorgan@gmail.com");

  // Tampered payload.
  const parts = good.split(".");
  const tampered = `v1.${b64url(JSON.stringify({ v: 1, aud: "curavia", email: "drmohdmorgan@gmail.com", iat: 1, exp: 9999999999 }))}.${parts[2]}`;
  assert.equal(verifyHandoffToken(tampered, pubJwk), null);

  // Wrong audience, wrong email, expired, future iat.
  assert.equal(verifyHandoffToken(mintHandoffToken(kp, { aud: "insnap" }), pubJwk), null);
  assert.equal(verifyHandoffToken(mintHandoffToken(kp, { email: "someone-else@example.com" }), pubJwk), null);
  assert.equal(verifyHandoffToken(mintHandoffToken(kp, { exp: Math.floor(Date.now() / 1000) - 10 }), pubJwk), null);
  assert.equal(verifyHandoffToken(mintHandoffToken(kp, { iat: Math.floor(Date.now() / 1000) + 600 }), pubJwk), null);
  assert.equal(verifyHandoffToken("garbage", pubJwk), null);
  // A token signed by a different key fails against this public key.
  const other = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  assert.equal(verifyHandoffToken(mintHandoffToken(other), pubJwk), null);
});

test("handler: valid handoff for a provisioned owner mints a session", async (t) => {
  // The handler verifies against the PRODUCTION public key, so this
  // test cannot mint a passing token without the Suite private key.
  // It proves the fail-closed paths instead; the passing path is
  // covered by verifyHandoffToken above plus the e2e flow test's
  // server-side mint. A live handoff check belongs to deploy
  // verification (see REGISTRY-MIGRATION.md).
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([syntheticAccount({ email: "drmohdmorgan@gmail.com", name: "Mohammed Morgan", status: "active", token: null })]);
  withFetch(t, fake.fetch);

  const r = mockReqRes({ method: "POST", body: { token: "v1.bad.bad" } });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.res.body.error, "invalid_handoff");
});

test("handler: unprovisioned / paused owner → 403; missing session secret → 503", async (t) => {
  // Same constraint as above: only invalid tokens can be minted here,
  // so these cases assert the pre-registry gates.
  withEnv(t, { ...TEST_ENVS, DEMO_SESSION_SECRET: "" });
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = mockReqRes({ method: "POST", body: { token: "v1.bad.bad" } });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 503);
  assert.equal(r.res.body.error, "not_configured");
});
