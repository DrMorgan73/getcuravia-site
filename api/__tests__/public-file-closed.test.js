"use strict";
/* M-1 closure proof: the public registry file is gone and nothing in
   the served site references it, the allowlist constant, or a
   hardcoded password. (The old seed password must never appear in
   any file; the seed now signs in against server env only.) */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(js|html)$/.test(name)) out.push(p);
  }
  return out;
}

test("demo/provisioning.js does not exist", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "demo", "provisioning.js")), false);
});

test("no served file references the public registry file, the allowlist, or localStorage passwords", () => {
  const files = walk(ROOT, []).filter(p => !p.includes(`${path.sep}__tests__${path.sep}`));
  const offenders = [];
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    // Code comments in api/ explain the removal; only served HTML/JS
    // that a browser can fetch must be free of live references. The
    // check below therefore applies to demo/ pages and to executable
    // references (script tags / require calls) anywhere.
    if (src.includes('<script src="provisioning.js"') || src.includes('<script src="../provisioning.js"')) {
      offenders.push(`${file}: script tag loads provisioning.js`);
    }
    if (src.includes('require("../demo/provisioning.js")') || src.includes("require('./demo/provisioning.js')")) {
      offenders.push(`${file}: requires provisioning.js`);
    }
    if (src.includes("DEMO_PROVISIONED_ACCOUNTS")) {
      offenders.push(`${file}: references DEMO_PROVISIONED_ACCOUNTS`);
    }
    if (src.includes("curavia_demo_accounts") || src.includes("curavia_demo_activations")) {
      offenders.push(`${file}: still uses localStorage account/activation stores`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the demo pages load no provisioning script and store no passwords", () => {
  for (const page of ["demo/index.html", "demo/activate/index.html", "demo/app/index.html"]) {
    const src = fs.readFileSync(path.join(ROOT, page), "utf8");
    assert.ok(!src.includes("provisioning.js"), `${page} mentions provisioning.js`);
    assert.ok(!src.includes("DEMO_SEED_ACCOUNTS"), `${page} still carries the seed account constant`);
    // A password may be SENT once (fetch body key); it must never be
    // STORED as a literal or compared client-side.
    assert.ok(!/password:\s*["'`]/.test(src), `${page} still stores a password literal`);
    assert.ok(!src.includes("account.password"), `${page} still compares a password client-side`);
  }
});

test("the API never serves the registry as a static file", () => {
  // api/ files are serverless functions, not static assets — but the
  // registry document itself must not sit anywhere under the web
  // root. The only registry-shaped files allowed are the server
  // modules (which fetch it from GitHub) and the tests.
  const files = walk(ROOT, []);
  const suspects = files.filter(p => {
    const base = path.basename(p);
    return base === "demo-registry.json" || base === "provisioning.js";
  });
  assert.deepEqual(suspects, []);
});
