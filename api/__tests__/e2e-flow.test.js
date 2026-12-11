"use strict";
/* End-to-end: NDA signing → provision → activate → login → session,
   then revoke → session dead. The legitimate circuit, server-side. */

const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../_registry");
const provision = require("../demo-provision");
const activate = require("../demo-activate");
const login = require("../demo-login");
const session = require("../demo-session");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS } = require("./helpers");

test("full circuit: provision → activate → login → session validates → revoke → session dead", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);

  // 1. The CURAVIA app provisions after a recorded NDA signing.
  let r = mockReqRes({
    method: "POST",
    headers: { "x-demo-provision-secret": TEST_ENVS.DEMO_PROVISION_SECRET },
    body: { name: "E2E Guest", email: "e2e-guest@example.com", source: "website-nda" }
  });
  await provision(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.created, true);
  assert.equal(r.res.body.emailed, true);
  assert.equal(fake.sent.length, 1);
  const token = fake.store.registry.accounts[0].token;
  assert.match(token, /^[0-9a-f]{48}$/);

  // 2. The guest opens the activation link: the page sees "ready".
  r = mockReqRes({ method: "GET", url: "/api/demo-activate?token=" + token });
  await activate(r.req, r.res);
  assert.equal(r.res.body.state, "ready");
  assert.equal(r.res.body.email, "e2e-guest@example.com");

  // 3. The guest sets a password; the link dies on use.
  r = mockReqRes({ method: "POST", body: { token, password: "e2e-password-1" } });
  await activate(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.ok, true);

  // 4. Login with the new password mints a session; the session validates.
  r = mockReqRes({ method: "POST", body: { email: "e2e-guest@example.com", password: "e2e-password-1" } });
  await login(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  const sessionToken = r.res.body.session;

  r = mockReqRes({ method: "GET", headers: { authorization: "Bearer " + sessionToken } });
  await session(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.account.email, "e2e-guest@example.com");

  // 5. A second provision call for the same signer: already active, no email.
  r = mockReqRes({
    method: "POST",
    headers: { "x-demo-provision-secret": TEST_ENVS.DEMO_PROVISION_SECRET },
    body: { name: "E2E Guest", email: "e2e-guest@example.com", source: "website-nda" }
  });
  await provision(r.req, r.res);
  assert.equal(r.res.body.emailed, false);
  assert.equal(r.res.body.reason, "already_active");
  assert.equal(fake.sent.length, 1);

  // 6. The Office revokes the account (registry status flip, as the
  //    Desk admin does): the live session stops validating at once,
  //    and login is refused — even though the signature is still good.
  fake.store.registry.accounts[0].status = "revoked";
  r = mockReqRes({ method: "GET", headers: { authorization: "Bearer " + sessionToken } });
  await session(r.req, r.res);
  assert.equal(r.res.statusCode, 401);

  r = mockReqRes({ method: "POST", body: { email: "e2e-guest@example.com", password: "e2e-password-1" } });
  await login(r.req, r.res);
  assert.equal(r.res.statusCode, 403);
  assert.equal(r.res.body.error, "revoked");
});

test("no endpoint ever returns registry contents", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const bodies = [];

  let r = mockReqRes({
    method: "POST",
    headers: { "x-demo-provision-secret": TEST_ENVS.DEMO_PROVISION_SECRET },
    body: { name: "Leak Check", email: "leak-check@example.com", source: "website-nda" }
  });
  await provision(r.req, r.res);
  bodies.push(JSON.stringify(r.res.body));
  const token = fake.store.registry.accounts[0].token;

  r = mockReqRes({ method: "GET", url: "/api/demo-activate?token=" + token });
  await activate(r.req, r.res);
  bodies.push(JSON.stringify(r.res.body));

  r = mockReqRes({ method: "POST", body: { token, password: "leak-password-1" } });
  await activate(r.req, r.res);
  bodies.push(JSON.stringify(r.res.body));

  r = mockReqRes({ method: "POST", body: { email: "leak-check@example.com", password: "leak-password-1" } });
  await login(r.req, r.res);
  bodies.push(JSON.stringify(r.res.body));
  const sessionToken = r.res.body.session;

  r = mockReqRes({ method: "GET", headers: { authorization: "Bearer " + sessionToken } });
  await session(r.req, r.res);
  bodies.push(JSON.stringify(r.res.body));

  for (const b of bodies) {
    assert.ok(!b.includes(token), "activation token leaked in a response");
    assert.ok(!b.includes("leak-password-1"), "password leaked in a response");
    assert.ok(!b.includes("DEMO_PROVISIONED"), "registry internals leaked");
  }
});
