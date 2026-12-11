"use strict";
/* /api/demo-notify: identity from the registry, never the client. */

const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../demo-notify");
const { makeFakeGithub, mockReqRes, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

function notifyReq(body) {
  return mockReqRes({ method: "POST", body });
}

test("login event for a provisioned account emails DrMorgan with the registry name", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_ACTIVITY_SECRET: "test-activity-secret" });
  const fake = makeFakeGithub([syntheticAccount({ status: "active" })]);
  withFetch(t, fake.fetch);

  const r = notifyReq({ event: "login", email: "guest-a@example.com", name: "SPOOFED NAME", detail: "" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.sent, true);
  assert.equal(fake.sent.length, 1);
  assert.ok(fake.sent[0].subject.includes("Guest A"));
  assert.ok(!fake.sent[0].subject.includes("SPOOFED"));
  assert.equal(fake.forwarded.length, 1);
  assert.equal(fake.forwarded[0].name, "Guest A");
  assert.equal(fake.forwarded[0].event, "login");
});

test("login event for an unprovisioned email → 403, no email, but the event still forwards flagged unverified", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_ACTIVITY_SECRET: "test-activity-secret" });
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);

  const r = notifyReq({ event: "login", email: "stranger@example.com", name: "Stranger", detail: "" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 403);
  assert.equal(r.res.body.error, "not_provisioned");
  assert.equal(fake.sent.length, 0);
  assert.equal(fake.forwarded.length, 1);
  assert.match(fake.forwarded[0].detail, /identity unverified/);
});

test("seed account login: accepted, silent, never emails", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([]);
  withFetch(t, fake.fetch);
  const r = notifyReq({ event: "login", email: "demo@curavia.example", name: "Demo Reviewer", detail: "" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.sent, false);
  assert.equal(r.res.body.reason, "seed_silent");
  assert.equal(fake.sent.length, 0);
});

test("monitoring-only events never email; unknown events → 400; method → 405", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_ACTIVITY_SECRET: "test-activity-secret" });
  const fake = makeFakeGithub([syntheticAccount({ status: "active" })]);
  withFetch(t, fake.fetch);

  let r = notifyReq({ event: "step_view", email: "guest-a@example.com", name: "Guest A", detail: "step_1" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.body.ok, true);
  assert.equal(fake.sent.length, 0);
  assert.equal(fake.forwarded.length, 1);

  r = notifyReq({ event: "bogus_event", email: "guest-a@example.com" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 400);

  r = mockReqRes({ method: "GET" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 405);
});

test("registry outage: monitoring still forwards flagged unverified; email events 403", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_ACTIVITY_SECRET: "test-activity-secret" });
  const failingFetch = async (url) => {
    if (String(url).includes("api.github.com")) {
      return { ok: false, status: 500, json: async () => ({}), text: async () => "boom" };
    }
    if (String(url).includes("iecincglobal.com")) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "{}" };
  };
  withFetch(t, failingFetch);

  let r = notifyReq({ event: "login_failed", email: "guest-a@example.com", name: "Guest A", detail: "wrong password" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 200); // monitoring-only path stays up

  r = notifyReq({ event: "login", email: "guest-a@example.com", name: "Guest A", detail: "" });
  await handler(r.req, r.res);
  assert.equal(r.res.statusCode, 403);
});

test("activated event emails DrMorgan; legacy 'activation' alias does the same", async (t) => {
  withEnv(t, { ...TEST_ENVS, DEMO_ACTIVITY_SECRET: "test-activity-secret" });
  const fake = makeFakeGithub([syntheticAccount({ status: "active" })]);
  withFetch(t, fake.fetch);
  for (const event of ["activated", "activation"]) {
    const r = notifyReq({ event, email: "guest-a@example.com", name: "SPOOFED NAME", detail: "" });
    await handler(r.req, r.res);
    assert.equal(r.res.statusCode, 200);
    assert.equal(r.res.body.sent, true);
  }
  assert.equal(fake.sent.length, 2);
  assert.ok(fake.sent.every(m => m.subject.includes("Guest A")));
  assert.ok(fake.sent.every(m => !m.subject.includes("SPOOFED")));
});
