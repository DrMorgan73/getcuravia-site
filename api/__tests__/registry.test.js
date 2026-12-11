"use strict";
/* Registry module: passwords, sessions, GitHub store. */

const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../_registry");
const { makeFakeGithub, withEnv, withFetch, TEST_ENVS, syntheticAccount } = require("./helpers");

test("hashPassword stores a scrypt hash, never the password; verify round-trips", () => {
  const hash = registry.hashPassword("correct horse battery staple");
  assert.match(hash, /^scrypt\$v1\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.ok(!hash.includes("correct horse"));
  assert.equal(registry.verifyPassword("correct horse battery staple", hash), true);
  assert.equal(registry.verifyPassword("wrong password", hash), false);
  assert.equal(registry.verifyPassword("correct horse battery staple", "garbage"), false);
  assert.equal(registry.verifyPassword("correct horse battery staple", ""), false);
});

test("sessions: mint/verify round-trips; tamper, wrong secret, expiry all fail", () => {
  const token = registry.mintSession({ email: "Guest@Example.com", name: "Guest" }, "s3cr3t");
  const id = registry.verifySession(token, "s3cr3t");
  assert.deepEqual(id, { email: "guest@example.com", name: "Guest" });
  assert.equal(registry.verifySession(token, "other-secret"), null);
  assert.equal(registry.verifySession(token.slice(0, -2) + "xx", "s3cr3t"), null);
  assert.equal(registry.verifySession("not-a-token", "s3cr3t"), null);
  assert.equal(registry.verifySession(token, ""), null);
  const expired = registry.mintSession({ email: "a@example.com", name: "A" }, "s3cr3t", -60);
  assert.equal(registry.verifySession(expired, "s3cr3t"), null);
  assert.throws(() => registry.mintSession({ email: "a@example.com" }, ""), /session_secret_missing/);
});

test("parseRegistry accepts the v1 document and rejects garbage", () => {
  const doc = registry._internals.parseRegistry(JSON.stringify({ version: 1, accounts: [syntheticAccount()] }));
  assert.equal(doc.accounts.length, 1);
  assert.throws(() => registry._internals.parseRegistry("not json"), /registry_parse_failed/);
  assert.throws(() => registry._internals.parseRegistry(JSON.stringify({ accounts: "nope" })), /registry_shape_unexpected/);
  assert.throws(() => registry._internals.parseRegistry(JSON.stringify({ version: 1 })), /registry_shape_unexpected/);
});

test("loadRegistry: missing file reads as empty; save round-trips", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub(null);
  fake.store.registry = null; // simulate a repo with no registry file yet
  withFetch(t, fake.fetch);

  const first = await registry.loadRegistry();
  assert.deepEqual(first.registry, { version: 1, accounts: [] });
  assert.equal(first.sha, null);

  await registry.saveRegistry({ version: 1, accounts: [syntheticAccount()] }, null, "seed");
  assert.equal(fake.store.registry.accounts.length, 1);
  const again = await registry.loadRegistry();
  assert.equal(again.registry.accounts.length, 1);
  assert.equal(again.registry.accounts[0].email, "guest-a@example.com");
});

test("updateRegistry retries once on a sha conflict and re-checks idempotency", async (t) => {
  withEnv(t, TEST_ENVS);
  const fake = makeFakeGithub([syntheticAccount()]);
  let puts = 0;
  const origFetch = fake.fetch;
  const conflictFetch = async (url, opts) => {
    if (String(url).includes("api.github.com") && (opts && opts.method) === "PUT" && puts === 0) {
      puts++;
      return { ok: false, status: 409, json: async () => ({ message: "conflict" }), text: async () => "conflict" };
    }
    return origFetch(url, opts);
  };
  withFetch(t, conflictFetch);
  const out = await registry.updateRegistry(reg => {
    reg.accounts.push(syntheticAccount({ email: "guest-b@example.com" }));
    return { registry: reg, result: { added: true } };
  }, "add second");
  assert.equal(out.result.added, true);
  assert.equal(puts, 1);
  assert.equal(fake.store.registry.accounts.length, 2);
});

test("findByEmail / findByToken are case-insensitive on email, exact on token", () => {
  const reg = { version: 1, accounts: [syntheticAccount({ token: "tok_abc" })] };
  assert.ok(registry.findByEmail(reg, "GUEST-A@EXAMPLE.COM"));
  assert.equal(registry.findByEmail(reg, "nobody@example.com"), null);
  assert.ok(registry.findByToken(reg, "tok_abc"));
  assert.equal(registry.findByToken(reg, "tok_wrong"), null);
  assert.equal(registry.findByToken(reg, ""), null);
});
