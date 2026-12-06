import assert from "node:assert/strict";
import { test } from "node:test";
import { GITHUB_CSP } from "../chrome-e2e/ghLib.mjs";
import { judgeCsp, judgeLive, judgePage, parseCsp } from "./canary.mjs";

const OID = "a".repeat(40);
const page = (route) =>
  `<html><script type="application/json" data-target="react-app.embeddedData">${JSON.stringify({ payload: { codeViewLayoutRoute: route } })}</script></html>`;

test("parseCsp: directives to sorted source lists", () => {
  assert.deepEqual(parseCsp("default-src 'none'; script-src b a").get("script-src"), ["a", "b"]);
  assert.equal(parseCsp(null).size, 0);
});

test("judgeCsp: the fixture's own header is structurally fine with no drift", () => {
  const v = judgeCsp(GITHUB_CSP);
  assert.equal(v.ok, true);
  assert.deepEqual(v.drift, []);
});

test("judgeCsp: inline script, a missing header, or a changed directive are reported", () => {
  assert.equal(judgeCsp("default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'none'").ok, false);
  assert.equal(judgeCsp(null).ok, false);
  const drift = judgeCsp(GITHUB_CSP.replace("worker-src", "worker-src extra.example")).drift;
  assert.equal(drift.length, 1);
  assert.equal(drift[0].directive, "worker-src");
});

test("judgePage: the embedded data shape the extension reads", () => {
  const ok = judgePage(page({ path: "README", refInfo: { currentOid: OID, refType: "branch" } }));
  assert.equal(ok.ok, true);
  assert.equal(ok.embedded.currentOid, OID);
  assert.equal(judgePage(page({ path: "README", refInfo: { currentOid: "main" } })).ok, false);
  assert.equal(judgePage(page({ refInfo: { currentOid: OID } })).ok, false);
  assert.equal(judgePage("<html></html>").ok, false);
  assert.equal(judgePage('<script data-target="react-app.embeddedData">{</script>').ok, false);
});

test("judgePage: DOM markup observations are reported, not failures", () => {
  const html = `${page({ path: "p", refInfo: { currentOid: OID } })}<div class="react-code-lines"></div>`;
  const v = judgePage(html);
  assert.equal(v.ok, true);
  assert.equal(v.observations.reactCodeLinesInServerHtml, true);
  assert.equal(v.observations.reactFileLineInServerHtml, false);
});

test("judgeLive: a non-200 status fails even with good content", () => {
  const good = { cspHeader: GITHUB_CSP, html: page({ path: "p", refInfo: { currentOid: OID } }) };
  assert.equal(judgeLive({ status: 200, ...good }).ok, true);
  assert.equal(judgeLive({ status: 404, ...good }).ok, false);
});
