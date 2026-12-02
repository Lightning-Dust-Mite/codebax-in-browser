// CIB-26 real-network smoke of the MV3 service worker's fetches (NOT the full handler): does an extension service worker reach
// api.github.com and codeload.github.com with the requests githubApi.ts / fetcher.ts make, with and without host_permissions?
// usage: node run_sw_smoke.mjs <built extension dir (.output/chrome-mv3)> <out.json>   (PLAYWRIGHT_BROWSERS_PATH as for V1/V2)
// Anonymous, credential-free GETs of one small public repository; at most 6 API calls and one tarball header read per variant.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const [src, outFile] = process.argv.slice(2);
if (!src || !outFile) {
  console.error("usage: run_sw_smoke.mjs <ext dir> <out.json>");
  process.exit(2);
}
const OWNER = "pallets";
const REPO = "click";
const variants = [
  { name: "no-host-permissions", patch: (m) => m },
  {
    name: "host-permissions",
    patch: (m) => ({ ...m, host_permissions: ["https://api.github.com/*", "https://codeload.github.com/*"] }),
  },
];

// Runs inside the service worker; mirrors the requests of githubApi.ts and fetcher.ts.
async function probe({ owner, repo }) {
  const opts = { method: "GET", credentials: "omit", redirect: "follow", referrerPolicy: "no-referrer" };
  const one = async (label, url, headers) => {
    try {
      const res = await fetch(url, { ...opts, ...(headers ? { headers } : {}) });
      const json = label === "tarball" ? null : await res.json().catch(() => null);
      if (label === "tarball") void res.body?.cancel();
      return {
        label,
        ok: res.ok,
        status: res.status,
        finalHost: new URL(res.url).hostname,
        remaining: res.headers.get("x-ratelimit-remaining"),
        gzipMagic: null,
        json: json && typeof json === "object" ? { id: json.id, sha: json.sha, isArray: Array.isArray(json), length: Array.isArray(json) ? json.length : undefined } : null,
      };
    } catch (e) {
      return { label, error: String(e && e.name), message: String(e && e.message).slice(0, 80) };
    }
  };
  const accept = { Accept: "application/vnd.github+json" };
  const repoRes = await one("repoId", `https://api.github.com/repos/${owner}/${repo}`, accept);
  const heads = await one("matchingHeads", `https://api.github.com/repos/${owner}/${repo}/git/matching-refs/heads/main?per_page=100`, accept);
  const missing = await one("notFound", `https://api.github.com/repos/${owner}/${repo}/git/commits/${"0".repeat(40)}`, accept);
  const byId = repoRes.json?.id ? await one("byIdCommitsEndpoint", `https://api.github.com/repositories/${repoRes.json.id}/git/matching-refs/heads/main?per_page=100`, accept) : null;
  const tarball = await one("tarball", `https://codeload.github.com/${owner}/${repo}/tar.gz/${"0".repeat(40)}`);
  return [repoRes, heads, missing, byId, tarball].filter(Boolean);
}

const results = [];
for (const v of variants) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-swsmoke-ext-"));
  fs.cpSync(src, dir, { recursive: true });
  const mp = path.join(dir, "manifest.json");
  fs.writeFileSync(mp, JSON.stringify(v.patch(JSON.parse(fs.readFileSync(mp, "utf8"))), null, 2));
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-swsmoke-prof-"));
  const ctx = await chromium.launchPersistentContext(prof, {
    headless: false,
    args: ["--headless=new", `--disable-extensions-except=${dir}`, `--load-extension=${dir}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch"],
  });
  try {
    let sw = ctx.serviceWorkers()[0];
    if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 20000 });
    const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
    const probes = await sw.evaluate(probe, { owner: OWNER, repo: REPO });
    results.push({ variant: v.name, hostPermissions: manifest.host_permissions ?? [], probes });
  } catch (e) {
    results.push({ variant: v.name, error: String(e).slice(0, 200) });
  } finally {
    await ctx.close();
  }
}
const out = { when: new Date().toISOString(), chromium: chromium.name(), version: (await chromium.launch({ headless: true }).then(async (b) => { const v = b.version(); await b.close(); return v; })), target: `${OWNER}/${REPO}`, results };
fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(results.map((r) => ({ variant: r.variant, error: r.error, probes: r.probes?.map((p) => `${p.label}:${p.status ?? p.error}`) })), null, 1));
