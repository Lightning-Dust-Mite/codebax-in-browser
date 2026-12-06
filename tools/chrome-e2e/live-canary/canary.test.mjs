import assert from "node:assert/strict";
import { test } from "node:test";
import { GITHUB_CSP } from "../ghLib.mjs";
import { EXIT, judgeCsp, judgeLive, judgePage, parseCsp, runCanary, validateCanaryUrl } from "./canary.mjs";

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

test("parseCsp: a repeated directive keeps the FIRST occurrence (CSP spec)", () => {
  assert.deepEqual(parseCsp("script-src a; script-src 'unsafe-inline'").get("script-src"), ["a"]);
});

test("validateCanaryUrl: only https://github.com/<owner>/<repo>/blob/... is allowed", () => {
  const ok = "https://github.com/octocat/Hello-World/blob/master/README";
  assert.equal(validateCanaryUrl(ok), ok);
  for (const bad of [
    "http://github.com/o/r/blob/m/f",
    "https://github.com.evil.example/o/r/blob/m/f",
    "https://evil.example/github.com/o/r/blob/m/f",
    "https://user:pw@github.com/o/r/blob/m/f",
    "https://github.com:8443/o/r/blob/m/f",
    "https://github.com/o/r/tree/m/f",
    "https://github.com/o/r/blob/m",
    "https://github.com/o/r/blob/m/../f",
    "https://github.com/o/r/blob/m/f?x=1",
    "https://github.com/o/r/blob/m/f#L1",
    "https://api.github.com/o/r/blob/m/f",
    "javascript:alert(1)",
    "not a url",
    "",
  ])
    assert.equal(validateCanaryUrl(bad), null, bad);
});

const URL_OK = "https://github.com/o/r/blob/m/f";
const goodHtml = `<script data-target="react-app.embeddedData">${JSON.stringify({ payload: { codeViewLayoutRoute: { path: "f", refInfo: { currentOid: OID } } } })}</script>`;
const resp = (status, { csp = GITHUB_CSP, html = "", location = null } = {}) => ({
  status,
  headers: { get: (n) => (n === "content-security-policy" ? csp : n === "location" ? location : null) },
  text: async () => html,
});
const run = async (fetchImpl, url = URL_OK) => {
  const written = [];
  const r = await runCanary({
    url,
    fetchImpl,
    out: "out.json",
    writeFile: (p, t) => written.push([p, JSON.parse(t)]),
    now: () => "T",
  });
  return { ...r, written };
};

test("runCanary: ok, drift, status, unreachable and refused URL each have their own exit code and always write the report", async () => {
  const ok = await run(async () => resp(200, { html: goodHtml }));
  assert.equal(ok.exitCode, EXIT.OK);
  assert.equal(ok.report.verdict, "OK");
  assert.equal(ok.written[0][1].verdict, "OK");

  const drift = await run(async () => resp(200, { html: "<html></html>" }));
  assert.equal(drift.exitCode, EXIT.DRIFT);
  assert.equal(drift.report.verdict, "DRIFT");

  const limited = await run(async () => resp(429));
  assert.equal(limited.exitCode, EXIT.HTTP_STATUS);
  assert.equal(limited.report.statusOk, false);
  assert.equal(limited.report.status, 429);

  const server = await run(async () => resp(503));
  assert.equal(server.exitCode, EXIT.HTTP_STATUS);

  const redirect = await run(async () => resp(302, { location: "https://evil.example/" }));
  assert.equal(redirect.exitCode, EXIT.HTTP_STATUS);
  assert.equal(redirect.report.location, "https://evil.example/");

  const down = await run(async () => {
    throw new Error("getaddrinfo ENOTFOUND");
  });
  assert.equal(down.exitCode, EXIT.UNREACHABLE);
  assert.equal(down.written[0][1].verdict, "UNREACHABLE");

  const refused = await run(async () => assert.fail("must not fetch"), "https://evil.example/o/r/blob/m/f");
  assert.equal(refused.exitCode, EXIT.BAD_URL);
  assert.equal(refused.written[0][1].verdict, "BAD_URL");
});

test("runCanary: fetch is asked not to follow redirects, and nothing is written without an out path", async () => {
  let seen;
  const r = await runCanary({
    url: URL_OK,
    fetchImpl: async (u, init) => {
      seen = [u, init.redirect];
      return resp(200, { html: goodHtml });
    },
    now: () => "T",
  });
  assert.deepEqual(seen, [URL_OK, "manual"]);
  assert.equal(r.exitCode, EXIT.OK);
});
