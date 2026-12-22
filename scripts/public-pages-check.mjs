#!/usr/bin/env node
"use strict";
/* CURAVIA public site guard (DrMorgan Dec 13 2026, CURA6 website standard):
   short equal pages, no repeated paragraphs, no public fees, no pilot
   clinic named, every button/link wired, eye+forgot+passkey on sign-in. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGES = ["index.html","platform.html","cura6.html","how-it-works.html","pricing.html","about.html","contact.html","signin.html","forgot.html","portal.html","monitoring.html","privacy.html","program-5c81adc4.html"];
let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) pass++; else { fail++; console.log("FAIL: " + name); } };
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const mainOf = (h) => h.match(/<main[^>]*>([\s\S]*)<\/main>/)?.[1] ?? "";
const textOf = (h) => h.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const seen = new Map();
for (const page of PAGES) {
  const html = read(page);
  const main = mainOf(html);
  check(`${page} short main (<6000 chars)`, page==="index.html" || textOf(main).length < 6000);
  check(`${page} <=3 h2`, page==="index.html" || (main.match(/<h2[\s>]/g)?.length ?? 0) <= 3);
  check(`${page} no href=#`, !html.includes('href="#"') && !html.includes("javascript:void"));
  check(`${page} no pilot clinic`, !/Boston Pain|\bBPC\b/.test(html));
  check(`${page} no public fees`, !/\$\s?(15|20|25|50)\b/.test(textOf(html)));
  for (const nav of ["/platform.html","/cura6.html","/how-it-works.html","/pricing.html","/about.html","/contact.html","/signin.html"])
    check(`${page} nav ${nav}`, page==="index.html" || html.includes(`href="${nav}"`));
  check(`${page} IEC footer`, page==="index.html" ? html.includes("International Empire Consultants, Inc.") : html.includes("Developed by IEC, Inc."));
  for (const m of html.matchAll(/href="(\/[^"]*)"/g)) {
    const [p, anchor] = m[1].split("#");
    const file = p === "/" ? "index.html" : p.slice(1);
    const target = file.endsWith("/") ? file + "index.html" : file;
    check(`${page} -> ${m[1]} resolves`, fs.existsSync(path.join(ROOT, target)));
    if (anchor && fs.existsSync(path.join(ROOT, target)))
      check(`${page} -> ${m[1]} anchor`, read(target).includes(`id="${anchor}"`));
  }
  for (const m of html.matchAll(/<button([^>]*)>/g)) {
    const attrs = m[1];
    const id = attrs.match(/id="([^"]+)"/)?.[1];
    const wired = /type="submit"/.test(attrs) || /pw-eye|nav-toggle|data-lang|brand-prompt/.test(attrs) ||
      (id !== undefined && html.includes(`"${id}"`));
    check(`${page} button wired ${attrs.trim().slice(0, 60)}`, wired);
  }
  for (const m of main.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)) {
    const txt = textOf(m[1]);
    if (txt.length > 70) seen.set(txt, [...(seen.get(txt) ?? []), page]);
  }
}
for (const [txt, pages] of seen)
  check(`no repeated paragraph: ${txt.slice(0, 60)}`, new Set(pages).size === 1);

/* Credentials standard on sign-in + demo credential screens. */
const signin = read("signin.html");
check("signin eye", signin.includes('class="pw-eye"') && signin.includes("password-eye.js"));
check("signin forgot", signin.includes('href="/forgot.html"'));
check("signin passkey wired to staff API", signin.includes("passkey-btn") && signin.includes("CuraviaPasskey.login"));
check("forgot posts to staff API", read("forgot.html").includes("/v1/staff/auth/password/forgot"));
for (const demo of ["demo/index.html", "demo/activate/index.html"]) {
  const html = read(demo);
  const pw = (html.match(/type="password"/g) ?? []).length;
  const eyes = (html.match(/class="pw-eye"/g) ?? []).length;
  check(`${demo} eye on every password field (${eyes}/${pw})`, pw > 0 && eyes >= pw);
  check(`${demo} forgot link`, /Forgot your password/.test(html));
  check(`${demo} no href=#`, !html.includes('href="#"'));
}
/* Honest holds + gated pricing facts live on their pages. */
check("cura6 dual track", /inside the CURAVIA Suite/.test(read("cura6.html")) && /IEC MSO call center/.test(read("cura6.html")));
check("CCM R-9 hold", read("cura6.html").includes("R-9"));
check("RPM R-10 hold", read("cura6.html").includes("R-10"));
check("pricing gated signup+CNDA", /after signup and CNDA/.test(read("pricing.html")));
check("EHR manual+interface honest", /Manual — live today/.test(read("how-it-works.html")) && /where connected/.test(read("how-it-works.html")));
for (const page of PAGES) {
  check(`${page} CURAVIA logo header`, page==="index.html" ? read(page).includes("site-brand") : read(page).includes('src="/assets/curavia-logo.png"'));
  check(`${page} IEC small footer logo`, page==="index.html" || read(page).includes('src="/assets/iec-logo.png"'));
}
check("brand css original identity", /Newsreader/.test(read("site.css")) && /--hero:#073f47/.test(read("site.css")) && /--gold:#d6a93e/.test(read("site.css")));
check("synthetic labeled", /synthetic/i.test(read("contact.html")) && /synthetic/i.test(read("signin.html")));

const idx=read("index.html");
for (const m of ["Your front desk already has enough to do.","Watch the film","Practice overview","Explore the platform","Brand guide","Roadmap","Founder","Principles","Request a demo","Admin","curavia-promo.mp4","/contact.html#request","monitoring.html","portal.html"])
  check(`exact original homepage: ${m}`, idx.includes(m));
console.log(`public-pages-check: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
