"use strict";
/* /api/demo-session: HMAC verify + registry status re-check. */

const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../_registry");
const handler = require("../demo-session");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

function sessionReq(token) {
  return mockReqRes({
    method: "GET",
    headers: token ? { authorization: "Bearer " + token } : {}
  });
}

test("valid session for an active account → identity; no registry content leaks", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([syntheticAccount({
    status: "active",
    token: null,
    passwordHash: registry.hashPassword("guest-password-1")
  })]);
  withFetch(t, fake.fetch);

  const token = registry.mintSession({ email: "guest-a@example.com", name: "Guest A" }, TEST_ENVS.DEMO_SESSION_SECRET);
  const r = sessionReq(token);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.deepEqual(r.res.body, { ok: true, account: { name: "Guest A", email: "guest-a@example.com" } });
});

test("tampered / expired / missing token → 401", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);

  const token = registry.mintSession({ email: "guest-a@example.com", name: "Guest A" }, TEST_ENVS.DEMO_SESSION_SECRET);
  let r = sessionReq(token.slice(0, -2) + "xx");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);

  const expired = registry.mintSession({ email: "guest-a@example.com", name: "Guest A" }, TEST_ENVS.DEMO_SESSION_SECRET, -60);
  r = sessionReq(expired);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);

  r = sessionReq(null);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);

  const wrongSecret = registry.mintSession({ email: "guest-a@example.com", name: "Guest A" }, "another-secret");
  r = sessionReq(wrongSecret);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
});

test("revoked / paused / unprovisioned account → 401 even with a valid signature", async (t) => {
  withEnv(t, TEST_ENVS);
  let current = null;
  withFetch(t, async (url, opts) => current.fetch(url, opts));
  for (const over of [
    { status: "paused", token: null, passwordHash: "x" },
    { status: "revoked", token: null, passwordHash: "x" },
    { status: "invited", token: null }
  ]) {
    current = makeFakeGithub([syntheticAccount(over)]);
    const token = registry.mintSession({ email: "guest-a@example.com", name: "Guest A" }, TEST_ENVS.DEMO_SESSION_SECRET);
    const r = sessionReq(token);
    await handler(r.req, r.res);
    assert.equal(r.res.statusCode, 401, JSON.stringify(over));
  }

  // No registry row at all (account deleted) → 401.
  current = makeFakeGithub([]);
  const token = registry.mintSession({ email: "guest-a@example.com", name: "Guest A" }, TEST_ENVS.DEMO_SESSION_SECRET);
  const r = sessionReq(token);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
});

test("seed session validates without a registry row", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const token = registry.mintSession({ email: "demo@curavia.example", name: "Demo Reviewer" }, TEST_ENVS.DEMO_SESSION_SECRET);
  const r = sessionReq(token);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.deepEqual(r.res.body.account, { name: "Demo Reviewer", email: "demo@curavia.example" });
});
