// @vitest-environment happy-dom
// CIB-44: GitHub adapter regression matrix. One place that pins, against the saved DOM fixtures (tests/fixtures/github, see its README
// for which are CAPTURED from github.com and which are hand-written approximations), what the adapter does for every URL shape the
// acceptance names (permalink, branch, raw, other views), a soft-navigation sequence, a wrong-commit page and an unknown DOM.
// Fixtures are regression aids only: they never substitute for the live evidence (tools/chrome-e2e/live-canary/adapterRun.mjs).
import { describe, expect, it } from "vitest";
import { loadFixture, PLANTED_SHA, textNodeWith } from "../tests/github-fixtures";
import { isCodeRegionTarget, mainRegion } from "./githubDom";
import { hitTestCaret } from "./lazy/domHit";
import { readPageHint } from "./lazy/pageHint";
import { parseGithubUrl } from "./route";
import { type NavigationEventLike, type NavigationLike, routeKey, watchRoute } from "./routeWatch";

const SHA = "3541888878c4d303a8bc2ad61815f4e048f55a5d";
const OTHER_SHA = "abcdef0123456789abcdef0123456789abcdef01";
const PERMALINK = `https://github.com/sindresorhus/ky/blob/${SHA}/source/core/constants.ts`;
const BRANCH = "https://github.com/sindresorhus/ky/blob/main/source/core/constants.ts";

describe("URL shapes: only a blob view is a route", () => {
  it("permalink carries the claimed sha and path; branch carries none", () => {
    expect(parseGithubUrl(PERMALINK)).toMatchObject({ sha: SHA, path: "source/core/constants.ts" });
    const b = parseGithubUrl(BRANCH);
    expect(b?.sha).toBeUndefined();
    expect(b?.refAndPath).toBe("main/source/core/constants.ts");
  });
  it.each([
    ["raw", `https://github.com/sindresorhus/ky/raw/${SHA}/source/core/constants.ts`],
    ["raw host", `https://raw.githubusercontent.com/sindresorhus/ky/${SHA}/source/core/constants.ts`],
    ["blame", `https://github.com/sindresorhus/ky/blame/${SHA}/source/core/constants.ts`],
    ["tree", "https://github.com/sindresorhus/ky/tree/main/source"],
    ["commit", `https://github.com/sindresorhus/ky/commit/${SHA}`],
    ["PR files", "https://github.com/octocat/Hello-World/pull/1/files"],
    ["repo home", "https://github.com/sindresorhus/ky"],
    ["http", PERMALINK.replace("https:", "http:")],
    ["lookalike host", PERMALINK.replace("github.com", "github.com.evil.test")],
    ["gist host", PERMALINK.replace("github.com", "gist.github.com")],
  ])("%s is no route (the bootstrap stays dormant)", (_n, href) => {
    expect(parseGithubUrl(href)).toBeNull();
  });
});

describe("soft navigation sequence across view kinds", () => {
  function fakeNav() {
    const ls = new Set<(e: NavigationEventLike) => void>();
    const nav: NavigationLike = {
      addEventListener: (_t, l) => void ls.add(l),
      removeEventListener: (_t, l) => void ls.delete(l),
    };
    return { nav, fire: (e: NavigationEventLike = { isTrusted: true }) => [...ls].forEach((l) => void l(e)), ls };
  }
  it("reports permalink -> PR files -> raw -> branch -> other commit, ignoring fragments and synthetic events", () => {
    const { nav, fire, ls } = fakeNav();
    let href = PERMALINK;
    const seen: (string | null)[] = [];
    const stop = watchRoute(
      nav,
      () => href,
      (r) => seen.push(routeKey(r)),
    );
    for (const next of [
      `${PERMALINK}#L10`, // same file, scrolled: not a route change
      "https://github.com/octocat/Hello-World/pull/1/files",
      `https://github.com/sindresorhus/ky/raw/${SHA}/source/core/constants.ts`, // still no route: no new report
      BRANCH,
      PERMALINK.replace(SHA, OTHER_SHA), // same path, other commit: a new route
    ]) {
      href = next;
      fire();
    }
    href = BRANCH;
    fire({ isTrusted: false }); // a page script cannot drive the watcher
    expect(seen).toEqual([
      `sindresorhus/ky/${SHA}/source/core/constants.ts`,
      null,
      "sindresorhus/ky/main/source/core/constants.ts",
      `sindresorhus/ky/${OTHER_SHA}/source/core/constants.ts`,
    ]);
    stop();
    expect(ls.size).toBe(0);
  });
});

describe("wrong-commit rejection (the page hint can only refuse)", () => {
  const withPayload = (route: unknown): Document => {
    const d = loadFixture("blob-python.html");
    const s = d.createElement("script");
    s.setAttribute("type", "application/json");
    s.setAttribute("data-target", "react-app.embeddedData");
    s.textContent = JSON.stringify({ payload: { codeViewLayoutRoute: route } });
    d.body.append(s);
    return d;
  };
  it("a permalink page whose payload shows another commit gives no hint", () => {
    const d = withPayload({ path: "source/core/constants.ts", refInfo: { currentOid: OTHER_SHA, name: OTHER_SHA } });
    expect(readPageHint(d, PERMALINK)).toBeNull();
  });
  it("a branch URL page: the payload's commit is a hint for the SW to check, never a route sha", () => {
    const d = withPayload({ path: "source/core/constants.ts", refInfo: { currentOid: SHA, name: "main" } });
    expect(readPageHint(d, BRANCH)).toEqual({ sha: SHA, path: "source/core/constants.ts" });
    expect(parseGithubUrl(BRANCH)?.sha).toBeUndefined();
  });
  it("a branch URL whose payload names another ref or file gives no hint", () => {
    expect(
      readPageHint(
        withPayload({ path: "source/core/constants.ts", refInfo: { currentOid: SHA, name: "next" } }),
        BRANCH,
      ),
    ).toBeNull();
    expect(
      readPageHint(withPayload({ path: "other.ts", refInfo: { currentOid: SHA, name: "main" } }), BRANCH),
    ).toBeNull();
  });
  it("a SHA planted in the fixture's anchors and attributes is never read as a hint", () => {
    const d = loadFixture("blob-python.html");
    expect(d.documentElement.innerHTML).toContain(PLANTED_SHA);
    expect(readPageHint(d, `https://github.com/o/r/blob/${PLANTED_SHA}/a.py`)).toBeNull();
    expect(readPageHint(d, "https://github.com/o/r/blob/main/a.py")).toBeNull();
  });
});

describe("fails closed on an unknown DOM", () => {
  it("renamed region classes: no region, no hover target, hit test says no-code-view", () => {
    const d = loadFixture("drift-renamed-classes.html");
    expect(mainRegion(d)).toBeNull();
    expect(isCodeRegionTarget(d.querySelector("#LC2"))).toBe(false);
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "total"), offset: 2 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view",
    });
  });
  it("missing cursor textarea: the page is not the react code view, so the hit test refuses", () => {
    const d = loadFixture("drift-missing-cursor-area.html");
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "total"), offset: 2 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view",
    });
  });
  it("an empty page and a page with two code regions are unusable, never guessed", () => {
    document.body.innerHTML = "";
    expect(mainRegion(document)).toBeNull();
    const d = loadFixture("blob-python.html");
    const region = d.querySelector(".react-code-lines") as Element;
    region.after(region.cloneNode(true));
    expect(mainRegion(d)).toBeNull();
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "total"), offset: 2 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view",
    });
  });
  it("GitHub's sticky scope header (an unnumbered one-row copy of the enclosing `def`) is not a second code region", () => {
    // Observed live 2027-01-02 (tomli _parser.py): scrolled inside a function, GitHub adds `#repos-sticky-header` holding its own
    // `.react-code-lines` with a single row that has no `LC<n>` id and no line number. It is a copy of a line, not another file.
    const d = loadFixture("blob-python.html");
    const main = d.querySelector(".react-code-lines") as Element;
    const sticky = d.createElement("div");
    sticky.id = "repos-sticky-header";
    sticky.innerHTML =
      '<div class="react-code-lines"><div class="react-code-text react-file-line">def total(items):</div></div>';
    d.body.prepend(sticky);
    expect(d.querySelectorAll(".react-code-lines").length).toBe(2);
    expect(mainRegion(d)).toBe(main);
  });
  it("the captured server-rendered page has no cursor textarea yet, so it is not a usable code view", () => {
    const d = loadFixture("blob-live-ssr.html");
    expect(mainRegion(d)).not.toBeNull();
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "supportsRequestStreams"), offset: 2 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view",
    });
  });
});
