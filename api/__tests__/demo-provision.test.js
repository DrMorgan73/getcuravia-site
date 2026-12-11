"use strict";
/* /api/demo-provision: same contract as before, registry-backed. */

const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../demo-provision");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

function provisionReq(body, secret) {
  return mockReqRes({
    method: "POST",
    headers: { "x-demo-provision-secret": secret === undefined ? TEST_ENVS.DEMO_PROVISION_SECRET : secret },
    body: body || { name: "Guest A", email: "guest-a@example.com", source: "website-nda" }
  });
}

test("method, secret, and body gates", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);

  let r = mockReqRes({ method: "GET" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 405);

  r = provisionReq(undefined, "wrong-secret");
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.res.body.error, "unauthorized");

  r = provisionReq({ name: "Guest A", email: "not-an-email" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 400);
  assert.equal(r.res.body.error, "invalid_signer");

  r = provisionReq({ name: "", email: "guest-a@example.com" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 400);
});

test("missing DEMO_PROVISION_SECRET or GitHub token → 503, nothing written", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_PROVISION_SECRET: "", DEMO_PROVISION_GITHUB_TOKEN: "" });
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = provisionReq();
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 503);
  assert.equal(fake.store.puts, 0);
});

test("new signer: registry entry created, activation email sent, response leaks nothing", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);

  const r = provisionReq();
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.ok, true);
  assert.equal(r.res.body.created, true);
  assert.equal(r.res.body.emailed, true);
  assert.equal(r.res.body.registryConfirmed, true);
  assert.ok(r.res.body.id);

  const entry = fake.store.registry.accounts[0];
  assert.equal(entry.email, "guest-a@example.com");
  assert.equal(entry.name, "Guest A");
  assert.equal(entry.status, "invited");
  assert.match(entry.token, /^[0-9a-f]{48}$/);

  assert.equal(fake.sent.length, 1);
  assert.deepEqual(fake.sent[0].to, ["guest-a@example.com"]);
  assert.match(fake.sent[0].subject, /demo account is ready/);
  assert.ok(fake.sent[0].text.includes("https://getcuravia.com/demo/activate/?token=" + entry.token));

  // The response must never carry the token or any registry content.
  assert.ok(!JSON.stringify(r.res.body).includes(entry.token));
  assert.ok(!JSON.stringify(r.res.body).includes("guest-a@example.com"));
});

test("idempotency: invited re-signing resends the SAME link, no duplicate entry", async (t) => {
  withEnv(t, TEST_ENVS);
  const existing = syntheticAccount();
  const fake = makeFakeGithub([existing]);
  withFetch(t, fake.fetch);

  const r = provisionReq();
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.created, false);
  assert.equal(r.res.body.resent, true);
  assert.equal(r.res.body.emailed, true);
  assert.equal(fake.store.registry.accounts.length, 1);
  assert.equal(fake.store.puts, 0); // no write on resend
  assert.ok(fake.sent[0].text.includes(existing.token));
});

test("active / paused / revoked: no email, no duplicate", async (t) => {
  withEnv(t, TEST_ENVS);
  let current = null;
  withFetch(t, async (url, opts) => current.fetch(url, opts));
  for (const [status, reason] of [["active", "already_active"], ["paused", "status_paused"], ["revoked", "status_revoked"]]) {
    current = makeFakeGithub([syntheticAccount({ status })]);
    const r = provisionReq();
    await handler(r.req, r.res);
    assert.equal(r.res.statusCode, 200);
    assert.equal(r.res.body.created, false);
    assert.equal(r.res.body.emailed, false);
    assert.equal(r.res.body.reason, reason);
    assert.equal(current.sent.length, 0);
    assert.equal(current.store.registry.accounts.length, 1);
  }
});

test("no Resend key: account still created, emailed:false, never a rollback", async (t) => {
  withEnv(t, { ...TEST_ENVS, RESEND_API_KEY: "" });
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = provisionReq();
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.created, true);
  assert.equal(r.res.body.emailed, false);
  assert.equal(r.res.body.reason, "not_configured");
  assert.equal(fake.store.registry.accounts.length, 1);
});

test("activation email template is unchanged (subject, steps, no password by email)", () => {
  const mail = handler._internals.buildActivationEmail("Guest A", "guest-a@example.com", "tok_test");
  assert.equal(mail.subject, "Your CURAVIA demo account is ready — activate your access");
  assert.ok(mail.text.includes("we never send passwords by email"));
  assert.ok(mail.link === "https://getcuravia.com/demo/activate/?token=tok_test");
  assert.ok(mail.html.includes("tok_test"));
});

test("CURAVIA signings only: a non-curavia product is refused, nothing written", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = provisionReq({ name: "Guest A", email: "guest-a@example.com", product: "medexec" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 403);
  assert.equal(r.res.body.error, "wrong_product");
  assert.equal(fake.store.registry.accounts.length, 0);
  assert.equal(fake.sent.length, 0);
});

test("product curavia provisions normally", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = provisionReq({ name: "Guest A", email: "guest-a@example.com", product: "curavia" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.created, true);
  assert.equal(r.res.body.emailed, true);
});
