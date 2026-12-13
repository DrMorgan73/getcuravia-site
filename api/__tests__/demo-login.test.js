"use strict";
/* /api/demo-login: server-side password check against the registry. */

const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../_registry");
const handler = require("../demo-login");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

function activeAccount(overrides) {
  const a = syntheticAccount({
    status: "active",
    token: null,
    passwordHash: registry.hashPassword("guest-password-1"),
    activatedAt: "2026-12-09T08:00:00-05:00",
    ...(overrides || {})
  });
  return a;
}

function loginReq(email, password) {
  return mockReqRes({ method: "POST", body: { email, password } });
}

test("success: active account + right password mints a session; wrong password → 401", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([activeAccount()]);
  withFetch(t, fake.fetch);

  let r = loginReq("guest-a@example.com", "guest-password-1");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.ok, true);
  assert.deepEqual(r.res.body.account, { name: "Guest A", email: "guest-a@example.com" });
  assert.match(r.res.body.session, /^v1\./);
  assert.deepEqual(registry.verifySession(r.res.body.session, TEST_ENVS.DEMO_SESSION_SECRET), {
    email: "guest-a@example.com",
    name: "Guest A"
  });

  r = loginReq("guest-a@example.com", "wrong-password");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.res.body.error, "invalid_credentials");

  r = loginReq("nobody@example.com", "guest-password-1");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.res.body.error, "invalid_credentials");
});

test("status gates: invited → not_activated; paused / revoked → 403", async (t) => {
  withEnv(t, TEST_ENVS);
  let current = null;
  withFetch(t, async (url, opts) => current.fetch(url, opts));
  for (const [over, code, status] of [
    [{ status: "invited" }, "not_activated", 403],
    [{ status: "paused", passwordHash: registry.hashPassword("guest-password-1"), token: null }, "paused", 403],
    [{ status: "revoked", passwordHash: registry.hashPassword("guest-password-1"), token: null }, "revoked", 403]
  ]) {
    current = makeFakeGithub([syntheticAccount(over)]);
    const r = loginReq("guest-a@example.com", "guest-password-1");
    await handler(r.req, r.res);
    assert.equal(r.res.statusCode, status, JSON.stringify(over));
    assert.equal(r.res.body.error, code);
  }
});

test("seed account: env password signs in; unset env disables the seed", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);

  let r = loginReq("demo@curavia.example", "Seed-Test-Password-1");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.deepEqual(r.res.body.account, { name: "Demo Reviewer", email: "demo@curavia.example" });

  r = loginReq("demo@curavia.example", "wrong-seed-password");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
});

test("seed disabled when DEMO_SEED_PASSWORD is unset", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_SEED_PASSWORD: "" });
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = loginReq("demo@curavia.example", "Seed-Test-Password-1");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
});

test("missing session secret → 503; method gate → 405", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_SESSION_SECRET: "" });
  const fake = makeFakeGithub([activeAccount()]);
  withFetch(t, fake.fetch);
  let r = loginReq("guest-a@example.com", "guest-password-1");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 503);

  const r2 = mockReqRes({ method: "GET" });
  await handler(r2.req, r2.res);
  assert.equal(r2.res.statusCode, 405);
});
