"use strict";
/* /api/demo-activate: GET token state + POST one-time activation. */

const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../_registry");
const handler = require("../demo-activate");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

function getReq(token) {
  return mockReqRes({ method: "GET", url: "/api/demo-activate?token=" + encodeURIComponent(token) });
}
function postReq(body) {
  return mockReqRes({ method: "POST", body });
}

test("GET: unknown token reveals nothing; ready token returns name/email", async (t) => {
  withEnv(t, TEST_ENVS);
  const entry = syntheticAccount();
  const fake = makeFakeGithub([entry]);
  withFetch(t, fake.fetch);

  let r = getReq("tok_nope");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.deepEqual(r.res.body, { ok: true, state: "unknown" });

  r = getReq(entry.token);
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.state, "ready");
  assert.equal(r.res.body.name, "Guest A");
  assert.equal(r.res.body.email, "guest-a@example.com");
});

test("GET: paused / revoked / used states", async (t) => {
  withEnv(t, TEST_ENVS);
  let current = null;
  withFetch(t, async (url, opts) => current.fetch(url, opts));
  for (const [over, state] of [
    [{ status: "paused" }, "paused"],
    [{ status: "revoked" }, "revoked"]
  ]) {
    const entry = syntheticAccount(over);
    current = makeFakeGithub([entry]);
    const r = getReq(entry.token);
    await handler(r.req, r.res);
    assert.equal(r.res.body.state, state, JSON.stringify(over));
  }

  // A consumed link (token spent at activation) reads as "used",
  // with the account identity — never as "unknown".
  const spent = syntheticAccount({ status: "active", token: null });
  current = makeFakeGithub([spent]);
  current.store.registry.consumedTokens = [{
    tokenHash: registry.tokenHash("tok_spent"),
    email: spent.email,
    name: spent.name
  }];
  const r = getReq("tok_spent");
  await handler(r.req, r.res);
  assert.equal(r.res.body.state, "used");
  assert.equal(r.res.body.email, "guest-a@example.com");
});

test("POST: unknown token → 401; short password → 400; no session secret → 503", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([syntheticAccount()]);
  withFetch(t, fake.fetch);

  let r = postReq({ token: "tok_nope", password: "long-enough-1" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.res.body.error, "invalid_token");

  r = postReq({ token: fake.store.registry.accounts[0].token, password: "short" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 400);
  assert.equal(r.res.body.error, "password_too_short");
});

test("POST: success consumes the token, stores only a hash, mints a session; second use fails", async (t) => {
  withEnv(t, TEST_ENVS);
  const entry = syntheticAccount();
  const fake = makeFakeGithub([entry]);
  withFetch(t, fake.fetch);

  const r = postReq({ token: entry.token, password: "my-new-password-1" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.ok, true);
  assert.deepEqual(r.res.body.account, { name: "Guest A", email: "guest-a@example.com" });
  assert.match(r.res.body.session, /^v1\./);

  const saved = fake.store.registry.accounts[0];
  assert.equal(saved.status, "active");
  assert.equal(saved.token, null);
  assert.match(saved.passwordHash, /^scrypt\$v1\$/);
  assert.ok(saved.activatedAt);
  assert.equal(registry.verifyPassword("my-new-password-1", saved.passwordHash), true);
  // The stored registry document must never contain the plaintext password.
  assert.ok(!JSON.stringify(fake.store.registry).includes("my-new-password-1"));
  // The spent token is remembered only as a hash, never the token itself.
  assert.equal(fake.store.registry.consumedTokens.length, 1);
  assert.equal(fake.store.registry.consumedTokens[0].tokenHash, registry.tokenHash(entry.token));
  assert.ok(!JSON.stringify(fake.store.registry.consumedTokens).includes(entry.token));

  // The session the activation minted validates.
  assert.deepEqual(registry.verifySession(r.res.body.session, TEST_ENVS.DEMO_SESSION_SECRET), {
    email: "guest-a@example.com",
    name: "Guest A"
  });

  // Second use of the same link: the token is gone.
  const r2 = postReq({ token: entry.token, password: "another-password-1" });
  await handler(r2.req, r2.res);
  assert.equal(r2.res.statusCode, 409);
  assert.equal(r2.res.body.error, "already_used");
});

test("POST: paused / revoked → 403 with the account identity for monitoring", async (t) => {
  withEnv(t, TEST_ENVS);
  let current = null;
  withFetch(t, async (url, opts) => current.fetch(url, opts));
  for (const [status, code] of [["paused", "paused"], ["revoked", "revoked"]]) {
    const entry = syntheticAccount({ status });
    current = makeFakeGithub([entry]);
    const r = postReq({ token: entry.token, password: "long-enough-1" });
    await handler(r.req, r.res);
    assert.equal(r.res.statusCode, 403);
    assert.equal(r.res.body.error, code);
    assert.deepEqual(r.res.body.account, { name: "Guest A", email: "guest-a@example.com" });
    assert.equal(current.store.registry.accounts[0].status, status);
  }
});

test("POST: missing session secret or GitHub token → 503, nothing written", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_SESSION_SECRET: "", DEMO_PROVISION_GITHUB_TOKEN: "" });
  const fake = makeFakeGithub([syntheticAccount()]);
  withFetch(t, fake.fetch);
  const r = postReq({ token: "tok_anything", password: "long-enough-1" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 503);
  assert.equal(fake.store.puts, 0);
});
